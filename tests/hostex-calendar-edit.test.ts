// OS calendar: grid, change plan, and the guarded write path to Hostex. Fake Hostex client and fake database.
import { test, mock, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href

process.env.HOSTEX_ACCESS_TOKEN = "test-token"

type Change = Record<string, any>
const db = { changes: [] as Change[], stays: [] as any[], createFails: false, raw: 0 }
const hx = { prices: new Map<string, number>(), avail: new Map<string, boolean>(), reservations: [] as any[], sent: [] as any[], fail: null as Error | null, apply: true }

const matches = (c: Change, w: Change) => Object.entries(w).every(([k, v]) => c[k] === v)
const prisma = {
  unit: {
    findMany: async ({ where }: any) => [{ id: "u1", name: "Studio 1", hostexPropertyId: 1 }, { id: "u2", name: "Studio 2", hostexPropertyId: 2 }].filter((u) => !where?.id?.in || where.id.in.includes(u.id)),
    findUnique: async () => ({ id: "u1" }),
  },
  reservation: { findMany: async () => db.stays },
  longStayBooking: { findMany: async () => [] },
  hostexCalendarDay: { findFirst: async () => ({ hostexPropertyId: 1 }) },
  $executeRaw: async () => { db.raw++; return 1 },
  hostexCalendarChange: {
    count: async ({ where }: any) => db.changes.filter((c) => matches(c, where)).length,
    createMany: async ({ data }: any) => { if (db.createFails) throw new Error("no table"); db.changes.push(...data.map((d: any) => ({ status: "PENDING", error: null, ...d }))) },
    update: async ({ where, data }: any) => Object.assign(db.changes.find((c) => c.id === where.id)!, data),
    findMany: async ({ where }: any) => db.changes.filter((c) => matches(c, where)).map((c) => ({ ...c })),
  },
}
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma }, defaultExport: prisma })

class HostexError extends Error { constructor(m: string, public code: number) { super(m) } }
const nights = (s: string, e: string) => { const o: string[] = []; for (let d = s; d <= e; d = plan.addDays(d, 1)) o.push(d); return o }
mock.module(mod("lib/hostex/client.ts"), {
  namedExports: {
    HostexError,
    hostexConfigured: (env: any = process.env) => Boolean(env.HOSTEX_ACCESS_TOKEN),
    listProperties: async () => [
      { id: 1, title: "S1", channels: [{ channel_type: "airbnb", listing_id: "A1", currency: "INR" }, { channel_type: "agoda", listing_id: "G1", currency: "INR" }] },
      { id: 2, title: "S2", channels: [{ channel_type: "airbnb", listing_id: "A2", currency: "INR" }] },
    ],
    getAvailabilities: async (ids: number[], s: string, e: string) => ids.map((id) => ({ id, availabilities: nights(s, e).map((date) => ({ date, available: hx.avail.get(`${id}|${date}`) ?? true })) })),
    getListingsCalendar: async (ls: any[], s: string, e: string) => ls.map((l) => ({ listing_id: l.listing_id, calendar: nights(s, e).map((date) => ({ date, price: hx.prices.get(`${l.listing_id}|${date}`) ?? 2000 })) })),
    listReservations: async (q: any) => hx.reservations.filter((r) => r.property_id === q.property_id),
    updateListingPrices: async (c: string, id: string, ranges: any[]) => {
      if (hx.fail) throw hx.fail
      hx.sent.push({ c, id, ranges })
      if (hx.apply) for (const r of ranges) for (const d of nights(r.start_date, r.end_date)) hx.prices.set(`${id}|${d}`, r.price)
    },
    updateAvailabilityDates: async (id: number, open: boolean, dates: string[]) => {
      if (hx.fail) throw hx.fail
      hx.sent.push({ id, open, dates })
      if (hx.apply) for (const d of dates) hx.avail.set(`${id}|${d}`, open)
    },
  },
})

let plan: typeof import("../lib/hostex/calendar-plan")
let edit: typeof import("../lib/hostex/calendar-edit")
let live: typeof import("../lib/hostex/calendar-live")
let D: string[] // the next 10 nights in India
before(async () => {
  plan = await import(mod("lib/hostex/calendar-plan.ts"))
  edit = await import(mod("lib/hostex/calendar-edit.ts"))
  live = await import(mod("lib/hostex/calendar-live.ts"))
  const { istDay } = await import(mod("lib/hostex/map.ts"))
  D = Array.from({ length: 10 }, (_, i) => plan.addDays(istDay(new Date()), i))
})
beforeEach(() => {
  process.env.HOSTEX_CALENDAR_EDIT = "true"
  Object.assign(db, { changes: [], stays: [], createFails: false, raw: 0 })
  Object.assign(hx, { prices: new Map(), avail: new Map(), reservations: [], sent: [], fail: null, apply: true })
})
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const apply = async (e: any, n = 1) => edit.applyEdit(e, (await edit.previewEdit(e)).hash, id(n), "admin")

test("dates: ranges join consecutive nights; weekdays filter; impossible dates are refused", () => {
  assert.deepEqual(plan.toRanges(["2027-01-02", "2026-12-31", "2027-01-01", "2027-01-05"]), [{ start: "2026-12-31", end: "2027-01-02" }, { start: "2027-01-05", end: "2027-01-05" }])
  assert.deepEqual(plan.editNights({ start: "2027-01-01", end: "2027-01-10", weekdays: [5, 6] }), ["2027-01-01", "2027-01-02", "2027-01-08", "2027-01-09"])
  assert.equal(plan.isDate("2027-02-30"), false)
})

test("grid: check-out day is free, booked beats closed, booked but open on Hostex is a conflict", () => {
  const stay = { id: "r", unitId: "u", guest: "G", source: "Airbnb", kind: "booking" as const, checkIn: new Date("2027-01-01T08:30:00Z"), checkOut: new Date("2027-01-03T05:30:00Z") }
  const day = (date: string, available: boolean) => ({ unitId: "u", date, available, price: 2000, minStay: 1, blockRemarks: null })
  const [u] = plan.buildGrid({
    units: [{ id: "u", name: "U", property: "P" }], dates: ["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05"], stays: [stay],
    days: [day("2027-01-01", false), day("2027-01-02", true), day("2027-01-03", true), day("2027-01-04", false)],
  })
  assert.deepEqual(u.nights.map((n) => n.state), ["booked", "booked", "open", "closed", "unknown"])
  assert.deepEqual(u.nights.map((n) => n.conflict), [false, true, false, false, false])
})

test("validation: past nights, bad prices, unsupported channels and empty changes are refused", () => {
  const base = { unitIds: ["u1"], start: D[0], end: D[1] }
  const bad = (x: object) => assert.ok(plan.validateEdit({ ...base, ...x }, D[0]), JSON.stringify(x))
  bad({}); bad({ start: plan.addDays(D[0], -1), availability: "open" }); bad({ availability: "maybe" })
  for (const price of [0, 299, 2000.5, 200001, NaN]) bad({ prices: [{ channelType: "airbnb", price }] })
  bad({ prices: [{ channelType: "makemytrip", price: 2000 }] })
  assert.equal(plan.validateEdit({ ...base, prices: [{ channelType: "airbnb", price: 2000 }] }, D[0]), null)
})

test("price: sends only changed nights, stores old values, then confirms by reading back", async () => {
  hx.prices.set(`A1|${D[1]}`, 2500)
  const r = await apply({ unitIds: ["u1"], start: D[0], end: D[2], prices: [{ channelType: "airbnb", price: 2500 }] })
  assert.equal(r.status, "sent")
  assert.deepEqual(hx.sent, [{ c: "airbnb", id: "A1", ranges: [{ start_date: D[0], end_date: D[0], price: 2500 }, { start_date: D[2], end_date: D[2], price: 2500 }] }])
  assert.deepEqual(db.changes[0].oldValue, [{ date: D[0], value: "2000" }, { date: D[2], value: "2000" }])
  assert.equal(db.changes[0].actor, "admin")
  assert.equal((await edit.checkBatch(id(1)))[0].status, "CONFIRMED")
})

test("not confirmed while Hostex still shows the old price", async () => {
  hx.apply = false
  await apply({ unitIds: ["u1"], start: D[0], end: D[0], prices: [{ channelType: "airbnb", price: 2500 }] })
  assert.equal((await edit.checkBatch(id(1)))[0].status, "SENT")
})

test("booked nights are never opened or closed, whether the OS or only Hostex knows the booking", async () => {
  for (const d of D) hx.avail.set(`1|${d}`, false)
  db.stays = [{ id: "r", unitId: "u1", checkIn: new Date(D[1] + "T08:30:00Z"), checkOut: new Date(D[2] + "T05:30:00Z"), source: "OTA", sourceDetail: "Airbnb", guest: { name: "G" } }]
  hx.reservations = [
    { property_id: 1, status: "accepted", check_in_date: D[3], check_out_date: D[4] },
    { property_id: 1, status: "wait_accept", check_in_date: D[5], check_out_date: D[6] },
    { property_id: 1, status: "cancelled", check_in_date: D[4], check_out_date: D[5] },
  ]
  await apply({ unitIds: ["u1"], start: D[0], end: D[6], availability: "open" })
  assert.deepEqual(hx.sent, [{ id: 1, open: true, dates: [D[0], D[2], D[4], D[6]] }])
})

test("if Hostex changes after the review, nothing is sent and the new plan comes back", async () => {
  const e = { unitIds: ["u1"], start: D[0], end: D[0], prices: [{ channelType: "airbnb", price: 2500 }] }
  const { hash } = await edit.previewEdit(e)
  hx.prices.set(`A1|${D[0]}`, 2200)
  const r = await edit.applyEdit(e, hash, id(1), "admin")
  assert.equal(r.status, "changed")
  assert.equal(hx.sent.length + db.changes.length, 0)
})

test("the same batch delivered twice is sent once", async () => {
  hx.apply = false
  const e = { unitIds: ["u1"], start: D[0], end: D[0], prices: [{ channelType: "airbnb", price: 2500 }] }
  await apply(e); await apply(e)
  assert.equal(hx.sent.length, 1)
})

test("nothing is sent when editing is off or the change can't be recorded first", async () => {
  const e = { unitIds: ["u1"], start: D[0], end: D[0], prices: [{ channelType: "airbnb", price: 2500 }] }
  db.createFails = true
  await assert.rejects(apply(e))
  db.createFails = false
  for (const v of [undefined, "false", "1"]) {
    if (v === undefined) delete process.env.HOSTEX_CALENDAR_EDIT
    else process.env.HOSTEX_CALENDAR_EDIT = v
    await assert.rejects(apply(e), /turned off/)
  }
  assert.equal(hx.sent.length, 0)
})

test("a refusal is FAILED; no answer is UNKNOWN and can still be confirmed later", async () => {
  const e = { unitIds: ["u1"], start: D[0], end: D[0], prices: [{ channelType: "airbnb", price: 2500 }] }
  hx.fail = new HostexError("bad", 400)
  assert.deepEqual(await apply(e, 1), { status: "sent", batchId: id(1), failed: 1 })
  assert.equal(db.changes[0].status, "FAILED")
  hx.fail = new Error("timeout")
  await apply(e, 2)
  assert.equal(db.changes[1].status, "UNKNOWN")
  hx.prices.set(`A1|${D[0]}`, 2500)
  assert.equal((await edit.checkBatch(id(2)))[0].status, "CONFIRMED")
})

test("bulk: big changes are flagged and units missing a channel are reported", async () => {
  const { plan: p } = await edit.previewEdit({ unitIds: ["u1", "u2"], start: D[0], end: D[0], prices: [{ channelType: "agoda", price: 3000 }] })
  assert.equal(p.items.length, 1)
  assert.equal(p.items[0].large, true)
  assert.match(p.notes[0], /Studio 2: not listed on agoda/)
})

test("live events: only valid, current dates reach the database", async () => {
  assert.equal(await live.refreshAvailability(1, ["nonsense", "2020-01-01"]), 0)
  assert.equal(await live.refreshListingPrices("airbnb", "A1", "x", "y"), 0)
  assert.equal(db.raw, 0)
  await live.refreshAvailability(1, [D[1]])
  await live.refreshListingPrices("airbnb", "A1", D[0], D[1])
  assert.equal(db.raw, 2)
})
