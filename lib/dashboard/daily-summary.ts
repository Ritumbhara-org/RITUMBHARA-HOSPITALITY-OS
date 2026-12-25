// Daily Management Summary: the six numbers at the top of the dashboard. SERVER-ONLY and READ-ONLY.
//
// Worked out live on every load, so there is nothing to generate or keep in step. All days are India days.
// Bookings are counted from their dates. A unit's status, and whether a booking was ever marked checked in, are not
// used: staff do not always update them.

import type { PrismaClient } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { startOfDayIST } from "@/lib/hk/time"
import { istDateTime, istDay } from "@/lib/hostex/map"
import { isOverdue } from "@/lib/housekeeping/task-rules"
import { loadLeads, STATUS_HEADER } from "@/lib/leads/service"
import { LEAD_TABS, type Lead, type LeadsLoadResult } from "@/lib/leads/types"
import { FINISHED_STATUSES } from "@/lib/tickets/ownership"

const DAY_MS = 86_400_000

/** Bookings that are not expected to happen. */
export const NOT_EXPECTED = ["CANCELLED", "NO_SHOW", "PENDING"]

/** How far ahead a unit must be closed, with no booking, before it is left out of the room count. */
export const BLOCKED_DAYS = 90
// The calendar is copied once a day, so a full copy can be a few nights short. With fewer nights than this it is too
// old to call a unit blocked, and the unit is counted.
const MIN_CALENDAR_NIGHTS = 80

// Usual times, for bookings saved with a date only (the same defaults the Hostex sync uses).
const checkInTime = () => process.env.HOSTEX_CHECKIN_TIME || "14:00"
const checkOutTime = () => process.env.HOSTEX_CHECKOUT_TIME || "11:00"

/** Today in India: from midnight up to the next midnight. */
export function todayIST(now: Date = new Date()): { start: Date; end: Date } {
  const start = startOfDayIST(now)
  return { start, end: new Date(start.getTime() + DAY_MS) }
}

// ---------- bookings ----------

export interface Stay {
  unitId: string | null
  checkIn: Date
  checkOut: Date
  status: string
}

export interface UnitRow {
  id: string
  hostexPropertyId: number | null
}

/** How many of a Hostex property's coming nights are open, closed or unknown. */
export interface CalendarCount {
  hostexPropertyId: number
  available: boolean | null
  nights: number
}

// A booking saved with a date only is stored as midnight UTC. Give it the usual time on that same date.
function at(date: Date, time: string): Date {
  return date.getTime() % DAY_MS === 0 ? istDateTime(date.toISOString(), time) : date
}

export function bookingMetrics(all: Stay[], now: Date) {
  const { start, end } = todayIST(now)
  const isToday = (d: Date) => d >= start && d < end
  const stays = all
    .filter((s) => !NOT_EXPECTED.includes(s.status))
    .map((s) => ({ ...s, checkIn: at(s.checkIn, checkInTime()), checkOut: at(s.checkOut, checkOutTime()) }))

  const departures = stays.filter((s) => isToday(s.checkOut))
  // Someone marked checked out has left, even if the booking runs longer.
  const staying = stays.filter((s) => s.status !== "CHECKED_OUT")
  const units = (list: Stay[]) => new Set(list.flatMap((s) => (s.unitId ? [s.unitId] : []))).size

  return {
    arrivals: stays.filter((s) => isToday(s.checkIn)).length,
    departures: { total: departures.length, checkedOut: departures.filter((s) => s.status === "CHECKED_OUT").length },
    bookedTonight: units(staying.filter((s) => s.checkIn < end && s.checkOut >= end)),
    inHouseNow: units(staying.filter((s) => s.checkIn <= now && s.checkOut > now)),
  }
}

/** Units with no open night and no booking in the next BLOCKED_DAYS days. A unit with no usable calendar is never one. */
export function blockedUnitIds(units: UnitRow[], calendar: CalendarCount[], stays: Stay[]): Set<string> {
  const booked = new Set(stays.filter((s) => !NOT_EXPECTED.includes(s.status)).map((s) => s.unitId))
  const closed = new Map<number, number>()
  const maybeOpen = new Set<number>()
  for (const c of calendar) {
    if (c.available === false) closed.set(c.hostexPropertyId, c.nights)
    else if (c.nights > 0) maybeOpen.add(c.hostexPropertyId)
  }
  return new Set(
    units
      .filter((u) => u.hostexPropertyId !== null && !maybeOpen.has(u.hostexPropertyId))
      .filter((u) => (closed.get(u.hostexPropertyId as number) ?? 0) >= MIN_CALENDAR_NIGHTS && !booked.has(u.id))
      .map((u) => u.id),
  )
}

// ---------- tickets ----------

export interface TicketRow {
  id: string
  category: string
  slaDeadline: Date
}

/**
 * Splits unfinished tickets into guest complaints and everything else, so each ticket is counted exactly once.
 * An urgent complaint can share the SAFETY ticket already raised for the stay (ensureComplaintTicket in
 * lib/feedback/tickets.ts), so a ticket linked to complaint feedback is a complaint whatever its category.
 */
export function splitTickets(unfinished: TicketRow[], complaintTicketIds: (string | null)[], now: Date) {
  const linked = new Set(complaintTicketIds)
  const others = unfinished.filter((t) => t.category !== "GUEST_COMPLAINT" && !linked.has(t.id))
  return {
    complaints: unfinished.length - others.length,
    others: { total: others.length, overdue: others.filter((t) => t.slaDeadline < now).length },
  }
}

// ---------- summary ----------

export interface DailySummary {
  generatedAt: Date
  arrivals: number
  departures: { total: number; checkedOut: number }
  occupancy: {
    percent: number | null // null when there are no units to count
    bookedTonight: number
    units: number
    inHouseNow: number
    blockedUnits: number
  }
  openComplaints: number
  pendingTasks: {
    total: number
    tickets: { total: number; overdue: number }
    cleaning: { total: number; overdue: number }
  }
}

type Db = Pick<PrismaClient, "reservation" | "longStayBooking" | "unit" | "hostexCalendarDay" | "ticket" | "feedback" | "housekeepingTask">

export async function getDailySummary(now: Date = new Date(), db: Db = prisma): Promise<DailySummary> {
  const { start } = todayIST(now)
  // Date-only columns (long stays, the Hostex calendar) hold the India date as midnight UTC.
  const today = new Date(istDay(now) + "T00:00:00Z")
  const horizon = new Date(today.getTime() + BLOCKED_DAYS * DAY_MS)

  const unfinished = { status: { notIn: [...FINISHED_STATUSES] } }

  const [reservations, longStays, units, calendar, tickets, complaintFeedback, cleaning] = await Promise.all([
    db.reservation.findMany({
      where: { status: { notIn: NOT_EXPECTED }, checkOut: { gte: start }, checkIn: { lt: horizon } },
      select: { unitId: true, checkIn: true, checkOut: true, status: true },
    }),
    db.longStayBooking.findMany({
      where: { status: { not: "CANCELLED" }, checkOut: { gte: today }, checkIn: { lt: horizon } },
      select: { unitId: true, checkIn: true, checkOut: true, status: true },
    }),
    db.unit.findMany({ select: { id: true, hostexPropertyId: true } }),
    // Without the calendar every unit is counted.
    db.hostexCalendarDay
      .groupBy({ by: ["hostexPropertyId", "available"], where: { date: { gte: today, lt: horizon } }, _count: { _all: true } })
      .then((rows) => rows.map((r) => ({ hostexPropertyId: r.hostexPropertyId, available: r.available, nights: r._count._all })))
      .catch((error: unknown): CalendarCount[] => {
        console.error("[daily-summary] calendar unavailable", (error as Error)?.name)
        return []
      }),
    db.ticket.findMany({ where: unfinished, select: { id: true, category: true, slaDeadline: true } }),
    // The same complaints as the feedback banner on the dashboard, and the same fallback when they cannot be read.
    db.feedback.findMany({ where: { isComplaint: true, ticket: unfinished }, select: { ticketId: true } }).catch((error: unknown) => {
      console.error("[daily-summary] feedback unavailable", (error as Error)?.name)
      return []
    }),
    // With the booking, which the overdue rule needs.
    db.housekeepingTask.findMany({
      where: { status: { not: "COMPLETED" } },
      select: {
        reservationId: true, status: true, startedAt: true, dueAt: true, unitId: true, propertyId: true,
        reservation: { select: { status: true, unitId: true, propertyId: true, checkOut: true } },
      },
    }),
  ])

  const stays: Stay[] = [...reservations, ...longStays]
  const { arrivals, departures, bookedTonight, inHouseNow } = bookingMetrics(stays, now)
  const blockedUnits = blockedUnitIds(units, calendar, stays).size
  const counted = units.length - blockedUnits
  const { complaints, others } = splitTickets(tickets, complaintFeedback.map((f) => f.ticketId), now)

  return {
    generatedAt: now,
    arrivals,
    departures,
    occupancy: {
      percent: counted > 0 ? Math.round((bookedTonight / counted) * 100) : null,
      bookedTonight,
      units: counted,
      inHouseNow,
      blockedUnits,
    },
    openComplaints: complaints,
    pendingTasks: {
      total: others.total + cleaning.length,
      tickets: others,
      // The same rule as the operations board and the overdue alerts.
      cleaning: { total: cleaning.length, overdue: cleaning.filter((t) => isOverdue(t, t.reservation, now)).length },
    },
  }
}

// ---------- leads ----------

// A guest with a booking whose question was passed to the team: not a new enquiry.
const ESCALATION_SOURCE = "guest-escalation"

/** People whose lead is still "New". One phone number counts once, even when it is in both tabs of the Sheet. */
export function countNewLeads(leads: Lead[], now: Date): { total: number; last24Hours: number } {
  const since = now.getTime() - DAY_MS
  const recentByPerson = new Map<string, boolean>()
  for (const lead of leads) {
    if (lead.status !== "New" || lead.source.trim().toLowerCase() === ESCALATION_SOURCE) continue
    const digits = lead.phone.replace(/\D/g, "")
    const person = digits.length >= 10 ? digits.slice(-10) : lead.key
    const recent = lead.receivedMs !== null && lead.receivedMs >= since
    recentByPerson.set(person, recent || recentByPerson.get(person) === true)
  }
  return { total: recentByPerson.size, last24Hours: [...recentByPerson.values()].filter(Boolean).length }
}

// Every column the count is based on. Without one of them the count would be wrong, not zero.
const NEEDED_COLUMNS = [STATUS_HEADER, "Phone", "Source", "Received (IST)"]

/** Whether the Sheet has both tabs, every needed column, and a Status column that can be read. */
export function isLeadSheetUsable(result: Extract<LeadsLoadResult, { ok: true }>): boolean {
  return LEAD_TABS.every(({ kind, tab }) => {
    const columns = result.columns?.[kind]
    if (result.missingTabs.includes(tab) || !columns || !NEEDED_COLUMNS.every((c) => columns.includes(c))) return false
    const rows = result.leads.filter((l) => l.kind === kind)
    // Every status blank or a formula error ("#REF!"): the column is broken. A status in the team's own words is fine.
    return rows.length === 0 || rows.some((l) => l.statusText !== "" && !l.statusText.startsWith("#"))
  })
}

/** null when the leads Sheet cannot be read or is not laid out as expected, so a problem never shows as zero. */
export async function getNewLeads(now: Date = new Date(), load: () => Promise<LeadsLoadResult> = loadLeads) {
  try {
    const result = await load()
    if (!result.ok) return null
    if (!isLeadSheetUsable(result)) {
      console.error("[daily-summary] the leads Sheet is missing a tab, a column or readable statuses")
      return null
    }
    return countNewLeads(result.leads, now)
  } catch (error) {
    console.error("[daily-summary] leads unavailable", (error as Error)?.name)
    return null
  }
}
