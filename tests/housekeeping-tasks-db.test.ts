// Week 9 step 2: checkout to cleaning task, against a real PostgreSQL database. Only WhatsApp, push, the admin
// session and Next's cache are faked; the checkout action, the event bus, its listeners and the cron route are real.
// Needs HOUSEKEEPING_TEST_DATABASE_URL: a scratch LOCAL database with the OS schema and every file in prisma/sql.
// The tests TRUNCATE tables, so any other host is refused. HOUSEKEEPING_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href
const DB_URL = process.env.HOUSEKEEPING_TEST_DATABASE_URL || ""
const skip = !DB_URL && "HOUSEKEEPING_TEST_DATABASE_URL not set"
const SECRET = "housekeeping-test-secret-1234"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const ist = (s: string) => new Date(s + "+05:30")
const CHECKOUT = ist("2026-12-28T11:00:00")
const NOW = ist("2026-12-28T11:15:00")

let prisma: any
let T: typeof import("../lib/housekeeping/checkout-tasks")
let bus: typeof import("../lib/events/bus")
let updateReservationStatus: typeof import("../app/actions/reservations").updateReservationStatus
let GET: (r: Request) => Promise<Response>

const whatsapp: { to: string; template?: string }[] = []
const pushes: unknown[] = []
const events: string[] = []

before(async () => {
  if (skip) return
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(DB_URL).hostname), "refusing to run: not a local database")
  process.env.CRON_SECRET = SECRET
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
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/auth/guard.ts"), { namedExports: { requireAdmin: async () => ({ u: "admin" }) } })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: { sendWhatsAppMessage: async (to: string, _type: string, _text: string, template?: string) => { whatsapp.push({ to, template }); return { success: true, status: "DELIVERED" } } },
  })
  mock.module(mod("lib/notifications/push.ts"), { namedExports: { sendPushToAdmin: async (p: unknown) => { pushes.push(p) } } })
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } })
  T = await import(mod("lib/housekeeping/checkout-tasks.ts"))
  bus = await import(mod("lib/events/bus.ts"))
  const emit = bus.eventBus.emit.bind(bus.eventBus)
  bus.eventBus.emit = async (event: any, payload: any) => { events.push(event); return emit(event, payload) }
  updateReservationStatus = (await import(mod("app/actions/reservations.ts"))).updateReservationStatus
  GET = (await import(mod("app/api/cron/housekeeping/route.ts"))).GET
})

beforeEach(async () => {
  if (skip) return
  process.env.HOUSEKEEPING_START_AT = "2026-12-20"
  for (const list of [whatsapp, pushes, events]) list.length = 0
  await prisma.$executeRawUnsafe('TRUNCATE "HousekeepingTask", "MessageClaim", "WhatsAppMessage", "AdminNotification", "TeamMember", "Reservation", "Guest", "Unit", "Property" CASCADE')
  await prisma.property.create({ data: { id: "p1", name: "Test", slug: "test", address: "-", city: "-", state: "-", country: "IN", phone: "-", email: "t@example.com", timezone: "Asia/Kolkata" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "Unit 1", type: "Studio", floor: "1", capacity: 2, status: "OCCUPIED" } })
  await prisma.guest.create({ data: { id: "g1", name: "Test Guest", phone: "+919000000001" } })
  // A housekeeper who would have been messaged by the old code.
  await prisma.teamMember.create({ data: { id: "t1", name: "Cleaner", phone: "+919000000002", whatsappNumber: "+919000000002", role: "STAFF", department: "Housekeeping", propertyId: "p1" } })
})

after(async () => { if (prisma) await prisma.$disconnect() })

const booking = (id: string, over: object = {}) =>
  prisma.reservation.create({ data: { id, guestId: "g1", unitId: "u1", propertyId: "p1", checkIn: new Date(CHECKOUT.getTime() - DAY), checkOut: CHECKOUT, status: "CHECKED_IN", source: "OTA", totalAmount: 0, ...over } })
const tasks = (where: object = {}) => prisma.housekeepingTask.findMany({ where, orderBy: { dueAt: "asc" } })
const oldTask = () => prisma.housekeepingTask.create({ data: { propertyId: "p1", unitId: "u1", type: "CHECKOUT_CLEAN", scheduledFor: ist("2026-10-16T10:00:00") } })

// ---------- the sweep ----------

test("the sweep creates one unassigned task, due 3 hours after the booked checkout", { skip }, async () => {
  await booking("r1")
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { enabled: true, created: 1, rescheduled: 0, failed: 0 })
  const [task, ...rest] = await tasks()
  assert.equal(rest.length, 0)
  assert.deepEqual(
    [task.reservationId, task.unitId, task.propertyId, task.type, task.status, task.assignedToId, task.overdueAlertedAt],
    ["r1", "u1", "p1", "CHECKOUT_CLEAN", "PENDING", null, null],
  )
  assert.equal(task.scheduledFor.getTime(), CHECKOUT.getTime())
  assert.equal(task.dueAt.getTime(), ist("2026-12-28T14:00:00").getTime())
})

test("confirmed, checked-in and checked-out bookings all get a task", { skip }, async () => {
  for (const status of ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"]) await booking(status, { status })
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 3)
})

test("cancelled, pending and no-show bookings get none", { skip }, async () => {
  for (const status of ["CANCELLED", "PENDING", "NO_SHOW"]) {
    await booking(status, { status })
    assert.deepEqual(await T.ensureCheckoutTask(status, NOW), { outcome: "skipped", reason: "status" })
  }
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 0)
  assert.equal((await tasks()).length, 0)
})

test("nothing is created before the checkout time", { skip }, async () => {
  await booking("r1")
  assert.equal((await T.sweepCheckoutTasks(new Date(CHECKOUT.getTime() - MINUTE))).created, 0)
  assert.equal((await T.sweepCheckoutTasks(CHECKOUT)).created, 1)
})

test("missed runs are made up for within 2 days, not after", { skip }, async () => {
  await booking("recent", { checkOut: new Date(NOW.getTime() - 2 * DAY + MINUTE) })
  await booking("old", { checkOut: new Date(NOW.getTime() - 2 * DAY - MINUTE) })
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 1)
  assert.equal((await tasks())[0].reservationId, "recent")
})

test("the sweep does nothing while HOUSEKEEPING_START_AT is unset or unreadable", { skip }, async () => {
  await booking("r1")
  for (const value of [undefined, "", "tomorrow", "28-12-2026"]) {
    if (value === undefined) delete process.env.HOUSEKEEPING_START_AT
    else process.env.HOUSEKEEPING_START_AT = value
    assert.deepEqual(await T.sweepCheckoutTasks(NOW), { enabled: false, created: 0, rescheduled: 0, failed: 0 }, String(value))
  }
  assert.equal((await tasks()).length, 0)
})

test("checkouts before the start time are left out", { skip }, async () => {
  process.env.HOUSEKEEPING_START_AT = "2026-12-28T11:00:00+05:30"
  await booking("before", { checkOut: new Date(CHECKOUT.getTime() - MINUTE) })
  await booking("first")
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 1)
  assert.equal((await tasks())[0].reservationId, "first")
})

test("a manual booking with only a date is taken as leaving at 12:00", { skip }, async () => {
  await booking("r1", { checkOut: new Date("2026-12-28") })
  assert.equal((await T.sweepCheckoutTasks(ist("2026-12-28T11:59:00"))).created, 0)
  assert.equal((await T.sweepCheckoutTasks(ist("2026-12-28T12:00:00"))).created, 1)
  assert.equal((await tasks())[0].dueAt.getTime(), ist("2026-12-28T15:00:00").getTime())
})

// ---------- no duplicates ----------

test("ten sweeps at the same moment create one task per booking", { skip }, async () => {
  for (const id of ["r1", "r2", "r3"]) await booking(id)
  const runs = await Promise.all(Array.from({ length: 10 }, () => T.sweepCheckoutTasks(NOW)))
  assert.equal(runs.reduce((n, r) => n + r.created, 0), 3)
  assert.equal(runs.reduce((n, r) => n + r.failed, 0), 0)
  assert.deepEqual((await tasks()).map((t: any) => t.reservationId).sort(), ["r1", "r2", "r3"])
})

test("repeated runs change nothing, even after the task is finished", { skip }, async () => {
  await booking("r1")
  await T.sweepCheckoutTasks(NOW)
  const [first] = await tasks()
  for (let i = 1; i <= 5; i++) assert.deepEqual(await T.sweepCheckoutTasks(new Date(NOW.getTime() + i * 15 * MINUTE)), { enabled: true, created: 0, rescheduled: 0, failed: 0 })
  assert.deepEqual(await tasks(), [first])
  await prisma.housekeepingTask.update({ where: { id: first.id }, data: { status: "COMPLETED", completedAt: NOW } })
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 0)
  assert.equal((await tasks()).length, 1)
})

test("back-to-back bookings in one unit get a task each", { skip }, async () => {
  await booking("r1", { checkOut: new Date(CHECKOUT.getTime() - DAY) })
  await booking("r2")
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 2)
  assert.deepEqual((await tasks()).map((t: any) => [t.reservationId, t.unitId]), [["r1", "u1"], ["r2", "u1"]])
})

test("an old open task in the unit neither blocks the new one nor changes", { skip }, async () => {
  const old = await oldTask()
  await booking("r1")
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 1)
  assert.deepEqual(await prisma.housekeepingTask.findUnique({ where: { id: old.id } }), old)
  assert.equal((await tasks()).length, 2)
})

// ---------- extensions ----------

test("an extended booking moves its task, and a later sweep does not add another", { skip }, async () => {
  await booking("r1")
  await T.sweepCheckoutTasks(NOW)
  const [task] = await tasks()
  await prisma.housekeepingTask.update({ where: { id: task.id }, data: { overdueAlertedAt: NOW } })
  const later = new Date(CHECKOUT.getTime() + 2 * DAY)
  await prisma.reservation.update({ where: { id: "r1" }, data: { checkOut: later } })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { enabled: true, created: 0, rescheduled: 1, failed: 0 })
  const [moved, ...rest] = await tasks()
  assert.equal(rest.length, 0)
  assert.deepEqual([moved.id, moved.dueAt.getTime(), moved.scheduledFor.getTime(), moved.overdueAlertedAt], [task.id, later.getTime() + 3 * HOUR, later.getTime(), null])
  assert.deepEqual(await T.sweepCheckoutTasks(new Date(later.getTime() + MINUTE)), { enabled: true, created: 0, rescheduled: 0, failed: 0 })
})

test("a task that was started or finished is not moved", { skip }, async () => {
  for (const [id, data] of Object.entries({ started: { status: "IN_PROGRESS" }, accepted: { status: "ACCEPTED" }, timed: { startedAt: NOW }, done: { status: "COMPLETED" } })) {
    await booking(id)
    await T.ensureCheckoutTask(id, NOW)
    await prisma.housekeepingTask.update({ where: { reservationId: id }, data })
    await prisma.reservation.update({ where: { id }, data: { checkOut: new Date(CHECKOUT.getTime() + DAY) } })
    assert.equal((await T.ensureCheckoutTask(id, NOW)).outcome, "exists", id)
  }
  assert.equal((await T.sweepCheckoutTasks(NOW)).rescheduled, 0)
  for (const t of await tasks()) assert.equal(t.dueAt.getTime(), CHECKOUT.getTime() + 3 * HOUR)
})

// ---------- the sweep touches nothing else ----------

test("the sweep sends nothing, raises no event and leaves bookings and rooms as they were", { skip }, async () => {
  for (const status of ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"]) await booking(status, { status })
  const state = async () => JSON.stringify([await prisma.reservation.findMany({ orderBy: { id: "asc" } }), await prisma.unit.findMany()])
  const was = await state()
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 3)
  assert.equal(await state(), was)
  assert.deepEqual([whatsapp, pushes, events], [[], [], []])
  assert.equal(await prisma.whatsAppMessage.count(), 0)
  assert.equal(await prisma.adminNotification.count(), 0)
})

test("the cron route needs the secret and runs the sweep", { skip }, async () => {
  const real = Date.now()
  await booking("r1", { checkOut: new Date(real - HOUR) })
  process.env.HOUSEKEEPING_START_AT = new Date(real - 2 * HOUR).toISOString()
  const url = "https://os.example.com/api/cron/housekeeping"
  assert.equal((await GET(new Request(url))).status, 401)
  assert.equal((await tasks()).length, 0)
  const res = await GET(new Request(url, { headers: { authorization: "Bearer " + SECRET } }))
  assert.deepEqual(await res.json(), { success: true, enabled: true, created: 1, rescheduled: 0, failed: 0 })
})

// ---------- the staff click (uses the real clock) ----------

test("Check Out Guest creates one task, and neither a second click nor the sweep adds another", { skip }, async () => {
  const leaves = new Date(Date.now() - HOUR)
  await booking("r1", { checkOut: leaves })
  await oldTask()
  assert.deepEqual(await updateReservationStatus("r1", "CHECKED_OUT"), { success: true })
  await updateReservationStatus("r1", "CHECKED_OUT")
  await T.sweepCheckoutTasks()
  const mine = await tasks({ reservationId: "r1" })
  assert.equal(mine.length, 1)
  assert.equal(mine[0].dueAt.getTime(), leaves.getTime() + 3 * HOUR)
  assert.equal(mine[0].assignedToId, null)
  assert.equal((await prisma.unit.findUnique({ where: { id: "u1" } })).status, "DIRTY")
})

test("a click before the booked time still creates the task", { skip }, async () => {
  const leaves = new Date(Date.now() + 2 * HOUR)
  await booking("r1", { checkOut: leaves })
  await updateReservationStatus("r1", "CHECKED_OUT")
  assert.equal((await tasks())[0].dueAt.getTime(), leaves.getTime() + 3 * HOUR)
})

test("a click messages no staff; the guest gets only the thank-you that was already sent before Week 9", { skip }, async () => {
  await booking("r1", { checkOut: new Date(Date.now() - HOUR) })
  await updateReservationStatus("r1", "CHECKED_OUT")
  assert.equal((await tasks()).length, 1)
  assert.deepEqual(whatsapp, [{ to: "+919000000001", template: "post_stay_thank_you" }])
  assert.deepEqual(pushes, [])
})

test("a click and a sweep at the same moment create one task", { skip }, async () => {
  process.env.HOUSEKEEPING_START_AT = new Date(Date.now() - DAY).toISOString()
  await booking("r1", { checkOut: new Date(Date.now() - HOUR) })
  await Promise.all([updateReservationStatus("r1", "CHECKED_OUT"), T.sweepCheckoutTasks(), T.sweepCheckoutTasks()])
  assert.equal((await tasks()).length, 1)
})

// What a click must still do when it creates no task.
async function clickCreatesNothing(label: string) {
  assert.deepEqual(await updateReservationStatus("r1", "CHECKED_OUT"), { success: true }, label)
  assert.equal((await tasks()).length, 0, label)
  assert.equal((await prisma.reservation.findUnique({ where: { id: "r1" } })).status, "CHECKED_OUT", label)
  assert.equal((await prisma.unit.findUnique({ where: { id: "u1" } })).status, "DIRTY", label)
  assert.deepEqual(whatsapp, [{ to: "+919000000001", template: "post_stay_thank_you" }], label)
}

test("a click creates nothing while HOUSEKEEPING_START_AT is unset", { skip }, async () => {
  delete process.env.HOUSEKEEPING_START_AT
  await booking("r1", { checkOut: new Date(Date.now() - HOUR) })
  await clickCreatesNothing("unset")
  assert.deepEqual(await T.ensureCheckoutTask("r1"), { outcome: "skipped", reason: "disabled" })
})

test("a click creates nothing while HOUSEKEEPING_START_AT is unreadable", { skip }, async () => {
  await booking("r1", { checkOut: new Date(Date.now() - HOUR) })
  for (const value of ["", "  ", "true", "tomorrow", "28-12-2026", "2026-13-45"]) {
    process.env.HOUSEKEEPING_START_AT = value
    await clickCreatesNothing(JSON.stringify(value))
    assert.deepEqual(await T.ensureCheckoutTask("r1"), { outcome: "skipped", reason: "disabled" }, value)
  }
})

test("a click creates nothing before a future start, even if the booked checkout is after it", { skip }, async () => {
  process.env.HOUSEKEEPING_START_AT = new Date(Date.now() + DAY).toISOString()
  await booking("r1", { checkOut: new Date(Date.now() - HOUR) })
  await clickCreatesNothing("booked checkout before the start")
  await prisma.reservation.update({ where: { id: "r1" }, data: { checkOut: new Date(Date.now() + 2 * DAY) } })
  await clickCreatesNothing("booked checkout after the start")
  assert.deepEqual(await T.ensureCheckoutTask("r1"), { outcome: "skipped", reason: "before_start" })
})

test("a click after the start creates nothing for a checkout booked before it", { skip }, async () => {
  process.env.HOUSEKEEPING_START_AT = new Date(Date.now() - HOUR).toISOString()
  await booking("r1", { checkOut: new Date(Date.now() - 2 * HOUR) })
  await clickCreatesNothing("booked before the start")
  assert.equal((await T.sweepCheckoutTasks()).created, 0)
})

test("once the start is set, the same click that was ignored creates one task", { skip }, async () => {
  const leaves = new Date(Date.now() - HOUR)
  await booking("r1", { checkOut: leaves })
  delete process.env.HOUSEKEEPING_START_AT
  await clickCreatesNothing("off")
  process.env.HOUSEKEEPING_START_AT = new Date(Date.now() - 2 * HOUR).toISOString()
  await updateReservationStatus("r1", "CHECKED_OUT")
  await updateReservationStatus("r1", "CHECKED_OUT")
  await T.sweepCheckoutTasks()
  const all = await tasks()
  assert.deepEqual(all.map((t: any) => [t.reservationId, t.dueAt.getTime()]), [["r1", leaves.getTime() + 3 * HOUR]])
})

test("switching it off keeps existing tasks: none is lost, repeated or restarted", { skip }, async () => {
  await booking("r1", { checkOut: new Date(Date.now() - HOUR) })
  await updateReservationStatus("r1", "CHECKED_OUT")
  const was = await tasks()
  assert.equal(was.length, 1)
  delete process.env.HOUSEKEEPING_START_AT
  await updateReservationStatus("r1", "CHECKED_OUT")
  assert.equal((await T.ensureCheckoutTask("r1")).outcome, "exists")
  assert.equal((await T.sweepCheckoutTasks()).enabled, false)
  assert.deepEqual(await tasks(), was)
})

test("tidying up a long-past booking does not create a stale task", { skip }, async () => {
  process.env.HOUSEKEEPING_START_AT = "2026-01-01" // so that only the 2-day limit can stop it
  await booking("r1", { checkOut: new Date(Date.now() - 5 * DAY) })
  assert.deepEqual(await updateReservationStatus("r1", "CHECKED_OUT"), { success: true })
  assert.equal((await tasks()).length, 0)
  assert.deepEqual(await T.ensureCheckoutTask("r1"), { outcome: "skipped", reason: "too_old" })
})
