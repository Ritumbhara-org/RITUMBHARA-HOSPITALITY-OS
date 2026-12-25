// Compares Hostex with the OS. Pure: no network, no database, changes nothing.
//
// The report names records by the end of their code only ("…v3l1", "OS-dzj2t"). Names, phone numbers, notes and amounts
// are compared here and never put in the report: it only says that they differ.
//
// Hostex documents no check-in or checkout status on a booking. A stay whose booked checkout has passed is therefore
// listed as "departure not confirmed", with what supports it, and never as a Hostex difference.

import type { HostexProperty, HostexReservation } from "@/lib/hostex/client"
import { sameName } from "@/lib/hostex/guest-audit"
import { hostexAmounts, hostexSourceName, istDay, mapHostexStatus } from "@/lib/hostex/map"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import type { PropertyNights } from "./hostex-readonly"
import type { OsBooking, OsSnapshot } from "./os-readonly"

export const DIFFERENCES = [
  "Check-in date", "Checkout date", "Room", "Cancelled in Hostex, active in OS", "Active in Hostex, cancelled in OS",
  "Pending in Hostex, active in OS", "Channel", "Direct or OTA label", "Total", "Paid amount", "Guest count",
  "Guest name", "Guest phone", "Guest phone missing in OS",
] as const
export type Difference = (typeof DIFFERENCES)[number]

export interface Row { ref: string; unit: string; stay: string; note: string }
export interface DiffRow { ref: string; unit: string; stay: string; differences: Difference[] }
export interface UnitNights { unit: string; closed: number; hostexBooked: number; closedWithoutBooking: number; openButBooked: number; osDiffers: number }

export interface Report {
  totals: {
    hostexStays: number; hostexActive: number; hostexCancelled: number; hostexPending: number
    osBookings: number; osWithCode: number; osWithoutCode: number; matched: number; identical: number
    cancelledNeverImported: number
  }
  differenceCounts: { difference: Difference; count: number }[]
  differences: DiffRow[]
  missingInOs: Row[]
  notInHostex: Row[]
  multiRoom: Row[]
  noCode: Row[]
  noCodeWalkInsWithoutMatch: number
  unconfirmedDepartures: Row[]
  sharedGuests: { ref: string; bookings: number; units: number; overlaps: number; hostexNames: number }[]
  mapping: Row[]
  nights: UnitNights[]
}

export interface CompareInput {
  stays: HostexReservation[]
  properties: Pick<HostexProperty, "id">[]
  nights: PropertyNights[]
  os: OsSnapshot
  from: string // checkouts before this day were not read from Hostex
  now: Date
}

const tail = (s: string, n: number) => s.slice(-n)
const hx = (code: string) => "…" + tail(code, 4)
const osRef = (b: Pick<OsBooking, "id" | "hostexReservationCode">) => (b.hostexReservationCode ? hx(b.hostexReservationCode) : "OS-" + tail(b.id, 5))
const isDirect = (s: string | null) => /direct|walk/i.test(s ?? "")
const active = (b: OsBooking) => b.status !== "CANCELLED"
const near = (a: number, b: number) => Math.abs(a - b) <= 1
const phoneOf = (s: string | null | undefined) => normalizePhoneNumber(s || "")

interface Days { in: string; out: string }
const overlaps = (a: Days, b: Days) => a.in < b.out && b.in < a.out
const osDays = (b: OsBooking): Days => ({ in: istDay(b.checkIn), out: istDay(b.checkOut) })
const hxDays = (r: HostexReservation): Days => ({ in: r.check_in_date, out: r.check_out_date })
const span = (d: Days) => `${d.in} to ${d.out}`

function group<T, K>(xs: T[], key: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>()
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x])
  return m
}

function differencesOf(b: OsBooking, r: HostexReservation, propertyId: number | null): Difference[] {
  const out: Difference[] = []
  const add = (when: boolean, d: Difference) => { if (when) out.push(d) }
  const days = osDays(b)
  const status = mapHostexStatus(r.status)
  add(days.in !== r.check_in_date, "Check-in date")
  add(days.out !== r.check_out_date, "Checkout date")
  add(propertyId !== Number(r.property_id), "Room")
  add(status === "CANCELLED" && active(b), "Cancelled in Hostex, active in OS")
  add(status === "CONFIRMED" && !active(b), "Active in Hostex, cancelled in OS")
  add(status === null && active(b), "Pending in Hostex, active in OS")

  const channel = hostexSourceName(r)
  add(channel.toLowerCase() !== (b.sourceDetail ?? "").toLowerCase(), "Channel")
  add(isDirect(channel) !== isDirect(b.source), "Direct or OTA label")

  // Hostex sets the money of a cancelled booking to zero, so it is not compared.
  if (status !== "CANCELLED" && active(b)) {
    const money = hostexAmounts(r)
    add(!near(money.total, b.totalAmount), "Total")
    add(money.paid !== null && (b.paidAmount === null || !near(money.paid, b.paidAmount)), "Paid amount")
    const stored = /^Guests: (\d+)$/m.exec(b.bookingNotes ?? "")?.[1]
    add(Boolean(r.number_of_guests) && Number(stored) !== r.number_of_guests, "Guest count")
  }
  const name = (r.guest_name || "").trim()
  add(name !== "" && sameName(name) !== sameName(b.guest.name), "Guest name")
  const phone = phoneOf(r.guest_phone)
  const osPhone = phoneOf(b.guest.phone)
  add(phone !== "" && osPhone !== "" && phone !== osPhone, "Guest phone")
  add(phone !== "" && osPhone === "", "Guest phone missing in OS")
  return out
}

/** What Hostex holds that could be a booking the OS stores without a Hostex code. */
function findMatch(b: OsBooking, propertyId: number | null, stays: HostexReservation[], linked: Set<string>): { strength: 0 | 1 | 2 | 3; note: string } {
  const d = osDays(b)
  let best: { strength: 0 | 1 | 2 | 3; note: string } = { strength: 0, note: "No match in Hostex" }
  for (const r of stays) {
    const h = hxDays(r)
    if (!overlaps(d, h)) continue
    const sameUnit = Number(r.property_id) === propertyId
    const sameDates = d.in === h.in && d.out === h.out
    const sameGuest = Boolean(r.guest_name && sameName(r.guest_name) === sameName(b.guest.name)) || Boolean(phoneOf(r.guest_phone) && phoneOf(r.guest_phone) === phoneOf(b.guest.phone))
    const sameTotal = b.totalAmount > 0 && near(hostexAmounts(r).total, b.totalAmount)
    const evidence = [sameUnit && "room", sameDates && "dates", sameGuest && "guest", sameTotal && "total"].filter(Boolean)
    const strength = sameDates && (sameGuest || sameTotal) && (sameUnit || (sameGuest && sameTotal)) ? 3 : sameDates && (sameUnit || sameGuest) ? 2 : sameUnit || sameGuest ? 1 : 0
    if (strength <= best.strength) continue
    const word = ["", "Overlap only", "Possible match", "Strong match"][strength]
    const other = linked.has(r.reservation_code) ? ", already linked to another OS booking (possible duplicate)" : ""
    best = { strength, note: `${word}: ${hx(r.reservation_code)}, same ${evidence.join(", ")}${mapHostexStatus(r.status) === "CANCELLED" ? ", cancelled in Hostex" : ""}${other}` }
  }
  return best
}

export function compare({ stays, properties, nights, os, from, now }: CompareInput): Report {
  const today = istDay(now)
  const unitById = new Map(os.units.map((u) => [u.id, u]))
  const unitByProperty = new Map(os.units.filter((u) => u.hostexPropertyId !== null).map((u) => [u.hostexPropertyId as number, u]))
  const unitName = (id: string) => unitById.get(id)?.name ?? "Unknown unit"
  const propertyOf = (b: OsBooking) => unitById.get(b.unitId)?.hostexPropertyId ?? null
  const roomOf = (r: HostexReservation) => unitByProperty.get(Number(r.property_id))?.name ?? `Not linked (Hostex ${r.property_id})`
  const byStart = (a: { stay: string; unit: string }, b: { stay: string; unit: string }) => a.stay.localeCompare(b.stay) || a.unit.localeCompare(b.unit)

  const byCode = group(stays, (r) => String(r.reservation_code))
  const coded = os.bookings.filter((b) => b.hostexReservationCode)
  const linked = new Set(coded.map((b) => b.hostexReservationCode as string))
  const statusOf = (r: HostexReservation) => mapHostexStatus(r.status)
  const live = stays.filter((r) => statusOf(r) === "CONFIRMED")

  const differences: DiffRow[] = []
  const notInHostex: Row[] = []
  const multiRoom: Row[] = []
  const hostexNames = new Map<string, Set<string>>()
  let matched = 0
  for (const b of coded) {
    const code = b.hostexReservationCode as string
    const found = byCode.get(code)
    const where = { ref: hx(code), unit: unitName(b.unitId), stay: span(osDays(b)) }
    if (!found) {
      if (osDays(b).out >= from) notInHostex.push({ ...where, note: `${b.status} in the OS` })
      continue
    }
    matched++
    const own = found.find((r) => Number(r.property_id) === propertyOf(b)) ?? found.find((r) => statusOf(r) === "CONFIRMED") ?? found[0]
    const rooms = found.filter((r) => statusOf(r) === "CONFIRMED")
    if (rooms.length > 1) multiRoom.push({ ...where, note: `${rooms.length} rooms in Hostex, 1 in the OS: ${rooms.map(roomOf).join(", ")}` })
    const d = differencesOf(b, own, propertyOf(b))
    if (d.length) differences.push({ ...where, differences: d })
    if (own.guest_name) hostexNames.set(b.guestId, (hostexNames.get(b.guestId) ?? new Set()).add(sameName(own.guest_name)))
  }

  const unknown = stays.filter((r) => !linked.has(String(r.reservation_code)))
  const missingInOs = unknown
    .filter((r) => statusOf(r) === "CONFIRMED")
    .map((r) => ({ ref: hx(r.reservation_code), unit: roomOf(r), stay: span(hxDays(r)), note: hostexSourceName(r) }))

  // Old bookings without a code, from the first stay Hostex returned: before that there is nothing to compare with.
  const firstStay = stays.reduce((min, r) => (r.check_in_date < min ? r.check_in_date : min), "9999")
  const noCode: Row[] = []
  let noCodeWalkInsWithoutMatch = 0
  for (const b of os.bookings) {
    if (b.hostexReservationCode || !active(b) || osDays(b).out <= firstStay) continue
    const m = findMatch(b, propertyOf(b), stays, linked)
    if (isDirect(b.sourceDetail ?? b.source) && m.strength < 2) noCodeWalkInsWithoutMatch++
    else noCode.push({ ref: osRef(b), unit: unitName(b.unitId), stay: span(osDays(b)), note: m.note })
  }

  const unconfirmedDepartures = os.bookings
    .filter((b) => ["CONFIRMED", "CHECKED_IN"].includes(b.status) && b.checkOut < now)
    .map((b) => {
      const d = osDays(b)
      const own = byCode.get(b.hostexReservationCode ?? "")?.find((r) => statusOf(r) === "CONFIRMED")
      const later = live.some((r) => Number(r.property_id) === propertyOf(b) && r.reservation_code !== b.hostexReservationCode && r.check_in_date >= d.out && r.check_in_date < today)
      const note = own && own.check_out_date > d.out ? `Hostex now has a later checkout: ${own.check_out_date}` : later ? "A later booking in this room has started" : "No supporting evidence"
      return { ref: osRef(b), unit: unitName(b.unitId), stay: span(d), note }
    })

  // One guest in two rooms on the same night, more than once: a number or name shared by many bookings.
  const sharedGuests = [...group(os.bookings.filter(active), (b) => b.guestId)].flatMap(([id, list]) => {
    let pairs = 0
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (list[i].unitId !== list[j].unitId && overlaps(osDays(list[i]), osDays(list[j]))) pairs++
    return pairs > 1 ? [{ ref: "G-" + tail(id, 4), bookings: list.length, units: new Set(list.map((b) => b.unitId)).size, overlaps: pairs, hostexNames: hostexNames.get(id)?.size ?? 0 }] : []
  }).sort((a, b) => b.bookings - a.bookings)

  const known = new Set(properties.map((p) => Number(p.id)))
  const mapping: Row[] = [
    ...properties.filter((p) => !unitByProperty.has(Number(p.id))).map((p) => ({ ref: String(p.id), unit: "–", stay: "", note: "In Hostex, not linked to an OS unit" })),
    ...os.units.filter((u) => u.hostexPropertyId === null).map((u) => ({ ref: "–", unit: u.name, stay: "", note: "OS unit with no Hostex property" })),
    ...os.units.filter((u) => u.hostexPropertyId !== null && !known.has(u.hostexPropertyId)).map((u) => ({ ref: String(u.hostexPropertyId), unit: u.name, stay: "", note: "Linked to a property Hostex does not return" })),
  ]

  const liveByProperty = group(live, (r) => Number(r.property_id))
  const osByUnit = group(os.bookings.filter(active), (b) => b.unitId)
  const nightRows = nights.map((p) => {
    const unit = unitByProperty.get(Number(p.id))
    const row: UnitNights = { unit: unit?.name ?? `Hostex ${p.id}`, closed: 0, hostexBooked: 0, closedWithoutBooking: 0, openButBooked: 0, osDiffers: 0 }
    const covers = (d: Days, night: string) => d.in <= night && d.out > night
    const hostexStays = (liveByProperty.get(Number(p.id)) ?? []).map(hxDays)
    const osStays = (unit ? osByUnit.get(unit.id) ?? [] : []).map(osDays)
    for (const { date, available } of p.availabilities ?? []) {
      const inHostex = hostexStays.some((d) => covers(d, date))
      if (!available) row.closed++
      if (inHostex) row.hostexBooked++
      if (!available && !inHostex) row.closedWithoutBooking++
      if (available && inHostex) row.openButBooked++
      if (inHostex !== osStays.some((d) => covers(d, date))) row.osDiffers++
    }
    return row
  }).sort((a, b) => a.unit.localeCompare(b.unit))

  return {
    totals: {
      hostexStays: stays.length, hostexActive: live.length,
      hostexCancelled: stays.filter((r) => statusOf(r) === "CANCELLED").length, hostexPending: stays.filter((r) => statusOf(r) === null).length,
      osBookings: os.bookings.length, osWithCode: coded.length, osWithoutCode: os.bookings.length - coded.length,
      matched, identical: matched - differences.length, cancelledNeverImported: unknown.filter((r) => statusOf(r) === "CANCELLED").length,
    },
    differenceCounts: DIFFERENCES.map((difference) => ({ difference, count: differences.filter((r) => r.differences.includes(difference)).length })).filter((c) => c.count > 0),
    differences: differences.sort(byStart), missingInOs: missingInOs.sort(byStart), notInHostex: notInHostex.sort(byStart), multiRoom: multiRoom.sort(byStart),
    noCode: noCode.sort(byStart), noCodeWalkInsWithoutMatch, unconfirmedDepartures: unconfirmedDepartures.sort(byStart), sharedGuests, mapping, nights: nightRows,
  }
}
