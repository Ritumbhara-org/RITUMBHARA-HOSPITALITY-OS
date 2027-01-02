// Stays still marked CHECKED_IN after their checkout time: a preview, and a quiet way to close the ones a person has
// confirmed. SERVER-ONLY.
//
// Why they exist: the Hostex sync marks a booking CHECKED_IN by itself once check-in time has passed, and from then on
// leaves the status to staff. If nobody presses Check Out, it stays CHECKED_IN for good.
//
// A passed checkout date is not proof that the guest left, so nothing here closes a stay on its own. Closing one:
// - changes that booking's status and nothing else: no room, cleaning task, message or event
// - puts its loyalty on hold (lib/loyalty/hold.ts), because the daily loyalty job would otherwise credit points and
//   message the guest
// - writes an audit row in the same transaction, which undoStays() can reverse

import type { Prisma, PrismaClient } from "@prisma/client"
import { CHECKIN_GRACE_MS, DAY, checkoutTime } from "@/lib/feedback/rules"
import { holdKey } from "@/lib/loyalty/hold"

// The caller passes the client, so the script uses exactly the database its guard checked.
type Db = PrismaClient
const ACTION = "STAY_CLOSED_LATE"
const UNDO = "STAY_CLOSED_LATE_UNDONE"

export interface StaleStay {
  reservationId: string
  property: string
  unit: string
  checkOut: Date
  daysPast: number
  /** A later booking of the same room has begun, which supports that this guest left. Still not proof. */
  laterStayBegan: boolean
  hasPhone: boolean
  hasPoints: boolean
  cleaning: "none" | "open" | "done"
}

export async function previewStaleStays(db: Db, now: Date = new Date()): Promise<StaleStay[]> {
  const open = await db.reservation.findMany({
    where: { status: "CHECKED_IN", checkOut: { lt: now } },
    select: {
      id: true, unitId: true, checkOut: true,
      guest: { select: { phone: true } },
      unit: { select: { name: true } },
      property: { select: { name: true } },
      housekeepingTask: { select: { status: true } },
      _count: { select: { pointTransactions: true } },
    },
    orderBy: [{ checkOut: "asc" }, { id: "asc" }],
  })
  const stale = open.filter((r) => isStale(r.checkOut, now))
  if (!stale.length) return []
  const later = await db.reservation.findMany({
    where: { unitId: { in: [...new Set(stale.map((r) => r.unitId))] }, status: { in: ["CHECKED_IN", "CHECKED_OUT"] }, checkIn: { gte: new Date(stale[0].checkOut.getTime() - DAY), lte: now } },
    select: { unitId: true, checkIn: true },
  })
  return stale.map((r) => ({
    reservationId: r.id,
    property: r.property.name,
    unit: r.unit.name,
    checkOut: r.checkOut,
    daysPast: Math.floor((now.getTime() - checkoutTime(r.checkOut).getTime()) / DAY),
    laterStayBegan: later.some((l) => l.unitId === r.unitId && l.checkIn >= r.checkOut),
    hasPhone: !!r.guest.phone,
    hasPoints: r._count.pointTransactions > 0,
    cleaning: !r.housekeepingTask ? "none" : r.housekeepingTask.status === "COMPLETED" ? "done" : "open",
  }))
}

const isStale = (checkOut: Date, now: Date) => checkoutTime(checkOut).getTime() + CHECKIN_GRACE_MS < now.getTime()

export interface CloseResult {
  batch: string
  closed: string[]
  /** Not touched: no longer checked in, not past checkout, already has points, or not found. */
  skipped: { reservationId: string; reason: "not_found" | "changed" | "not_past_checkout" | "has_points" }[]
}

/** Closes the given stays and no others. `confirmedBy` is the person who confirmed that these guests have left. */
export async function closeStays(db: Db, reservationIds: string[], confirmedBy: string, now: Date = new Date()): Promise<CloseResult> {
  if (!confirmedBy.trim()) throw new Error("Say who confirmed that the guests left.")
  const result: CloseResult = { batch: `stays-${now.toISOString()}`, closed: [], skipped: [] }
  for (const id of new Set(reservationIds)) {
    const outcome = await db.$transaction(async (tx) => {
      // Held until the end, so a click on Check Out at the same moment waits and then sees the new status.
      const [stay] = await tx.$queryRaw<{ status: string; checkOut: Date }[]>`SELECT "status", "checkOut" FROM "Reservation" WHERE "id" = ${id} FOR UPDATE`
      if (!stay) return "not_found" as const
      if (stay.status !== "CHECKED_IN") return "changed" as const
      if (!isStale(stay.checkOut, now)) return "not_past_checkout" as const
      if (await tx.pointTransaction.count({ where: { reservationId: id } })) return "has_points" as const
      // The hold goes in with the status: the loyalty job can never see one without the other.
      await tx.messageClaim.createMany({ data: [{ key: holdKey(id) }], skipDuplicates: true })
      await tx.reservation.update({ where: { id }, data: { status: "CHECKED_OUT" } })
      await audit(tx, confirmedBy, ACTION, { batch: result.batch, reservationId: id, from: "CHECKED_IN", to: "CHECKED_OUT", checkOut: stay.checkOut.toISOString(), loyalty: "held" })
      return "closed" as const
    })
    if (outcome === "closed") result.closed.push(id)
    else result.skipped.push({ reservationId: id, reason: outcome })
  }
  return result
}

/** Puts a batch back to CHECKED_IN and lifts its holds. Stays that changed since are left alone. */
export async function undoStays(db: Db, batch: string, by: string): Promise<{ reopened: string[]; skipped: string[] }> {
  const rows = await db.loyaltyAuditLog.findMany({ where: { action: ACTION, details: { path: ["batch"], equals: batch } } })
  const reopened: string[] = []
  const skipped: string[] = []
  for (const row of rows) {
    const id = String((row.details as { reservationId?: string }).reservationId)
    const done = await db.$transaction(async (tx) => {
      const { count } = await tx.reservation.updateMany({ where: { id, status: "CHECKED_OUT" }, data: { status: "CHECKED_IN" } })
      // No hold left: this batch was undone before, and staff may have checked the guest out properly since.
      const hold = await tx.messageClaim.deleteMany({ where: { key: holdKey(id) } })
      if (count !== 1 || hold.count !== 1) throw new NotUndone()
      await audit(tx, by, UNDO, { batch, reservationId: id, from: "CHECKED_OUT", to: "CHECKED_IN" })
      return true
    }).catch((error) => {
      if (error instanceof NotUndone) return false
      throw error
    })
    ;(done ? reopened : skipped).push(id)
  }
  return { reopened, skipped }
}

class NotUndone extends Error {}

// The same log that records other corrections to bookings (lib/hostex/guest-fix.ts). Record ids only, no guest details.
const audit = (tx: Prisma.TransactionClient, actor: string, action: string, details: Prisma.InputJsonObject) =>
  tx.loyaltyAuditLog.create({ data: { actor, action, details } })
