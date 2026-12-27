import { prisma } from "@/lib/prisma"
import { DashboardClient } from "@/components/dashboard/dashboard-client"
import { DailySummarySection } from "@/components/dashboard/daily-summary"
import { GrowthSection } from "@/components/dashboard/growth-section"
import { getDailySummary, NOT_EXPECTED, todayIST } from "@/lib/dashboard/daily-summary"
import { requireAdminPage } from "@/lib/auth/guard"
import { getTranslator } from "@/lib/i18n/server"
import Link from "next/link"

// Only the fields the dashboard and its detail panels show. Unit door/Wi-Fi codes and guest ID numbers stay on the server.
const guestFields = { select: { id: true, name: true, phone: true, email: true } } as const
const unitFields = { select: { id: true, name: true, type: true, floor: true } } as const
const propertyFields = { select: { name: true } } as const
const reservationInclude = { guest: guestFields, unit: unitFields, property: propertyFields } as const

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  await requireAdminPage("/dashboard")
  const tr = await getTranslator()
  const now = new Date()
  // The lists below use the same India day and the same bookings as the summary cards.
  const { start: today, end: tomorrow } = todayIST(now)

  const [
    summary,
    activeStays,
    todayArrivals,
    pendingTickets,
    todayDepartures,
    units,
    lowInventoryItems,
    openComplaints
  ] = await Promise.all([
    getDailySummary(now),
    prisma.reservation.findMany({
      // By date, like "In house now" in the summary: many past stays were never marked checked out.
      where: { status: { notIn: [...NOT_EXPECTED, 'CHECKED_OUT'] }, checkIn: { lte: now }, checkOut: { gt: now } },
      include: reservationInclude,
      orderBy: { checkOut: 'asc' }
    }),
    prisma.reservation.findMany({
      where: {
        checkIn: {
          gte: today,
          lt: tomorrow
        },
        status: { notIn: NOT_EXPECTED }
      },
      include: reservationInclude,
      orderBy: { checkIn: 'asc' }
    }),
    prisma.ticket.findMany({
      where: {
        status: { notIn: ['RESOLVED', 'CLOSED'] }
      },
      include: {
        unit: { select: { name: true } },
        property: propertyFields,
        assignedTo: { select: { name: true } }
      },
      orderBy: { priority: 'asc' }, // Will sort enum correctly depending on definition, fallback to createdAt if needed
      take: 5
    }),
    prisma.reservation.findMany({
      where: {
        checkOut: {
          gte: today,
          lt: tomorrow
        },
        status: { notIn: NOT_EXPECTED }
      },
      include: reservationInclude,
      orderBy: { checkOut: 'asc' }
    }),
    prisma.unit.findMany({
      select: { id: true, name: true, type: true, floor: true, capacity: true, status: true, property: propertyFields },
      orderBy: { name: 'asc' }
    }),
    prisma.inventoryItem.findMany({
      where: {
        quantity: { lt: prisma.inventoryItem.fields.minThreshold }
      },
      include: {
        property: propertyFields
      },
      take: 5
    }),
    // Zero (and no banner) until the feedback tables exist and a complaint is open.
    prisma.feedback
      .count({ where: { isComplaint: true, ticket: { status: { notIn: ['RESOLVED', 'VERIFIED', 'CLOSED'] } } } })
      .catch(() => 0)
  ])

  // Unit totals come from the one unit list above, which also feeds the unit detail panels.
  const countOf = (status: string) => units.filter((u) => u.status === status).length
  const unitStatusCounts = [...new Set(units.map((u) => u.status))].map((status) => ({ status, _count: { id: countOf(status) } }))
  const totalUnits = units.length
  const availableUnitsCount = countOf('AVAILABLE')
  const dirtyUnitsCount = countOf('DIRTY')

  const dashboardData = {
    availableUnits: availableUnitsCount.toString(),
    unitsTrend: tr("{dirty} dirty, {occupied} occupied", { dirty: dirtyUnitsCount, occupied: totalUnits - availableUnitsCount - dirtyUnitsCount }),
    activeGuests: activeStays.length.toString(),
    arrivals: todayArrivals,
    pendingOperations: pendingTickets,
    departures: todayDepartures,
    unitStatuses: unitStatusCounts,
    units,
    activeStays,
    lowInventory: lowInventoryItems
  }

  return (
    <>
      {openComplaints > 0 && (
        <Link href="/feedback?complaint=yes" className="mb-4 block rounded-xl border border-red-500/40 bg-red-50 p-3 text-sm font-medium text-red-700 dark:bg-red-500/10 dark:text-red-400">
          {tr("Open guest complaints from feedback: {n}", { n: openComplaints })}
        </Link>
      )}
      <DailySummarySection summary={summary} />
      <GrowthSection />
      <DashboardClient data={dashboardData} />
    </>
  )
}
