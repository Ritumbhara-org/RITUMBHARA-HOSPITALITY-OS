// Week 9 step 3: who gets a cleaning task, and what happens to it when its booking changes. Real PostgreSQL; only
// WhatsApp, push, the admin session and Next's cache are faked. The board page and staff commands are the real ones.
// Needs HOUSEKEEPING_TEST_DATABASE_URL: a scratch LOCAL database with the OS schema and every file in prisma/sql.
// The tests TRUNCATE tables, so any other host is refused. HOUSEKEEPING_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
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
const none = { enabled: true, created: 0, updated: 0, removed: 0, needsAssignment: 0, deferred: 0, failed: 0 }

let prisma: any
let T: typeof import("../lib/housekeeping/checkout-tasks")
let R: typeof import("../lib/operations/round-robin")
let assign: typeof import("../app/actions/housekeeping").assignHousekeepingTask
let updateReservationStatus: typeof import("../app/actions/reservations").updateReservationStatus
let staffSends: typeof import("../lib/whatsapp/action-handler").handleWhatsAppAction
let bus: typeof import("../lib/events/bus").eventBus
let board: () => Promise<any>
let hostexWebhook: (req: Request) => Promise<Response>
let syncHostexReservations: typeof import("../lib/hostex/sync").syncHostexReservations

// Hostex as the OS sees it: only its HTTP API is faked, the webhook route, sync and events are real.
const HOSTEX_SECRET = "hostex-test-secret"
const hostex = new Map<string, any>()
const afterResponse: Promise<unknown>[] = []
const realFetch = globalThis.fetch

const whatsapp: { to: string; template?: string }[] = []
const pushes: any[] = []
let operations = 0 // database calls made through Prisma
let signedIn = true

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
  const session = async () => { if (!signedIn) throw new Error("Unauthorized"); return { u: "admin" } }
  prisma.$use((params: any, next: any) => { operations++; return next(params) })
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/auth/guard.ts"), { namedExports: { requireAdmin: session, requireAdminPage: session } })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: { sendWhatsAppMessage: async (to: string, _type: string, _text: string, template?: string) => { whatsapp.push({ to, template }); return { success: true, status: "DELIVERED" } } },
  })
  mock.module(mod("lib/notifications/push.ts"), { namedExports: { sendPushToAdmin: async (p: unknown) => { pushes.push(p); return 1 } } })
  mock.module(mod("lib/ai/groq.ts"), { namedExports: { ai: null } })
  Object.assign(process.env, { HOSTEX_ACCESS_TOKEN: "test-token", HOSTEX_WEBHOOK_SECRET: HOSTEX_SECRET })
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input?.url ?? input))
    assert.equal(url.host, "api.hostex.io", "no other address may be called")
    const code = url.searchParams.get("reservation_code")
    const status = url.searchParams.get("status")
    const reservations = [...hostex.values()].filter((r) => (!code || r.reservation_code === code) && (!status || r.status === status))
    return Response.json({ request_id: "t", error_code: 200, error_msg: "Done.", data: { reservations } })
  }) as typeof fetch
  mock.module("next/server", { namedExports: { ...require("next/server"), after: (work: () => Promise<unknown>) => { afterResponse.push(work()) } } })
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } })
  mock.module("next/navigation", {
    namedExports: { useRouter: () => ({ refresh: () => {}, replace: () => {}, push: () => {} }), usePathname: () => "/operations", useSearchParams: () => new URLSearchParams() },
  })
  T = await import(mod("lib/housekeeping/checkout-tasks.ts"))
  R = await import(mod("lib/operations/round-robin.ts"))
  assign = (await import(mod("app/actions/housekeeping.ts"))).assignHousekeepingTask
  updateReservationStatus = (await import(mod("app/actions/reservations.ts"))).updateReservationStatus
  staffSends = (await import(mod("lib/whatsapp/action-handler.ts"))).handleWhatsAppAction
  bus = (await import(mod("lib/events/bus.ts"))).eventBus
  hostexWebhook = (await import(mod("app/api/hostex/webhook/route.ts"))).POST
  syncHostexReservations = (await import(mod("lib/hostex/sync.ts"))).syncHostexReservations
  board = (await import(mod("app/(dashboard)/operations/page.tsx"))).default
})

const member = (id: string, propertyId: string, over: object = {}) =>
  prisma.teamMember.create({ data: { id, name: id, phone: "+9190000" + id.length + "0000", whatsappNumber: "+91-test-" + id, role: "STAFF", department: "Housekeeping", propertyId, ...over } })

// Same shape as the real properties. The numbers are not real ones.
beforeEach(async () => {
  if (skip) return
  process.env.HOUSEKEEPING_START_AT = "2026-12-20"
  signedIn = true
  whatsapp.length = pushes.length = 0
  hostex.clear()
  await prisma.$executeRawUnsafe('TRUNCATE "HousekeepingTask", "HostexWebhookEvent", "SyncLog", "Ticket", "MessageClaim", "WhatsAppMessage", "AdminNotification", "TeamMember", "Reservation", "Guest", "Unit", "Property" CASCADE')
  for (const id of ["ashadeep", "sariska", "wonder"]) {
    await prisma.property.create({ data: { id, name: id, slug: id, address: "-", city: "-", state: "-", country: "IN", phone: "-", email: "t@example.com", timezone: "Asia/Kolkata" } })
    for (const n of [1, 2]) await prisma.unit.create({ data: { id: `${id}-${n}`, propertyId: id, name: `${id} room ${n}`, type: "Studio", floor: "1", capacity: 2 } })
  }
  await prisma.guest.create({ data: { id: "g1", name: "Test Guest", phone: "+919000000001" } })
  await member("cleaner-a", "ashadeep")
  await member("cleaner-b", "sariska", { role: "MANAGER" })
  await member("cleaner-c", "wonder", { role: "MANAGER", department: "HOUSEKEEPING" }) // as the Team form saves it
  for (const p of ["ashadeep", "sariska", "wonder"]) await member("desk-" + p, p, { department: "FRONT_DESK" })
})

after(async () => { globalThis.fetch = realFetch; if (prisma) await prisma.$disconnect() })

const booking = (id: string, unitId: string, over: object = {}) =>
  prisma.reservation.create({ data: { id, guestId: "g1", unitId, propertyId: unitId.split("-")[0], checkIn: new Date(CHECKOUT.getTime() - DAY), checkOut: CHECKOUT, status: "CHECKED_IN", source: "OTA", totalAmount: 0, ...over } })
const taskOf = (reservationId: string) => prisma.housekeepingTask.findUnique({ where: { reservationId } })
const setTask = (reservationId: string, data: object) => prisma.housekeepingTask.update({ where: { reservationId }, data })
const setBooking = (id: string, data: object) => prisma.reservation.update({ where: { id }, data })
const noHousekeeperAt = (propertyId: string) => prisma.teamMember.deleteMany({ where: { propertyId, department: { not: "FRONT_DESK" } } })
const alerts = () => prisma.adminNotification.findMany({ where: { type: "HOUSEKEEPING_UNASSIGNED" } })
const oldTask = (over: object = {}) =>
  prisma.housekeepingTask.create({ data: { propertyId: "wonder", unitId: "wonder-1", assignedToId: "cleaner-c", type: "CHECKOUT_CLEAN", scheduledFor: ist("2026-10-16T10:00:00"), createdAt: ist("2026-10-16T10:00:00"), ...over } })
const cards = async () => Object.fromEntries((await board()).props.initialData.map((c: any) => [c.id, c]))

// ---------- who gets it ----------

test("each property's task goes to its own housekeeper", { skip }, async () => {
  for (const p of ["ashadeep", "sariska", "wonder"]) await booking(p, p + "-1")
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, created: 3 })
  assert.equal((await taskOf("ashadeep")).assignedToId, "cleaner-a")
  assert.equal((await taskOf("sariska")).assignedToId, "cleaner-b")
  assert.equal((await taskOf("wonder")).assignedToId, "cleaner-c")
  assert.deepEqual([whatsapp, pushes, await alerts()], [[], [], []])
})

test("front desk, inactive staff, other departments and other properties never get cleaning", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await member("off-duty", "ashadeep", { isActive: false })
  await member("fixer", "ashadeep", { department: "MAINTENANCE" })
  await booking("r1", "ashadeep-1")
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, created: 1, needsAssignment: 1 })
  assert.deepEqual([(await taskOf("r1")).assignedToId, (await taskOf("r1")).status], [null, "PENDING"])
})

test("several housekeepers take turns, and finishing an old task is not a turn", { skip }, async () => {
  await member("zara", "wonder")
  const order: string[] = []
  for (let i = 0; i < 5; i++) {
    await booking("r" + i, "wonder-1")
    await T.ensureCheckoutTask("r" + i, NOW)
    order.push((await taskOf("r" + i)).assignedToId)
    if (i === 2) await setTask("r1", { status: "COMPLETED" }) // the most recently edited task is now zara's
  }
  assert.deepEqual(order, ["cleaner-c", "zara", "cleaner-c", "zara", "cleaner-c"])
})

test("assigning again changes nothing: not the assignee, not the progress", { skip }, async () => {
  await member("zara", "wonder")
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  for (const data of [{}, { status: "ACCEPTED" }, { status: "IN_PROGRESS", startedAt: NOW }, { status: "COMPLETED" }, { status: "IN_PROGRESS", assignedToId: null }]) {
    const was = await setTask("r1", data)
    assert.equal(await R.assignHousekeepingTaskRoundRobin(was.id), "not_open")
    await T.sweepCheckoutTasks(NOW)
    assert.deepEqual(await taskOf("r1"), was)
  }
})

// ---------- nobody to give it to ----------

test("no housekeeper: the task is kept and the admin is told once, however often the sweep runs", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await booking("r1", "ashadeep-1")
  await booking("r2", "ashadeep-2")
  await Promise.all(Array.from({ length: 5 }, () => T.sweepCheckoutTasks(NOW)))
  await prisma.adminNotification.updateMany({ data: { readAt: NOW } }) // a read alert must not come back either
  for (let i = 0; i < 4; i++) assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, needsAssignment: 2 })
  const sent = await alerts()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent.map((a: any) => [a.count, a.href, a.propertyId]), [[1, "/operations", "ashadeep"], [1, "/operations", "ashadeep"]])
  assert.equal(pushes.length, 2)
  assert.equal(await prisma.housekeepingTask.count(), 2)
  assert.deepEqual(whatsapp, [])
})

test("an alert that could not be saved is tried again", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await booking("r1", "ashadeep-1")
  await prisma.$executeRawUnsafe('ALTER TABLE "AdminNotification" RENAME TO "AdminNotification_away"')
  try { await T.sweepCheckoutTasks(NOW) } finally { await prisma.$executeRawUnsafe('ALTER TABLE "AdminNotification_away" RENAME TO "AdminNotification"') }
  assert.ok(await taskOf("r1"))
  await T.sweepCheckoutTasks(NOW)
  assert.equal((await alerts()).length, 1)
})

test("once a housekeeper is added, the next sweep gives them the waiting tasks", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await booking("r1", "ashadeep-1")
  await T.sweepCheckoutTasks(NOW)
  await member("new-person", "ashadeep")
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), none)
  assert.equal((await taskOf("r1")).assignedToId, "new-person")
})

// ---------- the admin ----------

/** Bookings that left one minute apart, oldest first, each with its waiting task. */
async function waiting(unitId: string, n: number) {
  for (let i = 0; i < n; i++) {
    const id = `${unitId}-w${String(i).padStart(2, "0")}`
    await booking(id, unitId, { checkOut: new Date(CHECKOUT.getTime() - (n - i) * 60_000) })
    await T.ensureCheckoutTask(id, NOW)
    await setTask(id, { createdAt: new Date(NOW.getTime() - (n - i) * 60_000) })
  }
}

test("tasks nobody can take cost a run nothing extra, however many wait and however long", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  const cost = async (now: Date) => {
    operations = 0
    const result = await T.sweepCheckoutTasks(now)
    return { calls: operations, result }
  }
  await waiting("ashadeep-1", 1)
  const one = await cost(NOW)
  await waiting("ashadeep-2", 40)
  const many = await cost(NOW)
  const weeksLater = await cost(new Date(NOW.getTime() + 30 * DAY))
  assert.deepEqual([one.result.needsAssignment, many.result.needsAssignment, weeksLater.result.needsAssignment], [1, 41, 41])
  assert.equal(many.calls, one.calls)
  assert.equal(weeksLater.calls, one.calls)
  assert.equal((await alerts()).length, 41) // one each, from when they were created
})

test("a pile of tasks nobody can take keeps neither new tasks nor overdue alerts of other properties waiting", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await waiting("ashadeep-1", 15)
  await booking("late", "wonder-1")
  await booking("next", "wonder-2")
  await T.ensureCheckoutTask("late", NOW)
  await setTask("late", { assignedToId: null }) // still waiting, at a property that has a housekeeper
  const { alertOverdueTasks } = await import(mod("lib/housekeeping/overdue-alerts.ts"))
  const afternoon = new Date(CHECKOUT.getTime() + 4 * HOUR)
  assert.deepEqual(await T.sweepCheckoutTasks(afternoon), { ...none, created: 1, needsAssignment: 15 })
  assert.deepEqual([(await taskOf("late")).assignedToId, (await taskOf("next")).assignedToId], ["cleaner-c", "cleaner-c"])
  // Ten per run, oldest first: every overdue task is told within two runs and the pile itself is told only once.
  assert.deepEqual([await alertOverdueTasks(afternoon), await alertOverdueTasks(afternoon), await alertOverdueTasks(afternoon)].map((r: any) => r.overdueAlerted), [10, 7, 0])
  assert.equal(await prisma.adminNotification.count({ where: { type: "HOUSEKEEPING_OVERDUE", propertyId: "wonder" } }), 2)
})

test("a new housekeeper gets the waiting tasks over a few runs, oldest first", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await waiting("ashadeep-1", 23)
  await member("new-person", "ashadeep")
  const given = () => prisma.housekeepingTask.findMany({ where: { assignedToId: "new-person" }, orderBy: { createdAt: "asc" }, select: { reservationId: true } })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, deferred: 13 })
  assert.deepEqual((await given()).map((t: any) => t.reservationId), Array.from({ length: 10 }, (_, i) => `ashadeep-1-w0${i}`))
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, deferred: 3 })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), none)
  assert.equal((await given()).length, 23)
})

test("needsAssignment counts only tasks nobody can take; those left for a later run are counted as deferred", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await waiting("ashadeep-1", 5)
  await waiting("wonder-1", 14)
  await prisma.housekeepingTask.updateMany({ where: { propertyId: "wonder" }, data: { assignedToId: null } })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, needsAssignment: 5, deferred: 4 })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, needsAssignment: 5 })
  assert.equal(await prisma.housekeepingTask.count({ where: { propertyId: "wonder", assignedToId: null } }), 0)
})

test("looking for tasks the admin was not told about sends the database no list of tasks", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await waiting("ashadeep-1", 30)
  const { Client } = require("pg")
  const real = Client.prototype.query
  const sizes: number[] = []
  Client.prototype.query = function (...args: any[]) {
    const [q, values] = args
    if (/"MessageClaim"/.test(q?.text ?? q ?? "")) sizes.push((q?.values ?? values ?? []).length)
    return real.apply(this, args)
  }
  try { assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, needsAssignment: 30 }) } finally { Client.prototype.query = real }
  assert.deepEqual(sizes, [3]) // one query: the properties, the start of the key and the limit
})

test("tasks whose booking changed do not use up the places of tasks the admin was not told about", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await waiting("ashadeep-1", 24)
  await prisma.messageClaim.deleteMany({ where: { key: { startsWith: "housekeeping_unassigned:" } } })
  await prisma.adminNotification.deleteMany({})
  // The 12 oldest are cancelled and cannot be corrected in this run.
  await prisma.reservation.updateMany({ where: { id: { lt: "ashadeep-1-w12" } }, data: { status: "CANCELLED" } })
  await prisma.$executeRawUnsafe('CREATE FUNCTION no_delete() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION \'kept\'; END $$ LANGUAGE plpgsql')
  await prisma.$executeRawUnsafe('CREATE TRIGGER no_delete BEFORE DELETE ON "HousekeepingTask" FOR EACH ROW EXECUTE FUNCTION no_delete()')
  try { assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, needsAssignment: 12, failed: 12 }) } finally { await prisma.$executeRawUnsafe("DROP FUNCTION no_delete() CASCADE") }
  assert.equal((await alerts()).length, 10)
})

test("alerts that keep failing do not hold back tasks that can be assigned", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  await prisma.$executeRawUnsafe('ALTER TABLE "AdminNotification" RENAME TO "AdminNotification_away"')
  try {
    await waiting("ashadeep-1", 12)
    await booking("r1", "wonder-1")
    await T.ensureCheckoutTask("r1", NOW)
    await setTask("r1", { assignedToId: null })
    assert.equal((await T.sweepCheckoutTasks(NOW)).needsAssignment, 12)
    assert.equal((await taskOf("r1")).assignedToId, "cleaner-c")
  } finally { await prisma.$executeRawUnsafe('ALTER TABLE "AdminNotification_away" RENAME TO "AdminNotification"') }
  await T.sweepCheckoutTasks(NOW)
  await T.sweepCheckoutTasks(NOW)
  assert.equal((await alerts()).length, 12)
})

test("an admin can assign a waiting task and reassign a started one; only the assignee changes", { skip }, async () => {
  await noHousekeeperAt("wonder")
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  await member("cleaner-c", "wonder")
  await member("zara", "wonder")
  const { id } = await taskOf("r1")
  assert.deepEqual(await assign(id, "zara"), { success: true })
  assert.deepEqual([(await taskOf("r1")).assignedToId, (await taskOf("r1")).status], ["zara", "PENDING"])
  const started = await setTask("r1", { status: "IN_PROGRESS", startedAt: NOW })
  assert.deepEqual(await assign(id, "cleaner-c"), { success: true })
  assert.deepEqual({ ...(await taskOf("r1")), updatedAt: 0 }, { ...started, assignedToId: "cleaner-c", updatedAt: 0 })
  await T.sweepCheckoutTasks(NOW)
  assert.equal((await taskOf("r1")).assignedToId, "cleaner-c")
  assert.equal(await prisma.housekeepingTask.count(), 1)
  assert.deepEqual(whatsapp, [])
})

test("an admin cannot pick front desk, inactive staff, another property's housekeeper or nobody", { skip }, async () => {
  await member("off-duty", "wonder", { isActive: false })
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  const was = await taskOf("r1")
  for (const who of ["desk-wonder", "off-duty", "cleaner-b", "unassigned", "missing", ""]) assert.equal((await assign(was.id, who)).success, false, who)
  assert.deepEqual(await taskOf("r1"), was)
})

test("finished and older tasks are locked, and assigning needs an admin session", { skip }, async () => {
  await member("zara", "wonder")
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  const done = await setTask("r1", { status: "COMPLETED", completedAt: NOW })
  const old = await oldTask()
  assert.deepEqual(await assign(done.id, "zara"), { success: false, error: "This task is already finished." })
  assert.deepEqual(await assign(old.id, "zara"), { success: false, error: "This older task cannot be changed." })
  assert.equal((await assign("missing", "zara")).success, false)
  signedIn = false
  await assert.rejects(assign(done.id, "zara"))
  assert.deepEqual([await taskOf("r1"), await prisma.housekeepingTask.findUnique({ where: { id: old.id } })], [done, old])
})

test("nothing here touches the older tasks, assigned or not", { skip }, async () => {
  await oldTask()
  await oldTask({ assignedToId: null })
  const older = () => prisma.housekeepingTask.findMany({ where: { reservationId: null }, orderBy: { id: "asc" } })
  const was = await older()
  await booking("r1", "wonder-1")
  await T.sweepCheckoutTasks(NOW)
  await setBooking("r1", { status: "CANCELLED" })
  await T.sweepCheckoutTasks(NOW)
  for (const t of was) assert.equal(await R.assignHousekeepingTaskRoundRobin(t.id), "not_open")
  assert.deepEqual(await older(), was)
  assert.equal((await alerts()).length, 0)
})

// ---------- the booking is cancelled ----------

test("cancelling in the OS removes the unstarted task at once, even with the feature off", { skip }, async () => {
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  delete process.env.HOUSEKEEPING_START_AT
  assert.deepEqual(await updateReservationStatus("r1", "CANCELLED"), { success: true, nightsStayClosed: false })
  assert.equal(await taskOf("r1"), null)
  assert.deepEqual(whatsapp, [])
})

test("a cancellation from Hostex removes it at once; the sweep catches one that raised no event", { skip }, async () => {
  for (const id of ["r1", "r2"]) { await booking(id, "wonder-1"); await T.ensureCheckoutTask(id, NOW); await setBooking(id, { status: "CANCELLED" }) }
  await bus.emit("BOOKING_CANCELLED", { reservationId: "r1", guestId: "g1", propertyId: "wonder", externalBookingId: "x", status: "CANCELLED", checkIn: CHECKOUT, checkOut: CHECKOUT })
  assert.deepEqual([await taskOf("r1"), !!(await taskOf("r2"))], [null, true])
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, removed: 1 })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), none)
  assert.equal(await prisma.housekeepingTask.count(), 0)
})

test("a booking restored after a cancellation gets its task back, once", { skip }, async () => {
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  await updateReservationStatus("r1", "CANCELLED")
  await setBooking("r1", { status: "CHECKED_IN" })
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 1)
  assert.equal((await T.sweepCheckoutTasks(NOW)).created, 0)
})

test("a started or finished task is kept when its booking is cancelled, but cannot be handed on", { skip }, async () => {
  await member("zara", "wonder")
  for (const [id, status] of [["r1", "IN_PROGRESS"], ["r2", "COMPLETED"]]) {
    await booking(id, "wonder-1")
    await T.ensureCheckoutTask(id, NOW)
    const was = await setTask(id, { status })
    await updateReservationStatus(id, "CANCELLED")
    await T.sweepCheckoutTasks(NOW)
    assert.deepEqual(await taskOf(id), was)
    assert.equal((await assign(was.id, "zara")).success, false)
  }
})

// ---------- the real Hostex path: webhook or sync -> booking -> event -> task ----------

const HOSTEX_ROOMS: Record<number, string> = { 101: "wonder-1", 102: "wonder-2", 201: "sariska-1" }
/** A booking that came in through Hostex and already has its task. */
async function hostexBooking(code: string) {
  for (const [id, unit] of Object.entries(HOSTEX_ROOMS)) await prisma.unit.update({ where: { id: unit }, data: { hostexPropertyId: Number(id) } })
  hostex.set(code, { reservation_code: code, property_id: 101, channel_type: "airbnb", status: "accepted", check_in_date: "2026-12-27", check_out_date: "2026-12-28", guest_name: "Test Guest" })
  await booking(code, "wonder-1", { hostexReservationCode: code })
  assert.equal((await T.ensureCheckoutTask(code, NOW)).outcome, "created")
}
let deliveries = 0
async function hostexSends(event: string, code: string) {
  const res = await hostexWebhook(new Request("https://os.example.com/api/hostex/webhook", {
    method: "POST", headers: { "hostex-webhook-secret-token": HOSTEX_SECRET }, body: JSON.stringify({ event, event_id: "e" + ++deliveries, reservation_code: code }),
  }))
  assert.equal(res.status, 200)
  await Promise.all(afterResponse.splice(0))
}
/** Names of the events raised while fn runs. */
async function eventsDuring(fn: () => Promise<unknown>) {
  const names: string[] = []
  const emit = bus.emit
  bus.emit = function (this: unknown, name: any, payload: any) { names.push(name); return emit.call(bus, name, payload) } as typeof bus.emit
  try { await fn() } finally { bus.emit = emit }
  return names
}

test("Hostex webhook: a cancelled booking raises BOOKING_CANCELLED and its task is gone without a sweep", { skip }, async () => {
  await hostexBooking("HX1")
  hostex.get("HX1").status = "cancelled"
  assert.deepEqual(await eventsDuring(() => hostexSends("reservation_cancelled", "HX1")), ["BOOKING_CANCELLED"])
  assert.equal((await prisma.reservation.findUnique({ where: { id: "HX1" } })).status, "CANCELLED")
  assert.equal(await taskOf("HX1"), null)
  // Delivered again: already cancelled, so nothing more happens.
  assert.deepEqual(await eventsDuring(() => hostexSends("reservation_cancelled", "HX1")), [])
  assert.deepEqual(whatsapp, [])
})

test("Hostex scheduled sync: a cancellation whose webhook was lost is handled the same way", { skip }, async () => {
  await hostexBooking("HX1")
  await hostexBooking("HX2")
  hostex.get("HX1").status = "cancelled"
  assert.deepEqual(await eventsDuring(async () => assert.equal((await syncHostexReservations()).success, true)), ["BOOKING_CANCELLED"])
  assert.equal(await taskOf("HX1"), null)
  assert.ok(await taskOf("HX2"))
})

test("Hostex room change raises no event: the old room is locked at once and the sweep moves the task", { skip }, async () => {
  await hostexBooking("HX1")
  const { id } = await taskOf("HX1")
  hostex.get("HX1").property_id = 201
  assert.deepEqual(await eventsDuring(() => hostexSends("reservation_updated", "HX1")), [])
  assert.equal((await prisma.reservation.findUnique({ where: { id: "HX1" } })).unitId, "sariska-1")
  assert.equal((await assign(id, "cleaner-c")).success, false)
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, updated: 1 })
  const task = await taskOf("HX1")
  assert.deepEqual([task.unitId, task.propertyId, task.assignedToId], ["sariska-1", "sariska", "cleaner-b"])
})

// ---------- the booking changes while the task is being assigned ----------

const CHANGES: Record<string, object> = {
  cancelled: { status: "CANCELLED" },
  "moved to another room": { unitId: "wonder-2" },
  "moved to another property": { unitId: "sariska-1", propertyId: "sariska" },
}
const ASSIGNERS: Record<string, (taskId: string) => Promise<unknown>> = {
  "round robin": (id) => R.assignHousekeepingTaskRoundRobin(id),
  "the admin action": (id) => assign(id, "cleaner-c"),
}

/** Waits until PostgreSQL itself reports a session held up by another one's lock, and returns that session's query. */
async function blockedQuery(matching: RegExp): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const rows: { query: string }[] = await prisma.$queryRawUnsafe('SELECT query FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0')
    const hit = rows.find((r) => matching.test(r.query))
    if (hit) return hit.query
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error("nothing is waiting for a lock: " + matching)
}

for (const [who, run] of Object.entries(ASSIGNERS)) for (const [what, data] of Object.entries(CHANGES)) {
  test(`${who} does not assign a task whose booking is ${what} between its read and its write`, { skip }, async () => {
    await booking("r1", "wonder-1")
    await T.ensureCheckoutTask("r1", NOW)
    const was = await setTask("r1", { assignedToId: null })
    let settled = false
    let result: Promise<unknown> = Promise.resolve()
    // The change is made but not committed, so the first read still sees the old booking. Only the write can notice.
    await prisma.$transaction(async (tx: any) => {
      await tx.reservation.update({ where: { id: "r1" }, data })
      result = run(was.id).finally(() => { settled = true })
      // Its reads are done and it is now held at the booking, before writing anything.
      await blockedQuery(/FROM "Reservation" WHERE "id" = \$1 FOR SHARE/)
      assert.equal(settled, false)
    })
    const outcome = await result
    assert.deepEqual(outcome, who === "round robin" ? "not_open" : { success: false, error: "The task was just updated. Try again." })
    assert.deepEqual(await taskOf("r1"), was)
  })
}

for (const [who, run] of Object.entries(ASSIGNERS)) {
  test(`a cancellation that arrives while ${who} is writing waits for it, then removes the task`, { skip }, async () => {
    await booking("r1", "wonder-1")
    await T.ensureCheckoutTask("r1", NOW)
    const task = await setTask("r1", { assignedToId: null })
    let assigning: Promise<unknown> = Promise.resolve()
    let cancelling: Promise<unknown> = Promise.resolve()
    // Holding the task row stops the assignment at its write, when it has already checked and locked the booking.
    await prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT 1 FROM "HousekeepingTask" WHERE "id" = ${task.id} FOR UPDATE`
      assigning = run(task.id)
      await blockedQuery(/UPDATE .*"HousekeepingTask"/)
      cancelling = updateReservationStatus("r1", "CANCELLED")
      await blockedQuery(/UPDATE .*"Reservation"/)
      assert.equal((await prisma.reservation.findUnique({ where: { id: "r1" } })).status, "CHECKED_IN")
    })
    assert.deepEqual(await assigning, who === "round robin" ? "assigned" : { success: true })
    assert.deepEqual(await cancelling, { success: true, nightsStayClosed: false })
    assert.equal(await taskOf("r1"), null)
  })
}

test("cancelling while tasks are being assigned never leaves an open task behind", { skip }, async () => {
  for (let i = 0; i < 15; i++) {
    const id = "r" + i
    await booking(id, "wonder-1")
    await T.ensureCheckoutTask(id, NOW)
    const task = await setTask(id, { assignedToId: null })
    await Promise.all([updateReservationStatus(id, "CANCELLED"), assign(task.id, "cleaner-c"), R.assignHousekeepingTaskRoundRobin(task.id)])
    assert.equal(await taskOf(id), null, id)
  }
})

// ---------- retrying an unassigned task ----------

test("a waiting task whose booking changed is not assigned, and raises no alert", { skip }, async () => {
  for (const [what, data] of Object.entries(CHANGES)) for (const staffed of [true, false]) {
    const id = what + staffed
    await booking(id, "wonder-1")
    await T.ensureCheckoutTask(id, NOW)
    const was = await setTask(id, { assignedToId: null })
    if (!staffed) await prisma.teamMember.updateMany({ where: { id: "cleaner-c" }, data: { isActive: false } })
    await setBooking(id, data)
    assert.equal(await R.assignHousekeepingTaskRoundRobin(was.id), "booking_changed", id)
    assert.deepEqual(await taskOf(id), was, id)
    await prisma.teamMember.updateMany({ where: { id: "cleaner-c" }, data: { isActive: true } })
  }
  assert.equal((await alerts()).length, 0)
})

test("the sweep corrects waiting tasks before giving them to anyone", { skip }, async () => {
  for (const id of ["gone", "room", "property", "same"]) { await booking(id, "wonder-1"); await T.ensureCheckoutTask(id, NOW); await setTask(id, { assignedToId: null }) }
  await setBooking("gone", CHANGES.cancelled)
  await setBooking("room", CHANGES["moved to another room"])
  await setBooking("property", CHANGES["moved to another property"])
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, updated: 2, removed: 1 })
  const at = async (id: string) => { const t = await taskOf(id); return t && [t.unitId, t.propertyId, t.assignedToId] }
  assert.equal(await at("gone"), null)
  assert.deepEqual(await at("room"), ["wonder-2", "wonder", "cleaner-c"])
  assert.deepEqual(await at("property"), ["sariska-1", "sariska", "cleaner-b"])
  assert.deepEqual(await at("same"), ["wonder-1", "wonder", "cleaner-c"])
})

test("a task that could not be corrected in this run is not assigned in it", { skip }, async () => {
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  const was = await setTask("r1", { assignedToId: null })
  await setBooking("r1", CHANGES["moved to another room"])
  // Any write that changes the room fails, as if the database had refused the correction.
  await prisma.$executeRawUnsafe('ALTER TABLE "HousekeepingTask" ADD CONSTRAINT test_stuck CHECK ("unitId" = \'wonder-1\')')
  try {
    assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, failed: 1 })
    assert.deepEqual(await taskOf("r1"), was)
  } finally { await prisma.$executeRawUnsafe('ALTER TABLE "HousekeepingTask" DROP CONSTRAINT test_stuck') }
  assert.equal((await T.sweepCheckoutTasks(NOW)).updated, 1)
})

// ---------- the booking moves to another room ----------

test("a room change moves the unstarted task and keeps its housekeeper", { skip }, async () => {
  await member("zara", "wonder")
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  const was = await taskOf("r1")
  await setBooking("r1", { unitId: "wonder-2" })
  assert.equal((await assign(was.id, "zara")).success, false) // not until it shows the right room
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, updated: 1 })
  assert.deepEqual({ ...(await taskOf("r1")), updatedAt: 0 }, { ...was, unitId: "wonder-2", updatedAt: 0 })
  assert.deepEqual(await assign(was.id, "zara"), { success: true })
})

test("a move to another property goes to that property's housekeeper, or waits with one alert", { skip }, async () => {
  await booking("r1", "wonder-1")
  await booking("r2", "wonder-2")
  await T.sweepCheckoutTasks(NOW)
  await noHousekeeperAt("ashadeep")
  await setBooking("r1", { unitId: "sariska-1", propertyId: "sariska" })
  await setBooking("r2", { unitId: "ashadeep-1", propertyId: "ashadeep" })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), { ...none, updated: 2, needsAssignment: 1 })
  const [a, b] = [await taskOf("r1"), await taskOf("r2")]
  assert.deepEqual([a.propertyId, a.unitId, a.assignedToId], ["sariska", "sariska-1", "cleaner-b"])
  assert.deepEqual([b.propertyId, b.unitId, b.assignedToId], ["ashadeep", "ashadeep-1", null])
  await T.sweepCheckoutTasks(NOW)
  assert.equal((await alerts()).length, 1)
})

test("a started task stays with the room being cleaned", { skip }, async () => {
  await booking("r1", "wonder-1")
  await T.ensureCheckoutTask("r1", NOW)
  const was = await setTask("r1", { status: "IN_PROGRESS" })
  await setBooking("r1", { unitId: "wonder-2" })
  assert.deepEqual(await T.sweepCheckoutTasks(NOW), none)
  assert.deepEqual(await taskOf("r1"), was)
})

// ---------- staff commands ----------

test("a plain ACCEPT takes the new task, never an older one or one whose booking changed", { skip }, async () => {
  const old = await oldTask()
  const phone = "+91-test-cleaner-c"
  for (const id of ["gone", "moved", "good"]) { await booking(id, "wonder-1", { status: "CHECKED_OUT" }); await T.ensureCheckoutTask(id, NOW) }
  await setBooking("gone", { status: "CANCELLED" })
  await setBooking("moved", { unitId: "wonder-2" })
  assert.match((await staffSends(phone, "ACCEPT")) ?? "", /Task Accepted/)
  assert.deepEqual([(await taskOf("gone")).status, (await taskOf("moved")).status, (await taskOf("good")).status], ["PENDING", "PENDING", "IN_PROGRESS"])
  assert.deepEqual(await prisma.housekeepingTask.findUnique({ where: { id: old.id } }), old)
  assert.match((await staffSends(phone, "DONE")) ?? "", /Amazing work/)
  assert.equal((await taskOf("good")).status, "COMPLETED")
})

// ---------- the board ----------

test("the board marks what needs a housekeeper and locks what must not change", { skip }, async () => {
  await noHousekeeperAt("ashadeep")
  for (const [id, unit] of [["waiting", "ashadeep-1"], ["given", "wonder-1"], ["done", "wonder-1"], ["gone", "wonder-1"], ["moved", "wonder-1"]]) { await booking(id, unit); await T.ensureCheckoutTask(id, NOW) }
  await setTask("done", { status: "COMPLETED", assignedToId: null })
  await setBooking("gone", { status: "CANCELLED" })
  await setBooking("moved", { unitId: "wonder-2" })
  const old = await oldTask({ assignedToId: null })
  const all = await cards()
  const flags = async (id: string) => { const c = all[(await taskOf(id)).id]; return [c.needsAssignment, c.canAssign, c.bookingProblem] }
  assert.deepEqual(await flags("waiting"), [true, true, null])
  assert.deepEqual(await flags("given"), [false, true, null])
  assert.deepEqual(await flags("done"), [false, false, null])
  assert.deepEqual(await flags("gone"), [false, false, "CANCELLED"])
  assert.deepEqual(await flags("moved"), [false, false, "ROOM_CHANGED"])
  assert.deepEqual([all[old.id].needsAssignment, all[old.id].canAssign, all[old.id].bookingProblem], [false, false, null])

  const html = renderToStaticMarkup(await board())
  const count = (text: string) => html.split(">" + text + "<").length - 1
  assert.ok(count("Needs assignment") >= 1)
  assert.equal(count("Needs assignment"), count("Booking cancelled")) // one card each, however many layouts are drawn
  assert.equal(count("Needs assignment"), count("Room changed"))
})
