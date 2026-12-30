// Hostex calendar -> OS (availability + nightly rates). SERVER-ONLY. READ-ONLY towards Hostex.
//
// Once a day /api/cron/hostex-calendar copies, for every Hostex property and each of the next N nights:
//   - whether the night is open on Hostex (GET /availabilities; closed = booked or blocked),
//   - the nightly price and minimum stay of one channel listing (POST /listings/calendar, which only reads),
// into HostexCalendarDay. It never calls a Hostex endpoint that changes prices, availability or restrictions.
// Bookings stay in Reservation (webhook + /api/cron/hostex-sync); join on unitId + date to tell booked from blocked.

import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { getAvailabilities, getListingsCalendar, listProperties, type HostexProperty } from "./client"
import { istDay } from "./map"

export const DEFAULT_CALENDAR_DAYS = 90
export const MAX_CALENDAR_DAYS = 365
export const PROPERTY_CHUNK = 50
export const LISTING_CHUNK = 20
const WRITE_CHUNK = 500

// Which channel's price represents the property. Airbnb first: it is where most bookings come from.
const CHANNEL_PREFERENCE = ["airbnb", "booking.com", "agoda", "hostex_direct"]

export interface CalendarRow {
  hostexPropertyId: number
  date: string
  unitId: string | null
  available: boolean | null
  blockRemarks: string | null
  price: number | null
  currency: string | null
  minStay: number | null
  priceChannel: string | null
  listingId: string | null
}

/** The channel listing whose price is stored for a property, or null if it has none. */
export function pickPriceChannel(p: Pick<HostexProperty, "channels">): { channel_type: string; listing_id: string; currency?: string } | null {
  const chans = (p.channels ?? []).filter((c) => c?.listing_id && c?.channel_type)
  if (!chans.length) return null
  const rank = (t: string) => {
    const i = CHANNEL_PREFERENCE.indexOf(String(t).toLowerCase())
    return i === -1 ? CHANNEL_PREFERENCE.length : i
  }
  return [...chans].sort((a, b) => rank(a.channel_type) - rank(b.channel_type))[0]
}

/** The N dates (YYYY-MM-DD, IST) starting today. */
export function calendarDates(days: number, now: Date = new Date()): string[] {
  const start = istDay(now)
  const [y, m, d] = start.split("-").map(Number)
  const out: string[] = []
  for (let i = 0; i < days; i++) out.push(new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10))
  return out
}

export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null
  const n = typeof v === "object" ? Number((v as { amount?: unknown })?.amount) : Number(v)
  return Number.isFinite(n) ? n : null
}

/** Pure: merges Hostex availability and listing calendars into one row per property and night. */
export function buildCalendarRows(input: {
  properties: Pick<HostexProperty, "id" | "channels">[]
  dates: string[]
  availability: { id: number; availabilities: { date: string; available: boolean; remarks?: string | null }[] }[]
  listings: { listing_id: string; calendar: { date: string; price?: unknown; restrictions?: { min_stay_on_arrival?: unknown } | null }[] }[]
  unitByHostexId: Map<number, string>
}): CalendarRow[] {
  const avail = new Map<number, Map<string, { available: boolean; remarks?: string | null }>>()
  for (const p of input.availability) avail.set(Number(p.id), new Map((p.availabilities ?? []).map((a) => [a.date, a])))
  const cal = new Map<string, Map<string, { price?: unknown; restrictions?: { min_stay_on_arrival?: unknown } | null }>>()
  for (const l of input.listings) cal.set(String(l.listing_id), new Map((l.calendar ?? []).map((c) => [c.date, c])))

  const rows: CalendarRow[] = []
  for (const p of input.properties) {
    const id = Number(p.id)
    const chan = pickPriceChannel(p)
    for (const date of input.dates) {
      const a = avail.get(id)?.get(date)
      const c = chan ? cal.get(String(chan.listing_id))?.get(date) : undefined
      const available = a ? Boolean(a.available) : null
      const minStay = num(c?.restrictions?.min_stay_on_arrival)
      rows.push({
        hostexPropertyId: id,
        date,
        unitId: input.unitByHostexId.get(id) ?? null,
        available,
        blockRemarks: available === false ? (a?.remarks || null) : null,
        price: num(c?.price),
        currency: chan?.currency ?? null,
        minStay: minStay === null ? null : Math.round(minStay),
        priceChannel: chan?.channel_type ?? null,
        listingId: chan?.listing_id ?? null,
      })
    }
  }
  return rows
}

export function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

export async function writeCalendarRows(rows: CalendarRow[]): Promise<number> {
  let written = 0
  for (const part of chunk(rows, WRITE_CHUNK)) {
    const values = part.map(
      (r) => Prisma.sql`(${r.hostexPropertyId}, ${r.date}::date, ${r.unitId}, ${r.available}, ${r.blockRemarks}, ${r.price}::decimal,
        ${r.currency}, ${r.minStay}::int, ${r.priceChannel}, ${r.listingId}, now())`,
    )
    written += await prisma.$executeRaw`
      INSERT INTO "HostexCalendarDay"
        ("hostexPropertyId", "date", "unitId", "available", "blockRemarks", "price", "currency", "minStay", "priceChannel", "listingId", "fetchedAt")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("hostexPropertyId", "date") DO UPDATE SET
        "unitId" = EXCLUDED."unitId",
        "available" = EXCLUDED."available",
        "blockRemarks" = EXCLUDED."blockRemarks",
        "price" = COALESCE(EXCLUDED."price", "HostexCalendarDay"."price"),
        "currency" = COALESCE(EXCLUDED."currency", "HostexCalendarDay"."currency"),
        "minStay" = COALESCE(EXCLUDED."minStay", "HostexCalendarDay"."minStay"),
        "priceChannel" = EXCLUDED."priceChannel",
        "listingId" = EXCLUDED."listingId",
        "fetchedAt" = now()`
  }
  return written
}

/** Copies the next `days` nights of Hostex availability and prices into HostexCalendarDay. Logs to SyncLog (HOSTEX_CALENDAR). */
export async function syncHostexCalendar(opts: { days?: number; deadline?: number } = {}) {
  const log = await prisma.syncLog.create({ data: { status: "PARTIAL", source: "HOSTEX_CALENDAR" } })
  const errors: string[] = []
  try {
    const days = Math.max(1, Math.min(Math.floor(opts.days ?? DEFAULT_CALENDAR_DAYS), MAX_CALENDAR_DAYS))
    const dates = calendarDates(days)
    const start = dates[0]
    const end = dates[dates.length - 1]

    const properties = await listProperties()
    const units = await prisma.unit.findMany({ where: { hostexPropertyId: { not: null } }, select: { id: true, hostexPropertyId: true } })
    const unitByHostexId = new Map(units.map((u) => [Number(u.hostexPropertyId), u.id]))

    const availability: Awaited<ReturnType<typeof getAvailabilities>> = []
    for (const ids of chunk(properties.map((p) => Number(p.id)), PROPERTY_CHUNK)) {
      if (opts.deadline && Date.now() > opts.deadline) { errors.push("stopped early: time limit"); break }
      try {
        availability.push(...(await getAvailabilities(ids, start, end)))
      } catch (e) {
        errors.push(`availability: ${e instanceof Error ? e.message : e}`.slice(0, 200))
      }
    }

    const priceListings = properties
      .map((p) => pickPriceChannel(p))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .map((c) => ({ channel_type: c.channel_type, listing_id: String(c.listing_id) }))
    const listings: Awaited<ReturnType<typeof getListingsCalendar>> = []
    for (const part of chunk(priceListings, LISTING_CHUNK)) {
      if (opts.deadline && Date.now() > opts.deadline) { errors.push("stopped early: time limit"); break }
      try {
        listings.push(...(await getListingsCalendar(part, start, end)))
      } catch (e) {
        errors.push(`rates: ${e instanceof Error ? e.message : e}`.slice(0, 200))
      }
    }

    // Nothing came back at all: do not overwrite yesterday's copy with empty rows.
    if (!availability.length && !listings.length) throw new Error(errors.join(" | ") || "Hostex returned no calendar data")

    const rows = buildCalendarRows({ properties, dates, availability, listings, unitByHostexId })
    const written = await writeCalendarRows(rows)
    const unlinked = properties.filter((p) => !unitByHostexId.has(Number(p.id))).length
    await prisma.syncLog.update({
      where: { id: log.id },
      data: {
        completedAt: new Date(),
        status: errors.length ? "PARTIAL" : "SUCCESS",
        recordsProcessed: rows.length,
        recordsUpdated: written,
        error: [unlinked ? `${unlinked} Hostex propert(y/ies) not linked to a unit (stored with unitId null)` : "", ...errors]
          .filter(Boolean).join(" | ").slice(0, 4000) || null,
      },
    })
    return { success: true as const, properties: properties.length, days, rows: rows.length, errors }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    await prisma.syncLog.update({ where: { id: log.id }, data: { completedAt: new Date(), status: "FAILED", error: message.slice(0, 2000) } }).catch(() => {})
    return { success: false as const, error: message }
  }
}
