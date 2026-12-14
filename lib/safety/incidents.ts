// An urgent guest message: saved, ticketed, alerted, and chased until a person acknowledges it. SERVER-ONLY.
//
// One open incident per sender, under an advisory lock, so several messages or a redelivery make one ticket.
// Nothing here closes an incident or a ticket.

import { randomBytes } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { lockKey, type Tx } from "@/lib/feedback/store"
import { SAFETY_SUBCATEGORY } from "@/lib/tickets/guest-visibility"
import { reachedSomeone, sendSafetyAlert, type AlertInput, type ChannelResult } from "./alerts"
import { placeSender, type Place } from "./place"
import { normalizePhoneNumber } from "@/lib/utils/phone"

export const RE_ALERT_MS = 10 * 60 * 1000
/** Alerts after the first one. After the last has gone unanswered the case is marked overdue. */
export const MAX_RE_ALERTS = 3
export const OVERDUE_AFTER_MS = RE_ALERT_MS * (MAX_RE_ALERTS + 1)

const SAME_INCIDENT_UNACKED_MS = 24 * 60 * 60 * 1000
const SAME_INCIDENT_ACKED_MS = 6 * 60 * 60 * 1000
const FINISHED = ["RESOLVED", "VERIFIED", "CLOSED"]

export interface UrgentMessage {
  phone: string
  externalId: string
  text: string
  media?: string[]
  mediaTypes?: string[]
}

export interface Escalated {
  /** True only when WhatsApp, email or a phone push accepted an alert. */
  notified: boolean
  incidentId: string | null
}

export function isOverdue(i: { createdAt: Date; acknowledgedAt: Date | null }, now: Date = new Date()): boolean {
  return !i.acknowledgedAt && now.getTime() - i.createdAt.getTime() >= OVERDUE_AFTER_MS
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const newCode = () => [...randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join("")

export async function ticketFor(tx: Tx, code: string, place: Place, now: Date): Promise<string | null> {
  if (!place.propertyId) return null // never filed against a guessed property
  // The stay's open complaint ticket is the same case: it is raised, not doubled.
  const feedback = place.reservationId
    ? await tx.feedback.findUnique({ where: { reservationId: place.reservationId }, include: { ticket: true } })
    : null
  const open = feedback?.ticket && !FINISHED.includes(feedback.ticket.status) ? feedback.ticket : null
  if (open) {
    await tx.ticket.update({
      where: { id: open.id },
      data: {
        priority: "CRITICAL",
        slaDeadline: new Date(now.getTime() + 30 * 60 * 1000),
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
      slaDeadline: new Date(now.getTime() + 30 * 60 * 1000),
      responseSlaDeadline: new Date(now.getTime() + RE_ALERT_MS),
      auditLogs: { create: { action: "CREATED_FROM_SAFETY_ALERT", actorId: "system", actorType: "MANAGEMENT", toStatus: "OPEN", notes: `Safety alert ${code}.` } },
    },
  })
  return ticket.id
}

async function save(input: UrgentMessage, place: Place, now: Date) {
  return prisma.$transaction(
    async (tx: Tx) => {
      await lockKey(tx, "safety:" + input.phone)

      const repeat = await tx.guestMessage.findUnique({ where: { externalId: input.externalId }, include: { incident: true } })
      if (repeat?.incident) return { incident: repeat.incident, send: false }

      const recent = await tx.safetyIncident.findMany({
        where: { phone: input.phone, lastMessageAt: { gte: new Date(now.getTime() - SAME_INCIDENT_UNACKED_MS) } },
        include: { ticket: { select: { status: true } } },
        orderBy: { createdAt: "desc" },
      })
      let incident = recent.find(
        (i: { acknowledgedAt: Date | null; lastMessageAt: Date; ticket: { status: string } | null }) =>
          !i.acknowledgedAt || (now.getTime() - i.lastMessageAt.getTime() < SAME_INCIDENT_ACKED_MS && !(i.ticket && FINISHED.includes(i.ticket.status))),
      )
      const created = !incident
      if (!incident) {
        const code = newCode()
        incident = await tx.safetyIncident.create({
          data: {
            code,
            phone: input.phone,
            propertyId: place.propertyId,
            unitId: place.unitId,
            reservationId: place.reservationId,
            guestId: place.guestId,
            ticketId: await ticketFor(tx, code, place, now),
            createdAt: now,
            lastMessageAt: now,
            nextAlertAt: new Date(now.getTime() + RE_ALERT_MS),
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

      // A first report always alerts. A follow-up alerts again after ten minutes, or at once if nothing got through.
      const send = created || !incident.lastAlertAt || now.getTime() - incident.lastAlertAt.getTime() >= RE_ALERT_MS || (!incident.notifiedAt && !!incident.lastFailedAt)
      const updated = await tx.safetyIncident.update({
        where: { id: incident.id },
        data: { lastMessageAt: now, ...(send ? { lastAlertAt: now, lastFailedAt: null } : {}) },
      })
      return { incident: updated, send }
    },
    { maxWait: 8_000, timeout: 10_000 },
  )
}

/** Writes down what each channel did. A failure to write never hides that the alert went out. */
async function recordResults(incidentId: string, stage: string, results: ChannelResult[], now: Date): Promise<void> {
  try {
    await prisma.guestMessageAudit.createMany({
      data: results.map((r) => ({ incidentId, action: `ALERT_${stage.toUpperCase()}`, channel: r.channel, outcome: r.outcome, detail: r.detail ?? null, createdAt: now })),
    })
    if (stage === "overdue") return
    if (reachedSomeone(results)) await prisma.safetyIncident.updateMany({ where: { id: incidentId, notifiedAt: null }, data: { notifiedAt: now } })
    else await prisma.safetyIncident.update({ where: { id: incidentId }, data: { lastFailedAt: now } })
  } catch {
    console.error("[Safety] could not record the alert result")
  }
}

async function alert(input: AlertInput, now: Date): Promise<ChannelResult[]> {
  const results = await sendSafetyAlert(input)
  if (input.incidentId) await recordResults(input.incidentId, input.stage, results, now)
  return results
}

/** Staff matched the case to a booking: tell that property's team now, if nobody has acknowledged it yet. */
export async function alertNewPlace(incidentId: string, now: Date = new Date()): Promise<void> {
  const i = await prisma.safetyIncident.findUnique({ where: { id: incidentId } })
  if (!i || i.acknowledgedAt || i.overdueAt) return
  await alert({ incidentId: i.id, code: i.code, propertyId: i.propertyId, unitId: i.unitId, stage: "first" }, now)
}

export async function escalate(input: UrgentMessage, now: Date = new Date()): Promise<Escalated> {
  const place = await placeSender(input.phone, now)
  let saved: Awaited<ReturnType<typeof save>>
  try {
    saved = await save(input, place, now)
  } catch (error) {
    // Still tell people, even if the case cannot be written down.
    console.error("[Safety] could not save the incident:", (error as Error)?.name)
    const results = await sendSafetyAlert({ incidentId: null, code: newCode(), propertyId: place.propertyId, unitId: place.unitId, stage: "first" })
    return { notified: reachedSomeone(results), incidentId: null }
  }
  const { incident, send } = saved
  if (!send) return { notified: !!incident.notifiedAt, incidentId: incident.id }
  const results = await alert({ incidentId: incident.id, code: incident.code, propertyId: incident.propertyId, unitId: incident.unitId, stage: "first" }, now)
  return { notified: reachedSomeone(results), incidentId: incident.id }
}

/** The scheduler's part: alert again, then mark overdue. Each step is claimed, so two runs do it once. */
export async function runSafetyJobs(now: Date = new Date()): Promise<{ reAlerted: number; overdue: number }> {
  const due = await prisma.safetyIncident.findMany({
    where: { acknowledgedAt: null, overdueAt: null, nextAlertAt: { lte: now } },
    orderBy: { nextAlertAt: "asc" },
    take: 20,
  })
  let reAlerted = 0
  let overdue = 0
  for (const i of due) {
    const open = { id: i.id, acknowledgedAt: null, overdueAt: null, reAlerts: i.reAlerts, nextAlertAt: { lte: now } }
    const target = { incidentId: i.id, code: i.code, propertyId: i.propertyId, unitId: i.unitId }
    try {
      if (i.reAlerts < MAX_RE_ALERTS) {
        const claimed = await prisma.safetyIncident.updateMany({
          where: open,
          data: { reAlerts: i.reAlerts + 1, lastAlertAt: now, lastFailedAt: null, nextAlertAt: new Date(now.getTime() + RE_ALERT_MS) },
        })
        if (claimed.count !== 1) continue
        reAlerted++
        await alert({ ...target, stage: `repeat${i.reAlerts + 1}` as const }, now)
      } else {
        const claimed = await prisma.safetyIncident.updateMany({ where: open, data: { overdueAt: now, nextAlertAt: null } })
        if (claimed.count !== 1) continue
        overdue++
        await markOverdue(i.ticketId, i.code)
        await alert({ ...target, stage: "overdue" }, now)
      }
    } catch (error) {
      console.error("[Safety] re-alert failed:", (error as Error)?.name)
    }
  }
  return { reAlerted, overdue }
}

async function markOverdue(ticketId: string | null, code: string): Promise<void> {
  if (!ticketId) return
  await prisma.$transaction(async (tx: Tx) => {
    const moved = await tx.ticket.updateMany({ where: { id: ticketId, status: "OPEN" }, data: { status: "ESCALATED" } })
    if (!moved.count) return
    await tx.ticketAuditLog.create({
      data: { ticketId, action: "ESCALATION_OVERDUE", actorId: "system", actorType: "MANAGEMENT", fromStatus: "OPEN", toStatus: "ESCALATED", notes: `Safety alert ${code} was not acknowledged.` },
    })
  })
}

/** A person has seen it. Only the first acknowledgement is recorded; later ones change nothing. */
export async function acknowledge(incidentId: string, actor: string, now: Date = new Date()): Promise<{ ok: boolean; already: boolean }> {
  return prisma.$transaction(async (tx: Tx) => {
    const claimed = await tx.safetyIncident.updateMany({
      where: { id: incidentId, acknowledgedAt: null },
      data: { acknowledgedAt: now, acknowledgedBy: actor.slice(0, 120), nextAlertAt: null },
    })
    const incident = await tx.safetyIncident.findUnique({ where: { id: incidentId } })
    if (!incident) return { ok: false, already: false }
    if (!claimed.count) return { ok: true, already: true }
    await tx.guestMessageAudit.create({ data: { incidentId, action: "ACKNOWLEDGED", actor: actor.slice(0, 120), createdAt: now } })
    if (incident.ticketId) {
      const ticket = await tx.ticket.findUnique({ where: { id: incident.ticketId } })
      if (ticket && ["OPEN", "ESCALATED"].includes(ticket.status)) {
        await tx.ticket.update({
          where: { id: ticket.id },
          data: {
            status: "ACKNOWLEDGED",
            firstResponseAt: ticket.firstResponseAt ?? now,
            auditLogs: { create: { action: "SAFETY_ACKNOWLEDGED", actorId: "system", actorType: "TEAM", fromStatus: ticket.status, toStatus: "ACKNOWLEDGED", notes: `Acknowledged by ${actor.slice(0, 120)}.` } },
          },
        })
      }
    }
    return { ok: true, already: false }
  })
}

/** Staff moved the ticket on the Operations board: that is an acknowledgement too. */
export async function acknowledgeByTicket(ticketId: string, actor: string): Promise<void> {
  const open = await prisma.safetyIncident.findMany({ where: { ticketId, acknowledgedAt: null }, select: { id: true } })
  for (const i of open) await acknowledge(i.id, actor)
}

/** A bare ACCEPT only answers an alert sent this recently. Older ones need their reference. */
const BARE_ACCEPT_MS = 60 * 60 * 1000

/**
 * A team member's "ACCEPT" or "ACK <ref>" on WhatsApp. Returns the reply, or null when the message is not about a
 * safety alert for one of their properties, so the normal staff commands handle it.
 */
export async function acknowledgeFromWhatsApp(phone: string, text: string, now: Date = new Date()): Promise<string | null> {
  const m = /^\s*(ack|accept)\b[\s#:-]*([A-Za-z0-9]{6})?\s*[.!]?\s*$/i.exec(text)
  if (!m) return null
  const code = m[2]?.toUpperCase()
  const team = await prisma.teamMember.findMany({ where: { isActive: true }, select: { name: true, propertyId: true, whatsappNumber: true } })
  const mine = team.filter((t: { whatsappNumber: string }) => t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === phone)
  if (!mine.length) return null

  const scope = { propertyId: { in: mine.map((t: { propertyId: string }) => t.propertyId) } }
  const found = await prisma.safetyIncident.findMany({
    where: code ? { ...scope, code } : { ...scope, acknowledgedAt: null, lastAlertAt: { gte: new Date(now.getTime() - BARE_ACCEPT_MS) } },
    orderBy: { createdAt: "asc" },
    take: 5,
  })
  if (!found.length) return null
  if (found.length > 1) return `More than one safety alert is open. Reply ACK and the reference: ${found.map((i: { code: string }) => i.code).join(", ")}.`

  const names = [...new Set(mine.map((t: { name: string }) => t.name))].join(" / ")
  const result = await acknowledge(found[0].id, `${names} (WhatsApp)`, now)
  return result.already
    ? `Safety alert ${found[0].code} was already acknowledged.`
    : `Safety alert ${found[0].code} acknowledged. Please contact the guest now. Details are in the OS under Feedback.`
}

/** Cases for the Feedback page: every unacknowledged one, then the latest acknowledged ones. */
export async function safetyBoard(now: Date = new Date()) {
  const include = {
    property: { select: { name: true } },
    ticket: { select: { id: true, status: true } },
    messages: { orderBy: { createdAt: "asc" }, take: 20, select: { id: true, text: true, createdAt: true, media: true } },
    audits: { orderBy: { createdAt: "asc" }, take: 60, select: { id: true, action: true, channel: true, outcome: true, actor: true, detail: true, createdAt: true } },
  } as const
  const [open, recent] = await Promise.all([
    prisma.safetyIncident.findMany({ where: { acknowledgedAt: null }, include, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.safetyIncident.findMany({ where: { acknowledgedAt: { not: null } }, include, orderBy: { acknowledgedAt: "desc" }, take: 5 }),
  ])
  return [...open, ...recent].map((i) => ({ ...i, overdue: isOverdue(i, now) }))
}
