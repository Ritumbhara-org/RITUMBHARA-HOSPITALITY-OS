// Database helpers shared by the sender, the webhook and the dashboard. SERVER-ONLY.

import { prisma } from "@/lib/prisma"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Tx = any

/** Serialises everything that reads or changes one phone's reminders, until the transaction ends. */
export async function lockKey(tx: Tx, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`
}

export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string })?.code === "P2002"
}

export async function isOptedOut(phone: string, db: Tx = prisma): Promise<boolean> {
  const pref = await db.guestMessagingPreference.findUnique({ where: { phone } })
  return !!pref?.feedbackOptOut
}

/** "Never remind me": stored for the number, and every pending request for it is closed in the same transaction. */
export async function optOut(phone: string, source: "BUTTON" | "TEXT", messageSid: string | null, now: Date = new Date()): Promise<{ already: boolean }> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-phone:" + phone)
    const already = await isOptedOut(phone, tx)
    if (!already) {
      const data = { feedbackOptOut: true, optedOutAt: now, optOutSource: source, optOutMessageSid: messageSid, optedInAt: null }
      await tx.guestMessagingPreference.upsert({ where: { phone }, create: { phone, ...data }, update: data })
    }
    await tx.feedbackRequest.updateMany({
      where: { phone, status: { in: ["SCHEDULED", "AWAITING", "FAILED"] } },
      data: { status: "OPTED_OUT", nextSendAt: null },
    })
    return { already }
  })
}

/** An administrator lifting an opt-out, at the guest's request. Closed requests stay closed. */
export async function liftOptOut(phone: string, now: Date = new Date()): Promise<void> {
  await prisma.guestMessagingPreference.updateMany({ where: { phone }, data: { feedbackOptOut: false, optedInAt: now } })
}
