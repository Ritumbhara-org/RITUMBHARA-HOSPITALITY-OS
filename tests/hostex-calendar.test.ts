// Hostex calendar copy: channel choice, date range and the merge of availability + rates. No network, no DB.
// Run with: node --import tsx --experimental-test-module-mocks --test "tests/**/*.test.ts"
import { test, mock, before } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href

mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: {} }, defaultExport: {} })

let cal: typeof import("../lib/hostex/calendar")
before(async () => {
  cal = await import(mod("lib/hostex/calendar.ts"))
})

test("price channel: Airbnb first, then Booking.com, else the first channel; none -> null", () => {
  const p = (...types: string[]) => ({ channels: types.map((t, i) => ({ channel_type: t, listing_id: "L" + i, currency: "INR" })) })
  assert.equal(cal.pickPriceChannel(p("booking.com", "airbnb"))!.channel_type, "airbnb")
  assert.equal(cal.pickPriceChannel(p("agoda", "booking.com"))!.channel_type, "booking.com")
  assert.equal(cal.pickPriceChannel(p("vrbo"))!.channel_type, "vrbo")
  assert.equal(cal.pickPriceChannel({ channels: [] }), null)
})

test("dates: N consecutive IST days from today, across a month end", () => {
  // 2026-12-30 20:00 UTC is already 2026-12-31 in India.
  const d = cal.calendarDates(3, new Date("2026-12-30T20:00:00Z"))
  assert.deepEqual(d, ["2026-12-31", "2027-01-01", "2027-01-02"])
})

test("rows: merge availability and price per night; blocked keeps remarks; unknown stays null", () => {
  const rows = cal.buildCalendarRows({
    properties: [
      { id: 1, channels: [{ channel_type: "airbnb", listing_id: "A1", currency: "INR" }] },
      { id: 2, channels: [] },
    ],
    dates: ["2026-12-10", "2026-12-11"],
    availability: [{ id: 1, availabilities: [{ date: "2026-12-10", available: true }, { date: "2026-12-11", available: false, remarks: "owner stay" }] }],
    listings: [{ listing_id: "A1", calendar: [{ date: "2026-12-10", price: 2499, restrictions: { min_stay_on_arrival: 2 } }] }],
    unitByHostexId: new Map([[1, "unit-1"]]),
  })
  assert.equal(rows.length, 4)
  assert.deepEqual(rows[0], {
    hostexPropertyId: 1, date: "2026-12-10", unitId: "unit-1", available: true, blockRemarks: null,
    price: 2499, currency: "INR", minStay: 2, priceChannel: "airbnb", listingId: "A1",
  })
  assert.equal(rows[1].available, false)
  assert.equal(rows[1].blockRemarks, "owner stay")
  assert.equal(rows[1].price, null)
  assert.equal(rows[2].unitId, null)
  assert.equal(rows[2].available, null)
  assert.equal(rows[2].priceChannel, null)
})

test("read-only: the calendar module never calls a Hostex write helper", async () => {
  const fs = await import("node:fs")
  const src = fs.readFileSync(path.join(root, "lib/hostex/calendar.ts"), "utf8")
  for (const w of ["updateAvailability", "sendConversationMessage", "createWebhook", "hostexRequest"]) assert.ok(!src.includes(w), w)
})
