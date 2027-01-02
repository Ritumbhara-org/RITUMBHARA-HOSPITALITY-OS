// Stays that were closed in the OS long after the guest left (lib/reservations/stale-stays.ts) earn nothing and count
// toward no tier until the owner decides otherwise. SERVER-ONLY. The hold is a MessageClaim row, so no new table.

import { prisma } from "@/lib/prisma"
import type { Tx } from "./ledger"

export const holdKey = (reservationId: string) => `loyalty_hold:${reservationId}`

export async function heldStays(db: Tx | typeof prisma, reservationIds: string[]): Promise<Set<string>> {
  if (!reservationIds.length) return new Set()
  const rows = await db.messageClaim.findMany({ where: { key: { in: reservationIds.map(holdKey) } }, select: { key: true } })
  return new Set(rows.map((r) => r.key.slice(holdKey("").length)))
}
