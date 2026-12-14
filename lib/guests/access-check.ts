// Has this sender quoted the reference of this booking? SERVER-ONLY.
// One row per booking and number. Five wrong tries lock it and staff are asked to check.

import { prisma } from "@/lib/prisma"
import { accessReply } from "./access"
import { looksLikeReference, referenceMatches } from "./booking-code"
import { isEntryOpen, type GuestStay } from "./identity"
import { raiseIdentityCheck } from "./staff-check"

export const MAX_REFERENCE_TRIES = 5

const LOCKED = "I couldn't confirm your booking reference here. Our team has been asked to help. If it's urgent, please call 9503002629."

const key = (reservationId: string, phone: string) => ({ reservationId_phone: { reservationId, phone } })

export async function referenceConfirmed(reservationId: string, phone: string): Promise<boolean> {
  const row = await prisma.bookingAccessCheck.findUnique({ where: key(reservationId, phone) })
  return !!row?.verifiedAt && !row.lockedAt
}

/** Records that the reference was asked for, so the next code-like message is read as the answer. */
export async function expectReference(reservationId: string, phone: string): Promise<void> {
  await prisma.bookingAccessCheck.upsert({ where: key(reservationId, phone), create: { reservationId, phone }, update: {} })
}

/**
 * The reply to a booking reference, or null when the message is something else. Call only for a sender already
 * matched to `stay` without doubt: a reference never settles who someone is.
 */
export async function answerReference(stay: GuestStay, phone: string, message: string, now: Date = new Date()): Promise<{ reply: string; secret: boolean } | null> {
  const row = await prisma.bookingAccessCheck.findUnique({ where: key(stay.id, phone) })
  if (row?.verifiedAt) return null
  const right = referenceMatches(stay, message)
  if (!right && (!row || !looksLikeReference(message))) return null
  // Every try is counted before it is judged, so messages sent together cannot get extra guesses.
  if (!row) {
    await expectReference(stay.id, phone).catch((error) => {
      if ((error as { code?: string }).code !== "P2002") throw error // another message just made the row
    })
  }
  const counted = await prisma.bookingAccessCheck.updateMany({
    where: { reservationId: stay.id, phone, lockedAt: null, failedAttempts: { lt: MAX_REFERENCE_TRIES } },
    data: { failedAttempts: { increment: 1 } },
  })
  if (counted.count === 0) return { reply: LOCKED, secret: false }

  if (right) {
    const confirmed = await prisma.bookingAccessCheck.updateMany({ where: { reservationId: stay.id, phone, lockedAt: null }, data: { verifiedAt: now } })
    if (confirmed.count === 0) return { reply: LOCKED, secret: false }
    const open = isEntryOpen(stay, now)
    return { reply: `Thanks, your booking is confirmed.\n\n${accessReply(stay.unit, ["ENTRY"], open, true)}`, secret: open }
  }

  const tries = (await prisma.bookingAccessCheck.findUnique({ where: key(stay.id, phone) }))?.failedAttempts ?? MAX_REFERENCE_TRIES
  if (tries >= MAX_REFERENCE_TRIES) {
    await prisma.bookingAccessCheck.updateMany({ where: { reservationId: stay.id, phone, lockedAt: null }, data: { lockedAt: now } })
    await raiseIdentityCheck(phone, [stay], "Wrong booking reference given too many times when asking for entry details.", true)
    return { reply: LOCKED, secret: false }
  }
  return { reply: "That reference doesn't match this booking. Please check it and send just the reference.", secret: false }
}
