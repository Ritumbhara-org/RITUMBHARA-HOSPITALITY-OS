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
import { FINISHED, lockStayTickets, openStayTickets } from "@/lib/tickets/stay-ticket"
import type { SafetyCategory } from "./detect"
import { alertNewPlace, ticketFor } from "./incidents"
import { REVIEW_LABELS, type QueueReason } from "./review-labels"

const CLAIM_MS = 2 * 60 * 1000
const DAY = 24 * 60 * 60 * 1000
export const QUEUE_PAGE_SIZE = 20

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
  /** Unfinished tickets for this stay, so staff can add to one instead of raising another. */
  tickets: { id: string; label: string }[]
}

const samePhone = (stored: string, sender: string) =>
  !!stored && (normalizePhoneNumber(stored) === normalizePhoneNumber(sender) || (!!feedbackPhone(stored) && feedbackPhone(stored) === feedbackPhone(sender)))

const day = (d: Date) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(d)

/** Recent and current bookings staff can choose from. Those under the sender's number come first. */
export async function stayOptions(now: Date = new Date()) {
  const rows = await prisma.reservation.findMany({
    where: { status: { notIn: ["CANCELLED", "NO_SHOW"] }, checkOut: { gte: new Date(now.getTime() - 90 * DAY) }, checkIn: { lte: new Date(now.getTime() + 30 * DAY) } },
    select: { id: true, guestId: true, unitId: true, checkIn: true, checkOut: true, guest: { select: { name: true, phone: true } }, unit: { select: { name: true } }, property: { select: { name: true } } },
    orderBy: { checkIn: "desc" },
    take: 500,
  })
  const tickets = rows.length
    ? await prisma.ticket.findMany({
        where: { guestId: { in: rows.map((r) => r.guestId) }, status: { notIn: FINISHED as never } },
        select: { id: true, guestId: true, unitId: true, category: true, description: true },
        orderBy: { createdAt: "desc" },
      })
    : []
  return (sender: string): StayOption[] =>
    rows
      .map((r) => ({
        id: r.id,
        label: `${r.guest.name} · ${r.property.name} ${r.unit.name} · ${day(r.checkIn)} to ${day(r.checkOut)}`,
        sameNumber: samePhone(r.guest.phone, sender),
        tickets: tickets
          .filter((t) => t.guestId === r.guestId && t.unitId === r.unitId)
          .map((t) => ({ id: t.id, label: `#${t.id.slice(-6)} · ${t.category.replace(/_/g, " ").toLowerCase()} · ${t.description.slice(0, 50)}` })),
      }))
      .sort((a, b) => Number(b.sameNumber) - Number(a.sameNumber))
}

/** Every waiting message can be reached by paging. Oldest first, so nothing sinks. */
export async function reviewQueue(options: { page?: number } = {}, now: Date = new Date()) {
  const where = { status: "NEEDS_REVIEW" }
  const total = await prisma.guestMessage.count({ where })
  const pages = Math.max(1, Math.ceil(total / QUEUE_PAGE_SIZE))
  const page = Math.min(Math.max(1, Math.floor(options.page || 1)), pages)
  const messages = await prisma.guestMessage.findMany({
    where,
    include: { incident: { select: { code: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    skip: (page - 1) * QUEUE_PAGE_SIZE,
    take: QUEUE_PAGE_SIZE,
  })
  const forSender = messages.length ? await stayOptions(now) : () => []
  return { total, page, pages, messages: messages.map((m) => ({ ...m, options: forSender(m.phone) })) }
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

export const NEW_TICKET = "new"
const CHOOSE = "This stay already has an open ticket. Choose it, or choose New issue"
const GONE = "That ticket is not an open ticket of this stay. Choose again"

class Refused extends Error {}

export async function attachMessage(
  messageId: string,
  reservationId: string,
  input: { actor: string; reason?: string; complaint?: boolean; ticket?: string },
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
  const ref = { reservationId: stay.id, guestId: stay.guestId, unitId: stay.unitId }
  const choice = (input.ticket ?? "").trim()
  const chosen = choice && choice !== NEW_TICKET ? choice : null
  // An urgent message keeps its own safety ticket, so there is nothing to choose.
  if (!message.incidentId && !message.ticketId) {
    const open = await openStayTickets(prisma, ref)
    if (chosen && !open.some((t) => t.id === chosen)) return { ok: false, error: GONE }
    if (input.complaint && !choice && open.length && !open.some((t) => t.category === "GUEST_COMPLAINT")) return { ok: false, error: CHOOSE }
  }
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
      // Staff picked a ticket: the feedback belongs to it, so no second one is raised.
      if (feedbackId && chosen) {
        await prisma.$transaction(async (tx: Tx) => {
          await lockKey(tx, "feedback-ticket:" + feedbackId)
          await lockStayTickets(tx, stay.id)
          const [feedback, ticket] = await Promise.all([
            tx.feedback.findUnique({ where: { id: feedbackId }, select: { ticketId: true } }),
            tx.ticket.findUnique({ where: { id: chosen }, include: { feedback: { select: { id: true } } } }),
          ])
          if (feedback?.ticketId || !ticket || ticket.feedback) return
          await tx.feedback.update({ where: { id: feedbackId }, data: { ticketId: chosen } })
          await tx.ticketAuditLog.create({ data: { ticketId: chosen, action: "LINKED_TO_FEEDBACK", actorId: input.actor, actorType: "MANAGEMENT", notes: `Feedback ${feedbackId}. Description before linking: ${ticket.description}` } })
        })
      }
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
        ticketId = incident.ticketId ?? (await ticketFor(tx, incident.code, incident.category as SafetyCategory, place, incident.phone, now))
        // Attaching corrects where the case is filed, so the right team sees it.
        if (incident.propertyId !== stay.propertyId) newPlace = incident.id
        if (incident.ticketId) {
          await tx.ticket.updateMany({ where: { id: incident.ticketId, subcategory: "SAFETY_ESCALATION" }, data: { propertyId: stay.propertyId, unitId: stay.unitId, guestId: stay.guestId } })
        }
        await tx.safetyIncident.update({ where: { id: incident.id }, data: { ...place, ticketId } })
      } else if (!ticketId && (input.complaint || chosen)) {
        // Looked up again under the lock: another attach may have just raised one.
        await lockStayTickets(tx, stay.id)
        const open = await openStayTickets(tx, ref)
        let existing = chosen ? open.find((t) => t.id === chosen) : undefined
        if (chosen && !existing) throw new Refused(GONE)
        if (!choice) {
          existing = open.find((t) => t.category === "GUEST_COMPLAINT")
          if (!existing && open.length) throw new Refused(CHOOSE)
        }
        if (existing) {
          ticketId = existing.id
          await tx.ticketAuditLog.create({ data: { ticketId: existing.id, action: "GUEST_MESSAGE_ADDED", actorId: input.actor, actorType: "MANAGEMENT", fromStatus: existing.status, toStatus: existing.status, notes: `Message ${message.id}.` } })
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
    await release(messageId)
    if (error instanceof Refused) return { ok: false, error: error.message }
    console.error("[Review] could not attach a message:", (error as Error)?.name)
    return { ok: false, error: "Could not attach it. Please try again" }
  }
}
