// An urgent guest message: saved, ticketed, alerted, chased until a person acknowledges it, and listed until a
// person resolves it. SERVER-ONLY.
//
// Messages join an incident only while that incident is still being chased and is the same kind of emergency.
// After acknowledgement, after the chase has ended, or for another kind, a new incident is opened.
// Timing comes from timestamps: re-alerts are due 10, 20 and 30 minutes after the incident opened, and it is
// overdue at 40, whenever the scheduler happens to run. Nothing here closes an incident or a ticket.

import { randomBytes } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { lockKey, type Tx } from "@/lib/feedback/store"
import { SAFETY_SUBCATEGORY } from "@/lib/tickets/guest-visibility"
import { ticketToShare } from "@/lib/tickets/stay-ticket"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { deliverAlert, planAlert, planUnsaved, reachedSomeone, type AlertTarget, type Attempt } from "./alerts"
import { placeSender, type Place } from "./place"
import { assessByRules, type SafetyCategory } from "./detect"

export const RE_ALERT_MS = 10 * 60 * 1000
export const MAX_RE_ALERTS = 3
export const OVERDUE_AFTER_MS = RE_ALERT_MS * (MAX_RE_ALERTS + 1)
/** A scheduler that fires a few seconds early must not slip a whole interval. */
export const EARLY_MS = 45 * 1000
/** A late scheduler sends one alert at a time, never a burst. */
export const MIN_GAP_MS = 5 * 60 * 1000
/** A send still unfinished after this was interrupted. */
export const STALE_ATTEMPT_MS = 2 * 60 * 1000

export interface UrgentMessage {
  phone: string
  externalId: string
  text: string
  media?: string[]
  mediaTypes?: string[]
  category?: SafetyCategory
}

export interface Escalated {
  /** True only when WhatsApp, email or a phone push accepted an alert. */
  notified: boolean
  incidentId: string | null
}

interface Timed {
  createdAt: Date
  lastAlertAt: Date | null
  reAlerts: number
  acknowledgedAt: Date | null
  resolvedAt: Date | null
  overdueAt: Date | null
}

export function isOverdue(i: { createdAt: Date; acknowledgedAt: Date | null; overdueAt?: Date | null }, now: Date = new Date()): boolean {
  return !i.acknowledgedAt && (!!i.overdueAt || now.getTime() - i.createdAt.getTime() >= OVERDUE_AFTER_MS)
}

function reAlertDue(i: Timed, now: Date): boolean {
  if (i.acknowledgedAt || i.resolvedAt || i.reAlerts >= MAX_RE_ALERTS) return false
  if (now.getTime() < i.createdAt.getTime() + (i.reAlerts + 1) * RE_ALERT_MS - EARLY_MS) return false
  return !i.lastAlertAt || now.getTime() - i.lastAlertAt.getTime() >= MIN_GAP_MS
}

/** When the scheduler next has something to do for a case, or null. */
function nextDue(createdAt: Date, reAlerts: number, overdue: boolean): Date | null {
  if (reAlerts < MAX_RE_ALERTS) return new Date(createdAt.getTime() + (reAlerts + 1) * RE_ALERT_MS)
  return overdue ? null : new Date(createdAt.getTime() + OVERDUE_AFTER_MS)
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const newCode = () => [...randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join("")

const sameKind = (a: string, b: string) => a === "OTHER" || b === "OTHER" || a === b

export async function ticketFor(tx: Tx, code: string, category: SafetyCategory, place: Place, phone: string, now: Date): Promise<string | null> {
  if (!place.propertyId) return null // never filed against a guessed property
  const sla = new Date(now.getTime() + 30 * 60 * 1000)
  // An open ticket already about this is the same case. The incident is still new, and is chased on its own.
  const open = await ticketToShare(tx, { ...place, phone, propertyId: place.propertyId }, category)
  if (open) {
    await tx.ticket.update({
      where: { id: open.id },
      data: {
        priority: "CRITICAL",
        slaDeadline: sla,
        auditLogs: { create: { action: "SAFETY_ESCALATION", actorId: "system", actorType: "MANAGEMENT", fromStatus: open.status, toStatus: open.status, notes: `Urgent message, safety alert ${code}.` } },
      },
    })
    return open.id
  }
  const ticket = await tx.ticket.create({
    data: {
      propertyId: place.propertyId,
      unitId: place.unitId,
      guestId: place.guestId,
      reporterId: place.guestId ?? "system",
      reporterType: "GUEST",
      category: "SAFETY",
      subcategory: SAFETY_SUBCATEGORY,
      description: `[Safety alert ${code}] A guest sent an urgent WhatsApp message. Read it under Feedback, Safety alerts.`,
      priority: "CRITICAL",
      status: "OPEN",
      slaDeadline: sla,
      responseSlaDeadline: new Date(now.getTime() + RE_ALERT_MS),
      auditLogs: { create: { action: "CREATED_FROM_SAFETY_ALERT", actorId: "system", actorType: "MANAGEMENT", toStatus: "OPEN", notes: `Safety alert ${code}.` } },
    },
  })
  return ticket.id
}

interface Planned {
  target: AlertTarget
  attempts: Attempt[]
}

/**
 * Takes the next alert number of a case and writes its attempt rows, in one go. Returns null when another run
 * took it first, or the case was acknowledged meanwhile.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function claimAlert(tx: Tx, i: any, kind: "first" | "scheduled" | "retry", now: Date): Promise<Planned | null> {
  const seq = i.alertSeq + 1
  const reAlerts = i.reAlerts + (kind === "scheduled" ? 1 : 0)
  const claimed = await tx.safetyIncident.updateMany({
    where: { id: i.id, alertSeq: i.alertSeq, acknowledgedAt: null, resolvedAt: null },
    data: { alertSeq: seq, reAlerts, lastAlertAt: now, lastFailedAt: null, nextAlertAt: nextDue(i.createdAt, reAlerts, !!i.overdueAt) },
  })
  if (claimed.count !== 1) return null
  const stage = kind === "first" ? "first" : kind === "retry" ? "retry" : (`repeat${reAlerts}` as const)
  const target: AlertTarget = { incidentId: i.id, code: i.code, propertyId: i.propertyId, unitId: i.unitId, seq, stage }
  return { target, attempts: await planAlert(tx, target, now) }
}

async function save(input: UrgentMessage, category: SafetyCategory, place: Place, now: Date) {
  return prisma.$transaction(
    async (tx: Tx) => {
      await lockKey(tx, "safety:" + input.phone)

      const repeat = await tx.guestMessage.findUnique({ where: { externalId: input.externalId }, include: { incident: true } })
      if (repeat?.incident) return { incident: repeat.incident, planned: null }

      // Still being chased, and the same kind of emergency.
      const chasing = await tx.safetyIncident.findMany({
        where: { phone: input.phone, acknowledgedAt: null, resolvedAt: null, overdueAt: null, createdAt: { gt: new Date(now.getTime() - OVERDUE_AFTER_MS) } },
        orderBy: { createdAt: "desc" },
      })
      let incident = chasing.find((i: { category: string }) => sameKind(i.category, category))
      const created = !incident
      if (!incident) {
        const code = newCode()
        incident = await tx.safetyIncident.create({
          data: {
            code,
            category,
            phone: input.phone,
            propertyId: place.propertyId,
            unitId: place.unitId,
            reservationId: place.reservationId,
            guestId: place.guestId,
            ticketId: await ticketFor(tx, code, category, place, input.phone, now),
            createdAt: now,
            lastMessageAt: now,
          },
        })
      }

      const attached = !!incident.reservationId
      const message = {
        phone: input.phone,
        text: input.text.slice(0, 4000),
        media: input.media ?? [],
        mediaTypes: input.mediaTypes ?? [],
        incidentId: incident.id,
        status: attached ? "ATTACHED" : "NEEDS_REVIEW",
        reservationId: incident.reservationId,
        propertyId: incident.propertyId,
        ticketId: incident.ticketId,
      }
      const row = await tx.guestMessage.upsert({
        where: { externalId: input.externalId },
        create: { externalId: input.externalId, reasons: ["URGENT"], createdAt: now, ...message },
        update: { incidentId: incident.id },
      })
      await tx.guestMessageAudit.create({ data: { incidentId: incident.id, messageId: row.id, action: created ? "INCIDENT_OPENED" : "MESSAGE_ADDED", createdAt: now } })
      await tx.safetyIncident.update({
        where: { id: incident.id },
        data: { lastMessageAt: now, ...(incident.category === "OTHER" && category !== "OTHER" ? { category } : {}) },
      })

      // A new case always alerts. A follow-up alerts if nothing got through, or a re-alert is due: it then counts
      // as that re-alert, so the scheduler does not send it again.
      const kind = created ? "first" : !incident.notifiedAt && incident.lastFailedAt ? "retry" : reAlertDue(incident, now) ? "scheduled" : null
      const planned = kind ? await claimAlert(tx, incident, kind, now) : null
      return { incident, planned }
    },
    { maxWait: 8_000, timeout: 10_000 },
  )
}

/** Sends a claimed alert and notes on the case whether anything got through. */
async function send(planned: Planned, now: Date): Promise<boolean> {
  const results = await deliverAlert(planned.target, planned.attempts, now)
  const reached = reachedSomeone(results)
  const id = planned.target.incidentId
  if (!id || planned.target.stage === "overdue") return reached
  try {
    if (reached) await prisma.safetyIncident.updateMany({ where: { id, notifiedAt: null }, data: { notifiedAt: now } })
    else await prisma.safetyIncident.update({ where: { id }, data: { lastFailedAt: now } })
  } catch {
    console.error("[Safety] could not record the alert result on the case")
  }
  return reached
}

/** Staff matched the case to a booking: tell that property's team now, if nobody has acknowledged it yet. */
export async function alertNewPlace(incidentId: string, now: Date = new Date()): Promise<void> {
  const planned = await prisma.$transaction(async (tx: Tx) => {
    const i = await tx.safetyIncident.findUnique({ where: { id: incidentId } })
    return i && !i.overdueAt ? claimAlert(tx, i, "retry", now) : null
  })
  if (planned) await send(planned, now)
}

export async function escalate(input: UrgentMessage, now: Date = new Date()): Promise<Escalated> {
  const place = await placeSender(input.phone, now)
  const category = input.category ?? assessByRules(input.text).category
  let saved: Awaited<ReturnType<typeof save>>
  try {
    saved = await save(input, category, place, now)
  } catch (error) {
    // Still tell people, even if the case cannot be written down.
    console.error("[Safety] could not save the incident:", (error as Error)?.name)
    const target: AlertTarget = { incidentId: null, code: newCode(), propertyId: place.propertyId, unitId: place.unitId, seq: 0, stage: "first" }
    return { notified: await send({ target, attempts: await planUnsaved(target, now) }, now), incidentId: null }
  }
  const { incident, planned } = saved
  if (!planned) return { notified: !!incident.notifiedAt, incidentId: incident.id }
  return { notified: await send(planned, now), incidentId: incident.id }
}

/**
 * Sends that never finished are marked UNKNOWN, keeping the row. If nothing is known to have got through for
 * that case, it is alerted again at once: a possible repeat is better than a missed emergency.
 */
async function recoverInterrupted(now: Date): Promise<number> {
  const stale = await prisma.safetyAlertAttempt.findMany({
    where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - STALE_ATTEMPT_MS) } },
    select: { id: true, incidentId: true },
    take: 200,
  })
  let recovered = 0
  const incidents = new Set<string>()
  for (const a of stale) {
    const marked = await prisma.safetyAlertAttempt.updateMany({
      where: { id: a.id, status: "PENDING" },
      data: { status: "UNKNOWN", completedAt: now, detail: "interrupted: not known whether it was sent" },
    })
    recovered += marked.count
    if (marked.count && a.incidentId) incidents.add(a.incidentId)
  }
  for (const id of incidents) {
    const planned = await prisma.$transaction(async (tx: Tx) => {
      const i = await tx.safetyIncident.findUnique({ where: { id } })
      return i && !i.notifiedAt && !i.overdueAt ? claimAlert(tx, i, "retry", now) : null
    })
    if (planned) await send(planned, now)
  }
  return recovered
}

/** On its own, so a problem with the ticket can never hold back the case or its alerts. */
async function markTicketOverdue(ticketId: string | null, code: string): Promise<void> {
  if (!ticketId) return
  try {
    await prisma.$transaction(async (tx: Tx) => {
      const moved = await tx.ticket.updateMany({ where: { id: ticketId, status: "OPEN" }, data: { status: "ESCALATED" } })
      if (!moved.count) return
      await tx.ticketAuditLog.create({
        data: { ticketId, action: "ESCALATION_OVERDUE", actorId: "system", actorType: "MANAGEMENT", fromStatus: "OPEN", toStatus: "ESCALATED", notes: `Safety alert ${code} was not acknowledged.` },
      })
    })
  } catch {
    console.error(`[Safety] alert ${code}: overdue, but the ticket status could not be changed`)
  }
}

async function chase(id: string, now: Date): Promise<{ reAlerted: boolean; overdue: boolean }> {
  // The overdue mark depends on the clock alone, whatever the sends are doing.
  const marked = await prisma.$transaction(async (tx: Tx) => {
    const i = await tx.safetyIncident.findUnique({ where: { id } })
    if (!i || i.acknowledgedAt || i.resolvedAt || i.overdueAt || now.getTime() < i.createdAt.getTime() + OVERDUE_AFTER_MS - EARLY_MS) return null
    const seq = i.alertSeq + 1
    const claimed = await tx.safetyIncident.updateMany({
      where: { id, alertSeq: i.alertSeq, overdueAt: null, acknowledgedAt: null },
      data: { overdueAt: now, alertSeq: seq, nextAlertAt: nextDue(i.createdAt, i.reAlerts, true) },
    })
    if (claimed.count !== 1) return null
    const target: AlertTarget = { incidentId: i.id, code: i.code, propertyId: i.propertyId, unitId: i.unitId, seq, stage: "overdue" }
    return { target, attempts: await planAlert(tx, target, now), ticketId: i.ticketId as string | null }
  })
  if (marked) {
    await send(marked, now)
    await markTicketOverdue(marked.ticketId, marked.target.code)
  }

  const planned = await prisma.$transaction(async (tx: Tx) => {
    const i = await tx.safetyIncident.findUnique({ where: { id } })
    return i && reAlertDue(i, now) ? claimAlert(tx, i, "scheduled", now) : null
  })
  if (planned) await send(planned, now)
  return { reAlerted: !!planned, overdue: !!marked }
}

/** The scheduler's part. Every step is claimed, so runs at the same moment do it once. */
export async function runSafetyJobs(now: Date = new Date()): Promise<{ reAlerted: number; overdue: number; interrupted: number }> {
  const interrupted = await recoverInterrupted(now)
  const due = await prisma.safetyIncident.findMany({
    where: { acknowledgedAt: null, resolvedAt: null, nextAlertAt: { lte: new Date(now.getTime() + EARLY_MS) } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
    take: 100,
  })
  let reAlerted = 0
  let overdue = 0
  // A few at a time: one slow provider must not hold up every other case.
  for (let at = 0; at < due.length; at += 5) {
    const done = await Promise.all(
      due.slice(at, at + 5).map((i) =>
        chase(i.id, now).catch((error) => {
          console.error("[Safety] re-alert failed:", (error as Error)?.name)
          return { reAlerted: false, overdue: false }
        }),
      ),
    )
    reAlerted += done.filter((d) => d.reAlerted).length
    overdue += done.filter((d) => d.overdue).length
  }
  return { reAlerted, overdue, interrupted }
}

type Result = { ok: true; already: boolean } | { ok: false; error: string }

/** A person has seen it. Only the first acknowledgement is recorded. It does not resolve or close anything. */
export async function acknowledge(incidentId: string, actor: string, now: Date = new Date()): Promise<Result> {
  const who = actor.slice(0, 120)
  return prisma.$transaction(async (tx: Tx) => {
    const claimed = await tx.safetyIncident.updateMany({
      where: { id: incidentId, acknowledgedAt: null },
      data: { acknowledgedAt: now, acknowledgedBy: who, nextAlertAt: null },
    })
    const incident = await tx.safetyIncident.findUnique({ where: { id: incidentId } })
    if (!incident) return { ok: false as const, error: "Alert not found" }
    if (!claimed.count) return { ok: true as const, already: true }
    await tx.guestMessageAudit.create({ data: { incidentId, action: "ACKNOWLEDGED", actor: who, createdAt: now } })
    if (incident.ticketId) {
      const ticket = await tx.ticket.findUnique({ where: { id: incident.ticketId } })
      if (ticket && ["OPEN", "ESCALATED"].includes(ticket.status)) {
        await tx.ticket.update({
          where: { id: ticket.id },
          data: {
            status: "ACKNOWLEDGED",
            firstResponseAt: ticket.firstResponseAt ?? now,
            auditLogs: { create: { action: "SAFETY_ACKNOWLEDGED", actorId: "system", actorType: "TEAM", fromStatus: ticket.status, toStatus: "ACKNOWLEDGED", notes: `Safety alert ${incident.code} acknowledged by ${who}.` } },
          },
        })
      }
    }
    return { ok: true as const, already: false }
  })
}

/** The case is dealt with. Needs an earlier acknowledgement and a note. The ticket is left as it is. */
export async function resolve(incidentId: string, actor: string, note: string, now: Date = new Date()): Promise<Result> {
  const who = actor.slice(0, 120)
  const why = note.trim().slice(0, 2000)
  if (why.length < 3) return { ok: false, error: "Write what was done" }
  return prisma.$transaction(async (tx: Tx) => {
    const claimed = await tx.safetyIncident.updateMany({
      where: { id: incidentId, resolvedAt: null, acknowledgedAt: { not: null } },
      data: { resolvedAt: now, resolvedBy: who, resolutionNote: why, nextAlertAt: null },
    })
    const incident = await tx.safetyIncident.findUnique({ where: { id: incidentId } })
    if (!incident) return { ok: false as const, error: "Alert not found" }
    if (!claimed.count) return incident.resolvedAt ? { ok: true as const, already: true } : { ok: false as const, error: "Acknowledge it first" }
    await tx.guestMessageAudit.create({ data: { incidentId, action: "RESOLVED", actor: who, detail: why, createdAt: now } })
    if (incident.ticketId) {
      await tx.ticketAuditLog.create({
        data: { ticketId: incident.ticketId, action: "SAFETY_CASE_RESOLVED", actorId: who, actorType: "MANAGEMENT", notes: `Safety alert ${incident.code}: ${why}` },
      })
    }
    return { ok: true as const, already: false }
  })
}

/** Active team members whose WhatsApp number this is. */
export async function membersByPhone(phone: string): Promise<{ name: string; propertyId: string }[]> {
  const sender = normalizePhoneNumber(phone)
  if (!sender) return []
  const team = await prisma.teamMember.findMany({ where: { isActive: true }, select: { name: true, propertyId: true, whatsappNumber: true } })
  return team.filter((t: { whatsappNumber: string }) => !!t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === sender)
}

const ACK = /^\s*ack\b[\s#:-]*([A-Za-z0-9]*)\s*[.!]?\s*$/i
const NO_SUCH = "No safety alert with that reference for your property. Check it, or use Feedback in the OS."

/**
 * "ACK <ref>" from a team member is the only WhatsApp message that acknowledges an alert. The reference must be
 * exact and the sender active at that property. Returns null when the text is not an ACK from the team.
 */
export async function acknowledgeFromWhatsApp(phone: string, text: string, now: Date = new Date()): Promise<string | null> {
  const m = ACK.exec(text)
  if (!m) return null
  const mine = await membersByPhone(phone)
  if (!mine.length) return null
  const code = m[1].toUpperCase()
  if (code.length !== 6) return "To acknowledge a safety alert reply ACK and its 6-character reference, for example ACK ABC123."

  const found = await prisma.safetyIncident.findFirst({ where: { code, propertyId: { in: mine.map((t) => t.propertyId) } } })
  if (!found) return NO_SUCH
  const names = [...new Set(mine.filter((t) => t.propertyId === found.propertyId).map((t) => t.name))].join(" / ")
  const result = await acknowledge(found.id, `${names} (WhatsApp)`, now)
  if (!result.ok) return NO_SUCH
  return result.already
    ? `Safety alert ${code} was already acknowledged.`
    : `Safety alert ${code} acknowledged. Please contact the guest now. Details are in the OS under Feedback.`
}

/** For a team member who replied ACCEPT: it did not acknowledge anything, so say what does. */
export async function acceptHint(phone: string): Promise<string | null> {
  const mine = await membersByPhone(phone)
  if (!mine.length) return null
  const open = await prisma.safetyIncident.findMany({
    where: { propertyId: { in: mine.map((t) => t.propertyId) }, acknowledgedAt: null, resolvedAt: null },
    orderBy: { createdAt: "asc" },
    select: { code: true },
    take: 3,
  })
  if (!open.length) return null
  return `ACCEPT does not acknowledge a safety alert. Reply ${open.map((i: { code: string }) => `ACK ${i.code}`).join(" or ")}.`
}

export const BOARD_PAGE_SIZE = 20

/** Every unresolved case can be reached by paging: unacknowledged first, oldest first. */
export async function safetyBoard(options: { view?: "open" | "resolved"; page?: number } = {}, now: Date = new Date()) {
  const view = options.view === "resolved" ? "resolved" : "open"
  const where = { resolvedAt: view === "open" ? null : { not: null } }
  const [total, unacknowledged] = await Promise.all([
    prisma.safetyIncident.count({ where }),
    prisma.safetyIncident.count({ where: { acknowledgedAt: null, resolvedAt: null } }),
  ])
  const pages = Math.max(1, Math.ceil(total / BOARD_PAGE_SIZE))
  const page = Math.min(Math.max(1, Math.floor(options.page || 1)), pages)
  const rows = await prisma.safetyIncident.findMany({
    where,
    include: {
      property: { select: { name: true } },
      ticket: { select: { id: true, status: true } },
      messages: { orderBy: { createdAt: "asc" }, select: { id: true, text: true, createdAt: true, media: true } },
      audits: { orderBy: { createdAt: "asc" }, select: { id: true, action: true, actor: true, detail: true, createdAt: true } },
      attempts: { orderBy: { createdAt: "asc" }, select: { id: true, stage: true, channel: true, recipient: true, status: true, detail: true, createdAt: true } },
    },
    orderBy: view === "open" ? [{ acknowledgedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }] : [{ resolvedAt: "desc" }],
    skip: (page - 1) * BOARD_PAGE_SIZE,
    take: BOARD_PAGE_SIZE,
  })
  return { view, page, pages, total, unacknowledged, items: rows.map((i) => ({ ...i, overdue: isOverdue(i, now) })) }
}

