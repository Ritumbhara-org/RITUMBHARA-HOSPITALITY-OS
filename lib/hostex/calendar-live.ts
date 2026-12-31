// Keeps the OS calendar current between the daily copies. SERVER-ONLY. READ-ONLY towards Hostex.
//
// - The calendar page asks for a fresh copy of the nights on screen (refreshRange).
// - Hostex's live events property_availability_updated and listing_calendar_updated refresh just the nights they name.
// Events are used only as a signal: values are always read again from Hostex, so late or reordered events do no harm.

import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getAvailabilities, getListingsCalendar, listProperties } from "./client"
import { LISTING_CHUNK, PROPERTY_CHUNK, buildCalendarRows, chunk, num, pickPriceChannel, writeCalendarRows } from "./calendar"
import { MAX_AHEAD_DAYS, addDays, buildGrid, isDate, nightsBetween, stayNights, type GridUnit, type StayRow } from "./calendar-plan"
import { istDay } from "./map"

const NOT_HOLDING = ["CANCELLED", "NO_SHOW", "PENDING"]
const DAY_MS = 86_400_000
/** A unit whose nights stopped being copied this long before the newest copy is no longer on Hostex. */
const GONE_MS = 36 * 3600 * 1000

function clampRange(start: string, end: string): { start: string; end: string } | null {
  const today = istDay(new Date())
  const s = start < today ? today : start
  const max = addDays(today, MAX_AHEAD_DAYS)
  const e = end > max ? max : end
  return s <= e ? { start: s, end: e } : null
}

/** Copies open/closed, price and minimum stay for every Hostex property. All or nothing: a failed read writes nothing. */
export async function refreshRange(start: string, end: string): Promise<number> {
  const range = clampRange(start, end)
  if (!range) return 0
  const properties = await listProperties()
  const units = await prisma.unit.findMany({ where: { hostexPropertyId: { not: null } }, select: { id: true, hostexPropertyId: true } })
  const listings = properties.flatMap((p) => {
    const c = pickPriceChannel(p)
    return c ? [{ channel_type: c.channel_type, listing_id: String(c.listing_id) }] : []
  })
  const [availability, calendars] = await Promise.all([
    Promise.all(chunk(properties.map((p) => Number(p.id)), PROPERTY_CHUNK).map((ids) => getAvailabilities(ids, range.start, range.end))),
    Promise.all(chunk(listings, LISTING_CHUNK).map((part) => getListingsCalendar(part, range.start, range.end))),
  ])
  const rows = buildCalendarRows({
    properties,
    dates: nightsBetween(range.start, range.end),
    availability: availability.flat(),
    listings: calendars.flat(),
    unitByHostexId: new Map(units.map((u) => [Number(u.hostexPropertyId), u.id])),
  })
  // A night Hostex said nothing about keeps its last known state instead of becoming unknown.
  return writeCalendarRows(rows.filter((r) => r.available !== null))
}

/** Live event: a property's nights opened or closed. */
export async function refreshAvailability(hostexPropertyId: number, dates: string[]): Promise<number> {
  const valid = dates.filter(isDate).sort()
  const range = valid.length ? clampRange(valid[0], valid[valid.length - 1]) : null
  if (!range || !Number.isInteger(hostexPropertyId)) return 0
  const data = await getAvailabilities([hostexPropertyId], range.start, range.end)
  const days = (data.find((p) => Number(p.id) === hostexPropertyId)?.availabilities ?? []).filter((d) => isDate(d.date))
  if (!days.length) return 0
  const unit = await prisma.unit.findUnique({ where: { hostexPropertyId }, select: { id: true } })
  const values = days.map((d) => Prisma.sql`(${hostexPropertyId}::int, ${d.date}::date, ${unit?.id ?? null}, ${Boolean(d.available)}, ${d.available ? null : d.remarks || null}, now())`)
  return prisma.$executeRaw`
    INSERT INTO "HostexCalendarDay" ("hostexPropertyId", "date", "unitId", "available", "blockRemarks", "fetchedAt")
    VALUES ${Prisma.join(values)}
    ON CONFLICT ("hostexPropertyId", "date") DO UPDATE SET "available" = EXCLUDED."available", "blockRemarks" = EXCLUDED."blockRemarks"`
}

/** Live event: prices changed on a channel listing. Only listings whose price the calendar shows are read. */
export async function refreshListingPrices(channelType: string, listingId: string, start: string, end: string): Promise<number> {
  if (!isDate(start) || !isDate(end)) return 0
  const range = clampRange(start, end)
  if (!range) return 0
  const shown = await prisma.hostexCalendarDay.findFirst({ where: { listingId, priceChannel: channelType }, select: { hostexPropertyId: true } })
  if (!shown) return 0
  const [listing] = await getListingsCalendar([{ channel_type: channelType, listing_id: listingId }], range.start, range.end)
  let written = 0
  const values = (listing?.calendar ?? []).flatMap((c) => {
    const price = num(c.price)
    return isDate(c.date) && price !== null ? [Prisma.sql`(${c.date}::date, ${price}::decimal, ${num(c.restrictions?.min_stay_on_arrival)}::int)`] : []
  })
  if (values.length) {
    written = await prisma.$executeRaw`
      UPDATE "HostexCalendarDay" d SET "price" = v.price, "minStay" = COALESCE(v.min_stay, d."minStay")
      FROM (VALUES ${Prisma.join(values)}) AS v(day, price, min_stay)
      WHERE d."hostexPropertyId" = ${shown.hostexPropertyId} AND d."listingId" = ${listingId} AND d."date" = v.day`
  }
  return written
}

// ---------------------------------------------------------------- what the page shows

/** Bookings and long stays that hold any night from start to end. */
export async function loadStays(start: string, end: string, unitIds?: string[], db: Prisma.TransactionClient = prisma): Promise<StayRow[]> {
  // A day wider on both sides; exact nights are worked out in India dates by stayNights().
  const from = new Date(new Date(start + "T00:00:00Z").getTime() - DAY_MS)
  const to = new Date(new Date(end + "T00:00:00Z").getTime() + 2 * DAY_MS)
  const when = { checkIn: { lt: to }, checkOut: { gt: from } }
  const [bookings, longStays] = await Promise.all([
    db.reservation.findMany({
      where: { ...when, status: { notIn: NOT_HOLDING }, ...(unitIds ? { unitId: { in: unitIds } } : {}) },
      select: { id: true, unitId: true, checkIn: true, checkOut: true, source: true, sourceDetail: true, guest: { select: { name: true } } },
    }),
    db.longStayBooking.findMany({
      where: { ...when, status: { not: "CANCELLED" }, unitId: unitIds ? { in: unitIds } : { not: null } },
      select: { id: true, unitId: true, checkIn: true, checkOut: true, guestName: true },
    }),
  ])
  return [
    ...bookings.map((b) => ({ id: b.id, unitId: b.unitId, checkIn: b.checkIn, checkOut: b.checkOut, guest: b.guest.name, source: b.sourceDetail || b.source, kind: "booking" as const })),
    ...longStays.map((b) => ({ id: b.id, unitId: b.unitId, checkIn: b.checkIn, checkOut: b.checkOut, guest: b.guestName, source: "Long stay", kind: "long-stay" as const })),
  ].filter((s) => {
    const n = stayNights(s)
    return n !== null && n.first <= end && n.last >= start
  })
}

export interface CalendarView {
  start: string
  end: string
  today: string
  units: GridUnit[]
  /** Units left out because Hostex no longer lists them (or they were never linked). */
  notOnHostex: string[]
  /** Oldest copy among the nights shown, or null when a night was never copied. */
  copiedAt: string | null
}

export async function loadCalendar(start: string, end: string): Promise<CalendarView> {
  const dates = nightsBetween(start, end)
  const range = { gte: new Date(start + "T00:00:00Z"), lte: new Date(end + "T00:00:00Z") }
  const [units, days, newest, stays] = await Promise.all([
    prisma.unit.findMany({ select: { id: true, name: true, hostexPropertyId: true, property: { select: { name: true } } } }),
    prisma.hostexCalendarDay.findMany({ where: { date: range } }),
    prisma.hostexCalendarDay.groupBy({ by: ["hostexPropertyId"], _max: { fetchedAt: true } }),
    loadStays(start, end),
  ])
  const seen = new Map(newest.map((n) => [n.hostexPropertyId, n._max.fetchedAt?.getTime() ?? 0]))
  const latest = Math.max(0, ...seen.values())
  const live = (id: number | null) => id !== null && (seen.get(id) ?? 0) > latest - GONE_MS
  const shown = units
    .filter((u) => live(u.hostexPropertyId))
    .map((u) => ({ id: u.id, name: u.name, property: u.property.name }))
    .sort((a, b) => a.property.localeCompare(b.property) || a.name.localeCompare(b.name, "en", { numeric: true }))
  const shownIds = new Set(shown.map((u) => u.id))
  const shownDays = days.filter((d) => d.unitId && shownIds.has(d.unitId))
  const complete = shown.length > 0 && shownDays.length >= shown.length * dates.length
  return {
    start,
    end,
    today: istDay(new Date()),
    notOnHostex: units.filter((u) => !shownIds.has(u.id)).map((u) => u.name).sort(),
    copiedAt: complete ? new Date(Math.min(...shownDays.map((d) => d.fetchedAt.getTime()))).toISOString() : null,
    units: buildGrid({
      units: shown,
      dates,
      stays,
      days: shownDays.map((d) => ({
        unitId: d.unitId, date: d.date.toISOString().slice(0, 10), available: d.available,
        price: d.price === null ? null : Number(d.price), minStay: d.minStay, blockRemarks: d.blockRemarks,
      })),
    }),
  }
}

