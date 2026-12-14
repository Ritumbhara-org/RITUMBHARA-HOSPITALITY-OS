// The one way a guest's message about a stay is written down, from the web or WhatsApp. SERVER-ONLY.
//
// Under the stay's lock it becomes the original or a later update, and in the same transaction a verified one stops
// the reminders. Locks are always taken in this order: phone, stay, ticket.

import { prisma } from "@/lib/prisma"
import { stopRequest } from "./answered"
import { lockKey, type Tx } from "./store"
import { addUpdate, type LaterMessage } from "./updates"

export interface StayRef {
  reservationId: string
  guestId: string
  propertyId: string
  /** The booking's number, when it has a usable one. */
  phone: string | null
}

export interface Recorded {
  feedbackId: string
  /** True when this message became the original. */
  created: boolean
}

/** Returns null only for small talk about a stay that has no feedback: there is nothing to add it to. */
export async function recordStayMessage(stay: StayRef, input: LaterMessage, now: Date = new Date()): Promise<Recorded | null> {
  // The request never changes its number, so it can be read before locking.
  const request = await prisma.feedbackRequest.findUnique({ where: { reservationId: stay.reservationId }, select: { phone: true } })
  const phone = request?.phone ?? stay.phone
  return prisma.$transaction(
    async (tx: Tx) => {
      if (phone) await lockKey(tx, "feedback-phone:" + phone)
      await lockKey(tx, "feedback-stay:" + stay.reservationId)

      // The same provider message again (a redelivery or a retried save) is already stored.
      if (input.externalId) {
        const first = await tx.feedback.findUnique({ where: { source_externalId: { source: input.source, externalId: input.externalId } } })
        if (first) return { feedbackId: first.id as string, created: false }
        const later = await tx.feedbackUpdate.findUnique({ where: { externalId: input.externalId } })
        if (later) return { feedbackId: later.feedbackId as string, created: false }
      }

      const existing = await tx.feedback.findUnique({ where: { reservationId: stay.reservationId } })
      let recorded: Recorded
      if (existing) {
        await addUpdate(tx, existing, input, now)
        recorded = { feedbackId: existing.id, created: false }
      } else {
        if (input.chat) return null
        const requestRow = await tx.feedbackRequest.findUnique({ where: { reservationId: stay.reservationId }, select: { id: true } })
        const feedback = await tx.feedback.create({
          data: {
            source: input.source,
            externalId: input.externalId ?? `portal:${stay.reservationId}`,
            requestId: requestRow?.id ?? null,
            reservationId: stay.reservationId,
            guestId: stay.guestId,
            propertyId: stay.propertyId,
            text: input.text,
            rating: input.rating,
            senderVerified: input.source === "PORTAL" ? input.senderVerified : null,
            createdAt: now,
          },
        })
        recorded = { feedbackId: feedback.id, created: true }
      }
      if (input.senderVerified && !input.chat) await stopRequest(tx, stay.reservationId, now)
      return recorded
    },
    // Several messages for one stay queue on the lock.
    { maxWait: 10_000, timeout: 15_000 },
  )
}
