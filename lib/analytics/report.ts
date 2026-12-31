// Builds the Analytics tab from the database. SERVER-ONLY, READ-ONLY. All maths is in metrics.ts.

import { prisma } from "@/lib/prisma"
import { blockedUnitIds } from "@/lib/dashboard/daily-summary"
import { addDays, stayNights } from "@/lib/hostex/calendar-plan"
import { istDay } from "@/lib/hostex/map"
import { loadCosts } from "./expenses"
import { expandFixed } from "./fixed"
import { loadFixed } from "./fixed-store"
import { headsMissing, joinMonths, moneyOf, monthsOf, profitMonth, type Cost } from "./money"
import { loadOwners } from "./owner-store"
import { OWNERS_FROM, ownerMonths } from "./owners"
import {
  NOT_STAYED, UNNAMED_OTA, behaviour, byChannel, byUnit, byWeekday, forward, inRange, insights, measure, netOf, periodRange, toStays, trend,
  type BookingRow, type Period, type Range, type UnitInfo,
} from "./metrics"

/** From this day bookings reached the OS as they were made, so the saved time is the booking time. Earlier ones were imported. */
const LIVE_SINCE = new Date("2026-12-01T00:00:00+05:30")
/** A unit whose nights stopped being copied this long before the newest copy has left Hostex. */
const GONE_MS = 36 * 3600 * 1000

async function loadFacts() {
  try {
    return new Map((await prisma.reservationFact.findMany()).map((f) => [f.reservationId, f]))
  } catch {
    return null // table not created yet
  }
}

async function loadBookings(): Promise<{ rows: BookingRow[]; factsReady: boolean; facts: number; hostexBookings: number }> {
  const [bookings, longStays, facts] = await Promise.all([
    prisma.reservation.findMany({
      select: {
        id: true, unitId: true, checkIn: true, checkOut: true, status: true, totalAmount: true, taxAmount: true, source: true, sourceDetail: true, createdAt: true, updatedAt: true,
        guestId: true, hostexReservationCode: true, intellistayReservationId: true, guest: { select: { phone: true } },
      },
    }),
    prisma.longStayBooking.findMany({ where: { unitId: { not: null } }, select: { id: true, unitId: true, checkIn: true, checkOut: true, status: true, totalAmount: true, createdAt: true, contactNumber: true } }),
    loadFacts(),
  ])
  const key = (phone: string | null, fallback: string) => ((phone ?? "").replace(/\D/g, "").length >= 10 ? phone!.replace(/\D/g, "").slice(-10) : fallback)
  const rows: BookingRow[] = bookings.map((b) => {
    const f = facts?.get(b.id)
    const n = stayNights(b)
    const money = moneyOf({ total: b.totalAmount, tax: b.taxAmount, source: b.source, sourceDetail: b.sourceDetail, first: n?.first ?? "", nights: n ? Math.max(1, Math.round((Date.parse(n.last) - Date.parse(n.first)) / 86_400_000) + 1) : 1 }, f)
    return {
      id: b.id, unitId: b.unitId, checkIn: b.checkIn, checkOut: b.checkOut, status: b.status, amount: money.gross, commission: money.commission, source: b.source, sourceDetail: b.sourceDetail,
      guestKey: key(b.guest.phone, b.guestId),
      bookedAt: f?.bookedAt ?? (b.createdAt >= LIVE_SINCE && !b.intellistayReservationId ? b.createdAt : null),
      cancelledAt: b.status === "CANCELLED" ? f?.cancelledAt ?? null : null,
    }
  })
  for (const b of longStays) {
    rows.push({
      id: b.id, unitId: b.unitId!, checkIn: b.checkIn, checkOut: b.checkOut, status: b.status, amount: b.totalAmount, source: "DIRECT", sourceDetail: null,
      guestKey: key(b.contactNumber, b.id), bookedAt: b.createdAt, cancelledAt: null, commission: 0,
    })
  }
  return { rows, factsReady: facts !== null, facts: facts?.size ?? 0, hostexBookings: bookings.filter((b) => b.hostexReservationCode).length }
}

/** When each unit was in the portfolio: from its first stay (or first calendar copy) until it left, if it has. */
async function loadUnits(rows: BookingRow[], today: string): Promise<UnitInfo[]> {
  const [units, seen, ahead] = await Promise.all([
    prisma.unit.findMany({ select: { id: true, name: true, hostexPropertyId: true, property: { select: { id: true, name: true } } } }),
    prisma.hostexCalendarDay.groupBy({ by: ["hostexPropertyId"], _min: { date: true }, _max: { fetchedAt: true } }),
    prisma.hostexCalendarDay.groupBy({ by: ["hostexPropertyId", "available"], where: { date: { gte: new Date(today + "T00:00:00Z") } }, _count: { _all: true } }),
  ])
  const stays = rows.filter((r) => !NOT_STAYED.includes(r.status))
  const upcoming = stays.filter((s) => istDay(s.checkOut) > today)
  const blocked = blockedUnitIds(units, ahead.map((c) => ({ hostexPropertyId: c.hostexPropertyId, available: c.available, nights: c._count._all })), upcoming)
  const cal = new Map(seen.map((s) => [s.hostexPropertyId, s]))
  const latest = Math.max(0, ...seen.map((s) => s._max.fetchedAt?.getTime() ?? 0))
  return units.flatMap((u) => {
    const own = stays.filter((s) => s.unitId === u.id).flatMap((s) => stayNights(s) ?? [])
    const c = u.hostexPropertyId === null ? undefined : cal.get(u.hostexPropertyId)
    const starts = [...own.map((n) => n.first), ...(c?._min.date ? [c._min.date.toISOString().slice(0, 10)] : [])].sort()
    if (!starts.length) return []
    const gone = blocked.has(u.id) || (c !== undefined && (c._max.fetchedAt?.getTime() ?? 0) < latest - GONE_MS)
    const lastNight = own.map((n) => n.last).sort().pop()
    return [{ id: u.id, name: u.name, property: u.property.name, propertyId: u.property.id, from: starts[0], until: gone ? (lastNight ? addDays(lastNight, 1) : starts[0]) : null }]
  })
}

async function loadOperations(range: Range, propertyId: string | null) {
  const where = propertyId ? { propertyId } : {}
  const from = new Date(range.start + "T00:00:00+05:30")
  const to = new Date(addDays(range.end, 1) + "T00:00:00+05:30")
  const now = new Date()
  const DONE = ["RESOLVED", "CLOSED"] as const
  const [open, overdue, raised, complaints, cleaning, members] = await Promise.all([
    prisma.ticket.count({ where: { ...where, status: { notIn: [...DONE] } } }),
    prisma.ticket.count({ where: { ...where, status: { notIn: [...DONE] }, slaDeadline: { lt: now } } }),
    prisma.ticket.count({ where: { ...where, createdAt: { gte: from, lt: to } } }),
    prisma.ticket.count({ where: { ...where, category: "GUEST_COMPLAINT", createdAt: { gte: from, lt: to } } }),
    prisma.housekeepingTask.findMany({ where: { ...where, dueAt: { gte: from, lt: to } }, select: { status: true, dueAt: true, completedAt: true } }),
    prisma.membership.count(),
  ])
  const due = cleaning.filter((t) => t.dueAt! < now)
  return {
    openTickets: open, overdueTickets: overdue, raised, complaints, members,
    cleaningDue: due.length,
    cleaningOnTime: due.filter((t) => t.completedAt && t.completedAt <= t.dueAt!).length,
    cleaningOpen: due.filter((t) => t.status !== "COMPLETED").length,
  }
}

/** Everything entered plus the fixed costs of each month so far. Null until the cost table exists. */
async function loadAllCosts(today: string): Promise<{ costs: Cost[] | null; fixed: Awaited<ReturnType<typeof loadFixed>> }> {
  const [entered, fixed] = await Promise.all([loadCosts(), loadFixed()])
  return { costs: entered && [...entered, ...expandFixed(fixed ?? [], today.slice(0, 7))], fixed }
}

/** Every owner, month by month, whatever property or period is chosen on the page. Null until the owner tables exist. */
async function ownersFrom(units: UnitInfo[], stays: ReturnType<typeof toStays>, costs: Cost[] | null, today: string) {
  const saved = await loadOwners()
  if (!saved || !costs) return null
  // November is read only to see which costs are still missing in the first month.
  const months = monthsOf({ start: addDays(OWNERS_FROM + "-01", -1), end: today }).map((m) => profitMonth(m, units, stays, costs, addDays(today, -1)))
  const owned = new Set(saved.owners.flatMap((o) => o.unitIds))
  return {
    owners: saved.owners,
    months: saved.owners.flatMap((o) => ownerMonths(o, months, saved.payments)),
    absent: Object.fromEntries(months.filter((m) => m.key >= OWNERS_FROM).map((m) => [m.key, headsMissing(months, m.key)])),
    noOwner: [...new Set(months.filter((m) => m.key >= OWNERS_FROM).flatMap((m) => m.lines).filter((l) => !owned.has(l.id)).map((l) => l.name))],
  }
}

/** The owner accounts alone, for checking a payment against today's figures. */
export async function ownerReport(now = new Date()) {
  const today = istDay(now)
  const { rows } = await loadBookings()
  const [units, { costs }] = await Promise.all([loadUnits(rows, today), loadAllCosts(today)])
  return ownersFrom(units, toStays(rows).filter((s) => !NOT_STAYED.includes(s.status)), costs, today)
}

/** Read once per request; null shows "Unavailable" instead of zeros. */
export async function buildReport(input: { period: Period; custom?: Range; propertyId: string | null; now?: Date }) {
  const now = input.now ?? new Date()
  const today = istDay(now)
  const { rows, ...factInfo } = await loadBookings()
  const allUnits = await loadUnits(rows, today)
  const units = input.propertyId ? allUnits.filter((u) => u.propertyId === input.propertyId) : allUnits
  const ids = new Set(units.map((u) => u.id))
  const every = toStays(rows)
  const everyStay = every.filter((s) => !NOT_STAYED.includes(s.status))
  const stays = everyStay.filter((s) => ids.has(s.unitId))
  const cancelled = every.filter((s) => s.status === "CANCELLED" && ids.has(s.unitId))
  const { current: range, previous } = periodRange(input.period, today, input.custom)

  const [calendar, { costs, fixed }, operations] = await Promise.all([
    prisma.hostexCalendarDay.findMany({
      where: { unitId: { in: [...ids] }, date: { gte: new Date(today + "T00:00:00Z"), lte: new Date(addDays(today, 30) + "T00:00:00Z") } },
      select: { unitId: true, date: true, available: true, price: true },
    }),
    loadAllCosts(today),
    range.end < range.start ? null : loadOperations(range, input.propertyId).catch(() => null),
  ])

  const current = measure(units, stays, range)
  // Compare only when the portfolio already existed for the whole earlier period.
  const start = units.map((u) => u.from).sort()[0]
  const before = start && start <= previous.start ? measure(units, stays, previous) : null
  const lastYear = { start: addDays(today.slice(0, 8) + "01", -334).slice(0, 8) + "01", end: addDays(today, -1) }
  const historyRange = { start: start && start > lastYear.start ? start : lastYear.start, end: lastYear.end }

  const unitLines = byUnit(units, stays, range, current)
  const channels = byChannel(stays, cancelled, range)
  const weekdays = byWeekday(units, stays, range)
  const behave = behaviour(stays, cancelled, range, everyStay)
  const ahead = forward(units, stays, cancelled, calendar.map((c) => ({ unitId: c.unitId!, date: c.date.toISOString().slice(0, 10), available: c.available, price: c.price === null ? null : Number(c.price) })), today, now)

  // Profit goes month by month, whatever period is chosen: costs are monthly.
  const profitMonths = monthsOf({ start: historyRange.start, end: today }).map((m) => profitMonth(m, units, stays, costs ?? [], lastYear.end)).filter((m) => m.lines.length)
  const closed = profitMonths.filter((m) => m.total.costed && !m.partial)
  const ownCosts = (costs ?? []).filter((c) => c.unitIds.some((id) => ids.has(id)) || (!c.unitIds.length && !input.propertyId))

  const touching = stays.filter((s) => s.first <= range.end && s.last >= range.start)
  const live = units.filter((u) => u.until === null)
  return {
    today, range, previous,
    properties: [...new Map(allUnits.map((u) => [u.propertyId, { id: u.propertyId, name: u.property, live: allUnits.some((x) => x.propertyId === u.propertyId && x.until === null) }])).values()].sort((a, b) => a.name.localeCompare(b.name)),
    unitCount: live.length,
    current, before,
    net: netOf(stays, range, current),
    trend: trend(units, stays, range),
    months: historyRange.end < historyRange.start ? [] : monthly(units, stays, historyRange),
    units: unitLines, channels, weekdays, behaviour: behave, forward: ahead, operations,
    profit: { ready: costs !== null, fixed, periods: closed.length > 1 ? [...profitMonths, joinMonths("all", closed)] : profitMonths, costs: ownCosts, units: allUnits.map((u) => ({ id: u.id, name: u.name, property: u.property })) },
    owners: await ownersFrom(allUnits, everyStay, costs, today),
    insights: insights({ current, units: unitLines.filter((u) => live.some((l) => l.id === u.id)), channels, weekdays, behaviour: behave, forward: ahead }),
    quality: {
      ...factInfo,
      unnamedShare: channels.find((c) => c.channel === UNNAMED_OTA)?.share ?? 0,
      noAmount: touching.filter((s) => !(s.amount > 0)).length,
      leftPortfolio: allUnits.filter((u) => u.until !== null).map((u) => u.name),
      arrivals: stays.filter((s) => inRange(s.first, range)).length,
    },
  }
}

function monthly(units: UnitInfo[], stays: ReturnType<typeof toStays>, range: Range) {
  const out = []
  for (let start = range.start; start <= range.end; ) {
    const monthEnd = addDays(addDays(start.slice(0, 8) + "01", 32).slice(0, 8) + "01", -1)
    const end = monthEnd > range.end ? range.end : monthEnd
    out.push({ key: start, start, end, partial: start.slice(8) !== "01" || end !== monthEnd, ...measure(units, stays, { start, end }) })
    start = addDays(monthEnd, 1)
  }
  return out
}

export type Report = Awaited<ReturnType<typeof buildReport>>
