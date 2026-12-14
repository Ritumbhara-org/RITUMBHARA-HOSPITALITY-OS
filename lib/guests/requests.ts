// Requests and emergency reports from the guest portal. SERVER-ONLY.
//
// Routine requests need a verified WhatsApp session (the callers check it). Emergency reports don't, but without
// a session they are marked UNVERIFIED, carry no guest identity, and return nothing about the booking.
//
// Limits and duplicate checks are per booking and run under a database lock, so they hold when requests arrive
// together. The audit log note "booking:<id>" is what they count.

import type { Prisma, Ticket, TicketCategory, TicketPriority } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { feedbackConfig } from "@/lib/feedback/config"
import { resendConfigured, sendEmailReply } from "@/lib/inbox/email-send"
import { eventBus } from "@/lib/events/bus"
import { ticketCreated } from "@/lib/notifications/builders"
import { recordNotification } from "@/lib/notifications/service"
import { assignTicketRoundRobin } from "@/lib/operations/round-robin"
import { EMERGENCY_SUBCATEGORY, SAFETY_SUBCATEGORY, UNVERIFIED_SUBCATEGORY } from "@/lib/tickets/guest-visibility"
import { lockStayTickets } from "@/lib/tickets/stay-ticket"
import { CALL_NOW, EMERGENCY_TYPES, TEAM_PHONE, type EmergencyType } from "./emergency-types"

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DUPLICATE_WINDOW_MS = 10 * MINUTE
const MAX_FOLLOW_UPS = 3
const FINISHED = ["RESOLVED", "VERIFIED", "CLOSED"] as const

export const LIMITS = {
  routine: { hour: 5, day: 15 },
  emergency: { hour: 5, day: 15 },
  unverified: { hour: 3, day: 6 },
} as const

const ROUTINE_ACTIONS = ["CREATED_BY_GUEST", "CREATED_BY_AI"]
const REPORTED = "EMERGENCY_REPORTED"
const REPORTED_UNVERIFIED = "EMERGENCY_REPORTED_UNVERIFIED"
const FOLLOW_UP = "EMERGENCY_FOLLOW_UP"

interface Stay {
  id: string
  guestId: string
  unitId: string
  unit: { propertyId: string; name: string }
}

export type Refused = { ok: false; status: 429; error: string }

/** Requests for one booking take turns. */
const lockBooking = (tx: Prisma.TransactionClient, id: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"portal-request:" + id}))`

async function overLimit(tx: Prisma.TransactionClient, actions: string[], notes: Prisma.StringNullableFilter, limit: { hour: number; day: number }, now: number): Promise<boolean> {
  const count = (since: number) => tx.ticketAuditLog.count({ where: { action: { in: actions }, notes, createdAt: { gte: new Date(now - since) } } })
  return (await count(HOUR)) >= limit.hour || (await count(24 * HOUR)) >= limit.day
}

export async function createGuestRequest(
  stay: Stay,
  input: { category: TicketCategory; description: string; priority: TicketPriority; via: "CREATED_BY_GUEST" | "CREATED_BY_AI"; slaHours: number },
): Promise<{ ok: true; ticketId: string; duplicate: boolean } | Refused> {
  const notes = `booking:${stay.id}`
  const description = input.description.trim()
  const result = await prisma.$transaction(async (tx) => {
    await lockBooking(tx, stay.id)
    const now = Date.now()
    const same = await tx.ticket.findFirst({
      where: {
        guestId: stay.guestId, unitId: stay.unitId, reporterType: "GUEST", category: input.category,
        description: { equals: description, mode: "insensitive" },
        status: { notIn: [...FINISHED] }, createdAt: { gte: new Date(now - DUPLICATE_WINDOW_MS) },
        auditLogs: { some: { notes } },
      },
      select: { id: true },
    })
    if (same) return { ok: true as const, ticket: null, ticketId: same.id }
    if (await overLimit(tx, ROUTINE_ACTIONS, { equals: notes }, LIMITS.routine, now)) return null
    const ticket = await tx.ticket.create({
      data: {
        propertyId: stay.unit.propertyId, unitId: stay.unitId, guestId: stay.guestId,
        reporterId: stay.guestId, reporterType: "GUEST", category: input.category, description,
        priority: input.priority, slaDeadline: new Date(now + input.slaHours * HOUR), status: "OPEN",
        auditLogs: { create: { action: input.via, actorId: stay.guestId, actorType: "GUEST", toStatus: "OPEN", notes } },
      },
    })
    return { ok: true as const, ticket, ticketId: ticket.id }
  })
  if (!result) return { ok: false, status: 429, error: `You've sent several requests already. Please call our team on ${TEAM_PHONE}.` }
  if (result.ticket) {
    const t = result.ticket
    await eventBus.emit("TICKET_CREATED", { ticketId: t.id, propertyId: t.propertyId, category: t.category, priority: t.priority, description: t.description })
  }
  return { ok: true, ticketId: result.ticketId, duplicate: !result.ticket }
}

/** Free text from someone who may not be the guest: no links, and no brackets (the board reads them as a title). */
const clean = (text: string) => text.replace(/(https?:\/\/|www\.)\S+/gi, "(link removed)").replace(/[\[\]<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 500)

export async function reportEmergency(
  stay: Stay,
  input: { type: EmergencyType; details: string; verified: boolean },
): Promise<{ ok: true; duplicate: boolean; alerted: boolean } | Refused> {
  const { verified } = input
  const label = EMERGENCY_TYPES[input.type]
  const details = clean(input.details)
  const action = verified ? REPORTED : REPORTED_UNVERIFIED
  const notes = `booking:${stay.id} type:${input.type}`
  const actorId = verified ? stay.guestId : "unverified-portal"

  const result = await prisma.$transaction(async (tx) => {
    await lockBooking(tx, stay.id)
    const now = Date.now()
    const same = await tx.ticket.findFirst({
      where: {
        status: { notIn: [...FINISHED] }, createdAt: { gte: new Date(now - DUPLICATE_WINDOW_MS) },
        auditLogs: { some: { action, notes } },
      },
      include: { auditLogs: { where: { action: FOLLOW_UP }, select: { notes: true } } },
    })
    if (same) {
      // A repeat of the same words adds nothing. New words are kept and the team is told again, a few times at most.
      const note = `${verified ? "Follow-up" : "Unverified follow-up"}: ${details}`
      const isNew = details !== "" && !same.description.includes(details) && !same.auditLogs.some((l) => l.notes === note)
      if (!isNew || same.auditLogs.length >= MAX_FOLLOW_UPS) return { ticket: same, duplicate: true, alert: null }
      await tx.ticketAuditLog.create({ data: { ticketId: same.id, action: FOLLOW_UP, actorId, actorType: "GUEST", notes: note } })
      return { ticket: same, duplicate: true, alert: details }
    }
    // The guest may already have written about this on WhatsApp: add to that ticket and tell the team again.
    // Only for a verified guest, and only while the alert is unacknowledged; a later one is a new emergency.
    if (verified) {
      await lockStayTickets(tx, stay.id)
      const open = await tx.ticket.findFirst({
        where: {
          guestId: stay.guestId, unitId: stay.unitId, subcategory: SAFETY_SUBCATEGORY, status: { notIn: [...FINISHED] },
          createdAt: { gte: new Date(now - HOUR) },
        },
        orderBy: { createdAt: "desc" },
      })
      const incidents = open ? await tx.safetyIncident.findMany({ where: { ticketId: open.id }, select: { acknowledgedAt: true, category: true } }) : []
      const kind = input.type === "GAS" || input.type === "ELECTRICAL" ? "FIRE" : ["FIRE", "MEDICAL", "SECURITY"].includes(input.type) ? input.type : "OTHER"
      if (open && incidents.some((i) => !i.acknowledgedAt && (i.category === "OTHER" || kind === "OTHER" || i.category === kind))) {
        const report = `EMERGENCY - ${label}.${details ? " " + details : ""}`
        await tx.ticketAuditLog.create({ data: { ticketId: open.id, action, actorId, actorType: "GUEST", notes } })
        await tx.ticketAuditLog.create({ data: { ticketId: open.id, action: FOLLOW_UP, actorId, actorType: "GUEST", notes: report } })
        return { ticket: open, duplicate: true, alert: report as string | null, firstFromPortal: true }
      }
    }
    const limit = verified ? LIMITS.emergency : LIMITS.unverified
    if (await overLimit(tx, [action], { startsWith: `booking:${stay.id} ` }, limit, now)) return null
    const prefix = verified ? "EMERGENCY" : "UNVERIFIED EMERGENCY"
    const description = `${prefix} - ${label}.${details ? " " + details : ""}`
    const ticket = await tx.ticket.create({
      data: {
        propertyId: stay.unit.propertyId, unitId: stay.unitId,
        // Without a code, nobody is named as the reporter until staff confirm it.
        guestId: verified ? stay.guestId : null, reporterId: actorId, reporterType: "GUEST",
        category: "SAFETY", subcategory: verified ? EMERGENCY_SUBCATEGORY : UNVERIFIED_SUBCATEGORY,
        description, priority: "CRITICAL", status: "OPEN",
        slaDeadline: new Date(now + HOUR), responseSlaDeadline: new Date(now + 15 * MINUTE),
        auditLogs: { create: { action, actorId, actorType: "GUEST", toStatus: "OPEN", notes } },
      },
    })
    return { ticket, duplicate: false, alert: description as string | null }
  })

  if (!result) return { ok: false, status: 429, error: `We already have several reports for this booking. ${CALL_NOW}` }
  const alerted = result.alert === null ? true : await alertTeam(result.ticket, stay.unit.name, result.alert, !result.duplicate || "firstFromPortal" in result)
  return { ok: true, duplicate: result.duplicate, alerted }
}

/** Every way we have of reaching the team now. True if at least one worked. */
async function alertTeam(ticket: Ticket, unitName: string, text: string, assign: boolean): Promise<boolean> {
  const unverified = ticket.subcategory === UNVERIFIED_SUBCATEGORY
  const { teamEmail } = feedbackConfig()
  const [stored, assigned, emailed] = await Promise.all([
    // The admin feed and phone push.
    recordNotification(
      ticketCreated({
        ticketId: ticket.id, description: text, priority: ticket.priority, category: ticket.category,
        subcategory: ticket.subcategory, unitName, propertyId: ticket.propertyId,
      }),
    ).catch(() => false),
    // WhatsApp to a team member at the property.
    assign ? assignTicketRoundRobin(ticket.id).then((r) => r.success).catch(() => false) : false,
    teamEmail && resendConfigured()
      ? sendEmailReply({
          to: teamEmail,
          subject: `[${unverified ? "UNVERIFIED " : ""}EMERGENCY] ${unitName} · ticket ${ticket.id}`,
          text: [
            text,
            "",
            unverified ? "Sent without a WhatsApp code. Deal with the danger first. Confirm who this is before sharing anything or letting anyone in." : "Sent from a verified guest session.",
            "Open Operations in Ritumbhara OS.",
          ].join("\n"),
          idempotencyKey: `emergency-${ticket.id}-${text.length}`,
          timeoutMs: 5000,
        }).then((r) => r.ok).catch(() => false)
      : false,
  ])
  return stored || assigned || emailed
}

/** Staff confirm the person behind an unverified report. Only then does it count as the guest's. */
export async function verifyEmergencyReport(ticketId: string, staff: string, how: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const note = how.trim().slice(0, 300)
  if (note.length < 5) return { ok: false, error: "Say how you checked the guest and booking." }
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, include: { auditLogs: { where: { action: REPORTED_UNVERIFIED } } } })
    const bookingId = /^booking:(\S+)/.exec(ticket?.auditLogs[0]?.notes ?? "")?.[1]
    const booking = bookingId ? await tx.reservation.findUnique({ where: { id: bookingId }, select: { guestId: true } }) : null
    if (!ticket || !booking) return { ok: false as const, error: "Report not found." }
    const claimed = await tx.ticket.updateMany({
      where: { id: ticketId, subcategory: UNVERIFIED_SUBCATEGORY },
      data: {
        subcategory: EMERGENCY_SUBCATEGORY, guestId: booking.guestId, reporterId: booking.guestId,
        description: ticket.description.replace(/^UNVERIFIED EMERGENCY/, "EMERGENCY (verified by staff)"),
      },
    })
    if (claimed.count !== 1) return { ok: false as const, error: "This report is already verified." }
    await tx.ticketAuditLog.create({ data: { ticketId, action: "GUEST_VERIFIED_BY_STAFF", actorId: staff, actorType: "TEAM", notes: note } })
    return { ok: true as const }
  })
}
