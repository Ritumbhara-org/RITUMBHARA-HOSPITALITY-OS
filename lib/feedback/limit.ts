// A small database-backed limit for public, unauthenticated submissions. SERVER-ONLY.
//
// Each try takes one numbered slot in the current hour (the MessageClaim table: a key can be inserted once), so the
// limit holds across servers and when requests arrive together. Only a hash of the address is stored.

import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { HOUR } from "./rules"

export const LIMIT_KEY_PREFIX = "limit:"
export const PER_ADDRESS_PER_HOUR = 20
export const PER_BOOKING_PER_HOUR = 10

async function takeSlot(scope: string, value: string, max: number, now: Date): Promise<boolean> {
  const who = createHash("sha256").update(`${process.env.ADMIN_SESSION_SECRET || ""}:${value}`).digest("hex").slice(0, 24)
  const prefix = `${LIMIT_KEY_PREFIX}${scope}:${who}:${Math.floor(now.getTime() / HOUR)}:`
  if ((await prisma.messageClaim.count({ where: { key: { startsWith: prefix } } })) >= max) return false
  for (let slot = 0; slot < max; slot++) {
    try {
      await prisma.messageClaim.create({ data: { key: prefix + slot } })
      return true
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error
    }
  }
  return false
}

/**
 * False when this address or booking has tried too often this hour. A sender who proved the booking's number has a
 * separate booking allowance, so someone else with the link cannot use it up.
 */
export async function allowFeedbackAttempt(address: string, reservationId: string, verified = false, now: Date = new Date()): Promise<boolean> {
  try {
    // The address first: a caller making up booking references stops there.
    return (await takeSlot("feedback-ip", address, PER_ADDRESS_PER_HOUR, now)) && (await takeSlot(verified ? "feedback-verified" : "feedback-booking", reservationId, PER_BOOKING_PER_HOUR, now))
  } catch (error) {
    // A guest must still be able to complain if the limit cannot be checked; one feedback per booking still holds.
    console.error("[Feedback] rate limit unavailable:", (error as Error)?.name)
    return true
  }
}
