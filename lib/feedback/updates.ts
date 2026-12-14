// Everything sent for a stay after the first feedback. SERVER-ONLY.
//
// The first Feedback row is never edited. Each later message is added as a FeedbackUpdate, or, when it repeats words
// already stored, counted on that row. Processing (ticket, alerts, flags) is in process.ts.

import { createHash } from "node:crypto"
import { CHAT, originalVerified } from "./answered"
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
  /** Reads as a question or small talk, not feedback. */
  chat?: boolean
}

// The same words from a verified sender are not a repeat of an unverified message: staff need to see them. Nor is
// feedback a repeat of the same words once taken as small talk.
function contentHash(text: string, rating: number | null, verified: boolean, chat = false): string {
  const words = text.toLowerCase().replace(/\s+/g, " ").trim()
  return createHash("sha256").update(JSON.stringify([words, rating, verified, ...(chat ? [CHAT] : [])])).digest("hex")
}

/**
 * Adds a later message to a stay's feedback. Call inside a transaction holding the stay's lock (record.ts).
 * `updateId` is null when nothing new was said (it is counted instead).
 */
export async function addUpdate(tx: Tx, found: { id: string }, input: LaterMessage, now: Date): Promise<{ updateId: string | null }> {
  await lockKey(tx, "feedback-ticket:" + found.id)
  const original = await tx.feedback.findUnique({ where: { id: found.id } })
  if (!original) throw new Error("feedback not found")

  const chat = !!input.chat
  const hash = contentHash(input.text, input.rating, input.senderVerified, chat)
  const again = { repeats: { increment: 1 }, lastRepeatAt: now }
  if (hash === contentHash(original.text, original.rating, originalVerified(original))) {
    await tx.feedback.update({ where: { id: original.id }, data: again })
    return { updateId: null }
  }
  const same = await tx.feedbackUpdate.findFirst({ where: { feedbackId: original.id, contentHash: hash } })
  if (same) {
    await tx.feedbackUpdate.update({ where: { id: same.id }, data: again })
    return { updateId: null }
  }

  const update = await tx.feedbackUpdate.create({
    data: {
      feedbackId: original.id,
      sequence: (await tx.feedbackUpdate.count({ where: { feedbackId: original.id } })) + 2,
      source: input.source,
      externalId: input.externalId ?? null,
      kind: input.kind,
      text: input.text,
      rating: input.rating,
      senderVerified: input.senderVerified,
      contentHash: hash,
      createdAt: now,
      // Small talk is kept on the record, but raises nothing and alerts nobody.
      ...(chat ? { isComplaint: false, flags: [CHAT], processedAt: now } : {}),
    },
  })
  if (chat) return { updateId: update.id as string }
  // Back in the review list at once, even if processing is delayed.
  await tx.feedback.update({
    where: { id: original.id },
    data: {
      reviewedAt: null,
      reviewedBy: null,
      ...(original.reviewReasons.includes("SECOND_ATTEMPT") ? {} : { reviewReasons: { push: "SECOND_ATTEMPT" } }),
    },
  })
  // A safety or theft report does not wait: the complaint is raised or reopened as the message is stored.
  if (isUrgent(input.text)) {
    await tx.feedbackUpdate.update({ where: { id: update.id }, data: { isComplaint: true } })
    await tx.feedback.update({ where: { id: original.id }, data: { isComplaint: true } })
    await escalateTicket(tx, original, { priority: "CRITICAL", reason: "A later message reports a safety or theft problem.", reopen: true }, now)
  }
  return { updateId: update.id as string }
}
