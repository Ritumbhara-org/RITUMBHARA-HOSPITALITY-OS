// Daily Management Summary: the rules behind the six dashboard cards, and how the cards show them.
//
// The last test runs the real queries. It needs a scratch PostgreSQL database with the OS schema in
// LOYALTY_TEST_DATABASE_URL (see tests/helpers/loyalty-db.ts) and is skipped without one. It TRUNCATES tables.
import { mock, test } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { createElement, type ReactElement } from "react"
import { renderToReadableStream } from "react-dom/server"
import type { Lead, LeadsLoadResult } from "../lib/leads/types"
import type { Stay } from "../lib/dashboard/daily-summary"
import { makeTestPrisma, resetDb, TEST_DB_URL } from "./helpers/loyalty-db"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
let language = "en"
let leadsResult: LeadsLoadResult | Error = { ok: false, code: "not_configured", missing: [], fetchedAt: 0 }

mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: {} } })
mock.module(mod("lib/i18n/server.ts"), { namedExports: { getLang: async () => language } })
mock.module(mod("lib/leads/service.ts"), {
  namedExports: { loadLeads: async () => { if (leadsResult instanceof Error) throw leadsResult; return leadsResult } },
})
mock.module("next/navigation", { namedExports: { useRouter: () => ({ refresh: () => {} }) } })

const load = () => import("../lib/dashboard/daily-summary")

const ist = (text: string) => new Date(text.replace(" ", "T") + ":00+05:30")
const NOW = ist("2026-12-24 08:00")
const stay = (checkIn: string, checkOut: string, status = "CONFIRMED", unitId: string | null = "u1"): Stay => ({
  unitId, checkIn: ist(checkIn), checkOut: ist(checkOut), status,
})

// ---------- days ----------

test("the day runs from midnight to midnight in India, whatever the server's own time zone", async () => {
  const { todayIST } = await load()
  const day = { start: new Date("2026-12-23T18:30:00Z"), end: new Date("2026-12-24T18:30:00Z") }
  // 05:29 IST is still the previous date in UTC, which is where the old dashboard showed yesterday.
  for (const t of ["00:00", "00:30", "05:29", "05:30", "08:00", "23:59"]) assert.deepEqual(todayIST(ist("2026-12-24 " + t)), day, t)
  assert.equal(todayIST(ist("2026-12-23 23:59")).end.toISOString(), day.start.toISOString())
  assert.equal(todayIST(ist("2027-01-01 00:10")).start.toISOString(), "2026-12-31T18:30:00.000Z")
})

// ---------- arrivals and departures ----------

test("arrivals: every booking expected today, up to the edges of the day", async () => {
  const { bookingMetrics } = await load()
  const list = [
    stay("2026-12-24 00:00", "2026-12-26 11:00"),
    stay("2026-12-24 14:00", "2026-12-25 11:00", "CHECKED_IN"),
    stay("2026-12-24 23:59", "2026-12-25 11:00", "ARRIVING"),
    stay("2026-12-23 23:59", "2026-12-25 11:00"), // yesterday
    stay("2026-12-25 00:00", "2026-12-26 11:00"), // tomorrow
  ]
  assert.equal(bookingMetrics(list, NOW).arrivals, 3)
  assert.equal(bookingMetrics(list, ist("2026-12-24 00:01")).arrivals, 3)
})

test("departures: all expected today, with the ones marked checked out counted separately", async () => {
  const { bookingMetrics } = await load()
  const list = [
    stay("2026-12-22 14:00", "2026-12-24 11:00", "CHECKED_IN"),
    stay("2026-12-22 14:00", "2026-12-24 11:00", "CONFIRMED"), // never marked checked in
    stay("2026-12-22 14:00", "2026-12-24 11:00", "CHECKED_OUT"),
    stay("2026-12-22 14:00", "2026-12-25 11:00", "CHECKED_IN"),
  ]
  assert.deepEqual(bookingMetrics(list, NOW).departures, { total: 3, checkedOut: 1 })
})

test("cancelled, no-show and pending bookings count nowhere", async () => {
  const { bookingMetrics } = await load()
  const list = ["CANCELLED", "NO_SHOW", "PENDING"].flatMap((s, i) => [
    stay("2026-12-24 14:00", "2026-12-26 11:00", s, "a" + i),
    stay("2026-12-22 14:00", "2026-12-24 11:00", s, "b" + i),
  ])
  assert.deepEqual(bookingMetrics(list, NOW), { arrivals: 0, departures: { total: 0, checkedOut: 0 }, bookedTonight: 0, inHouseNow: 0 })
})

// ---------- occupancy ----------

test("stale statuses do not change occupancy", async () => {
  const { bookingMetrics } = await load()
  const m = bookingMetrics([
    stay("2026-12-10 14:00", "2026-12-12 11:00", "CHECKED_IN", "stale"), // left long ago, never marked out
    stay("2026-12-22 14:00", "2026-12-26 11:00", "CONFIRMED", "missed"), // staying, never marked in
    stay("2026-12-24 14:00", "2026-12-26 11:00", "CONFIRMED", "arriving"),
    stay("2026-12-22 14:00", "2026-12-24 11:00", "CHECKED_IN", "leaving"),
    stay("2026-12-20 14:00", "2026-12-28 11:00", "CHECKED_OUT", "left-early"),
  ], NOW)
  assert.equal(m.bookedTonight, 2) // missed, arriving
  assert.equal(m.inHouseNow, 2) // missed, leaving
})

test("in house now follows the clock; booked tonight does not move during the day", async () => {
  const { bookingMetrics } = await load()
  const list = [stay("2026-12-22 14:00", "2026-12-24 11:00", "CHECKED_IN", "u1"), stay("2026-12-24 14:00", "2026-12-26 11:00", "CONFIRMED", "u1")]
  const inHouse = (t: string) => bookingMetrics(list, ist("2026-12-24 " + t)).inHouseNow
  assert.deepEqual(["10:59", "11:00", "13:59", "14:00"].map(inHouse), [1, 0, 0, 1])
  for (const t of ["00:01", "12:00", "23:59"]) assert.equal(bookingMetrics(list, ist("2026-12-24 " + t)).bookedTonight, 1)
})

test("a unit counts once however many bookings it has, and a stay without a unit is not a unit", async () => {
  const { bookingMetrics } = await load()
  const m = bookingMetrics([
    stay("2026-12-23 14:00", "2026-12-26 11:00", "CHECKED_IN", "u1"),
    stay("2026-12-23 14:00", "2026-12-27 11:00", "CONFIRMED", "u1"),
    stay("2026-12-23 14:00", "2026-12-27 11:00", "CHECKED_IN", null),
  ], NOW)
  assert.equal(m.bookedTonight, 1)
  assert.equal(m.inHouseNow, 1)
})

test("a booking saved with dates only leaves at check-out time, not at 05:30", async () => {
  const { bookingMetrics } = await load()
  const list: Stay[] = [{ unitId: "u1", checkIn: new Date("2026-12-22T00:00:00Z"), checkOut: new Date("2026-12-24T00:00:00Z"), status: "CONFIRMED" }]
  assert.equal(bookingMetrics(list, ist("2026-12-24 08:00")).inHouseNow, 1)
  assert.equal(bookingMetrics(list, ist("2026-12-24 11:30")).inHouseNow, 0)
  assert.equal(bookingMetrics(list, NOW).departures.total, 1)
  assert.equal(bookingMetrics(list, NOW).bookedTonight, 0)
  assert.equal(bookingMetrics(list, ist("2026-12-22 08:00")).arrivals, 1)
})

test("a unit is blocked only with a full closed calendar and no booking", async () => {
  const { blockedUnitIds } = await load()
  const units = ["closed", "open", "booked", "cancelled", "unknown", "old", "unlinked"].map((id, i) => ({ id, hostexPropertyId: id === "unlinked" ? null : i + 1 }))
  const closed = (hostexPropertyId: number, nights = 90) => ({ hostexPropertyId, available: false, nights })
  const calendar = [
    closed(1),
    closed(2, 89), { hostexPropertyId: 2, available: true, nights: 1 },
    closed(3),
    closed(4),
    closed(5, 85), { hostexPropertyId: 5, available: null, nights: 5 },
    closed(6, 5), // the daily copy stopped weeks ago
  ]
  const stays = [stay("2027-02-01 14:00", "2027-02-03 11:00", "CONFIRMED", "booked"), stay("2027-02-01 14:00", "2027-02-03 11:00", "CANCELLED", "cancelled")]
  assert.deepEqual([...blockedUnitIds(units, calendar, stays)].sort(), ["cancelled", "closed"])
  // Before the daily copy runs, the calendar covers one night fewer.
  assert.equal(blockedUnitIds([units[0]], [closed(1, 89)], []).size, 1)
  assert.equal(blockedUnitIds(units, [], stays).size, 0)
})

// ---------- queries (recorded) ----------

type Where = { category?: unknown; status?: unknown; slaDeadline?: unknown; scheduledFor?: unknown; checkIn?: unknown; checkOut?: unknown }
function fakeDb(over: { units?: unknown[]; reservations?: Stay[]; longStays?: Stay[]; calendar?: unknown[] | Error } = {}) {
  const asked: { ticket: Where[]; task: Where[]; reservation: Where[] } = { ticket: [], task: [], reservation: [] }
  const db = {
    reservation: { findMany: async (a: { where: Where }) => { asked.reservation.push(a.where); return over.reservations ?? [] } },
    longStayBooking: { findMany: async () => over.longStays ?? [] },
    unit: { findMany: async () => over.units ?? [] },
    hostexCalendarDay: { groupBy: async () => { if (over.calendar instanceof Error) throw over.calendar; return over.calendar ?? [] } },
    ticket: { count: async ({ where }: { where: Where }) => { asked.ticket.push(where); return where.category === "GUEST_COMPLAINT" ? 2 : where.slaDeadline ? 3 : 7 } },
    housekeepingTask: { count: async ({ where }: { where: Where }) => { asked.task.push(where); return where.scheduledFor ? 4 : 5 } },
  }
  return { db: db as never, asked }
}

test("complaints and tasks: finished work is left out and no ticket is in both numbers", async () => {
  const { getDailySummary } = await load()
  const { db, asked } = fakeDb()
  const s = await getDailySummary(NOW, db)
  assert.equal(s.openComplaints, 2)
  assert.deepEqual(s.pendingTasks, { total: 12, tickets: { total: 7, overdue: 3 }, cleaning: { total: 5, overdue: 4 } })

  const unfinished = { notIn: ["RESOLVED", "VERIFIED", "CLOSED"] } // so escalated and reopened tickets still count
  assert.deepEqual(asked.ticket, [
    { status: unfinished, category: "GUEST_COMPLAINT" },
    { status: unfinished, category: { not: "GUEST_COMPLAINT" } },
    { status: unfinished, category: { not: "GUEST_COMPLAINT" }, slaDeadline: { lt: NOW } },
  ])
  assert.deepEqual(asked.task, [
    { status: { not: "COMPLETED" } },
    { status: { not: "COMPLETED" }, scheduledFor: { lt: ist("2026-12-24 00:00") } },
  ])
})

test("no units: occupancy has no percentage instead of dividing by zero", async () => {
  const { getDailySummary } = await load()
  assert.deepEqual((await getDailySummary(NOW, fakeDb().db)).occupancy, { percent: null, bookedTonight: 0, units: 0, inHouseNow: 0, blockedUnits: 0 })
  const allBlocked = fakeDb({ units: [{ id: "u1", hostexPropertyId: 1 }], calendar: [{ hostexPropertyId: 1, available: false, _count: { _all: 90 } }] })
  assert.deepEqual((await getDailySummary(NOW, allBlocked.db)).occupancy, { percent: null, bookedTonight: 0, units: 0, inHouseNow: 0, blockedUnits: 1 })
})

test("long stays count too, and an unreadable calendar only means every unit is counted", async (t) => {
  t.mock.method(console, "error", () => {})
  const { getDailySummary } = await load()
  const { db } = fakeDb({
    units: [{ id: "u1", hostexPropertyId: 1 }, { id: "u2", hostexPropertyId: null }],
    longStays: [{ unitId: "u2", checkIn: new Date("2026-12-24T00:00:00Z"), checkOut: new Date("2027-01-24T00:00:00Z"), status: "UPCOMING" }],
    calendar: new Error("no table"),
  })
  const s = await getDailySummary(NOW, db)
  assert.equal(s.arrivals, 1)
  assert.deepEqual(s.occupancy, { percent: 50, bookedTonight: 1, units: 2, inHouseNow: 0, blockedUnits: 0 })
})

// ---------- leads ----------

let n = 0
const lead = (over: Partial<Lead>): Lead => ({
  key: "qualified:" + ++n, kind: "qualified", status: "New", phone: "+9190000000" + String(10 + n), source: "website", receivedMs: NOW.getTime() - 3 * 86400000, ...over,
}) as Lead

test("new leads: one per phone number, New only, without guest escalations", async () => {
  const { countNewLeads } = await load()
  const hour = 3600000
  const result = countNewLeads([
    lead({ phone: "+919000000001" }),
    lead({ phone: "090000 00001", kind: "handoff", receivedMs: NOW.getTime() - hour }), // same person, newer
    lead({ phone: "+919000000002", receivedMs: NOW.getTime() - 24 * hour }),
    lead({ phone: "+919000000003", receivedMs: NOW.getTime() - 24 * hour - 1 }),
    lead({ phone: "", receivedMs: null }), lead({ phone: "", receivedMs: null }), // unknown numbers are not merged
    lead({ status: "Contacted", receivedMs: NOW.getTime() }),
    lead({ status: null }),
    lead({ source: " Guest-Escalation ", receivedMs: NOW.getTime() }),
  ], NOW)
  assert.deepEqual(result, { total: 5, last24Hours: 2 })
  assert.deepEqual(countNewLeads([], NOW), { total: 0, last24Hours: 0 })
})

const sheet = (leads: Lead[], missingTabs: string[] = []): LeadsLoadResult => ({ ok: true, leads, sheetUrl: "", tabGids: {}, missingTabs, fetchedAt: 0 })

test("a leads Sheet that cannot be read is unavailable, never zero", async (t) => {
  t.mock.method(console, "error", () => {})
  const { getNewLeads } = await load()
  assert.equal(await getNewLeads(NOW, async () => ({ ok: false, code: "load_failed", message: "x", fetchedAt: 0 })), null)
  assert.equal(await getNewLeads(NOW, async () => ({ ok: false, code: "not_configured", missing: ["LEADS_SHEET_ID"], fetchedAt: 0 })), null)
  assert.equal(await getNewLeads(NOW, async () => { throw new Error("network") }), null)
  assert.equal(await getNewLeads(NOW, async () => sheet([], ["Qualified Leads", "Handoffs"])), null)
  assert.deepEqual(await getNewLeads(NOW, async () => sheet([], ["Handoffs"])), { total: 0, last24Hours: 0 })
})

// ---------- cards ----------

async function render(): Promise<string> {
  const { DailySummarySection } = await import("../components/dashboard/daily-summary")
  const summary = {
    generatedAt: NOW, arrivals: 10, departures: { total: 14, checkedOut: 6 },
    occupancy: { percent: 69, bookedTonight: 11, units: 16, inHouseNow: 1, blockedUnits: 2 },
    openComplaints: 0, pendingTasks: { total: 28, tickets: { total: 10, overdue: 9 }, cleaning: { total: 18, overdue: 18 } },
  }
  const stream = await renderToReadableStream(createElement(DailySummarySection as unknown as (props: { summary: typeof summary }) => ReactElement, { summary }))
  await stream.allReady
  return (await new Response(stream).text()).replace(/<!-- -->/g, "")
}

test("the six cards show their numbers and link to their pages", async () => {
  leadsResult = sheet([lead({ phone: "+919000000001", receivedMs: NOW.getTime() })])
  const html = await render()
  for (const text of ["Daily Management Summary", "Thursday", "Arrivals", "Departures", "Marked checked out: 6", "69%", "11 of 16 units booked tonight",
    "In house now: 1", "Blocked units not counted: 2", "New leads", "1 in the last 24 hours", "Open complaints", "Pending tasks", "Tickets: 10 (9 overdue)", "Cleaning: 18 (18 overdue)"]) {
    assert.ok(html.includes(text), text)
  }
  for (const href of ["/reservations", "/units", "/leads", "/operations"]) assert.ok(html.includes(`href="${href}"`), href)
})

test("a failed Sheet shows Unavailable and leaves the other cards alone", async (t) => {
  t.mock.method(console, "error", () => {})
  leadsResult = new Error("down")
  const html = await render()
  assert.ok(html.includes("Unavailable"))
  assert.ok(html.includes("69%"))
})

test("every label has a Hindi translation", async () => {
  language = "hi"
  leadsResult = sheet([])
  try {
    const visible = (await render()).replace(/<template[\s\S]*?<\/template>|<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ")
    assert.match(visible, /रोज़ का मैनेजमेंट सारांश/)
    assert.doesNotMatch(visible, /[A-Za-z]{3,}/)
  } finally {
    language = "en"
  }
})

// ---------- real database ----------

test("the real queries give the same rules", { skip: !TEST_DB_URL && "LOYALTY_TEST_DATABASE_URL is not set" }, async () => {
  const { getDailySummary } = await load()
  const db = await makeTestPrisma()
  try {
    await resetDb(db)
    await db.$executeRawUnsafe('TRUNCATE "Ticket", "HousekeepingTask", "LongStayBooking", "HostexCalendarDay" CASCADE')
    const property = await db.property.create({ data: { name: "P", slug: "p", address: "", city: "", state: "", country: "", phone: "", email: "", timezone: "Asia/Kolkata" } })
    const guest = await db.guest.create({ data: { name: "Test", phone: "" } })
    const unit = (name: string, hostexPropertyId: number) => db.unit.create({ data: { propertyId: property.id, name, type: "Studio", floor: "1", capacity: 2, hostexPropertyId } })
    const [a, b, closed] = [await unit("A", 1), await unit("B", 2), await unit("Closed", 3)]
    const book = (unitId: string, s: Stay) => db.reservation.create({ data: { ...s, unitId, guestId: guest.id, propertyId: property.id, source: "DIRECT", totalAmount: 0 } })
    await book(a.id, stay("2026-12-22 14:00", "2026-12-24 11:00", "CHECKED_OUT"))
    await book(a.id, stay("2026-12-24 14:00", "2026-12-25 11:00"))
    await book(b.id, stay("2026-12-01 14:00", "2026-12-03 11:00", "CHECKED_IN"))
    await book(b.id, stay("2026-12-24 14:00", "2026-12-25 11:00", "CANCELLED"))
    const nights = Array.from({ length: 95 }, (_, i) => new Date(Date.UTC(2026, 11, 24 + i)))
    // Unit 3 opens again only after the 90 days.
    await db.hostexCalendarDay.createMany({ data: nights.flatMap((date, i) => [{ hostexPropertyId: 2, date, available: true }, { hostexPropertyId: 3, date, available: i >= 90 }]) })
    const ticket = (category: string, status: string, slaDeadline: Date) =>
      db.ticket.create({ data: { propertyId: property.id, reporterId: "x", reporterType: "TEAM", category, status, description: "", priority: "LOW", slaDeadline } })
    const [past, future] = [ist("2026-12-24 07:59"), ist("2026-12-24 08:01")]
    await ticket("GUEST_COMPLAINT", "ESCALATED", past)
    await ticket("GUEST_COMPLAINT", "VERIFIED", past)
    await ticket("MAINTENANCE", "REOPENED", past)
    await ticket("SAFETY", "OPEN", future)
    await ticket("OTHER", "CLOSED", past)
    const clean = (status: string, scheduledFor: Date) => db.housekeepingTask.create({ data: { unitId: a.id, propertyId: property.id, type: "CHECKOUT_CLEAN", status, scheduledFor } })
    await clean("PENDING", ist("2026-12-23 23:59"))
    await clean("IN_PROGRESS", ist("2026-12-24 00:00"))
    await clean("COMPLETED", ist("2026-12-20 12:00"))

    assert.ok(closed.id)
    assert.deepEqual(await getDailySummary(NOW, db), {
      generatedAt: NOW,
      arrivals: 1,
      departures: { total: 1, checkedOut: 1 },
      occupancy: { percent: 50, bookedTonight: 1, units: 2, inHouseNow: 0, blockedUnits: 1 },
      openComplaints: 1,
      pendingTasks: { total: 4, tickets: { total: 2, overdue: 1 }, cleaning: { total: 2, overdue: 1 } },
    })
  } finally {
    await db.$disconnect()
  }
})
