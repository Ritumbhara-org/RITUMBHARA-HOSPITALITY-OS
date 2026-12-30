// Pure rules for the OS calendar: nights, booked nights, the grid, and the plan of a change before it is sent to
// Hostex. No database or network here (unit-tested). Safe to import types and constants from browser code.

import { istDay } from "./map"

/** Channels whose nightly price Hostex's API can change (POST /listings/prices). Others stay view-only. */
export const PRICE_WRITABLE = ["airbnb", "booking.com", "agoda", "expedia", "vrbo", "trip.com", "booking_site", "tujia_intl", "houfy"]
export const MIN_PRICE = 300
export const MAX_PRICE = 200_000
/** A new price this far (as a fraction) from the current one is flagged in the review step. */
export const LARGE_CHANGE = 0.4
export const MAX_EDIT_NIGHTS = 180
export const MAX_AHEAD_DAYS = 365

const DATE = /^\d{4}-\d{2}-\d{2}$/

export function isDate(s: unknown): s is string {
  return typeof s === "string" && DATE.test(s) && addDays(s, 0) === s
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(date: string): number {
  return new Date(date + "T00:00:00Z").getUTCDay()
}

/** Every night from start to end, both included. */
export function nightsBetween(start: string, end: string): string[] {
  const out: string[] = []
  for (let d = start; d <= end && out.length < 1000; d = addDays(d, 1)) out.push(d)
  return out
}

/** Consecutive dates joined into ranges. */
export function toRanges(dates: string[]): { start: string; end: string }[] {
  const out: { start: string; end: string }[] = []
  for (const d of [...new Set(dates)].sort()) {
    const last = out[out.length - 1]
    if (last && addDays(last.end, 1) === d) last.end = d
    else out.push({ start: d, end: d })
  }
  return out
}

export interface StayRow {
  id: string
  unitId: string | null
  checkIn: Date
  checkOut: Date
  guest: string
  source: string
  kind: "booking" | "long-stay"
}

/** The nights a stay holds: from the check-in day up to the night before check-out (India dates). */
export function stayNights(s: Pick<StayRow, "checkIn" | "checkOut">): { first: string; last: string } | null {
  const first = istDay(s.checkIn)
  const last = addDays(istDay(s.checkOut), -1)
  return last < first ? null : { first, last }
}

// ---------------------------------------------------------------- grid

export interface GridNight {
  date: string
  state: "open" | "closed" | "booked" | "unknown"
  price: number | null
  minStay: number | null
  remarks: string | null
  /** A booking in the OS, but the night is still on sale on Hostex: a double-booking risk. */
  conflict: boolean
}
export interface GridBooking { id: string; kind: StayRow["kind"]; guest: string; source: string; first: string; last: string }
export interface GridUnit { id: string; name: string; property: string; nights: GridNight[]; bookings: GridBooking[] }

export interface DayRow {
  unitId: string | null
  date: string
  available: boolean | null
  price: number | null
  minStay: number | null
  blockRemarks: string | null
}

export function buildGrid(input: { units: { id: string; name: string; property: string }[]; dates: string[]; days: DayRow[]; stays: StayRow[] }): GridUnit[] {
  const days = new Map(input.days.map((d) => [`${d.unitId}|${d.date}`, d]))
  const first = input.dates[0]
  const last = input.dates[input.dates.length - 1]
  return input.units.map((u) => {
    const bookings = input.stays
      .filter((s) => s.unitId === u.id)
      .flatMap((s) => {
        const n = stayNights(s)
        return n && n.first <= last && n.last >= first ? [{ id: s.id, kind: s.kind, guest: s.guest, source: s.source, ...n }] : []
      })
      .sort((a, b) => a.first.localeCompare(b.first))
    return {
      ...u,
      bookings,
      nights: input.dates.map((date) => {
        const d = days.get(`${u.id}|${date}`)
        const booked = bookings.some((b) => b.first <= date && b.last >= date)
        const available = d?.available ?? null
        return {
          date,
          state: booked ? "booked" : available === true ? "open" : available === false ? "closed" : "unknown",
          price: d?.price ?? null,
          minStay: d?.minStay ?? null,
          remarks: d?.blockRemarks ?? null,
          conflict: booked && available === true,
        } satisfies GridNight
      }),
    }
  })
}

// ---------------------------------------------------------------- change plan

export interface PriceEdit { channelType: string; listingId?: string; price: number }
export interface EditInput {
  unitIds: string[]
  start: string
  end: string
  /** Only these weekdays (0 = Sunday). Empty or missing = every day. */
  weekdays?: number[]
  prices?: PriceEdit[]
  availability?: "open" | "closed" | null
}

/** Returns a message for the first problem, or null when the request is well formed. */
export function validateEdit(e: EditInput, today: string): string | null {
  if (!Array.isArray(e.unitIds) || !e.unitIds.length) return "Pick at least one unit."
  if (e.unitIds.length > 40 || e.unitIds.some((id) => typeof id !== "string")) return "Too many units in one change."
  if (!isDate(e.start) || !isDate(e.end)) return "Pick a start and an end date."
  if (e.end < e.start) return "The last night is before the first night."
  if (e.start < today) return "Past nights can't be changed."
  if (e.end > addDays(today, MAX_AHEAD_DAYS)) return "Nights more than a year ahead can't be changed here."
  if (nightsBetween(e.start, e.end).length > MAX_EDIT_NIGHTS) return `Change at most ${MAX_EDIT_NIGHTS} nights at a time.`
  if (e.weekdays && (!Array.isArray(e.weekdays) || e.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) return "Pick valid weekdays."
  if (e.availability && e.availability !== "open" && e.availability !== "closed") return "Pick open or closed."
  const prices = e.prices ?? []
  if (!Array.isArray(prices) || prices.length > 60) return "Too many prices in one change."
  if (!prices.length && !e.availability) return "Nothing to change yet."
  const seen = new Set<string>()
  for (const p of prices) {
    if (!PRICE_WRITABLE.includes(p.channelType)) return `Hostex doesn't allow price changes for ${p.channelType} from outside. Change it in Hostex.`
    if (!Number.isInteger(p.price) || p.price < MIN_PRICE || p.price > MAX_PRICE) return `Prices must be whole rupees from ${MIN_PRICE} to ${MAX_PRICE}.`
    const key = `${p.channelType}|${p.listingId ?? ""}`
    if (seen.has(key)) return "The same channel has two prices."
    seen.add(key)
  }
  if (!editNights(e).length) return "No night in these dates falls on the chosen weekdays."
  return null
}

export function editNights(e: Pick<EditInput, "start" | "end" | "weekdays">): string[] {
  const all = nightsBetween(e.start, e.end)
  return e.weekdays?.length ? all.filter((d) => e.weekdays!.includes(weekday(d))) : all
}

export interface PlanItem {
  unitId: string
  unitName: string
  hostexPropertyId: number
  kind: "PRICE" | "AVAILABILITY"
  channelType: string | null
  listingId: string | null
  dates: string[]
  old: { date: string; value: string | null }[]
  newValue: string
  large: boolean
}
export interface Plan { items: PlanItem[]; notes: string[] }

export interface PlanUnit {
  id: string
  name: string
  hostexPropertyId: number
  channels: { channel_type: string; listing_id: string; currency?: string }[]
}

/**
 * What will be sent, worked out from data read live from Hostex moments earlier. Booked nights are never opened or
 * closed: opening one could double-book it, and closing one would leave a block behind if the booking is cancelled.
 */
export function buildPlan(input: {
  edit: EditInput
  units: PlanUnit[]
  price: (listingId: string, date: string) => number | null
  available: (hostexPropertyId: number, date: string) => boolean | null
  booked: (unitId: string, date: string) => boolean
}): Plan {
  const nights = editNights(input.edit)
  const items: PlanItem[] = []
  const notes: string[] = []
  for (const u of input.units) {
    for (const p of input.edit.prices ?? []) {
      const listings = u.channels.filter((c) => c.channel_type === p.channelType && (!p.listingId || String(c.listing_id) === p.listingId))
      if (!listings.length) {
        notes.push(`${u.name}: not listed on ${p.channelType}, skipped.`)
        continue
      }
      if (listings.length > 1) {
        notes.push(`${u.name}: has ${listings.length} rates on ${p.channelType}. Open this unit alone to change each one.`)
        continue
      }
      const listingId = String(listings[0].listing_id)
      const currency = listings[0].currency
      if (currency && currency !== "INR") {
        notes.push(`${u.name}: ${p.channelType} is priced in ${currency}, not rupees, skipped.`)
        continue
      }
      const old = nights.map((date) => ({ date, value: input.price(listingId, date) }))
      const changed = old.filter((o) => o.value !== p.price)
      if (!changed.length) {
        notes.push(`${u.name}: ${p.channelType} already has this price.`)
        continue
      }
      items.push({
        unitId: u.id, unitName: u.name, hostexPropertyId: u.hostexPropertyId, kind: "PRICE",
        channelType: p.channelType, listingId, dates: changed.map((o) => o.date),
        old: changed.map((o) => ({ date: o.date, value: o.value === null ? null : String(o.value) })),
        newValue: String(p.price),
        large: changed.some((o) => o.value !== null && o.value > 0 && Math.abs(p.price - o.value) / o.value > LARGE_CHANGE),
      })
    }
    if (input.edit.availability) {
      const want = input.edit.availability === "open"
      const skipped = nights.filter((d) => input.booked(u.id, d))
      if (skipped.length) notes.push(`${u.name}: ${skipped.length} booked night${skipped.length > 1 ? "s" : ""} left as is.`)
      const dates = nights.filter((d) => !skipped.includes(d) && input.available(u.hostexPropertyId, d) !== want)
      if (dates.length) {
        items.push({
          unitId: u.id, unitName: u.name, hostexPropertyId: u.hostexPropertyId, kind: "AVAILABILITY",
          channelType: null, listingId: null, dates,
          old: dates.map((date) => {
            const a = input.available(u.hostexPropertyId, date)
            return { date, value: a === null ? null : a ? "open" : "closed" }
          }),
          newValue: want ? "open" : "closed",
          large: false,
        })
      } else if (!skipped.length) notes.push(`${u.name}: already ${want ? "open" : "closed"}.`)
    }
  }
  return { items, notes }
}
