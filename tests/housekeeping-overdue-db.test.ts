// Week 9 step 5: overdue cleaning tasks, the one admin alert each gets, and the board. Real PostgreSQL; only WhatsApp,
// push, the admin session and Next's cache are faked.
// Needs HOUSEKEEPING_TEST_DATABASE_URL: a scratch LOCAL database with the OS schema and every file in prisma/sql.
// The tests TRUNCATE tables, so any other host is refused. HOUSEKEEPING_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href
const DB_URL = process.env.HOUSEKEEPING_TEST_DATABASE_URL || ""
const skip = !DB_URL && "HOUSEKEEPING_TEST_DATABASE_URL not set"

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const ist = (s: string) => new Date(s + "+05:30")
const CHECKOUT = ist("2026-12-28T11:00:00")
const NOW = ist("2026-12-28T11:15:00")
const DUE = ist("2026-12-28T14:00:00")
const LATE = ist("2026-12-28T14:10:00")
const SECRET = "housekeeping-overdue-test-secret-0123456789"

let prisma: any
let T: typeof import("../lib/housekeeping/checkout-tasks")
let O: typeof import("../lib/housekeeping/overdue-alerts")
let rules: typeof import("../lib/housekeeping/task-rules")
let GET: (req: Request) => Promise<Response>
let A: typeof import("../app/actions/housekeeping")
let board: () => Promise<any>
let modal: any

const whatsapp: unknown[] = []
const pushes: any[] = []
let pushFails = false

before(async () => {
  if (skip) return
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(DB_URL).hostname), "refusing to run: not a local database")
  delete process.env.FEEDBACK_ENABLED
  if (process.env.HOUSEKEEPING_TEST_PRISMA_WASM === "1") {
    const pg = require("pg")
    const { PrismaPg } = require("@prisma/adapter-pg")
    const { PrismaClient } = require("@prisma/client/wasm")
    prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: DB_URL, max: 10 })) })
  } else {
    const { PrismaClient } = require("@prisma/client")
    prisma = new PrismaClient({ datasourceUrl: DB_URL })
  }
  const session = async () => ({ u: "admin" })
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/auth/guard.ts"), { namedExports: { requireAdmin: session, requireAdminPage: session } })
  mock.module(mod("lib/whatsapp/client.ts"), { namedExports: { sendWhatsAppMessage: async (...m: unknown[]) => { whatsapp.push(m); return { success: true, status: "DELIVERED" } } } })
  mock.module(mod("lib/notifications/push.ts"), { namedExports: { sendPushToAdmin: async (p: unknown) => { pushes.push(p); return pushFails ? 0 : 1 } } })
  mock.module(mod("lib/ai/groq.ts"), { namedExports: { ai: null } })
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } })
  mock.module("next/navigation", {
    namedExports: { useRouter: () => ({ refresh: () => {}, replace: () => {}, push: () => {} }), usePathname: () => "/operations", useSearchParams: () => new URLSearchParams() },
  })
  const plain = ({ children }: any) => createElement("div", null, children)
  mock.module(mod("components/ui/dialog.tsx"), { namedExports: Object.fromEntries(["Dialog", "DialogContent", "DialogHeader", "DialogTitle", "DialogDescription", "DialogFooter", "DialogTrigger"].map((n) => [n, plain])) })
  T = await import(mod("lib/housekeeping/checkout-tasks.ts"))
  O = await import(mod("lib/housekeeping/overdue-alerts.ts"))
  rules = await import(mod("lib/housekeeping/task-rules.ts"))
  GET = (await import(mod("app/api/cron/housekeeping/route.ts"))).GET
  A = await import(mod("app/actions/housekeeping.ts"))
  board = (await import(mod("app/(dashboard)/operations/page.tsx"))).default
  modal = (await import(mod("components/operations/ticket-details-modal.tsx"))).TicketDetailsModal
})

const member = (id: string, propertyId: string, over: object = {}) =>
  prisma.teamMember.create({ data: { id, name: id, phone: "-", whatsappNumber: "+91-test-" + id, role: "STAFF", department: "Housekeeping", propertyId, ...over } })

beforeEach(async () => {
  if (skip) return
  process.env.HOUSEKEEPING_START_AT = "2026-12-20"
  process.env.CRON_SECRET = SECRET
  pushFails = false
  whatsapp.length = pushes.length = 0
  await prisma.$executeRawUnsafe('TRUNCATE "HousekeepingTask", "LongStayBooking", "InventoryItem", "Ticket", "MessageClaim", "WhatsAppMessage", "AdminNotification", "TeamMember", "Reservation", "Guest", "Unit", "Property" CASCADE')
  for (const id of ["wonder", "sariska"]) {
    await prisma.property.create({ data: { id, name: id, slug: id, address: "-", city: "-", state: "-", country: "IN", phone: "-", email: "t@example.com", timezone: "Asia/Kolkata" } })
    for (const n of [1, 2]) await prisma.unit.create({ data: { id: `${id}-${n}`, propertyId: id, name: `${id} room ${n}`, type: "Studio", floor: "1", capacity: 2, status: "DIRTY" } })
  }
  await prisma.guest.create({ data: { id: "g1", name: "Test Guest", phone: "" } })
  await member("cleaner-c", "wonder")
  await member("cleaner-b", "sariska")
  await member("desk", "wonder", { department: "FRONT_DESK" })
  await prisma.inventoryItem.create({ data: { id: "towels", propertyId: "wonder", name: "Towels", category: "LINEN", quantity: 10, unit: "pcs", minThreshold: 0, defaultDeduction: 2 } })
  await prisma.inventoryItem.create({ data: { id: "bulbs", propertyId: "wonder", name: "Bulbs", category: "OTHER", quantity: 10, unit: "pcs", minThreshold: 0, defaultDeduction: 0 } })
  await prisma.inventoryItem.create({ data: { id: "other", propertyId: "sariska", name: "Towels", category: "LINEN", quantity: 10, unit: "pcs", minThreshold: 0, defaultDeduction: 2 } })
})

after(async () => { if (prisma) await prisma.$disconnect() })

const booking = (id: string, unitId = "wonder-1", over: object = {}) =>
  prisma.reservation.create({ data: { id, guestId: "g1", unitId, propertyId: unitId.split("-")[0], checkIn: new Date(CHECKOUT.getTime() - DAY), checkOut: CHECKOUT, status: "CHECKED_OUT", source: "OTA", totalAmount: 0, ...over } })
const taskOf = (reservationId: string) => prisma.housekeepingTask.findUnique({ where: { reservationId } })
const setTask = (reservationId: string, data: object) => prisma.housekeepingTask.update({ where: { reservationId }, data })
const setBooking = (id: string, data: object) => prisma.reservation.update({ where: { id }, data })
const oldTask = (over: object = {}) =>
  prisma.housekeepingTask.create({ data: { propertyId: "wonder", unitId: "wonder-1", assignedToId: "cleaner-c", type: "CHECKOUT_CLEAN", scheduledFor: ist("2026-10-16T10:00:00"), ...over } })
const alerts = () => prisma.adminNotification.findMany({ where: { type: "HOUSEKEEPING_OVERDUE" }, orderBy: { createdAt: "asc" } })
const run = (now = LATE) => O.alertOverdueTasks(now)
const later = (minutes: number) => new Date(LATE.getTime() + minutes * 60_000)
const sent = (overdueAlerted: number, overdueFailed = 0) => ({ overdueAlerted, overdueFailed })
const STARTED = { status: "IN_PROGRESS", startedAt: NOW }
/** A booking whose checkout has its task, due at DUE; optionally started. */
async function cleaning(id = "r1", started = false, unitId = "wonder-1", over: object = {}) {
  await booking(id, unitId, over)
  await T.ensureCheckoutTask(id, NOW)
  if (started) await setTask(id, STARTED)
  return (await taskOf(id)).id as string
}
const cron = () => GET(new Request("https://os.example.com/api/cron/housekeeping", { headers: { authorization: "Bearer " + SECRET } }))

/** Waits until PostgreSQL itself reports a session held up by another one's lock. */
async function blockedQuery(matching: RegExp) {
  for (let i = 0; i < 100; i++) {
    const rows: { query: string }[] = await prisma.$queryRawUnsafe('SELECT query FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0')
    if (rows.some((r) => matching.test(r.query))) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error("nothing is waiting for a lock: " + matching)
}

// ---------- the rule ----------

test("overdue: has a booking, not completed, past its due time; unstarted ones must also match their booking", { skip }, () => {
  const b = { status: "CHECKED_OUT", unitId: "u1", propertyId: "p1", checkOut: CHECKOUT }
  const t = { reservationId: "r1", status: "PENDING", startedAt: null as Date | null, dueAt: DUE, unitId: "u1", propertyId: "p1" }
  const started = { ...t, status: "IN_PROGRESS", startedAt: NOW }
  const at = (ms: number) => new Date(DUE.getTime() + ms)
  assert.deepEqual([-1, 0, 1].map((ms) => rules.isOverdue(t, b, at(ms))), [false, false, true])
  assert.deepEqual([-1, 0, 1].map((ms) => rules.isOverdue(started, b, at(ms))), [false, false, true])
  for (const off of [{ ...t, reservationId: null }, { ...t, status: "COMPLETED" }, { ...started, status: "COMPLETED" }, { ...t, dueAt: null }]) assert.equal(rules.isOverdue(off, b, LATE), false)
  assert.equal(rules.isOverdue(t, null, LATE), false)
  for (const change of [{ status: "CANCELLED" }, { status: "NO_SHOW" }, { unitId: "u2" }, { propertyId: "p2" }, { checkOut: new Date(CHECKOUT.getTime() + DAY) }]) {
    assert.equal(rules.isOverdue(t, { ...b, ...change }, LATE), false, JSON.stringify(change))
    assert.equal(rules.isOverdue(started, { ...b, ...change }, LATE), true, JSON.stringify(change))
  }
  // A manual booking has only a date: out at 12:00, due at 15:00.
  assert.equal(rules.dueTime({ checkOut: new Date("2026-12-28") }).getTime(), ist("2026-12-28T15:00:00").getTime())
})

// ---------- one alert ----------

test("nothing until the due time has passed, then one admin alert that opens the task", { skip }, async () => {
  const id = await cleaning()
  assert.deepEqual(await run(DUE), sent(0))
  assert.deepEqual(await run(new Date(DUE.getTime() + 1)), sent(1))
  const [a, ...more] = await alerts()
  assert.equal(more.length, 0)
  assert.deepEqual([a.severity, a.title, a.href, a.propertyId, a.count, a.readAt], ["ACTION", "Cleaning overdue · wonder room 1", `/operations?ticket=${id}`, "wonder", 1, null])
  assert.match(a.body, /^wonder\. Due 28 Dec, 2:00.pm\. Not started\. Assigned to cleaner-c\.$/i)
  assert.deepEqual(pushes.map((p) => [p.title, p.href]), [[a.title, a.href]])
  assert.deepEqual(whatsapp, [])
})

test("repeated runs stay silent, also after the alert was read or deleted", { skip }, async () => {
  await cleaning()
  await run()
  for (let i = 1; i < 5; i++) assert.deepEqual(await run(new Date(LATE.getTime() + i * HOUR)), sent(0))
  await prisma.adminNotification.updateMany({ data: { readAt: LATE } })
  assert.deepEqual(await run(new Date(LATE.getTime() + DAY)), sent(0))
  await prisma.adminNotification.deleteMany()
  assert.deepEqual(await run(new Date(LATE.getTime() + 2 * DAY)), sent(0))
  assert.equal(pushes.length, 1)
})

test("ten runs at the same moment send one alert per task", { skip }, async () => {
  for (const id of ["a", "b", "c"]) await cleaning(id)
  const all = await Promise.all(Array.from({ length: 10 }, () => run()))
  assert.equal(all.reduce((n, r) => n + r.overdueAlerted, 0), 3)
  assert.equal(all.reduce((n, r) => n + r.overdueFailed, 0), 0)
  assert.equal(new Set((await alerts()).map((a: any) => a.href)).size, 3)
  assert.deepEqual([(await alerts()).length, pushes.length], [3, 3])
})

test("a run that meets another one's unfinished claim waits for it, then sends nothing", { skip }, async () => {
  const id = await cleaning()
  let waiting: Promise<unknown> = Promise.resolve()
  await prisma.$transaction(async (tx: any) => {
    await tx.housekeepingTask.update({ where: { id }, data: { overdueAlertedAt: LATE } })
    waiting = run()
    await blockedQuery(/UPDATE .*"HousekeepingTask"/)
  })
  assert.deepEqual(await waiting, sent(0))
  assert.deepEqual([(await alerts()).length, pushes.length], [0, 0])
})

test("at most ten per run, oldest first; tasks waiting for the sweep use up no place", { skip }, async () => {
  for (let i = 0; i < 13; i++) await cleaning("r" + String(i).padStart(2, "0"), false, "wonder-1", { checkOut: new Date(CHECKOUT.getTime() - (13 - i) * 60_000) })
  for (const id of ["r00", "r01"]) await setBooking(id, { status: "CANCELLED" })
  assert.deepEqual(await run(), sent(10))
  const first = await prisma.housekeepingTask.findMany({ where: { overdueAlertedAt: { not: null } }, orderBy: { dueAt: "asc" } })
  assert.deepEqual(first.map((t: any) => t.reservationId), ["r02", "r03", "r04", "r05", "r06", "r07", "r08", "r09", "r10", "r11"])
  assert.deepEqual(await run(), sent(1))
  assert.deepEqual(await run(), sent(0))
  assert.equal((await alerts()).length, 11)
})

// ---------- failures ----------

test("an alert that cannot be saved leaves no claim, and the next run sends it once", { skip }, async () => {
  await cleaning("bad", false, "wonder-1")
  await cleaning("good", false, "wonder-2")
  await prisma.$executeRawUnsafe(`ALTER TABLE "AdminNotification" ADD CONSTRAINT test_stuck CHECK ("title" NOT LIKE '%room 1')`)
  try {
    assert.deepEqual(await run(), sent(1, 1)) // the other one still goes out
    assert.equal((await taskOf("bad")).overdueAlertedAt, null)
    assert.equal(await prisma.messageClaim.count({ where: { key: { startsWith: "housekeeping_overdue:" } } }), 1)
    assert.deepEqual([(await alerts()).length, pushes.length], [1, 1])
  } finally { await prisma.$executeRawUnsafe('ALTER TABLE "AdminNotification" DROP CONSTRAINT test_stuck') }
  await Promise.all(Array.from({ length: 5 }, () => run()))
  assert.deepEqual([(await alerts()).length, pushes.length], [2, 2])
  assert.deepEqual(await run(), sent(0))
})

test("a phone push that fails is tried again from the same bell alert, until a phone takes it", { skip }, async () => {
  await cleaning()
  pushFails = true
  assert.deepEqual(await run(), sent(1))
  const [saved] = await alerts()
  assert.deepEqual(await run(later(15)), sent(0))
  assert.equal(pushes.length, 2)
  pushFails = false
  assert.deepEqual(await run(later(30)), sent(0))
  assert.equal(pushes.length, 3)
  assert.deepEqual(pushes[2], pushes[0])
  for (const minutes of [45, 60, 75]) await run(later(minutes))
  assert.equal(pushes.length, 3) // delivered: never again
  assert.deepEqual(await alerts(), [saved]) // one bell alert, untouched: not counted up, not renewed
})

test("ten runs at once retry a failed push only once", { skip }, async () => {
  await cleaning()
  pushFails = true
  await run()
  pushFails = false
  await Promise.all(Array.from({ length: 10 }, () => run(later(15))))
  assert.deepEqual([pushes.length, (await alerts()).length], [2, 1])
})

for (const [what, change] of [
  ["the alert was read", () => prisma.adminNotification.updateMany({ data: { readAt: LATE } })],
  ["the task was completed", () => setTask("r1", { status: "COMPLETED", completedAt: LATE })],
  ["the booking was cancelled", () => setBooking("r1", { status: "CANCELLED" })],
  ["the booking was extended", async () => { await setBooking("r1", { checkOut: new Date(CHECKOUT.getTime() + DAY) }); await T.sweepCheckoutTasks(LATE) }],
] as [string, () => Promise<unknown>][]) {
  test(`a failed push is not tried again once ${what}`, { skip }, async () => {
    await cleaning()
    pushFails = true
    await run()
    await change()
    pushFails = false
    await run(later(15))
    assert.deepEqual([pushes.length, (await alerts()).length], [1, 1])
  })
}

test("a failed push is tried for a day, then the alert stays in the bell only", { skip }, async () => {
  await cleaning()
  pushFails = true
  await run()
  await run(later(24 * 60 - 1))
  assert.equal(pushes.length, 2)
  await run(later(24 * 60))
  assert.deepEqual([pushes.length, (await alerts()).length], [2, 1])
})

test("after an extension only the new deadline's alert is pushed, not the old one that failed", { skip }, async () => {
  await cleaning()
  pushFails = true
  await run()
  await setBooking("r1", { checkOut: new Date(CHECKOUT.getTime() + HOUR) })
  await T.sweepCheckoutTasks(LATE)
  pushFails = false
  await run(later(60))
  await run(later(75))
  assert.equal((await alerts()).length, 2)
  assert.deepEqual(pushes.map((p) => /3:00/.test(p.body)), [false, true])
})

test("other alerts are never pushed again from here", { skip }, async () => {
  await cleaning()
  await prisma.adminNotification.create({ data: { type: "SLA_BREACHED", severity: "CRITICAL", title: "Other", groupKey: "sla:x", createdAt: LATE } })
  await run(); await run(later(15))
  assert.deepEqual(pushes.map((p) => p.title), ["Cleaning overdue · wonder room 1"])
})

// ---------- a new deadline ----------

test("an extension allows one alert for the new deadline, and going back to the old one allows none", { skip }, async () => {
  await cleaning()
  await run()
  const later = new Date(CHECKOUT.getTime() + DAY)
  const newDue = DUE.getTime() + DAY
  await setBooking("r1", { checkOut: later })
  assert.deepEqual(await run(), sent(0)) // not corrected yet
  await T.sweepCheckoutTasks(LATE)
  assert.deepEqual([(await taskOf("r1")).dueAt.getTime(), (await taskOf("r1")).overdueAlertedAt], [newDue, null])
  assert.deepEqual(await run(new Date(newDue)), sent(0))
  await Promise.all(Array.from({ length: 5 }, () => run(new Date(newDue + 1))))
  assert.deepEqual([(await alerts()).length, pushes.length], [2, 2])
  assert.deepEqual(await run(new Date(newDue + HOUR)), sent(0))

  await setBooking("r1", { checkOut: CHECKOUT })
  await T.sweepCheckoutTasks(new Date(newDue + HOUR))
  assert.equal((await taskOf("r1")).dueAt.getTime(), DUE.getTime())
  for (let i = 0; i < 3; i++) assert.deepEqual(await run(new Date(newDue + 2 * HOUR)), sent(0))
  assert.equal((await alerts()).length, 2)
})

test("a room change with the same checkout is not a new deadline", { skip }, async () => {
  await cleaning()
  await run()
  await setBooking("r1", { unitId: "wonder-2" })
  await T.sweepCheckoutTasks(LATE)
  assert.equal((await taskOf("r1")).unitId, "wonder-2")
  assert.deepEqual(await run(), sent(0))
  await setBooking("r1", { unitId: "sariska-1", propertyId: "sariska" })
  await T.sweepCheckoutTasks(LATE)
  assert.equal((await taskOf("r1")).assignedToId, "cleaner-b")
  assert.deepEqual(await run(), sent(0))
})

// ---------- booking changes ----------

const CHANGES = [["cancelled", { status: "CANCELLED" }], ["moved", { unitId: "wonder-2" }], ["extended", { checkOut: new Date(CHECKOUT.getTime() + DAY) }]] as const
for (const [what, data] of CHANGES) {
  test(`booking ${what}: an unstarted task raises no alert, a started one does`, { skip }, async () => {
    await cleaning("waiting"); await cleaning("started", true)
    for (const id of ["waiting", "started"]) await setBooking(id, data)
    assert.deepEqual(await run(), sent(1))
    assert.equal((await taskOf("waiting")).overdueAlertedAt, null)
    assert.match((await alerts())[0].body, /Started, not finished/)
  })

  test(`booking being ${what} at the moment of the check: the unstarted task raises no alert`, { skip }, async () => {
    await cleaning()
    let checking: Promise<unknown> = Promise.resolve()
    await prisma.$transaction(async (tx: any) => {
      await tx.reservation.update({ where: { id: "r1" }, data })
      checking = run()
      await blockedQuery(/FROM "Reservation" WHERE "id" = \$1 FOR SHARE/)
    })
    assert.deepEqual(await checking, sent(0))
    assert.deepEqual([(await alerts()).length, (await taskOf("r1")).overdueAlertedAt], [0, null])
  })
}

// ---------- completed and older tasks ----------

test("a completed task is never overdue, also when it is completed at the moment of the check", { skip }, async () => {
  const id = await cleaning("r1", true)
  let checking: Promise<unknown> = Promise.resolve()
  await prisma.$transaction(async (tx: any) => {
    await tx.housekeepingTask.update({ where: { id }, data: { status: "COMPLETED", completedAt: LATE } })
    checking = run()
    await blockedQuery(/UPDATE .*"HousekeepingTask"/)
  })
  assert.deepEqual(await checking, sent(0))
  assert.deepEqual(await run(new Date(LATE.getTime() + DAY)), sent(0))
  assert.equal((await alerts()).length, 0)
})

test("eighteen old tasks get no alert and stay exactly as they are, even with a due time", { skip }, async () => {
  const statuses = ["PENDING", "ACCEPTED", "IN_PROGRESS", "COMPLETED"]
  for (let i = 0; i < 18; i++) await oldTask({ status: statuses[i % 4], dueAt: i % 2 ? DUE : null })
  const all = () => prisma.housekeepingTask.findMany({ orderBy: { id: "asc" } })
  const was = await all()
  await Promise.all(Array.from({ length: 5 }, () => run()))
  assert.equal((await cron()).status, 200)
  assert.deepEqual(await all(), was)
  assert.deepEqual([(await alerts()).length, pushes.length], [0, 0])
})

// ---------- nothing else changes ----------

test("an alert changes no room, booking, stock or ticket, and messages no staff", { skip }, async () => {
  await cleaning("r1"); await cleaning("r2", true, "wonder-2")
  await prisma.ticket.create({ data: { id: "tk", propertyId: "wonder", unitId: "wonder-1", reporterId: "x", reporterType: "TEAM", category: "MAINTENANCE", description: "Fan", priority: "LOW", status: "OPEN", slaDeadline: DUE } })
  const state = async () => [await prisma.unit.findMany({ orderBy: { id: "asc" } }), await prisma.reservation.findMany({ orderBy: { id: "asc" } }), await prisma.inventoryItem.findMany({ orderBy: { id: "asc" } }), await prisma.ticket.findMany()]
  const progress = async () => (await prisma.housekeepingTask.findMany({ orderBy: { id: "asc" } })).map((t: any) => [t.id, t.status, t.assignedToId, t.startedAt, t.completedAt, t.dueAt, t.unitId])
  const [was, tasks] = [await state(), await progress()]
  assert.deepEqual(await run(), sent(2))
  assert.deepEqual([await state(), await progress()], [was, tasks])
  assert.deepEqual(whatsapp, [])
})

test("the cron route alerts only with the secret and a start date, after correcting the deadlines", { skip }, async () => {
  const past = new Date(Date.now() - 5 * HOUR)
  process.env.HOUSEKEEPING_START_AT = new Date(Date.now() - DAY).toISOString()
  for (const id of ["late", "extended"]) { await booking(id, "wonder-1", { checkIn: new Date(past.getTime() - DAY), checkOut: past }); await T.ensureCheckoutTask(id) }
  await setBooking("extended", { checkOut: new Date(Date.now() - HOUR) })
  assert.equal((await GET(new Request("https://os.example.com/api/cron/housekeeping"))).status, 401)
  delete process.env.HOUSEKEEPING_START_AT
  assert.equal((await (await cron()).json()).overdueAlerted, 0)
  assert.equal((await alerts()).length, 0)
  process.env.HOUSEKEEPING_START_AT = new Date(Date.now() - DAY).toISOString()
  const body = await (await cron()).json()
  assert.deepEqual([body.success, body.updated, body.overdueAlerted, body.overdueFailed], [true, 1, 1, 0])
  assert.equal((await (await cron()).json()).overdueAlerted, 0)
  assert.equal((await alerts())[0].href, `/operations?ticket=${(await taskOf("late")).id}`)
})

// ---------- the board (uses the real clock) ----------

const html = async () => renderToStaticMarkup(await board())
const badges = (page: string) => page.split(">OVERDUE<").length - 1
const overdueCount = (page: string) => Number(page.match(/>Overdue<\/p>[\s\S]*?<h2[^>]*>(\d+)<\/h2>/)?.[1])
const details = async (id: string) => {
  const { initialData, teamMembers } = (await board()).props
  return renderToStaticMarkup(createElement(modal, { ticket: initialData.find((c: any) => c.id === id), isOpen: true, onClose: () => {}, teamMembers }))
}

test("the board: badge, shared count and details for overdue cleaning; completing clears them", { skip }, async () => {
  const checkOut = new Date(Date.now() - 5 * HOUR)
  const add = async (id: string, change: object = {}, task: object = {}, over: object = {}) => {
    await booking(id, "wonder-1", { checkIn: new Date(checkOut.getTime() - DAY), checkOut, ...over })
    await T.ensureCheckoutTask(id); await setTask(id, task); await setBooking(id, change)
  }
  await add("late"); await add("started", {}, STARTED); await add("startedGone", { status: "CANCELLED" }, STARTED)
  await add("soon", {}, {}, { checkOut: new Date(Date.now() - HOUR) })
  await add("done", {}, { status: "COMPLETED" }); await add("gone", { status: "CANCELLED" }); await add("moved", { unitId: "wonder-2" }); await add("longer", { checkOut: new Date(Date.now() + DAY) })
  await oldTask({ dueAt: checkOut })
  const cards = Object.fromEntries((await board()).props.initialData.map((c: any) => [c.id, c.slaDeadline]))
  const deadline = async (id: string) => cards[(await taskOf(id)).id]
  for (const id of ["late", "started", "startedGone", "soon"]) assert.ok(await deadline(id), id)
  for (const id of ["done", "gone", "moved", "longer"]) assert.equal(await deadline(id), null, id)
  let page = await html()
  assert.equal(overdueCount(page), 3)
  const perCard = badges(page) / 3 // the board draws each card once per layout
  assert.ok(perCard >= 1 && Number.isInteger(perCard))

  const started = (await taskOf("started")).id
  assert.match(await details(started), /Overdue by /)
  assert.match(await details((await taskOf("soon")).id), /Due in /)
  assert.equal((await A.completeHousekeepingTask(started)).success, true)
  page = await html()
  assert.deepEqual([overdueCount(page), badges(page)], [2, 2 * perCard])
  assert.doesNotMatch(await details(started), /Overdue by |Due in /)
})

test("tickets are overdue exactly as before, and share the count", { skip }, async () => {
  const late = new Date(Date.now() - HOUR)
  const statuses = ["OPEN", "TRIAGED", "ASSIGNED", "ACKNOWLEDGED", "IN_PROGRESS", "ESCALATED", "REOPENED", "RESOLVED", "VERIFIED", "CLOSED"]
  const ticket = (id: string, status: string, slaDeadline: Date) => prisma.ticket.create({ data: { id, status, slaDeadline, propertyId: "wonder", unitId: "wonder-1", reporterId: "x", reporterType: "TEAM", category: "HOUSEKEEPING", description: id, priority: "LOW" } })
  for (const s of statuses) { await ticket("late-" + s, s, late); await ticket("ok-" + s, s, new Date(Date.now() + DAY)) }
  const before = await html()
  assert.equal(overdueCount(before), 7) // all but resolved, verified and closed
  const data = (await board()).props.initialData
  for (const s of statuses) assert.deepEqual(data.find((c: any) => c.id === "late-" + s).slaDeadline, late)
  await booking("r1", "wonder-1", { checkIn: new Date(Date.now() - 2 * DAY), checkOut: new Date(Date.now() - 5 * HOUR) })
  await T.ensureCheckoutTask("r1")
  const page = await html()
  assert.equal(overdueCount(page), 8)
  assert.equal(badges(page) - badges(before), badges(before) / 7)
  assert.deepEqual(await run(new Date()), sent(1)) // the task only: tickets have their own alert
})
