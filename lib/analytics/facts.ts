// Booking facts Hostex knows and the Reservation table doesn't: when it was booked, commission, guests, cleaning fee.
// SERVER-ONLY. Kept in their own table, so nothing else depends on it: if the table is missing, analytics says so and
// the booking sync carries on. READ-ONLY towards Hostex.

import { prisma } from "@/lib/prisma"
import { listReservations, type HostexReservation } from "@/lib/hostex/client"
import { hostexPayout } from "@/lib/hostex/map"

const date = (s: unknown) => { const d = s ? new Date(String(s)) : null; return d && !Number.isNaN(d.getTime()) ? d : null }
const whole = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null)

export function factsFrom(r: HostexReservation) {
  const { total, commission } = hostexPayout(r)
  const details = (r.rates as { details?: { type?: string; amount?: unknown }[] } | null | undefined)?.details
  const cleaning = Array.isArray(details) ? details.filter((d) => d?.type === "CLEANING_FEE").reduce((a, d) => a + (Number(d.amount) || 0), 0) : null
  return { bookedAt: date(r.booked_at), cancelledAt: date(r.cancelled_at), guests: whole(r.number_of_guests), rateAmount: total, commission, cleaningFee: cleaning }
}

/** Never throws: the booking itself is already saved. */
export async function saveFacts(reservationId: string, r: HostexReservation): Promise<void> {
  try {
    const data = factsFrom(r)
    await prisma.reservationFact.upsert({ where: { reservationId }, create: { reservationId, ...data }, update: data })
  } catch (e) {
    console.error("[analytics] facts not saved:", (e as { code?: string } | null)?.code ?? (e instanceof Error ? e.message.slice(0, 200) : e))
  }
}

export interface BackfillStep { next: number | null; saved: number }

/** One page (100 bookings) of the one-time fill for bookings imported before facts were kept. Safe to repeat. */
export async function backfillPage(offset: number): Promise<BackfillStep> {
  const batch = await listReservations({ order_by: "booked_at", offset, limit: 100 })
  const known = await prisma.reservation.findMany({
    where: { hostexReservationCode: { in: batch.map((r) => String(r.reservation_code)) } },
    select: { id: true, hostexReservationCode: true, unit: { select: { hostexPropertyId: true } } },
  })
  let saved = 0
  for (const b of known) {
    const own = batch.filter((r) => String(r.reservation_code) === b.hostexReservationCode)
    // One code covers every room of an order: take the stay for this unit.
    const r = own.find((x) => Number(x.property_id) === b.unit.hostexPropertyId) ?? own[0]
    const data = factsFrom(r)
    await prisma.reservationFact.upsert({ where: { reservationId: b.id }, create: { reservationId: b.id, ...data }, update: data })
    saved++
  }
  return { next: batch.length < 100 || offset >= 9900 ? null : offset + 100, saved }
}

/** Fills bookings that still have no facts, from the daily job. Stops at the deadline and carries on next run. Never throws. */
export async function fillMissingFacts(deadline: number): Promise<void> {
  try {
    const [facts, bookings] = await Promise.all([prisma.reservationFact.count(), prisma.reservation.count({ where: { hostexReservationCode: { not: null } } })])
    if (facts >= bookings) return
    let saved = 0
    // Newest first in Hostex, and the newest already have facts: start about where those end.
    for (let next: number | null = Math.floor(facts / 100) * 100; next !== null && Date.now() < deadline; ) {
      const step: BackfillStep = await backfillPage(next)
      saved += step.saved
      next = step.next
    }
    console.log(`[analytics] facts filled: ${saved}`)
  } catch (e) {
    console.error("[analytics] facts not filled:", (e as { code?: string } | null)?.code ?? (e instanceof Error ? e.message.slice(0, 200) : e))
  }
}
