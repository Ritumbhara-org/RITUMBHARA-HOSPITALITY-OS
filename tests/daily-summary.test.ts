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
import { FakeGoogleSheets, HANDOFF_HEADERS, QUALIFIED_HEADERS, handoffRow, qualifiedRow, sampleSheet } from "./helpers/fake-google-sheets"
import { createGoogleSheetsApi } from "../lib/leads/google-sheets"
import { loadLeads as realLoadLeads } from "../lib/leads/service"
import { dueTime } from "../lib/housekeeping/task-rules"
import { makeTestPrisma, resetDb, TEST_DB_URL } from "./helpers/loyalty-db"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
let language = "en"
let leadsResult: LeadsLoadResult | Error = { ok: false, code: "not_configured", missing: [], fetchedAt: 0 }

mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: {} } })
mock.module(mod("lib/i18n/server.ts"), { namedExports: { getLang: async () => language } })
mock.module(mod("lib/leads/service.ts"), {
  namedExports: { STATUS_HEADER: "Status", loadLeads: async () => { if (leadsResult instanceof Error) throw leadsResult; return leadsResult } },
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

// A cleaning task as the Week 9 sweep makes it: due 3 hours after the booked checkout.
type Booking = { status: string; unitId: string; propertyId: string; checkOut: Date }
function cleaningTask(checkOut: string, over: { task?: object; booking?: Partial<Booking> } = {}) {
  const booked: Booking = { status: "CHECKED_OUT", unitId: "u1", propertyId: "p1", checkOut: ist(checkOut) }
  return {
    reservationId: "r1", status: "PENDING", startedAt: null, dueAt: dueTime(booked), unitId: "u1", propertyId: "p1",
    reservation: { ...booked, ...over.booking }, ...over.task,
  }
}
const oldTask = { ...cleaningTask("2026-10-20 11:00"), reservationId: null, dueAt: null, reservation: null }

type Where = { category?: unknown; status?: unknown; slaDeadline?: unknown; checkIn?: unknown; checkOut?: unknown }
const complaint = (id: string, category = "GUEST_COMPLAINT") => ({ id, category, slaDeadline: ist("2026-12-24 07:00") })
function fakeDb(over: { tickets?: unknown[]; cleaning?: unknown[]; feedback?: { ticketId: string | null }[] | Error; units?: unknown[]; reservations?: Stay[]; longStays?: Stay[]; calendar?: unknown[] | Error } = {}) {
  const asked: { ticket: Where[]; feedback: Where[]; task: Where[]; reservation: Where[] } = { ticket: [], feedback: [], task: [], reservation: [] }
  const db = {
    reservation: { findMany: async (a: { where: Where }) => { asked.reservation.push(a.where); return over.reservations ?? [] } },
    longStayBooking: { findMany: async () => over.longStays ?? [] },
    unit: { findMany: async () => over.units ?? [] },
    hostexCalendarDay: { groupBy: async () => { if (over.calendar instanceof Error) throw over.calendar; return over.calendar ?? [] } },
    ticket: { findMany: async ({ where }: { where: Where }) => { asked.ticket.push(where); return over.tickets ?? [] } },
    feedback: { findMany: async (a: { where: Where }) => { asked.feedback.push(a.where); if (over.feedback instanceof Error) throw over.feedback; return over.feedback ?? [] } },
    housekeepingTask: { findMany: async ({ where }: { where: Where }) => { asked.task.push(where); return over.cleaning ?? [] } },
  }
  return { db: db as never, asked }
}

test("complaints and tasks: only unfinished work is asked for, and the overdue rules are applied", async () => {
  const { getDailySummary } = await load()
  const ticket = (id: string, slaDeadline: string) => ({ id, category: "MAINTENANCE", slaDeadline: ist(slaDeadline) })
  const { db, asked } = fakeDb({ tickets: [complaint("c1"), complaint("c2"), ticket("t1", "2026-12-24 07:59"), ticket("t2", "2026-12-24 08:00"), ticket("t3", "2026-12-25 08:00")], cleaning: [cleaningTask("2026-12-23 11:00"), cleaningTask("2026-12-24 07:00"), oldTask] })
  const s = await getDailySummary(NOW, db)
  assert.equal(s.openComplaints, 2)
  assert.deepEqual(s.pendingTasks, { total: 6, tickets: { total: 3, overdue: 1 }, cleaning: { total: 3, overdue: 1 } })

  const unfinished = { status: { notIn: ["RESOLVED", "VERIFIED", "CLOSED"] } } // so escalated and reopened tickets still count
  assert.deepEqual(asked.ticket, [unfinished])
  assert.deepEqual(asked.feedback, [{ isComplaint: true, ticket: unfinished }]) // the same complaints as the feedback banner
  assert.deepEqual(asked.task, [{ status: { not: "COMPLETED" } }])
})

// The rule itself is isOverdue() in lib/housekeeping/task-rules.ts. An open task always stays in the total.
async function cleaningAt(now: string, ...cleaning: unknown[]) {
  const { getDailySummary } = await load()
  const { pendingTasks } = await getDailySummary(ist(now), fakeDb({ cleaning }).db)
  assert.equal(pendingTasks.total, cleaning.length)
  assert.equal(pendingTasks.cleaning.total, cleaning.length)
  return pendingTasks.cleaning.overdue
}

test("cleaning is overdue the same day, once 3 hours have passed since the booked checkout", async () => {
  const task = cleaningTask("2026-12-24 11:00")
  assert.equal(await cleaningAt("2026-12-24 13:59", task), 0)
  assert.equal(await cleaningAt("2026-12-24 14:00", task), 0)
  assert.equal(await cleaningAt("2026-12-24 14:01", task), 1)
})

test("after a late checkout, midnight alone does not make cleaning overdue", async () => {
  const task = cleaningTask("2026-12-24 22:00")
  assert.equal(await cleaningAt("2026-12-25 00:30", task), 0)
  assert.equal(await cleaningAt("2026-12-25 01:00", task), 0)
  assert.equal(await cleaningAt("2026-12-25 01:01", task), 1)
})

test("a task from before Week 9, without a booking, is counted but never overdue", async () => {
  assert.equal(await cleaningAt("2026-12-24 14:01", oldTask, cleaningTask("2026-12-24 11:00")), 1)
})

test("cleaning not started is not overdue when its booking was cancelled, moved or extended", async () => {
  const next = "2026-12-25 11:00"
  assert.equal(await cleaningAt(next, cleaningTask("2026-12-24 11:00", { booking: { status: "CANCELLED" } })), 0)
  assert.equal(await cleaningAt(next, cleaningTask("2026-12-24 11:00", { booking: { unitId: "u2" } })), 0)
  assert.equal(await cleaningAt(next, cleaningTask("2026-12-24 11:00", { booking: { checkOut: ist("2026-12-26 11:00") } })), 0)
})

test("cleaning already started stays overdue even if its booking was cancelled", async () => {
  const started = { status: "IN_PROGRESS", startedAt: ist("2026-12-24 12:00") }
  assert.equal(await cleaningAt("2026-12-24 14:01", cleaningTask("2026-12-24 11:00", { task: started, booking: { status: "CANCELLED" } })), 1)
})

test("a SAFETY ticket linked to complaint feedback is a complaint, not a task", async () => {
  const { getDailySummary } = await load()
  const s = await getDailySummary(NOW, fakeDb({ tickets: [complaint("s1", "SAFETY")], feedback: [{ ticketId: "s1" }] }).db)
  assert.equal(s.openComplaints, 1)
  assert.deepEqual(s.pendingTasks.tickets, { total: 0, overdue: 0 })
})

test("an ordinary SAFETY ticket stays a task", async () => {
  const { getDailySummary } = await load()
  const s = await getDailySummary(NOW, fakeDb({ tickets: [complaint("s1", "SAFETY"), complaint("s2", "SAFETY")], feedback: [{ ticketId: "s2" }] }).db)
  assert.equal(s.openComplaints, 1)
  assert.deepEqual(s.pendingTasks.tickets, { total: 1, overdue: 1 })
})

test("a ticket is counted once however many times it is referred to", async () => {
  const { splitTickets } = await load()
  const tickets = [complaint("c1"), complaint("s1", "SAFETY"), complaint("m1", "MAINTENANCE")]
  const split = splitTickets(tickets, ["c1", "c1", "s1", "s1", null, "finished-ticket"], NOW)
  assert.deepEqual(split, { complaints: 2, others: { total: 1, overdue: 1 } })
  assert.equal(split.complaints + split.others.total, tickets.length)
})

test("if the feedback cannot be read, complaint tickets still count", async (t) => {
  t.mock.method(console, "error", () => {})
  const { getDailySummary } = await load()
  const s = await getDailySummary(NOW, fakeDb({ tickets: [complaint("c1"), complaint("s1", "SAFETY")], feedback: new Error("no table") }).db)
  assert.equal(s.openComplaints, 1)
  assert.equal(s.pendingTasks.tickets.total, 1)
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
  key: "qualified:" + ++n, kind: "qualified", status: "New", statusText: "New", phone: "+9190000000" + String(10 + n), source: "website", receivedMs: NOW.getTime() - 3 * 86400000, ...over,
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

const sheet = (leads: Lead[]): LeadsLoadResult => ({ ok: true, leads, sheetUrl: "", tabGids: {}, missingTabs: [], columns: { qualified: QUALIFIED_HEADERS, handoff: HANDOFF_HEADERS }, fetchedAt: 0 })

// Through the real Sheet loader, with only Google itself replaced.
async function fromSheet(s: FakeGoogleSheets) {
  const { getNewLeads } = await load()
  return getNewLeads(ist("2026-10-17 12:00"), () => realLoadLeads({
    getConfig: () => ({ ok: true, config: { spreadsheetId: s.spreadsheetId } as never }),
    createApi: () => createGoogleSheetsApi({ spreadsheetId: s.spreadsheetId, tokenSource: s.tokenSource(), fetchImpl: s.fetch }),
    log: () => {},
  }))
}
function renameColumn(s: FakeGoogleSheets, tab: string, from: string, to: string) {
  const cell = s.tabs.get(tab)?.rows[0].find((c) => c.formatted === from)
  assert.ok(cell, from)
  cell.formatted = to
  cell.raw = to
}

test("a Sheet laid out as expected is counted, and really having no leads is zero", async () => {
  assert.deepEqual(await fromSheet(sampleSheet()), { total: 1, last24Hours: 0 })
  assert.deepEqual(await fromSheet(new FakeGoogleSheets().addTab("Qualified Leads", [QUALIFIED_HEADERS]).addTab("Handoffs", [HANDOFF_HEADERS, handoffRow({ "Handoff ID": "H-1", Status: "Lost" })])), { total: 0, last24Hours: 0 })
})

test("one phone number in both tabs is one lead, and guest escalations are left out", async () => {
  const s = new FakeGoogleSheets()
    .addTab("Qualified Leads", [QUALIFIED_HEADERS, qualifiedRow({ "Received (IST)": "2026-10-10 10:00:00", "Lead ID": "L-1", Status: "New", Phone: "'+919000000001", Source: "website" })])
    .addTab("Handoffs", [HANDOFF_HEADERS,
      handoffRow({ "Received (IST)": "2026-10-17 10:00:00", "Handoff ID": "H-1", Status: "New", Phone: "'+919000000001", Source: "whatsapp" }),
      handoffRow({ "Received (IST)": "2026-10-17 10:00:00", "Handoff ID": "H-2", Status: "New", Phone: "'+919000000002", Source: "guest-escalation" })])
  assert.deepEqual(await fromSheet(s), { total: 1, last24Hours: 1 })
})

test("a Sheet that cannot be reached is unavailable, never zero", async (t) => {
  t.mock.method(console, "error", () => {})
  const { getNewLeads } = await load()
  for (const match of ["meta", "get"] as const) {
    for (const status of [403, 404, 429, 500]) {
      const s = sampleSheet()
      s.failAlways = { match, status }
      assert.equal(await fromSheet(s), null, match + " " + status)
    }
  }
  const noAccess = sampleSheet()
  noAccess.failAuth = true
  assert.equal(await fromSheet(noAccess), null)
  assert.equal(await getNewLeads(NOW, async () => ({ ok: false, code: "not_configured", missing: ["LEADS_SHEET_ID"], fetchedAt: 0 })), null)
  assert.equal(await getNewLeads(NOW, async () => { throw new Error("network") }), null)
})

test("a missing tab is unavailable, never zero", async (t) => {
  t.mock.method(console, "error", () => {})
  for (const tab of ["Qualified Leads", "Handoffs"]) {
    const s = sampleSheet()
    s.tabs.delete(tab)
    assert.equal(await fromSheet(s), null, tab)
  }
})

test("a missing or renamed column is unavailable, never zero", async (t) => {
  t.mock.method(console, "error", () => {})
  for (const tab of ["Qualified Leads", "Handoffs"]) {
    for (const column of ["Status", "Phone", "Source", "Received (IST)"]) {
      const s = sampleSheet()
      renameColumn(s, tab, column, column + " old")
      assert.equal(await fromSheet(s), null, tab + ": " + column)
    }
    const emptied = sampleSheet()
    emptied.tabs.get(tab)!.rows = []
    assert.equal(await fromSheet(emptied), null, tab + " with no header row")
  }
})

test("a tab where no status can be read is unavailable, never zero", async (t) => {
  t.mock.method(console, "error", () => {})
  for (const broken of ["#REF!", ""]) {
    const s = sampleSheet()
    for (const row of s.tabs.get("Qualified Leads")!.rows.slice(1)) row[2] = { formatted: broken, raw: broken }
    assert.equal(await fromSheet(s), null, broken)
  }
})

// ---------- refresh on return ----------

async function returning(over: { online?: boolean; reachable?: boolean } = {}) {
  const { createReturnHandler } = await import("../components/dashboard/refresh-on-return")
  const at = { time: 0, visible: true, online: over.online ?? true, reachable: over.reachable ?? true, probes: 0, refreshes: 0 }
  const onReturn = createReturnHandler({
    now: () => at.time, isVisible: () => at.visible, isOnline: () => at.online,
    canReachServer: async () => { at.probes++; return at.reachable },
    refresh: () => { at.refreshes++ },
  })
  return { at, onReturn }
}

test("coming back refreshes once, and not again within a minute", async () => {
  const { at, onReturn } = await returning()
  await onReturn()
  assert.deepEqual([at.probes, at.refreshes], [0, 0]) // just loaded
  at.time = 60_000
  await Promise.all([onReturn(), onReturn()]) // the browser sends both "visible" and "focus"
  await onReturn()
  assert.deepEqual([at.probes, at.refreshes], [1, 1])
  at.time = 120_000
  at.visible = false
  await onReturn()
  assert.deepEqual([at.probes, at.refreshes], [1, 1])
  at.visible = true
  await onReturn()
  assert.deepEqual([at.probes, at.refreshes], [2, 2])
})

test("offline: nothing is requested, and the next return after reconnecting refreshes", async () => {
  const { at, onReturn } = await returning({ online: false })
  at.time = 3_600_000
  await onReturn()
  await onReturn()
  assert.deepEqual([at.probes, at.refreshes], [0, 0])
  at.online = true
  assert.equal(at.refreshes, 0) // reconnecting alone does nothing
  await onReturn()
  assert.deepEqual([at.probes, at.refreshes], [1, 1])
})

test("connected but the server cannot be reached: the page is left alone until it can", async () => {
  const { at, onReturn } = await returning({ reachable: false })
  at.time = 3_600_000
  await onReturn()
  assert.equal(at.refreshes, 0)
  at.reachable = true
  await onReturn()
  assert.equal(at.refreshes, 1)
})

test("the server check is false for a network failure or an error answer, and never throws", async (t) => {
  const { canReachServer } = await import("../components/dashboard/refresh-on-return")
  const answer = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }))
  assert.equal(await canReachServer(), true)
  answer.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  assert.equal(await canReachServer(), false)
  answer.mock.mockImplementation(async () => { throw new TypeError("Failed to fetch") })
  assert.equal(await canReachServer(), false)
})

// ---------- cards ----------

async function render(): Promise<string> {
  const { DailySummarySection } = await import("../components/dashboard/daily-summary")
  const summary = {
    generatedAt: NOW, arrivals: 3, departures: { total: 4, checkedOut: 1 },
    occupancy: { percent: 50, bookedTonight: 5, units: 10, inHouseNow: 2, blockedUnits: 3 },
    openComplaints: 0, pendingTasks: { total: 9, tickets: { total: 5, overdue: 2 }, cleaning: { total: 4, overdue: 3 } },
  }
  const stream = await renderToReadableStream(createElement(DailySummarySection as unknown as (props: { summary: typeof summary }) => ReactElement, { summary }))
  await stream.allReady
  return (await new Response(stream).text()).replace(/<!-- -->/g, "")
}

test("the six cards show their numbers and link to their pages", async () => {
  leadsResult = sheet([lead({ phone: "+919000000001", receivedMs: NOW.getTime() })])
  const html = await render()
  for (const text of ["Daily Management Summary", "Thursday", "Arrivals", "Departures", "Marked checked out: 1", "50%", "5 of 10 units booked tonight",
    "In house now: 2", "Blocked units not counted: 3", "New leads", "1 in the last 24 hours", "Open complaints", "Pending tasks", "Tickets: 5 (2 overdue)", "Cleaning: 4 (3 overdue)"]) {
    assert.ok(html.includes(text), text)
  }
  for (const href of ["/reservations", "/units", "/leads", "/operations"]) assert.ok(html.includes(`href="${href}"`), href)
})

test("a failed Sheet shows Unavailable and leaves the other cards alone", async (t) => {
  t.mock.method(console, "error", () => {})
  leadsResult = new Error("down")
  const html = await render()
  assert.ok(html.includes("Unavailable"))
  assert.ok(html.includes("50%"))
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
    await db.$executeRawUnsafe('TRUNCATE "Feedback", "Ticket", "HousekeepingTask", "LongStayBooking", "HostexCalendarDay" CASCADE')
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
    // Two urgent complaints that share a SAFETY ticket: one still open, one finished. And feedback that is not a complaint.
    const feedback = (id: string, ticketId: string, isComplaint: boolean | null) =>
      db.feedback.create({ data: { source: "PORTAL", externalId: id, propertyId: property.id, text: "x", isComplaint, ticketId } })
    await feedback("f1", (await ticket("SAFETY", "ESCALATED", past)).id, true)
    await feedback("f2", (await ticket("SAFETY", "RESOLVED", past)).id, true)
    await feedback("f3", (await ticket("HOUSEKEEPING", "OPEN", past)).id, false)
    await feedback("f4", (await ticket("HOUSEKEEPING", "OPEN", past)).id, null)
    await ticket("OTHER", "CLOSED", past)
    // Bookings that ended before today, so they only matter to their cleaning tasks.
    const clean = async (checkOut: string, over: { status?: string; booking?: string; old?: boolean; startedAt?: Date } = {}) => {
      const booking = over.old ? null : await book(a.id, stay("2026-12-20 14:00", checkOut, over.booking ?? "CHECKED_OUT"))
      await db.housekeepingTask.create({ data: {
        unitId: a.id, propertyId: property.id, type: "CHECKOUT_CLEAN", status: over.status ?? "PENDING", scheduledFor: ist(checkOut),
        startedAt: over.startedAt ?? null, reservationId: booking?.id ?? null, dueAt: booking ? dueTime(booking) : null,
      } })
    }
    await clean("2026-12-23 11:00") // overdue
    await clean("2026-12-23 11:00", { status: "IN_PROGRESS", startedAt: past, booking: "CANCELLED" }) // started, so still overdue
    await clean("2026-12-23 11:00", { booking: "CANCELLED" })
    await clean("2026-10-20 11:00", { old: true })
    await clean("2026-12-23 11:00", { status: "COMPLETED" })

    assert.ok(closed.id)
    assert.deepEqual(await getDailySummary(NOW, db), {
      generatedAt: NOW,
      arrivals: 1,
      departures: { total: 1, checkedOut: 1 },
      occupancy: { percent: 50, bookedTonight: 1, units: 2, inHouseNow: 0, blockedUnits: 1 },
      openComplaints: 2,
      pendingTasks: { total: 8, tickets: { total: 4, overdue: 3 }, cleaning: { total: 4, overdue: 2 } },
    })
  } finally {
    await db.$disconnect()
  }
})
