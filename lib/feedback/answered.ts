// Has this stay been answered from the booking's own number? Only that stops WhatsApp messages. SERVER-ONLY.
//
// Web feedback without a code may come from anyone holding the link, so it is kept and acted on but never changes
// the request or its schedule. Messages that only look like questions do not count either.

import type { Tx } from "./store"

/** Kept on an update that reads as a question or small talk rather than feedback. */
export const CHAT = "CHAT"

/** A WhatsApp message comes from the booking's number; a web one only if the sender proved it. */
export function originalVerified(f: { source: string; senderVerified: boolean | null }): boolean {
  return f.source === "WHATSAPP" || f.senderVerified === true
}

export const ANSWER_SELECT = { source: true, senderVerified: true, updates: { select: { senderVerified: true, flags: true } } } as const

export interface Answerable {
  source: string
  senderVerified: boolean | null
  updates: { senderVerified: boolean; flags: string[] }[]
}

export function isVerifiedAnswer(f: Answerable): boolean {
  return originalVerified(f) || f.updates.some((u) => u.senderVerified && !u.flags.includes(CHAT))
}

export async function stayAnswered(db: Tx, reservationId: string): Promise<boolean> {
  const f = await db.feedback.findUnique({ where: { reservationId }, select: ANSWER_SELECT })
  return !!f && isVerifiedAnswer(f)
}

/** The same rule as a query: web feedback that nobody has confirmed from the booking's number. */
export const UNCONFIRMED_ONLY = {
  source: "PORTAL" as const,
  OR: [{ senderVerified: null }, { senderVerified: false }],
  updates: { none: { senderVerified: true, NOT: { flags: { has: CHAT } } } },
}

/**
 * Stops the schedule for an answered stay. Only an open request moves: opted out, no more reminders, cancelled and
 * suppressed stay as they are. Safe to repeat.
 */
export async function stopRequest(tx: Tx, reservationId: string, now: Date): Promise<void> {
  await tx.feedbackRequest.updateMany({
    where: { reservationId, status: { in: ["SCHEDULED", "AWAITING", "FAILED"] } },
    data: { status: "SUBMITTED", statusReason: "Feedback received", submittedAt: now, nextSendAt: null },
  })
}
