// Lists Hostex bookings that may be attached to the wrong guest (see lib/hostex/guest-audit.ts).
// Read-only. Prints booking IDs, codes and dates only: no names, numbers or emails.
//
//   npx tsx scripts/hostex-guest-audit.ts            -> bookings not yet over
//   npx tsx scripts/hostex-guest-audit.ts --all      -> every Hostex booking in the OS
//
// Needs DATABASE_URL and HOSTEX_ACCESS_TOKEN in the environment.

import { prisma } from "../lib/prisma"
import { listReservations } from "../lib/hostex/client"
import { auditGuestLinks } from "../lib/hostex/guest-audit"

async function main() {
  const all = process.argv.includes("--all")
  const bookings = await prisma.reservation.findMany({
    where: { hostexReservationCode: { not: null }, ...(all ? {} : { checkOut: { gte: new Date() }, status: { not: "CANCELLED" } }) },
    select: { id: true, hostexReservationCode: true, checkIn: true, status: true, guest: { select: { name: true, phone: true } } },
    orderBy: { checkIn: "asc" },
  })

  const wanted = new Set(bookings.map((b) => b.hostexReservationCode))
  const hostex = []
  for (let page = 0; wanted.size && page < 100; page++) {
    const batch = await listReservations({ order_by: "booked_at", offset: page * 100, limit: 100 })
    for (const r of batch) if (wanted.delete(r.reservation_code)) hostex.push(r)
    if (batch.length < 100) break
  }

  const { suspects, unchecked } = auditGuestLinks(bookings, hostex)
  console.table(suspects.map((s) => ({ ...s, reasons: s.reasons.join(" + ") })))
  console.log(`${bookings.length} checked, ${suspects.length} to review, ${unchecked} not returned by Hostex (not checked).`)
}

main().finally(() => prisma.$disconnect())
