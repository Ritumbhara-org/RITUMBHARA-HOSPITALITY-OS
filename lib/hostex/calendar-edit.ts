// Sends price and open/closed changes from the OS calendar to Hostex. SERVER-ONLY. WRITES TO HOSTEX (and so to the OTAs).
//
// Safety rules:
// - Off unless HOSTEX_CALENDAR_EDIT=true. Without it the calendar is view-only.
// - Two steps: previewEdit() reads Hostex live and returns exactly what would change; applyEdit() works the plan out
//   again and sends it only if it still equals what the person reviewed.
// - Booked nights (in the OS, or live on Hostex) are never opened or closed.
// - Every change is written to HostexCalendarChange before it is sent. If that fails, nothing is sent.
// - Hostex only queues changes, so checkBatch() reads the values back before a change is called confirmed.

import { createHash, randomUUID } from "node:crypto"
import { prisma } from "@/lib/prisma"
import {
  HostexError, getAvailabilities, getListingsCalendar, hostexConfigured, listProperties, listReservations,
  updateAvailabilityDates, updateListingPrices,
} from "./client"
import { LISTING_CHUNK, chunk, num } from "./calendar"
import { addDays, buildPlan, editNights, stayNights, toRanges, validateEdit, type EditInput, type Plan, type PlanUnit } from "./calendar-plan"
import { loadStays, refreshAvailability, refreshListingPrices } from "./calendar-live"
import { istDay } from "./map"

const MAX_ITEMS = 80
const PARALLEL = 4

export function calendarEditEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return hostexConfigured(env) && String(env.HOSTEX_CALENDAR_EDIT || "").trim().toLowerCase() === "true"
}

/** A problem to show to the person as it is. */
export class CalendarEditError extends Error {}

async function editUnits(unitIds: string[]): Promise<PlanUnit[]> {
  const [units, properties] = await Promise.all([
    prisma.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, name: true, hostexPropertyId: true }, orderBy: { name: "asc" } }),
    listProperties(),
  ])
  const byId = new Map(properties.map((p) => [Number(p.id), p]))
  if (units.length !== new Set(unitIds).size) throw new CalendarEditError("A unit was not found. Reload the page.")
  return units.map((u) => {
    const p = u.hostexPropertyId === null ? undefined : byId.get(u.hostexPropertyId)
    if (!p) throw new CalendarEditError(`${u.name} is not on Hostex.`)
    return { id: u.id, name: u.name, hostexPropertyId: Number(p.id), channels: (p.channels ?? []).filter((c) => c?.channel_type && c?.listing_id) }
  })
}

async function readPrices(listings: { channel_type: string; listing_id: string }[], start: string, end: string) {
  const parts = await Promise.all(chunk(listings, LISTING_CHUNK).map((part) => getListingsCalendar(part, start, end)))
  const map = new Map<string, number>()
  for (const l of parts.flat()) {
    for (const c of l.calendar ?? []) {
      const price = num(c.price)
      if (price !== null) map.set(`${l.listing_id}|${c.date}`, price)
    }
  }
  return (listingId: string, date: string) => map.get(`${listingId}|${date}`) ?? null
}

async function readAvailability(ids: number[], start: string, end: string) {
  const map = new Map<string, boolean>()
  for (const p of await getAvailabilities(ids, start, end)) for (const a of p.availabilities ?? []) map.set(`${p.id}|${a.date}`, Boolean(a.available))
  return (id: number, date: string) => map.get(`${id}|${date}`) ?? null
}

/** Nights held by a booking, from the OS and live from Hostex (which may know a booking the OS missed). */
async function readBooked(units: PlanUnit[], start: string, end: string) {
  const held: { unitId: string; first: string; last: string }[] = []
  for (const s of await loadStays(start, end, units.map((u) => u.id))) {
    const n = stayNights(s)
    if (n && s.unitId) held.push({ unitId: s.unitId, ...n })
  }
  for (const part of chunk(units, PARALLEL)) {
    await Promise.all(part.map(async (u) => {
      const list = await listReservations({ property_id: u.hostexPropertyId, start_check_out_date: addDays(start, 1), end_check_in_date: end, order_by: "check_in_date", limit: 100 })
      if (list.length >= 100) throw new CalendarEditError(`${u.name} has too many bookings in these dates to check. Pick a shorter range.`)
      for (const r of list) {
        if (["cancelled", "denied", "timeout"].includes(String(r.status).toLowerCase())) continue
        held.push({ unitId: u.id, first: String(r.check_in_date).slice(0, 10), last: addDays(String(r.check_out_date).slice(0, 10), -1) })
      }
    }))
  }
  return (unitId: string, date: string) => held.some((h) => h.unitId === unitId && h.first <= date && h.last >= date)
}

function hashPlan(plan: Plan): string {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex")
}

async function makePlan(edit: EditInput): Promise<Plan> {
  const problem = validateEdit(edit, istDay(new Date()))
  if (problem) throw new CalendarEditError(problem)
  const nights = editNights(edit)
  const [start, end] = [nights[0], nights[nights.length - 1]]
  const units = await editUnits(edit.unitIds)
  const wanted = new Set((edit.prices ?? []).map((p) => p.channelType))
  const listings = units.flatMap((u) => u.channels.filter((c) => wanted.has(c.channel_type)).map((c) => ({ channel_type: c.channel_type, listing_id: String(c.listing_id) })))
  const [price, available, booked] = await Promise.all([
    readPrices(listings, start, end),
    edit.availability ? readAvailability(units.map((u) => u.hostexPropertyId), start, end) : () => null,
    edit.availability ? readBooked(units, start, end) : () => false,
  ])
  const plan = buildPlan({ edit, units, price, available, booked })
  if (plan.items.length > MAX_ITEMS) throw new CalendarEditError("That is too many changes at once. Pick fewer units or channels.")
  return plan
}

export async function previewEdit(edit: EditInput): Promise<{ plan: Plan; hash: string }> {
  const plan = await makePlan(edit)
  return { plan, hash: hashPlan(plan) }
}

export type ApplyResult = { status: "changed"; plan: Plan; hash: string } | { status: "sent"; batchId: string; failed: number }

export async function applyEdit(edit: EditInput, reviewedHash: string, batchId: string, actor: string): Promise<ApplyResult> {
  if (!calendarEditEnabled()) throw new CalendarEditError("Editing is turned off.")
  if (!/^[0-9a-f-]{36}$/.test(batchId)) throw new CalendarEditError("Reload the page and try again.")
  // The same button press delivered twice is sent once.
  if (await prisma.hostexCalendarChange.count({ where: { batchId } })) return { status: "sent", batchId, failed: await prisma.hostexCalendarChange.count({ where: { batchId, status: "FAILED" } }) }

  const plan = await makePlan(edit)
  const hash = hashPlan(plan)
  if (hash !== reviewedHash) return { status: "changed", plan, hash }
  if (!plan.items.length) throw new CalendarEditError("Nothing to change.")

  await prisma.hostexCalendarChange.createMany({
    data: plan.items.map((it, i) => ({
      id: `${batchId}:${i}`, batchId, actor, unitId: it.unitId, hostexPropertyId: it.hostexPropertyId, kind: it.kind,
      channelType: it.channelType, listingId: it.listingId, dates: it.dates, oldValue: it.old, newValue: it.newValue,
    })),
  })

  let failed = 0
  for (const part of chunk(plan.items.map((it, i) => ({ it, id: `${batchId}:${i}` })), PARALLEL)) {
    await Promise.all(part.map(async ({ it, id }) => {
      let status = "SENT"
      let error: string | null = null
      try {
        if (it.kind === "PRICE") {
          await updateListingPrices(it.channelType!, it.listingId!, toRanges(it.dates).map((r) => ({ start_date: r.start, end_date: r.end, price: Number(it.newValue) })))
        } else {
          await updateAvailabilityDates(it.hostexPropertyId, it.newValue === "open", it.dates)
        }
      } catch (e) {
        // Hostex answered with an error: refused. No answer at all: it may still have been accepted.
        status = e instanceof HostexError ? "FAILED" : "UNKNOWN"
        error = (e instanceof Error ? e.message : String(e)).slice(0, 300)
        if (status === "FAILED") failed++
      }
      await prisma.hostexCalendarChange.update({ where: { id }, data: { status, error } })
    }))
  }
  return { status: "sent", batchId, failed }
}

/**
 * Closes the nights of a booking just made in the OS, so no channel can sell them again. Recorded like any other
 * calendar change. Returns whether Hostex accepted it; never throws, because the booking itself already exists.
 */
export async function closeNightsForBooking(unit: { id: string; hostexPropertyId: number | null }, dates: string[], actor: string): Promise<boolean> {
  const nights = dates.filter((d) => d >= istDay(new Date()))
  if (unit.hostexPropertyId === null || !nights.length || !calendarEditEnabled()) return false
  const batchId = randomUUID()
  const id = `${batchId}:0`
  try {
    await prisma.hostexCalendarChange.create({
      data: {
        id, batchId, actor, unitId: unit.id, hostexPropertyId: unit.hostexPropertyId, kind: "AVAILABILITY",
        dates: nights, oldValue: nights.map((date) => ({ date, value: "open" })), newValue: "closed",
      },
    })
    await updateAvailabilityDates(unit.hostexPropertyId, false, nights)
    await prisma.hostexCalendarChange.update({ where: { id }, data: { status: "SENT" } }).catch(() => {})
    return true
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300)
    console.error("[calendar] could not close nights for a booking:", error)
    await prisma.hostexCalendarChange.update({ where: { id }, data: { status: e instanceof HostexError ? "FAILED" : "UNKNOWN", error } }).catch(() => {})
    return false
  }
}

export interface BatchLine { id: string; unitName: string; kind: string; channelType: string | null; nights: number; newValue: string; status: string; error: string | null }

/** Reads unconfirmed changes back from Hostex and marks those that now show the new value. */
export async function checkBatch(batchId: string): Promise<BatchLine[]> {
  const rows = await prisma.hostexCalendarChange.findMany({ where: { batchId }, orderBy: { id: "asc" } })
  const waiting = rows.filter((r) => r.status === "SENT" || r.status === "UNKNOWN")
  for (const part of chunk(waiting, PARALLEL)) {
    await Promise.all(part.map(async (r) => {
      const dates = [...r.dates].sort()
      const [start, end] = [dates[0], dates[dates.length - 1]]
      let done = false
      if (r.kind === "PRICE") {
        const price = await readPrices([{ channel_type: r.channelType!, listing_id: r.listingId! }], start, end)
        done = dates.every((d) => price(r.listingId!, d) === Number(r.newValue))
        if (done) await refreshListingPrices(r.channelType!, r.listingId!, start, end)
      } else {
        const available = await readAvailability([r.hostexPropertyId], start, end)
        done = dates.every((d) => available(r.hostexPropertyId, d) === (r.newValue === "open"))
        if (done) await refreshAvailability(r.hostexPropertyId, dates)
      }
      if (done) r.status = "CONFIRMED"
      await prisma.hostexCalendarChange.update({ where: { id: r.id }, data: { checkedAt: new Date(), ...(done ? { status: "CONFIRMED", error: null } : {}) } })
    }))
  }
  const units = await prisma.unit.findMany({ where: { id: { in: rows.map((r) => r.unitId) } }, select: { id: true, name: true } })
  const name = new Map(units.map((u) => [u.id, u.name]))
  return rows.map((r) => ({ id: r.id, unitName: name.get(r.unitId) ?? "", kind: r.kind, channelType: r.channelType, nights: r.dates.length, newValue: r.newValue, status: r.status, error: r.status === "CONFIRMED" ? null : r.error }))
}

export interface ChannelPrice { unitId: string; channelType: string; listingId: string; currency: string | null; min: number | null; max: number | null }

/** Live price range per channel for the chosen units and nights, for the edit panel. */
export async function channelPrices(unitIds: string[], start: string, end: string): Promise<ChannelPrice[]> {
  const problem = validateEdit({ unitIds, start, end, availability: "open" }, istDay(new Date()))
  if (problem) throw new CalendarEditError(problem)
  const units = await editUnits(unitIds)
  const all = units.flatMap((u) => u.channels.map((c) => ({ unitId: u.id, channel_type: c.channel_type, listing_id: String(c.listing_id), currency: c.currency ?? null })))
  // One channel Hostex can't read must not hide the others.
  const byChannel = await Promise.all([...new Set(all.map((c) => c.channel_type))].map(async (t) => {
    try {
      return [t, await readPrices(all.filter((c) => c.channel_type === t).map(({ channel_type, listing_id }) => ({ channel_type, listing_id })), start, end)] as const
    } catch {
      return [t, () => null] as const
    }
  }))
  const read = new Map<string, (id: string, d: string) => number | null>(byChannel)
  const nights = editNights({ start, end })
  return all.map((c) => {
    const v = nights.map((d) => read.get(c.channel_type)!(c.listing_id, d)).filter((x): x is number => x !== null)
    return { unitId: c.unitId, channelType: c.channel_type, listingId: c.listing_id, currency: c.currency, min: v.length ? Math.min(...v) : null, max: v.length ? Math.max(...v) : null }
  })
}
