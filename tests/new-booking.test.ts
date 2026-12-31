// Bookings made in the OS: which units are offered, the save, closing nights on Hostex, and the payout shown.
import { test, mock, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href
process.env.HOSTEX_ACCESS_TOKEN = "test-token"

const UNITS = [
  { id: "u1", name: "Studio 1", type: "Studio", propertyId: "p", hostexPropertyId: 1, property: { name: "P" } },
  { id: "u2", name: "Studio 2", type: "Studio", propertyId: "p", hostexPropertyId: 2, property: { name: "P" } },
  { id: "u3", name: "Retired", type: "Studio", propertyId: "p", hostexPropertyId: 3, property: { name: "P" } }, // no longer on Hostex
  { id: "u4", name: "Off Hostex", type: "Studio", propertyId: "p", hostexPropertyId: null, property: { name: "P" } },
]
const s = { bookings: [] as any[], longStays: [] as any[], guests: [] as any[], created: [] as any[], changes: [] as any[], closed: new Set<string>(), sent: [] as any[], events: [] as string[], bells: 0, hostexDown: false, closeFails: false, raceBooking: null as any }
const byUnit = (rows: any[], w: any) => rows.filter((b) => !w.unitId?.in || w.unitId.in.includes(b.unitId))
const prisma: any = {
  unit: { findMany: async () => UNITS, findUniqueOrThrow: async ({ where }: any) => UNITS.find((u) => u.id === where.id) },
  reservation: { findMany: async ({ where }: any) => byUnit(s.bookings, where), create: async ({ data }: any) => { const b = { id: "new", ...data }; s.created.push(b); return b } },
  longStayBooking: { findMany: async ({ where }: any) => byUnit(s.longStays, where) },
  guest: {
    findMany: async ({ where }: any) => s.guests.filter((g) => g.phone === where.phone),
    findUnique: async ({ where }: any) => s.guests.find((g) => g.id === where.id) ?? null,
    create: async ({ data }: any) => { const g = { id: "g-new", ...data }; s.guests.push(g); return g },
  },
  hostexCalendarChange: { create: async ({ data }: any) => s.changes.push({ ...data }), update: async ({ where, data }: any) => Object.assign(s.changes.find((c) => c.id === where.id), data) },
  $executeRaw: async () => { if (s.raceBooking) s.bookings.push(s.raceBooking); return 1 },
  $transaction: async (fn: any) => fn(prisma),
}
class HostexError extends Error { constructor(m: string, public code: number) { super(m) } }
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma }, defaultExport: prisma })
mock.module(mod("lib/notifications/service.ts"), { namedExports: { notifyAdmin: async () => { s.bells++ } } })
mock.module(mod("lib/events/bus.ts"), { namedExports: { eventBus: { emit: async (e: string) => { s.events.push(e) } } } })
mock.module(mod("lib/hostex/client.ts"), {
  namedExports: {
    HostexError, hostexConfigured: () => true,
    listProperties: async () => { if (s.hostexDown) throw new Error("down"); return [{ id: 1, channels: [] }, { id: 2, channels: [] }] },
    getAvailabilities: async (ids: number[], a: string, b: string) => ids.map((id) => ({ id, availabilities: plan.nightsBetween(a, b).map((date) => ({ date, available: !s.closed.has(`${id}|${date}`) })) })),
    updateAvailabilityDates: async (...a: any[]) => { if (s.closeFails) throw new HostexError("no", 400); s.sent.push(a) },
    getListingsCalendar: async () => [], listReservations: async () => [], updateListingPrices: async () => {},
  },
})

let plan: typeof import("../lib/hostex/calendar-plan")
let nb: typeof import("../lib/reservations/new-booking")
let map: typeof import("../lib/hostex/map")
let D: string[]
before(async () => {
  plan = await import(mod("lib/hostex/calendar-plan.ts"))
  map = await import(mod("lib/hostex/map.ts"))
  nb = await import(mod("lib/reservations/new-booking.ts"))
  D = Array.from({ length: 8 }, (_, i) => plan.addDays(map.istDay(new Date()), i))
})
beforeEach(() => {
  process.env.HOSTEX_CALENDAR_EDIT = "true"
  Object.assign(s, { bookings: [], longStays: [], guests: [], created: [], changes: [], closed: new Set(), sent: [], events: [], bells: 0, hostexDown: false, closeFails: false, raceBooking: null })
})
const stay = (unitId: string, a: string, b: string) => ({ id: "x", unitId, checkIn: new Date(a + "T08:30:00Z"), checkOut: new Date(b + "T05:30:00Z"), source: "OTA", sourceDetail: null, guest: { name: "G" }, guestName: "G" })
const names = async (a: string, b: string) => (await nb.freeUnits(a, b)).map((u) => u.name)
const input = (x: object = {}) => ({ checkIn: D[2], checkOut: D[4], unitId: "u1", newGuest: { name: "Test Guest", phone: "9000000001" }, source: "DIRECT", totalAmount: 5000, ...x })

test("offers only units free in the OS and open on Hostex for every night", async () => {
  assert.deepEqual(await names(D[2], D[4]), ["Off Hostex", "Studio 1", "Studio 2"]) // the retired unit is never offered
  s.bookings = [stay("u1", D[3], D[5])]
  assert.deepEqual(await names(D[2], D[4]), ["Off Hostex", "Studio 2"])
  assert.deepEqual(await names(D[1], D[3]), ["Off Hostex", "Studio 1", "Studio 2"]) // leaves the day the other guest arrives
  assert.deepEqual(await names(D[5], D[6]), ["Off Hostex", "Studio 1", "Studio 2"]) // arrives the day the other guest leaves
  s.longStays = [{ ...stay("u4", D[0], D[7]) }]
  s.closed.add(`2|${D[3]}`)
  assert.deepEqual(await names(D[2], D[4]), [])
})

test("if Hostex can't be read, no unit is offered and nothing is saved", async () => {
  s.hostexDown = true
  await assert.rejects(nb.freeUnits(D[2], D[4]))
  await assert.rejects(nb.createBooking(input(), "admin"))
  assert.equal(s.created.length, 0)
})

test("saving stores India times, closes exactly the booked nights and raises the booking events", async () => {
  const r = await nb.createBooking(input(), "admin")
  assert.equal(r.closedOnHostex, true)
  assert.equal(map.istDay(s.created[0].checkIn), D[2])
  assert.equal(map.istDay(s.created[0].checkOut), D[4])
  assert.deepEqual(s.sent, [[1, false, [D[2], D[3]]]])
  assert.equal(s.changes[0].status, "SENT")
  assert.equal(s.guests[0].phone, "+919000000001")
  assert.deepEqual(s.events, ["BOOKING_CREATED"])
})

test("events for a stay that starts today or tomorrow (India days)", async () => {
  await nb.createBooking(input({ checkIn: D[0], checkOut: D[1] }), "admin")
  await nb.createBooking(input({ checkIn: D[1], checkOut: D[2] }), "admin")
  assert.deepEqual(s.events, ["BOOKING_CREATED", "TODAY_CHECK_IN", "BOOKING_CREATED", "UPCOMING_CHECK_IN"])
})

test("two people saving the same unit: the second is refused", async () => {
  s.raceBooking = stay("u1", D[2], D[3])
  await assert.rejects(nb.createBooking(input(), "admin"), /just booked/)
  assert.equal(s.created.length + s.sent.length + s.events.length, 0)
})

test("if the nights can't be closed, the booking stays, the caller is told and the admin gets a bell", async () => {
  s.closeFails = true
  assert.equal((await nb.createBooking(input(), "admin")).closedOnHostex, false)
  assert.equal(s.created.length, 1)
  assert.equal(s.changes[0].status, "FAILED")
  assert.equal(s.bells, 1)
  delete process.env.HOSTEX_CALENDAR_EDIT
  assert.equal((await nb.createBooking(input(), "admin")).closedOnHostex, false)
  assert.equal(s.bells, 2)
})

test("a known guest is reused only when number and name agree", async () => {
  s.guests = [{ id: "g1", name: "test  guest", phone: "+919000000001" }]
  await nb.createBooking(input(), "admin")
  await nb.createBooking(input({ newGuest: { name: "Someone Else", phone: "9000000001" } }), "admin")
  assert.deepEqual(s.created.map((b) => b.guestId), ["g1", "g-new"])
})

test("bad input is refused before anything is saved", async () => {
  for (const x of [{ checkIn: plan.addDays(D[0], -1) }, { checkOut: D[2] }, { newGuest: { name: "", phone: "9000000001" } }, { newGuest: { name: "A", phone: "123" } }, { totalAmount: NaN }, { totalAmount: -1 }, { source: "X" }, { unitId: "u3" }, { guestId: "nobody" }]) {
    await assert.rejects(nb.createBooking(input(x) as any, "admin"), nb.BookingError, JSON.stringify(x))
  }
  assert.equal(s.created.length, 0)
})

test("net payout: this stay's rate minus commission; an OTA with no commission is not known, never free", () => {
  const p = (channel_type: string, rates: object, custom_channel?: any) => map.hostexPayout({ channel_type, rates, custom_channel } as any)
  assert.deepEqual(p("airbnb", { rate: { amount: 5000 }, commission: { amount: 775.5 }, total_rate: { amount: 9000 }, total_commission: { amount: 1400 } }), { total: 5000, commission: 775.5, net: 4224.5 })
  assert.deepEqual(p("airbnb", { total_rate: { amount: 9000 }, total_commission: { amount: 1400 } }), { total: 9000, commission: 1400, net: 7600 })
  assert.deepEqual(p("agoda", { rate: { amount: 5000 }, commission: { amount: 0 } }), { total: 5000, commission: null, net: null })
  assert.deepEqual(p("hostex_direct", { rate: { amount: 5000 }, commission: { amount: 0 } }, { id: 1, name: "Direct" }), { total: 5000, commission: 0, net: 5000 })
})

test("arrival time: Hostex's hour and minute, midnight included", () => {
  assert.equal(map.hostexTime({ hour: 15, minute: 5 }), "15:05")
  assert.equal(map.hostexTime({ hour: 0, minute: 0 }), "00:00")
  assert.equal(map.hostexTime(null), null)
})
