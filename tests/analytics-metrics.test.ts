// Analytics maths, checked against answers worked out by hand.
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  DIRECT, UNNAMED_OTA, behaviour, byChannel, byUnit, byWeekday, channelOf, forward, insights, measure, netOf, periodRange, toStays, trend, usualPace,
  type BookingRow, type UnitInfo,
} from "../lib/analytics/metrics"

const unit = (id: string, from = "2026-01-01", until: string | null = null): UnitInfo => ({ id, name: id, property: "P", propertyId: "p", from, until })
let n = 0
const booking = (unitId: string, a: string, b: string, amount: number, x: Partial<BookingRow> = {}): BookingRow => ({
  id: String(n++), unitId, checkIn: new Date(a + "T08:30:00Z"), checkOut: new Date(b + "T05:30:00Z"), status: "CONFIRMED", amount, source: "OTA", sourceDetail: "Airbnb",
  guestKey: "g" + n, bookedAt: null, cancelledAt: null, gross: null, commission: null, ...x,
})
const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} != ${b}`)
const JAN = { start: "2026-01-01", end: "2026-01-10" }

test("occupancy, ADR and RevPAR; a stay across the edge counts only its nights inside", () => {
  const stays = toStays([booking("a", "2026-01-01", "2026-01-04", 6000), booking("b", "2026-01-09", "2026-01-13", 8000)])
  const c = measure([unit("a"), unit("b")], stays, JAN) // 3 nights at 2000 + 2 nights at 2000, of 20
  assert.deepEqual([c.sold, c.available, c.revenue], [5, 20, 10000])
  near(c.occupancy, 0.25); near(c.adr, 2000); near(c.revpar, 500)
  near(c.occupancy! * c.adr!, c.revpar!)
})

test("two bookings on one unit-night are one night sold, never over 100%", () => {
  const c = measure([unit("a")], toStays([booking("a", "2026-01-01", "2026-01-11", 1000), booking("a", "2026-01-05", "2026-01-06", 500)]), JAN)
  assert.equal(c.occupancy, 1)
  assert.equal(c.revenue, 1500)
})

test("units count only while in the portfolio; nothing available gives no figure, not zero", () => {
  assert.equal(measure([unit("a", "2026-01-06"), unit("b", "2025-01-01", "2026-01-03")], [], JAN).available, 5 + 2)
  assert.deepEqual([measure([], [], JAN).occupancy, measure([], [], JAN).adr], [null, null])
})

test("periods: finished nights only, like-for-like comparison, Indian financial year", () => {
  assert.deepEqual(periodRange("month", "2026-12-31"), { current: { start: "2026-12-01", end: "2026-12-30" }, previous: { start: "2026-11-01", end: "2026-11-30" } })
  assert.deepEqual(periodRange("month", "2026-03-31").previous, { start: "2026-02-01", end: "2026-02-28" })
  assert.deepEqual(periodRange("lastMonth", "2027-01-15"), { current: { start: "2026-12-01", end: "2026-12-31" }, previous: { start: "2026-11-01", end: "2026-11-30" } })
  assert.deepEqual(periodRange("last30", "2026-12-31"), { current: { start: "2026-12-01", end: "2026-12-30" }, previous: { start: "2026-11-01", end: "2026-11-30" } })
  assert.equal(periodRange("fy", "2027-02-10").current.start, "2026-04-01")
  assert.equal(periodRange("fy", "2026-04-02").current.start, "2026-04-01")
  assert.equal(periodRange("custom", "2026-12-31", { start: "2026-12-20", end: "2027-01-20" }).current.end, "2026-12-30")
  const first = periodRange("month", "2027-01-01").current // no night finished yet
  assert.ok(first.end < first.start)
  assert.equal(measure([unit("a")], [], first).available, 0)
})

test("trend pieces add up to the whole", () => {
  const stays = toStays([booking("a", "2026-01-25", "2026-02-05", 11000), booking("a", "2026-04-28", "2026-05-03", 5000)])
  for (const [range, kind] of [[{ start: "2026-01-20", end: "2026-02-10" }, "day"], [{ start: "2026-01-01", end: "2026-03-31" }, "week"], [{ start: "2026-01-15", end: "2026-06-20" }, "month"]] as const) {
    const t = trend([unit("a")], stays, range)
    const all = measure([unit("a")], stays, range)
    assert.equal(t.unit, kind)
    assert.equal(t.points.reduce((s, p) => s + p.sold, 0), all.sold)
    assert.equal(t.points.reduce((s, p) => s + p.available, 0), all.available)
    assert.ok(Math.abs(t.points.reduce((s, p) => s + p.revenue, 0) - all.revenue) < 1e-6)
  }
})

test("channels: names are tidied, and an unnamed OTA is never guessed", () => {
  assert.deepEqual([channelOf("OTA", "Airbnb"), channelOf("Walk-in", "Airbnb"), channelOf("OTA", "Direct"), channelOf("Walk-In", null), channelOf("WALK_IN", "Walk-in"), channelOf("OTA", null)], ["Airbnb", "Airbnb", DIRECT, DIRECT, DIRECT, UNNAMED_OTA])
  const cancelled = toStays([booking("a", "2026-01-08", "2026-01-09", 0, { status: "CANCELLED" })])
  const [air, direct] = byChannel(toStays([booking("a", "2026-01-01", "2026-01-04", 3000), booking("b", "2026-01-01", "2026-01-02", 2000, { source: "DIRECT", sourceDetail: null })]), cancelled, JAN)
  assert.deepEqual([air.channel, air.nights, air.share, air.adr, air.cancelRate], ["Airbnb", 3, 0.75, 1000, 0.5])
  assert.deepEqual([direct.channel, direct.revenueShare, direct.cancelRate], [DIRECT, 0.4, 0])
})

test("net figures use only nights with a known commission, and net RevPAR needs 95% of them", () => {
  const known = booking("a", "2026-01-01", "2026-01-03", 4000, { gross: 4000, commission: 600 })
  const range = JAN
  const all = toStays([known])
  const full = netOf(all, range, measure([unit("a")], all, range))
  assert.deepEqual([full.coverage, full.commission, full.commissionRate, full.netAdr], [1, 600, 0.15, 1700])
  near(full.netRevpar, 340)
  const mixed = toStays([known, booking("a", "2026-01-05", "2026-01-07", 4000)])
  const half = netOf(mixed, range, measure([unit("a")], mixed, range))
  assert.deepEqual([half.coverage, half.netAdr, half.netRevpar], [0.5, 1700, null])
  const thin = toStays([known, booking("a", "2026-01-05", "2026-01-10", 4000)])
  assert.deepEqual(netOf(thin, range, measure([unit("a")], thin, range)), { coverage: 2 / 7, commission: null, commissionRate: null, netAdr: null, netRevpar: null })
})

test("unit index: 100 is the average, and rate and occupancy are told apart", () => {
  const units = [unit("a"), unit("b")]
  const stays = toStays([booking("a", "2026-01-01", "2026-01-07", 18000), booking("b", "2026-01-01", "2026-01-03", 2000)])
  const lines = byUnit(units, stays, JAN, measure(units, stays, JAN))
  assert.deepEqual(lines.map((l) => [l.name, l.revpar, l.index]), [["a", 1800, 180], ["b", 200, 20]])
})

test("weekdays: each available night is counted once on its own day", () => {
  const w = byWeekday([unit("a")], toStays([booking("a", "2026-01-02", "2026-01-04", 4000)]), { start: "2026-01-01", end: "2026-01-14" })
  assert.deepEqual(w.map((d) => d.available), [2, 2, 2, 2, 2, 2, 2])
  assert.deepEqual(w.filter((d) => d.sold).map((d) => [d.day, d.occupancy]), [[5, 0.5], [6, 0.5]]) // Friday and Saturday night
})

test("booking patterns: length of stay, days ahead (India dates), cancellations and returning guests", () => {
  const every = toStays([
    booking("a", "2025-06-01", "2025-06-02", 1, { guestKey: "x" }),
    booking("a", "2026-01-02", "2026-01-03", 1, { guestKey: "x", bookedAt: new Date("2026-01-01T19:00:00Z") }), // 00:30 on 2 Jan in India: same day
    booking("a", "2026-01-05", "2026-01-12", 1, { bookedAt: new Date("2025-12-26T06:00:00Z") }), // 10 days ahead, 7 nights
    booking("b", "2026-01-05", "2026-01-07", 1),
  ])
  const b = behaviour(every, toStays([booking("a", "2026-01-09", "2026-01-10", 0, { status: "CANCELLED" })]), JAN, every)
  assert.deepEqual([b.arrivals, b.leadKnown, b.leadMedian, b.cancelRate, b.repeatStays], [3, 2, 5, 0.25, 1])
  assert.deepEqual(b.los.map((x) => x.count), [1, 1, 0, 1, 0])
  assert.deepEqual(b.lead.map((x) => x.count), [1, 0, 0, 0, 1, 0])
})

test("a guest record shared by many bookings is not a returning guest", () => {
  const same = { guestKey: "shared" }
  const stays = toStays([...["a", "b", "c"].map((u) => booking(u, "2026-01-02", "2026-01-03", 1, same)), booking("a", "2026-01-05", "2026-01-06", 1, same), booking("a", "2026-01-07", "2026-01-08", 1)])
  const b = behaviour(stays, [], JAN, stays)
  assert.deepEqual([b.repeatStays, b.repeatRate, b.sharedStays, b.arrivals], [0, 0, 4, 5])
})

test("looking ahead: on the books, pickup, short gaps, and units that left are ignored", () => {
  const today = "2026-01-10"
  const now = new Date("2026-01-10T06:00:00Z")
  const units = [unit("a"), unit("gone", "2025-01-01", "2026-01-05")]
  const stays = toStays([
    booking("a", "2026-01-08", "2026-01-12", 4000), // two nights still to come
    booking("a", "2026-01-13", "2026-01-15", 4000, { bookedAt: new Date("2026-01-09T06:00:00Z") }),
  ])
  const cancelled = toStays([booking("a", "2026-01-20", "2026-01-23", 0, { status: "CANCELLED", cancelledAt: new Date("2026-01-08T06:00:00Z") })])
  const calendar = ["2026-01-12", "2026-01-15", "2026-01-16", "2026-01-17", "2026-01-18"].map((date) => ({ unitId: "a", date, available: true, price: 1500 }))
  const f = forward(units, stays, cancelled, calendar, today, now)
  assert.deepEqual([f.windows[0].sold, f.windows[0].available], [4, 7])
  assert.deepEqual(f.pickup, { days: 7, nights: 2, revenue: 4000, lostNights: 3 })
  assert.deepEqual(f.gaps, [{ unit: "a", start: "2026-01-12", end: "2026-01-12", price: 1500 }]) // the open run after the 15th is not a gap
  assert.deepEqual(f.soon[2], { date: "2026-01-12", booked: 0, open: 1, closed: 0, avgPrice: 1500 })
})

test("usual pace: only what was booked by the same moment in earlier weeks counts", () => {
  const now = new Date("2026-02-01T06:00:00Z")
  const week = (start: string, before: string, after: string) => [booking("a", start, start.slice(0, 8) + String(+start.slice(8) + 2).padStart(2, "0"), 1, { bookedAt: new Date(before) }), booking("b", start, start.slice(0, 8) + String(+start.slice(8) + 1).padStart(2, "0"), 1, { bookedAt: new Date(after) })]
  const stays = toStays([...week("2026-01-25", "2026-01-25T05:00:00Z", "2026-01-25T07:00:00Z"), ...week("2026-01-18", "2026-01-10T00:00:00Z", "2026-01-19T00:00:00Z")])
  const p = usualPace([unit("a"), unit("b")], stays, "2026-02-01", now)
  assert.equal(p!.weeks, 2)
  near(p!.occupancy, 2 / 14)
  assert.equal(usualPace([unit("a")], toStays([booking("a", "2026-01-25", "2026-01-27", 1)]), "2026-02-01", now), null)
})

test("insights stay quiet on thin data", () => {
  const units = [unit("a")]
  const stays = toStays([booking("a", "2026-01-01", "2026-01-02", 100)])
  const range = { start: "2026-01-01", end: "2026-01-05" }
  const current = measure(units, stays, range)
  const out = insights({ current, units: byUnit(units, stays, range, current), channels: byChannel(stays, [], range), weekdays: byWeekday(units, stays, range), behaviour: behaviour(stays, [], range, stays), forward: forward(units, stays, [], [], "2026-01-06", new Date("2026-01-06T00:00:00Z")) })
  assert.deepEqual(out, [])
})
