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
const s = { bookings: [] as any[], longStays: [] as any[], guests: [] as any[], created: [] as any[], changes: [] as any[], closed: new Set<string>(), sent: [] as any[], events: [] as string[], bells: 0, hostexDown: false, closeFails: false, raceBooking: null as any, refuse: null as Error | null, blocksItself: true, hx: [] as any[], cancelled: [] as string[], cancelFails: false }
const byUnit = (rows: any[], w: any) => rows.filter((b) => !w.unitId?.in || w.unitId.in.includes(b.unitId))
const prisma: any = {
  unit: { findMany: async () => UNITS, findUniqueOrThrow: async ({ where }: any) => UNITS.find((u) => u.id === where.id) },
  reservation: { findMany: async ({ where }: any) => byUnit(s.bookings, where), create: async ({ data }: any) => { const b = { id: "new" + s.created.length, hostexReservationCode: null, sourceDetail: null, ...data }; s.created.push(b); return b },
    findUnique: async ({ where }: any) => { const b = s.created.find((x) => x.id === where.id); return b ? { ...b, guest: s.guests.find((g) => g.id === b.guestId) ?? { name: "G", phone: "", email: null }, unit: UNITS.find((u) => u.id === b.unitId) } : null },
    update: async ({ where, data }: any) => Object.assign(s.created.find((x) => x.id === where.id), data) },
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
    getListingsCalendar: async () => [], listReservations: async () => [], getReservation: async (code: string) => s.hx.find((h) => h.reservation_code === code) ?? null,
    listCustomChannels: async () => [{ id: 7, name: "Walk-in" }, { id: 8, name: "Direct" }], listIncomeMethods: async () => [{ id: 1, name: "Cash" }, { id: 2, name: "UPI" }],
    createHostexReservation: async (b: any) => {
      if (s.refuse) throw s.refuse
      const known = s.hx.find((h) => h.channel_id === b.channel_id)
      if (known) return known
      const h = { ...b, reservation_code: "HX" + s.hx.length, status: "accepted" }
      s.hx.push(h)
      if (s.blocksItself) for (const d of plan.nightsBetween(b.check_in_date, plan.addDays(b.check_out_date, -1))) s.closed.add(`${b.property_id}|${d}`)
      return h
    },
    cancelHostexReservation: async (code: string) => { if (s.cancelFails) throw new HostexError("no", 400); s.cancelled.push(code) },
    updateListingPrices: async () => {},
  },
})

let plan: typeof import("../lib/hostex/calendar-plan")
let nb: typeof import("../lib/reservations/new-booking")
let db: typeof import("../lib/hostex/direct-booking")
let map: typeof import("../lib/hostex/map")
let D: string[]
before(async () => {
  plan = await import(mod("lib/hostex/calendar-plan.ts"))
  map = await import(mod("lib/hostex/map.ts"))
  db = await import(mod("lib/hostex/direct-booking.ts"))
  nb = await import(mod("lib/reservations/new-booking.ts"))
  D = Array.from({ length: 8 }, (_, i) => plan.addDays(map.istDay(new Date()), i))
})
beforeEach(() => {
  process.env.HOSTEX_CALENDAR_EDIT = "true"
  Object.assign(s, { bookings: [], longStays: [], guests: [], created: [], changes: [], closed: new Set(), sent: [], events: [], bells: 0, hostexDown: false, closeFails: false, raceBooking: null, refuse: null, blocksItself: true, hx: [], cancelled: [], cancelFails: false })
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

test("saving stores India times and creates the full booking in Hostex, linked to the OS booking", async () => {
  const r = await nb.createBooking(input({ received: 2000, guests: 3, channelId: 8, methodId: 2, notes: "Late arrival", newGuest: { name: "Test Guest", phone: "9000000001", email: "t@example.com" } }), "admin")
  assert.deepEqual([r.hostex, r.problem], ["booked", null])
  assert.equal(map.istDay(s.created[0].checkIn), D[2])
  assert.equal(map.istDay(s.created[0].checkOut), D[4])
  const { reservation_code, status, ...sent } = s.hx[0]
  assert.deepEqual(sent, {
    property_id: 1, custom_channel_id: 8, check_in_date: D[2], check_out_date: D[4], guest_name: "Test Guest", currency: "INR", rate_amount: 5000,
    commission_amount: 0, received_amount: 2000, income_method_id: 2, number_of_guests: 3, email: "t@example.com", mobile: "+919000000001", remarks: "Late arrival", channel_id: "new0",
  })
  assert.equal(status, "accepted")
  assert.equal(s.created[0].hostexReservationCode, reservation_code)
  assert.equal(s.sent.length, 0) // the Hostex booking closes its own nights: no separate block to clean up later
  assert.deepEqual(s.events, ["BOOKING_CREATED"])
})

test("nights are closed separately only if the Hostex booking left them open", async () => {
  s.blocksItself = false
  assert.equal((await nb.createBooking(input(), "admin")).hostex, "booked")
  assert.deepEqual(s.sent, [[1, false, [D[2], D[3]]]])
})

test("if Hostex refuses the booking, its nights are closed; sending again links it without a second booking", async () => {
  s.refuse = new HostexError("Hostex POST /reservations failed: 400 bad mobile", 400)
  const r = await nb.createBooking(input(), "admin")
  assert.equal(r.hostex, "closed_only")
  assert.match(r.problem!, /refused the booking: 400 bad mobile/)
  assert.deepEqual(s.sent, [[1, false, [D[2], D[3]]]])
  s.refuse = null
  assert.equal((await db.sendBookingToHostex("new0")).ok, true)
  s.created[0].hostexReservationCode = null // as if the first answer had been lost
  assert.equal((await db.sendBookingToHostex("new0")).ok, true)
  assert.equal(s.hx.length, 1)
})

test("a cancelled booking is never linked again, and an unknown channel is refused", async () => {
  s.refuse = new Error("timeout")
  await nb.createBooking(input(), "admin")
  s.refuse = null
  s.hx.push({ channel_id: "new0", reservation_code: "HX9", status: "cancelled" })
  assert.equal((await db.sendBookingToHostex("new0")).ok, false)
  assert.equal((await db.sendBookingToHostex("new0", { channelId: 99 })).ok, false)
  assert.equal(s.created[0].hostexReservationCode, null)
})

test("cancelling reaches Hostex only for bookings the OS made there, and stops if Hostex can't cancel", async () => {
  s.hx.push({ reservation_code: "OWN", channel_id: "b1", status: "accepted" }, { reservation_code: "OTA", channel_id: "HMABC", status: "accepted" })
  assert.equal(await db.cancelOwnHostexBooking({ id: "b2", hostexReservationCode: "OTA" }), false)
  assert.equal(await db.cancelOwnHostexBooking({ id: "b3", hostexReservationCode: null }), false)
  assert.equal(await db.cancelOwnHostexBooking({ id: "b1", hostexReservationCode: "OWN" }), true)
  assert.deepEqual(s.cancelled, ["OWN"])
  s.cancelFails = true
  await assert.rejects(db.cancelOwnHostexBooking({ id: "b1", hostexReservationCode: "OWN" }))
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

test("if neither the booking nor the block reaches Hostex, the caller is told and the admin gets a bell", async () => {
  s.closeFails = true
  s.refuse = new HostexError("no", 400)
  assert.equal((await nb.createBooking(input(), "admin")).hostex, "open")
  assert.equal(s.created.length, 1)
  assert.equal(s.changes[0].status, "FAILED")
  assert.equal(s.bells, 1)
  delete process.env.HOSTEX_CALENDAR_EDIT
  assert.equal((await nb.createBooking(input({ unitId: "u2" }), "admin")).hostex, "open")
  assert.deepEqual([s.bells, s.hx.length], [2, 0])
})

test("a known guest is reused only when number and name agree", async () => {
  s.guests = [{ id: "g1", name: "test  guest", phone: "+919000000001" }]
  await nb.createBooking(input(), "admin")
  await nb.createBooking(input({ newGuest: { name: "Someone Else", phone: "9000000001" }, unitId: "u2" }), "admin")
  assert.deepEqual(s.created.map((b) => b.guestId), ["g1", "g-new"])
})

test("bad input is refused before anything is saved", async () => {
  for (const x of [{ checkIn: plan.addDays(D[0], -1) }, { checkOut: D[2] }, { newGuest: { name: "", phone: "9000000001" } }, { newGuest: { name: "A", phone: "123" } }, { totalAmount: NaN }, { totalAmount: -1 }, { source: "X" }, { received: 6000 }, { received: -1 }, { guests: 0 }, { guests: 1.5 }, { unitId: "u3" }, { guestId: "nobody" }]) {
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
