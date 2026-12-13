// Everything sent for a stay after the first feedback. SERVER-ONLY.
//
// The first Feedback row is never edited. Each later message is added as a FeedbackUpdate, or, when it repeats words
// already stored, counted on that row. Processing (ticket, alerts, flags) is in process.ts.

import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { lockKey, type Tx } from "./store"
import { escalateTicket, isUrgent } from "./tickets"

export type UpdateKind = "ADDITION" | "CORRECTION"

export interface LaterMessage {
  source: "PORTAL" | "WHATSAPP"
  externalId?: string | null
  kind: UpdateKind
  text: string
  rating: number | null
  /** Sent from, or after proving, the booking's phone number. */
  senderVerified: boolean
}

/** A WhatsApp message comes from the booking's number; a web one only if the sender proved it. */
export function originalVerified(f: { source: string; senderVerified: boolean | null }): boolean {
  return f.source === "WHATSAPP" || f.senderVerified === true
}

// The same words from a verified sender are not a repeat of an unverified message: staff need to see them.
function contentHash(text: string, rating: number | null, verified: boolean): string {
  const words = text.toLowerCase().replace(/\s+/g, " ").trim()
  return createHash("sha256").update(JSON.stringify([words, rating, verified])).digest("hex")
}

/** Stores a later message. `updateId` is null when nothing new was said (it is counted instead). */
export async function recordUpdate(feedbackId: string, input: LaterMessage, now: Date = new Date()): Promise<{ updateId: string | null }> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-ticket:" + feedbackId)
    const original = await tx.feedback.findUnique({ where: { id: feedbackId } })
    if (!original) throw new Error("feedback not found")

    // The same provider message again (a retried save) is already stored.
    if (input.externalId) {
      if (original.externalId === input.externalId) return { updateId: null }
      if (await tx.feedbackUpdate.findUnique({ where: { externalId: input.externalId } })) return { updateId: null }
    }
    const hash = contentHash(input.text, input.rating, input.senderVerified)
    const again = { repeats: { increment: 1 }, lastRepeatAt: now }
    if (hash === contentHash(original.text, original.rating, originalVerified(original))) {
      await tx.feedback.update({ where: { id: feedbackId }, data: again })
      return { updateId: null }
    }
    const same = await tx.feedbackUpdate.findFirst({ where: { feedbackId, contentHash: hash } })
    if (same) {
      await tx.feedbackUpdate.update({ where: { id: same.id }, data: again })
      return { updateId: null }
    }

    const update = await tx.feedbackUpdate.create({
      data: {
        feedbackId,
        sequence: (await tx.feedbackUpdate.count({ where: { feedbackId } })) + 2,
        source: input.source,
        externalId: input.externalId ?? null,
        kind: input.kind,
        text: input.text,
        rating: input.rating,
        senderVerified: input.senderVerified,
        contentHash: hash,
        createdAt: now,
      },
    })
    // Back in the review list at once, even if processing is delayed.
    await tx.feedback.update({
      where: { id: feedbackId },
      data: {
        reviewedAt: null,
        reviewedBy: null,
        ...(original.reviewReasons.includes("SECOND_ATTEMPT") ? {} : { reviewReasons: { push: "SECOND_ATTEMPT" } }),
      },
    })
    // A safety or theft report does not wait: the complaint is raised or reopened as the message is stored.
    if (isUrgent(input.text)) {
      await tx.feedbackUpdate.update({ where: { id: update.id }, data: { isComplaint: true } })
      await tx.feedback.update({ where: { id: feedbackId }, data: { isComplaint: true } })
      await escalateTicket(tx, original, { priority: "CRITICAL", reason: "A later message reports a safety or theft problem.", reopen: true }, now)
    }
    return { updateId: update.id as string }
  })
}
