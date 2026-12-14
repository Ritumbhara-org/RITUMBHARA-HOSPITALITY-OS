// Guest messages waiting for a person: unclear stay, possible complaint, assistant failure, voice note, or an
// urgent message from a number with no booking. SERVER-ONLY.
//
// Nothing leaves this list until a staff member attaches or dismisses it. Nothing is attached automatically.

import { prisma } from "@/lib/prisma"
import { lockKey, type Tx } from "@/lib/feedback/store"
import { recordStayMessage } from "@/lib/feedback/record"
import { followUp, processFeedback } from "@/lib/feedback/process"
import { checkoutTime, feedbackPhone } from "@/lib/feedback/rules"
import { notifyAdmin } from "@/lib/notifications/service"
import { guestMessageReview } from "@/lib/notifications/builders"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { alertNewPlace, ticketFor } from "./incidents"
import { REVIEW_LABELS, type QueueReason } from "./review-labels"

const CLAIM_MS = 2 * 60 * 1000
const DAY = 24 * 60 * 60 * 1000
const FINISHED = ["RESOLVED", "VERIFIED", "CLOSED"]

export interface QueuedMessage {
  phone: string
  externalId: string
  text: string
  media?: string[]
  mediaTypes?: string[]
  reason: QueueReason
}

/** Returns false when the message could not be saved. A person is still told, as far as possible. */
export async function queueMessage(input: QueuedMessage, now: Date = new Date()): Promise<boolean> {
  try {
    const row = await prisma.$transaction(async (tx: Tx) => {
      await lockKey(tx, "guest-message:" + input.externalId)
      const existing = await tx.guestMessage.findUnique({ where: { externalId: input.externalId } })
      if (existing) {
        if (!existing.reasons.includes(input.reason)) {
          await tx.guestMessage.update({ where: { id: existing.id }, data: { reasons: [...existing.reasons, input.reason] } })
        }
        return { id: existing.id as string, created: false }
      }
      const created = await tx.guestMessage.create({
        data: {
          externalId: input.externalId,
          phone: input.phone,
          text: input.text.slice(0, 4000),
          media: input.media ?? [],
          mediaTypes: input.mediaTypes ?? [],
          reasons: [input.reason],
          createdAt: now,
        },
      })
      await tx.guestMessageAudit.create({ data: { messageId: created.id, action: "QUEUED", detail: input.reason, createdAt: now } })
      return { id: created.id as string, created: true }
    })
    // The unclear-stay alert has its own bell entry.
    if (row.created && input.reason !== "UNCLEAR_STAY") await notifyAdmin(guestMessageReview({ messageId: row.id, reason: REVIEW_LABELS[input.reason] }))
    return true
  } catch (error) {
    console.error("[Review] could not save a message:", (error as Error)?.name)
    await notifyAdmin(guestMessageReview({ messageId: input.externalId, reason: REVIEW_LABELS[input.reason] }))
    return false
  }
}

export interface StayOption {
  id: string
  label: string
  /** The booking is under the number that sent the message. */
  sameNumber: boolean
}

const samePhone = (stored: string, sender: string) =>
  !!stored && (normalizePhoneNumber(stored) === normalizePhoneNumber(sender) || (!!feedbackPhone(stored) && feedbackPhone(stored) === feedbackPhone(sender)))

const day = (d: Date) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(d)

/** Recent and current bookings staff can choose from. Those under the sender's number come first. */
export async function stayOptions(now: Date = new Date()) {
  const rows = await prisma.reservation.findMany({
    where: { status: { notIn: ["CANCELLED", "NO_SHOW"] }, checkOut: { gte: new Date(now.getTime() - 90 * DAY) }, checkIn: { lte: new Date(now.getTime() + 30 * DAY) } },
    select: { id: true, checkIn: true, checkOut: true, guest: { select: { name: true, phone: true } }, unit: { select: { name: true } }, property: { select: { name: true } } },
    orderBy: { checkIn: "desc" },
    take: 500,
  })
  return (sender: string): StayOption[] =>
    rows
      .map((r) => ({
        id: r.id,
        label: `${r.guest.name} · ${r.property.name} ${r.unit.name} · ${day(r.checkIn)} to ${day(r.checkOut)}`,
        sameNumber: samePhone(r.guest.phone, sender),
      }))
      .sort((a, b) => Number(b.sameNumber) - Number(a.sameNumber))
}

export async function reviewQueue(now: Date = new Date()) {
  const [messages, total] = await Promise.all([
    prisma.guestMessage.findMany({
      where: { status: "NEEDS_REVIEW" },
      include: { incident: { select: { code: true } } },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
    prisma.guestMessage.count({ where: { status: "NEEDS_REVIEW" } }),
  ])
  const options = messages.length ? await stayOptions(now) : () => []
  return { total, messages: messages.map((m) => ({ ...m, options: options(m.phone) })) }
}

export type HandleResult = { ok: true; ticketId?: string | null } | { ok: false; error: string }

const ALREADY = "Already handled, or someone else is handling it"

async function claim(messageId: string, actor: string, now: Date): Promise<boolean> {
  const claimed = await prisma.guestMessage.updateMany({
    where: { id: messageId, status: "NEEDS_REVIEW", OR: [{ handledAt: null }, { handledAt: { lt: new Date(now.getTime() - CLAIM_MS) } }] },
    data: { handledAt: now, handledBy: actor },
  })
  return claimed.count === 1
}

const release = (messageId: string) =>
  prisma.guestMessage.updateMany({ where: { id: messageId, status: "NEEDS_REVIEW" }, data: { handledAt: null, handledBy: null } })

export async function dismissMessage(messageId: string, actor: string, reason: string, now: Date = new Date()): Promise<HandleResult> {
  const why = reason.trim().slice(0, 500)
  if (!why) return { ok: false, error: "Say why this needs no action" }
  return prisma.$transaction(async (tx: Tx) => {
    const done = await tx.guestMessage.updateMany({
      where: { id: messageId, status: "NEEDS_REVIEW", OR: [{ handledAt: null }, { handledAt: { lt: new Date(now.getTime() - CLAIM_MS) } }] },
      data: { status: "DISMISSED", handledAt: now, handledBy: actor, handledReason: why },
    })
    if (!done.count) return { ok: false as const, error: ALREADY }
    await tx.guestMessageAudit.create({ data: { messageId, action: "DISMISSED", actor, detail: why, createdAt: now } })
    return { ok: true as const }
  })
}

/** The stay's unfinished complaint ticket: from its feedback, or from a message staff attached earlier. */
async function openStayTicket(tx: Tx, reservationId: string): Promise<{ id: string; status: string } | null> {
  const feedback = await tx.feedback.findUnique({ where: { reservationId }, include: { ticket: true } })
  if (feedback?.ticket && !FINISHED.includes(feedback.ticket.status)) return feedback.ticket
  const attached = await tx.guestMessage.findMany({ where: { reservationId, ticketId: { not: null } }, select: { ticketId: true } })
  if (!attached.length) return null
  return tx.ticket.findFirst({
    where: { id: { in: attached.map((m: { ticketId: string }) => m.ticketId) }, status: { notIn: FINISHED as never } },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true },
  })
}

export async function attachMessage(
  messageId: string,
  reservationId: string,
  input: { actor: string; reason?: string; complaint?: boolean },
  now: Date = new Date(),
): Promise<HandleResult> {
  const why = (input.reason ?? "").trim().slice(0, 500)
  const [message, stay] = await Promise.all([
    prisma.guestMessage.findUnique({ where: { id: messageId } }),
    prisma.reservation.findUnique({ where: { id: reservationId }, include: { guest: true } }),
  ])
  if (!message) return { ok: false, error: "Message not found" }
  if (!stay) return { ok: false, error: "Choose a reservation" }
  const sameNumber = samePhone(stay.guest.phone, message.phone)
  if (!sameNumber && !why) return { ok: false, error: "The number is not the one on this booking. Say why it belongs there" }
  if (!(await claim(messageId, input.actor, now))) return { ok: false, error: ALREADY }

  try {
    const ended = stay.status === "CHECKED_OUT" || checkoutTime(stay.checkOut) <= now
    let feedbackId: string | null = null
    let ticketId: string | null = message.ticketId

    // Only a message from the booking's own number becomes the guest's feedback: feedback by WhatsApp stops
    // reminders. Urgent messages already have their ticket, and a voice note has no words to keep.
    if (ended && sameNumber && !message.incidentId && message.text.trim()) {
      const saved = await recordStayMessage(
        { reservationId: stay.id, guestId: stay.guestId, propertyId: stay.propertyId, phone: feedbackPhone(stay.guest.phone) },
        { source: "WHATSAPP", externalId: message.externalId, kind: "ADDITION", text: message.text, rating: null, senderVerified: true, chat: false },
        now,
      )
      feedbackId = saved?.feedbackId ?? null
    }

    if (feedbackId) {
      if (input.complaint) {
        await prisma.feedback.updateMany({ where: { id: feedbackId }, data: { isComplaint: true } })
        await followUp(feedbackId, now)
      }
      await processFeedback(feedbackId, now)
      ticketId = (await prisma.feedback.findUnique({ where: { id: feedbackId }, select: { ticketId: true } }))?.ticketId ?? null
    }

    let newPlace: string | null = null
    await prisma.$transaction(async (tx: Tx) => {
      await lockKey(tx, "guest-message:" + message.externalId)
      const incident = message.incidentId ? await tx.safetyIncident.findUnique({ where: { id: message.incidentId } }) : null
      if (incident) {
        const place = { propertyId: stay.propertyId, unitId: stay.unitId, reservationId: stay.id, guestId: stay.guestId }
        ticketId = incident.ticketId ?? (await ticketFor(tx, incident.code, place, now))
        // Attaching corrects where the case is filed, so the right team sees it.
        if (incident.propertyId !== stay.propertyId) newPlace = incident.id
        if (incident.ticketId) {
          await tx.ticket.updateMany({ where: { id: incident.ticketId, subcategory: "SAFETY_ESCALATION" }, data: { propertyId: stay.propertyId, unitId: stay.unitId, guestId: stay.guestId } })
        }
        await tx.safetyIncident.update({ where: { id: incident.id }, data: { ...place, ticketId } })
        if (!incident.acknowledgedAt && !incident.overdueAt && newPlace) {
          await tx.safetyIncident.update({ where: { id: incident.id }, data: { lastAlertAt: now } })
        }
      } else if (input.complaint && !ticketId) {
        // One open complaint ticket per stay, however many messages staff attach and however close together.
        await lockKey(tx, "stay-ticket:" + stay.id)
        const open = await openStayTicket(tx, stay.id)
        if (open) {
          ticketId = open.id
          await tx.ticketAuditLog.create({ data: { ticketId: open.id, action: "GUEST_MESSAGE_ADDED", actorId: input.actor, actorType: "MANAGEMENT", fromStatus: open.status, toStatus: open.status, notes: `Message ${message.id}.` } })
        } else {
          const ticket = await tx.ticket.create({
            data: {
              propertyId: stay.propertyId,
              unitId: stay.unitId,
              guestId: stay.guestId,
              reporterId: stay.guestId,
              reporterType: "GUEST",
              category: "GUEST_COMPLAINT",
              description: "Guest complaint raised by staff from a WhatsApp message. Read it under Feedback in the OS.",
              priority: "HIGH",
              status: "OPEN",
              slaDeadline: new Date(now.getTime() + DAY),
              auditLogs: { create: { action: "CREATED_FROM_GUEST_MESSAGE", actorId: input.actor, actorType: "MANAGEMENT", toStatus: "OPEN", notes: `Message ${message.id}.` } },
            },
          })
          ticketId = ticket.id
        }
      }

      const data = { status: "ATTACHED", reservationId: stay.id, propertyId: stay.propertyId, ticketId, handledAt: now, handledBy: input.actor, handledReason: why || null }
      await tx.guestMessage.update({ where: { id: message.id }, data: { ...data, feedbackId } })
      // Every other message of the same urgent case goes with it.
      if (message.incidentId) await tx.guestMessage.updateMany({ where: { incidentId: message.incidentId, status: "NEEDS_REVIEW" }, data })
      await tx.guestMessageAudit.create({
        data: {
          messageId: message.id,
          incidentId: message.incidentId,
          action: "ATTACHED",
          actor: input.actor,
          detail: [`reservation ${stay.id}`, sameNumber ? "" : "number differs from the booking", why].filter(Boolean).join(" · "),
          createdAt: now,
        },
      })
    })

    if (newPlace) await alertNewPlace(newPlace, now)
    return { ok: true, ticketId }
  } catch (error) {
    console.error("[Review] could not attach a message:", (error as Error)?.name)
    await release(messageId)
    return { ok: false, error: "Could not attach it. Please try again" }
  }
}
