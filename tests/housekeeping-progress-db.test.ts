// Week 9 step 4: starting and completing a cleaning task, the room it leaves behind and the stock it uses. Real
// PostgreSQL; only WhatsApp, push, the admin session and Next's cache are faked.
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
const DONE_AT = ist("2026-12-28T12:30:00")

let prisma: any
let T: typeof import("../lib/housekeeping/checkout-tasks")
let P: typeof import("../lib/housekeeping/task-progress")
let A: typeof import("../app/actions/housekeeping")
let updateReservationStatus: typeof import("../app/actions/reservations").updateReservationStatus
let staffSends: typeof import("../lib/whatsapp/action-handler").handleWhatsAppAction
let bus: typeof import("../lib/events/bus").eventBus
let board: () => Promise<any>
let modal: any

const whatsapp: unknown[] = []
const pushes: unknown[] = []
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
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/auth/guard.ts"), { namedExports: { requireAdmin: session, requireAdminPage: session } })
  mock.module(mod("lib/whatsapp/client.ts"), { namedExports: { sendWhatsAppMessage: async (...m: unknown[]) => { whatsapp.push(m); return { success: true, status: "DELIVERED" } } } })
  mock.module(mod("lib/notifications/push.ts"), { namedExports: { sendPushToAdmin: async (p: unknown) => { pushes.push(p); return 1 } } })
  mock.module(mod("lib/ai/groq.ts"), { namedExports: { ai: null } })
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } })
  mock.module("next/navigation", {
    namedExports: { useRouter: () => ({ refresh: () => {}, replace: () => {}, push: () => {} }), usePathname: () => "/operations", useSearchParams: () => new URLSearchParams() },
  })
  const plain = ({ children }: any) => createElement("div", null, children)
  mock.module(mod("components/ui/dialog.tsx"), { namedExports: Object.fromEntries(["Dialog", "DialogContent", "DialogHeader", "DialogTitle", "DialogDescription", "DialogFooter", "DialogTrigger"].map((n) => [n, plain])) })
  T = await import(mod("lib/housekeeping/checkout-tasks.ts"))
  P = await import(mod("lib/housekeeping/task-progress.ts"))
  A = await import(mod("app/actions/housekeeping.ts"))
  updateReservationStatus = (await import(mod("app/actions/reservations.ts"))).updateReservationStatus
  staffSends = (await import(mod("lib/whatsapp/action-handler.ts"))).handleWhatsAppAction
  bus = (await import(mod("lib/events/bus.ts"))).eventBus
  board = (await import(mod("app/(dashboard)/operations/page.tsx"))).default
  modal = (await import(mod("components/operations/ticket-details-modal.tsx"))).TicketDetailsModal
})

const member = (id: string, propertyId: string, over: object = {}) =>
  prisma.teamMember.create({ data: { id, name: id, phone: "-", whatsappNumber: "+91-test-" + id, role: "STAFF", department: "Housekeeping", propertyId, ...over } })

beforeEach(async () => {
  if (skip) return
  process.env.HOUSEKEEPING_START_AT = "2026-12-20"
  signedIn = true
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

const booking = (id: string, unitId: string, over: object = {}) =>
  prisma.reservation.create({ data: { id, guestId: "g1", unitId, propertyId: unitId.split("-")[0], checkIn: new Date(CHECKOUT.getTime() - DAY), checkOut: CHECKOUT, status: "CHECKED_IN", source: "OTA", totalAmount: 0, ...over } })
const taskOf = (reservationId: string) => prisma.housekeepingTask.findUnique({ where: { reservationId } })
const setTask = (reservationId: string, data: object) => prisma.housekeepingTask.update({ where: { reservationId }, data })
const room = async (id: string) => (await prisma.unit.findUnique({ where: { id } })).status
const setRoom = (id: string, status: string) => prisma.unit.update({ where: { id }, data: { status } })
const stock = async (id = "towels") => (await prisma.inventoryItem.findUnique({ where: { id } })).quantity
const oldTask = (over: object = {}) =>
  prisma.housekeepingTask.create({ data: { propertyId: "wonder", unitId: "wonder-1", assignedToId: "cleaner-c", type: "CHECKOUT_CLEAN", scheduledFor: ist("2026-10-16T10:00:00"), ...over } })
const LONG_STAY = { guestName: "Test", contactNumber: "-", idType: "-", idNumber: "-", propertyId: "wonder", propertyType: "Studio", nights: 30, inclusion: "UNIT_ONLY", depositTerms: "-" }
/** A booking with its task, assigned to the property's housekeeper; optionally already started. */
async function cleaning(id = "r1", unitId = "wonder-1", started = true) {
  await booking(id, unitId)
  await T.ensureCheckoutTask(id, NOW)
  const task = await taskOf(id)
  if (started) assert.deepEqual(await P.startCleaning(task.id, NOW), { ok: true })
  return task.id as string
}
/** WhatsApp commands use the real clock, so the guest is marked as gone instead of waiting for the booked time. */
const guestLeft = (id: string) => prisma.reservation.update({ where: { id }, data: { status: "CHECKED_OUT" } })
const complete = (id: string, now = DONE_AT) => P.completeCleaning(id, { now })
const count = (list: any[], ok: boolean) => list.filter((r) => r.ok === ok).length

/** Waits until PostgreSQL itself reports a session held up by another one's lock. */
async function blockedQuery(matching: RegExp) {
  for (let i = 0; i < 100; i++) {
    const rows: { query: string }[] = await prisma.$queryRawUnsafe('SELECT query FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0')
    if (rows.some((r) => matching.test(r.query))) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error("nothing is waiting for a lock: " + matching)
}

// ---------- the normal way through ----------

test("start, then complete: both times are recorded, the room is available and stock is taken once", { skip }, async () => {
  const id = await cleaning("r1", "wonder-1", false)
  const booked = await prisma.reservation.findUnique({ where: { id: "r1" } })
  assert.deepEqual(await P.startCleaning(id, NOW), { ok: true })
  let task = await taskOf("r1")
  assert.deepEqual([task.status, task.startedAt, task.completedAt, await room("wonder-1")], ["IN_PROGRESS", NOW, null, "DIRTY"])
  assert.deepEqual(await complete(id), { ok: true, roomAvailable: true })
  task = await taskOf("r1")
  assert.deepEqual([task.status, task.startedAt, task.completedAt, task.assignedToId], ["COMPLETED", NOW, DONE_AT, "cleaner-c"])
  assert.equal(await room("wonder-1"), "AVAILABLE")
  assert.deepEqual([await stock(), await stock("bulbs"), await stock("other")], [8, 10, 10])
  assert.deepEqual(await prisma.reservation.findUnique({ where: { id: "r1" } }), booked)
  assert.deepEqual([whatsapp, pushes], [[], []])
})

test("the admin actions do the same, need a session, and explain a refusal", { skip }, async () => {
  await booking("r1", "wonder-1", { checkOut: new Date(Date.now() - HOUR), checkIn: new Date(Date.now() - DAY) })
  await updateReservationStatus("r1", "CHECKED_OUT")
  const { id } = await taskOf("r1")
  whatsapp.length = 0
  assert.deepEqual(await A.completeHousekeepingTask(id), { success: false, error: "Start the cleaning first." })
  signedIn = false
  await assert.rejects(A.startHousekeepingTask(id))
  await assert.rejects(A.completeHousekeepingTask(id))
  signedIn = true
  assert.deepEqual(await A.startHousekeepingTask(id), { success: true })
  assert.deepEqual(await A.startHousekeepingTask(id), { success: false, error: "Cleaning has already started." })
  assert.deepEqual(await A.completeHousekeepingTask(id), { success: true, roomAvailable: true })
  assert.deepEqual(await A.completeHousekeepingTask(id), { success: false, error: "This task is already finished." })
  assert.deepEqual(await A.startHousekeepingTask(id), { success: false, error: "Cleaning has already started." })
  assert.deepEqual(await A.startHousekeepingTask("missing"), { success: false, error: "This task no longer exists." })
  assert.equal((await prisma.reservation.findUnique({ where: { id: "r1" } })).status, "CHECKED_OUT")
  assert.deepEqual(whatsapp, [])
})

// ---------- who and when ----------

test("cleaning starts only with an active housekeeper of the same property", { skip }, async () => {
  const id = await cleaning("r1", "wonder-1", false)
  await member("off-duty", "wonder", { isActive: false })
  for (const assignedToId of [null, "desk", "off-duty", "cleaner-b"]) {
    await setTask("r1", { assignedToId })
    const was = await taskOf("r1")
    assert.deepEqual(await P.startCleaning(id, NOW), { ok: false, reason: "NO_HOUSEKEEPER" }, String(assignedToId))
    assert.deepEqual(await taskOf("r1"), was)
  }
  await setTask("r1", { assignedToId: "cleaner-c" })
  assert.deepEqual(await P.startCleaning(id, NOW), { ok: true })
})

test("cleaning cannot start before the guest has left; an early check-out allows it", { skip }, async () => {
  const id = await cleaning("r1", "wonder-1", false)
  await prisma.reservation.update({ where: { id: "r1" }, data: { checkOut: new Date(CHECKOUT.getTime() + DAY) } })
  assert.deepEqual(await P.startCleaning(id, NOW), { ok: false, reason: "GUEST_NOT_LEFT" })
  await prisma.reservation.update({ where: { id: "r1" }, data: { status: "CHECKED_OUT" } })
  assert.deepEqual(await P.startCleaning(id, NOW), { ok: true })
})

test("cancelled, moved, finished and older tasks cannot be started; older and pending ones cannot be completed", { skip }, async () => {
  const id = await cleaning("r1", "wonder-1", false)
  assert.deepEqual(await complete(id), { ok: false, reason: "NOT_STARTED" })
  for (const data of [{ status: "CANCELLED" }, { status: "CHECKED_IN", unitId: "wonder-2" }, { unitId: "wonder-1", propertyId: "sariska" }]) {
    await prisma.reservation.update({ where: { id: "r1" }, data })
    assert.deepEqual(await P.startCleaning(id, NOW), { ok: false, reason: "BOOKING_CHANGED" })
  }
  for (const status of ["PENDING", "IN_PROGRESS"]) {
    const old = await oldTask({ status })
    assert.deepEqual(await P.startCleaning(old.id, NOW), { ok: false, reason: "LOCKED" })
    assert.deepEqual(await complete(old.id), { ok: false, reason: "LOCKED" })
    assert.deepEqual(await prisma.housekeepingTask.findUnique({ where: { id: old.id } }), old)
  }
  assert.deepEqual([await room("wonder-1"), await stock()], ["DIRTY", 10])
})

// ---------- at the same moment ----------

test("ten starts at once: one succeeds, and the start time is not overwritten", { skip }, async () => {
  const id = await cleaning("r1", "wonder-1", false)
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => P.startCleaning(id, new Date(NOW.getTime() + i))))
  assert.equal(count(all, true), 1)
  assert.equal((await taskOf("r1")).startedAt.getTime(), NOW.getTime() + all.findIndex((r) => r.ok))
})

test("ten completions at once: one succeeds, stock is taken once and the time is not overwritten", { skip }, async () => {
  const id = await cleaning()
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => complete(id, new Date(DONE_AT.getTime() + i))))
  assert.equal(count(all, true), 1)
  for (const r of all) if (!r.ok) assert.equal(r.reason, "COMPLETED")
  assert.equal((await taskOf("r1")).completedAt.getTime(), DONE_AT.getTime() + all.findIndex((r) => r.ok))
  assert.equal(await stock(), 8)
})

test("completing while it is being handed to someone else: completed once, with either housekeeper", { skip }, async () => {
  await member("zara", "wonder")
  for (let i = 0; i < 8; i++) {
    const id = await cleaning("r" + i)
    await Promise.all([complete(id), A.assignHousekeepingTask(id, "zara")])
    const task = await taskOf("r" + i)
    assert.equal(task.status, "COMPLETED")
    assert.ok(["cleaner-c", "zara"].includes(task.assignedToId))
    assert.equal((await A.assignHousekeepingTask(id, "zara")).success, false)
  }
  assert.equal(await stock(), 0) // 8 cleanings of 2 from 10, never below zero
})

for (const [what, data] of [["cancelled", { status: "CANCELLED" }], ["moved to another room", { unitId: "wonder-2" }]] as const) {
  test(`a booking being ${what} at the moment of starting: cleaning does not start`, { skip }, async () => {
    const id = await cleaning("r1", "wonder-1", false)
    const was = await taskOf("r1")
    let starting: Promise<unknown> = Promise.resolve()
    await prisma.$transaction(async (tx: any) => {
      await tx.reservation.update({ where: { id: "r1" }, data })
      starting = P.startCleaning(id, NOW)
      await blockedQuery(/FROM "Reservation" WHERE "id" = \$1 FOR SHARE/)
    })
    assert.deepEqual(await starting, { ok: false, reason: "BOOKING_CHANGED" })
    assert.deepEqual(await taskOf("r1"), was)
  })

  test(`a booking being ${what} at the moment of completing: completed, and no room changes`, { skip }, async () => {
    const id = await cleaning()
    let completing: Promise<unknown> = Promise.resolve()
    await prisma.$transaction(async (tx: any) => {
      await tx.reservation.update({ where: { id: "r1" }, data })
      completing = complete(id)
      await blockedQuery(/FROM "Reservation" WHERE "id" = \$1 FOR SHARE/)
    })
    assert.deepEqual(await completing, { ok: true, roomAvailable: false })
    assert.deepEqual([(await taskOf("r1")).status, await room("wonder-1"), await room("wonder-2")], ["COMPLETED", "DIRTY", "DIRTY"])
  })
}

test("two cleanings of one room finishing together: only the last one frees it", { skip }, async () => {
  for (let i = 0; i < 6; i++) {
    await prisma.reservation.deleteMany(); await prisma.housekeepingTask.deleteMany(); await setRoom("wonder-1", "DIRTY")
    const [a, b] = [await cleaning("a"), await cleaning("b")]
    const all = await Promise.all([complete(a), complete(b)])
    assert.deepEqual(all.map((r) => r.ok && r.roomAvailable).sort(), [false, true])
    assert.equal(await room("wonder-1"), "AVAILABLE")
  }
})

test("a guest checked in while cleaning is completed keeps the room occupied", { skip }, async () => {
  const id = await cleaning()
  await booking("next", "wonder-1", { status: "CONFIRMED", checkIn: ist("2026-12-28T14:00:00"), checkOut: ist("2026-12-30T11:00:00") })
  await Promise.all([updateReservationStatus("next", "CHECKED_IN"), complete(id)])
  assert.equal(await room("wonder-1"), "OCCUPIED")
})

// ---------- the room ----------

test("only a dirty room becomes available: occupied, maintenance and ready rooms keep their status", { skip }, async () => {
  for (const [status, after] of [["DIRTY", "AVAILABLE"], ["CLEANING", "AVAILABLE"], ["OCCUPIED", "OCCUPIED"], ["MAINTENANCE", "MAINTENANCE"], ["READY", "READY"], ["AVAILABLE", "AVAILABLE"]]) {
    const id = await cleaning("r-" + status)
    await setRoom("wonder-1", status)
    assert.deepEqual(await complete(id), { ok: true, roomAvailable: status !== after }, status)
    assert.equal(await room("wonder-1"), after)
  }
})

test("a room with a guest in it, or due by now, is not made available", { skip }, async () => {
  const stay = { checkIn: ist("2026-12-28T14:00:00"), checkOut: ist("2026-12-30T11:00:00") }
  const cases: [string, object, Date, boolean][] = [
    ["checked in early", { ...stay, status: "CHECKED_IN" }, DONE_AT, false],
    ["expected later today", { ...stay, status: "CONFIRMED" }, DONE_AT, true],
    ["due by now but not marked", { ...stay, status: "CONFIRMED" }, ist("2026-12-28T14:30:00"), false],
    ["manual booking, before 13:00", { checkIn: new Date("2026-12-28"), checkOut: new Date("2026-12-30"), status: "CONFIRMED" }, DONE_AT, true],
    ["manual booking, after 13:00", { checkIn: new Date("2026-12-28"), checkOut: new Date("2026-12-30"), status: "CONFIRMED" }, ist("2026-12-28T13:10:00"), false],
    ["cancelled", { ...stay, status: "CANCELLED" }, ist("2026-12-28T14:30:00"), true],
    ["in another room", { ...stay, status: "CHECKED_IN", unitId: "wonder-2" }, DONE_AT, true],
  ]
  for (const [name, over, now, free] of cases) {
    await prisma.housekeepingTask.deleteMany(); await prisma.reservation.deleteMany(); await setRoom("wonder-1", "DIRTY")
    const id = await cleaning()
    await booking("next", "wonder-1", over)
    assert.deepEqual(await complete(id, now), { ok: true, roomAvailable: free }, name)
    assert.equal(await room("wonder-1"), free ? "AVAILABLE" : "DIRTY", name)
  }
})

test("a long-stay guest, the same guest staying on, or a room sold again after an early departure keeps it closed", { skip }, async () => {
  const id = await cleaning()
  const long = await prisma.longStayBooking.create({ data: { ...LONG_STAY, unitId: "wonder-1", status: "CHECKED_IN", checkIn: new Date("2026-11-01"), checkOut: new Date("2026-12-01") } })
  assert.deepEqual(await complete(id), { ok: true, roomAvailable: false })
  await prisma.longStayBooking.delete({ where: { id: long.id } })

  const again = await cleaning("stays-on")
  await prisma.reservation.update({ where: { id: "stays-on" }, data: { checkOut: new Date(CHECKOUT.getTime() + DAY) } })
  assert.deepEqual(await complete(again), { ok: true, roomAvailable: false })
  await prisma.reservation.deleteMany(); await prisma.housekeepingTask.deleteMany()

  await booking("left-early", "wonder-1", { status: "CHECKED_OUT", checkOut: ist("2027-01-05T11:00:00") })
  await T.ensureCheckoutTask("left-early", NOW)
  const early = (await taskOf("left-early")).id
  assert.deepEqual(await P.startCleaning(early, NOW), { ok: true })
  await booking("resold", "wonder-1", { checkIn: NOW, checkOut: ist("2026-12-30T11:00:00") })
  assert.deepEqual(await complete(early), { ok: true, roomAvailable: false })
  assert.equal(await room("wonder-1"), "DIRTY")
})

test("a later checkout still to be cleaned keeps the room dirty, with or without its task", { skip }, async () => {
  const first = await cleaning("first")
  await booking("second", "wonder-1", { checkIn: CHECKOUT, checkOut: ist("2026-12-29T11:00:00") })
  const later = ist("2026-12-29T11:05:00")
  assert.deepEqual(await complete(first, later), { ok: true, roomAvailable: false }) // no task yet
  await prisma.housekeepingTask.update({ where: { id: first }, data: { status: "IN_PROGRESS", completedAt: null } })
  await T.ensureCheckoutTask("second", later)
  assert.deepEqual(await complete(first, later), { ok: true, roomAvailable: false }) // waiting
  const second = (await taskOf("second")).id
  assert.deepEqual(await P.startCleaning(second, later), { ok: true })
  assert.deepEqual(await complete(second, later), { ok: true, roomAvailable: true })
})

test("another cleaning still open for the room keeps it dirty, also an earlier one or one whose booking was cancelled", { skip }, async () => {
  const open: [string, object, object, boolean][] = [
    ["earlier, being cleaned", {}, { status: "IN_PROGRESS" }, false],
    ["earlier, waiting", {}, {}, false],
    ["cancelled, being cleaned", { status: "CANCELLED" }, { status: "IN_PROGRESS" }, false],
    ["cancelled, never started", { status: "CANCELLED" }, {}, true],
  ]
  for (const [name, bookingNow, taskNow, free] of open) {
    await prisma.housekeepingTask.deleteMany(); await prisma.reservation.deleteMany(); await setRoom("wonder-1", "DIRTY")
    const [checkIn, checkOut] = [4, 3].map((days) => new Date(CHECKOUT.getTime() - days * DAY))
    await booking("earlier", "wonder-1", { checkIn, checkOut })
    await T.ensureCheckoutTask("earlier", new Date(checkOut.getTime() + HOUR))
    await setTask("earlier", taskNow)
    await prisma.reservation.update({ where: { id: "earlier" }, data: bookingNow })
    assert.deepEqual(await complete(await cleaning()), { ok: true, roomAvailable: free }, name)
    assert.equal(await room("wonder-1"), free ? "AVAILABLE" : "DIRTY", name)
  }
})

test("an old open task does not keep the room dirty and is not changed", { skip }, async () => {
  const old = await oldTask()
  const id = await cleaning()
  assert.deepEqual(await complete(id), { ok: true, roomAvailable: true })
  assert.deepEqual(await prisma.housekeepingTask.findUnique({ where: { id: old.id } }), old)
})

test("cancelled or moved after the start: the admin can complete it, and neither room is freed", { skip }, async () => {
  for (const data of [{ status: "CANCELLED" }, { unitId: "wonder-2" }, { unitId: "sariska-1", propertyId: "sariska" }]) {
    await prisma.housekeepingTask.deleteMany(); await prisma.reservation.deleteMany()
    const id = await cleaning()
    await prisma.reservation.update({ where: { id: "r1" }, data })
    const booked = await prisma.reservation.findUnique({ where: { id: "r1" } })
    assert.deepEqual(await A.completeHousekeepingTask(id), { success: true, roomAvailable: false })
    assert.deepEqual([(await taskOf("r1")).status, await room("wonder-1"), await room("wonder-2"), await room("sariska-1")], ["COMPLETED", "DIRTY", "DIRTY", "DIRTY"])
    assert.deepEqual(await prisma.reservation.findUnique({ where: { id: "r1" } }), booked)
  }
})

// ---------- stock ----------

const finished = (taskId: string) => bus.emit("HOUSEKEEPING_TASK_COMPLETED", { taskId, unitId: "wonder-1", propertyId: "wonder" })

test("a repeated completion event takes no more stock, one after another or all at once", { skip }, async () => {
  const id = await cleaning()
  await complete(id)
  await finished(id)
  await Promise.all(Array.from({ length: 10 }, () => finished(id)))
  assert.equal(await stock(), 8)
})

test("a deduction that failed leaves nothing half done and can be repeated", { skip }, async () => {
  const id = await cleaning()
  await prisma.$executeRawUnsafe('ALTER TABLE "InventoryItem" ADD CONSTRAINT test_stuck CHECK ("quantity" >= 10)')
  try { assert.deepEqual(await complete(id), { ok: true, roomAvailable: true }) } finally { await prisma.$executeRawUnsafe('ALTER TABLE "InventoryItem" DROP CONSTRAINT test_stuck') }
  assert.deepEqual([(await taskOf("r1")).status, await stock()], ["COMPLETED", 10])
  await finished(id)
  await finished(id)
  assert.equal(await stock(), 8)
})

test("rooms finished at the same moment each take their stock", { skip }, async () => {
  const ids = [await cleaning("a", "wonder-1"), await cleaning("b", "wonder-2"), await cleaning("c", "wonder-1"), await cleaning("d", "wonder-2")]
  await Promise.all(ids.map((id) => complete(id)))
  assert.equal(await stock(), 2)
})

// ---------- WhatsApp ACCEPT ----------

const PHONE = "+91-test-cleaner-c"

// Each case is asked of the admin's button too: both must refuse, for the same reason.
const REFUSED: [string, string, RegExp, () => Promise<unknown>][] = [
  ["the guest has not left yet, also after an extension", "GUEST_NOT_LEFT", /has not checked out yet/, () => prisma.reservation.update({ where: { id: "r1" }, data: { status: "CHECKED_IN", checkOut: new Date(Date.now() + DAY) } })],
  ["the person is no longer in Housekeeping", "NO_HOUSEKEEPER", /only be started by a housekeeper/, () => prisma.teamMember.update({ where: { id: "cleaner-c" }, data: { department: "FRONT_DESK" } })],
  ["the person now belongs to another property", "NO_HOUSEKEEPER", /only be started by a housekeeper/, () => prisma.teamMember.update({ where: { id: "cleaner-c" }, data: { propertyId: "sariska" } })],
]
for (const [what, reason, reply, change] of REFUSED) {
  test(`ACCEPT is refused like the admin's button when ${what}`, { skip }, async () => {
    const id = await cleaning("r1", "wonder-1", false)
    await guestLeft("r1")
    await change()
    const was = await taskOf("r1")
    for (const command of ["ACCEPT", `ACCEPT ${id.slice(-6)}`]) {
      const answer = (await staffSends(PHONE, command)) ?? ""
      assert.match(answer, reply)
      assert.match(answer, /Nothing was changed/)
    }
    assert.deepEqual(await P.startCleaning(id), { ok: false, reason })
    assert.deepEqual(await taskOf("r1"), was)
    assert.deepEqual(whatsapp, [])
  })
}

for (const [what, data] of [["cancelled", { status: "CANCELLED" }], ["moved to another room", { unitId: "wonder-2" }]] as const) {
  test(`a booking being ${what} at the moment of ACCEPT: cleaning does not start`, { skip }, async () => {
    await cleaning("r1", "wonder-1", false)
    await guestLeft("r1")
    const was = await taskOf("r1")
    let accepting: Promise<string | null> = Promise.resolve(null)
    await prisma.$transaction(async (tx: any) => {
      await tx.reservation.update({ where: { id: "r1" }, data })
      accepting = staffSends(PHONE, "ACCEPT")
      await blockedQuery(/FROM "Reservation" WHERE "id" = \$1 FOR SHARE/)
    })
    assert.match((await accepting) ?? "", /cancelled or moved.*Nothing was changed/)
    assert.deepEqual(await taskOf("r1"), was)
  })
}

test("a task handed to someone else at the moment of ACCEPT is not taken back", { skip }, async () => {
  await member("zara", "wonder")
  await cleaning("r1", "wonder-1", false)
  await guestLeft("r1")
  let accepting: Promise<string | null> = Promise.resolve(null)
  await prisma.$transaction(async (tx: any) => {
    await tx.housekeepingTask.update({ where: { reservationId: "r1" }, data: { assignedToId: "zara" } })
    accepting = staffSends(PHONE, "ACCEPT")
    await blockedQuery(/UPDATE .*"HousekeepingTask"/)
  })
  assert.match((await accepting) ?? "", /already updated. Nothing was changed/)
  const task = await taskOf("r1")
  assert.deepEqual([task.status, task.startedAt, task.assignedToId], ["PENDING", null, "zara"])
})

test("ten ACCEPTs at once start it once", { skip }, async () => {
  await cleaning("r1", "wonder-1", false)
  await guestLeft("r1")
  const replies = await Promise.all(Array.from({ length: 10 }, () => staffSends(PHONE, "ACCEPT")))
  assert.equal(replies.filter((r) => /Task Accepted/.test(r ?? "")).length, 1)
  // The others are told so, in one of two ways: it was already started when they looked, or it was started meanwhile.
  assert.equal(replies.filter((r) => /already accepted|already updated. Nothing was changed/.test(r ?? "")).length, 9)
  const task = await taskOf("r1")
  assert.deepEqual([task.status, task.assignedToId], ["IN_PROGRESS", "cleaner-c"])
})

test("a plain ACCEPT passes over a stay that was extended and takes the room that is ready", { skip }, async () => {
  const extended = await cleaning("r1", "wonder-1", false)
  await cleaning("r2", "wonder-2", false)
  await prisma.reservation.update({ where: { id: "r1" }, data: { checkOut: new Date(Date.now() + DAY) } })
  await guestLeft("r2")
  assert.match((await staffSends(PHONE, "ACCEPT")) ?? "", /Task Accepted.*wonder room 2/)
  assert.deepEqual([(await taskOf("r1")).status, (await taskOf("r2")).status], ["PENDING", "IN_PROGRESS"])
  assert.match((await staffSends(PHONE, `ACCEPT ${extended.slice(-6)}`)) ?? "", /wonder room 1 has not checked out yet/)
})

// ---------- WhatsApp DONE ----------

test("DONE follows the same rules, once, and sends nothing", { skip }, async () => {
  const phone = "+91-test-cleaner-c"
  await cleaning("r1", "wonder-1", false)
  await guestLeft("r1")
  await staffSends(phone, "ACCEPT")
  assert.ok((await taskOf("r1")).startedAt)
  await setRoom("wonder-1", "MAINTENANCE")
  const reply = (await staffSends(phone, "DONE")) ?? ""
  assert.match(reply, /is recorded/)
  assert.doesNotMatch(reply, /READY/)
  assert.ok((await taskOf("r1")).completedAt)
  assert.deepEqual([(await taskOf("r1")).status, await room("wonder-1"), await stock()], ["COMPLETED", "MAINTENANCE", 8])
  await staffSends(phone, "DONE")
  assert.equal(await stock(), 8)
  assert.deepEqual(whatsapp, [])
})

test("DONE and the admin at the same moment complete it once", { skip }, async () => {
  const id = await cleaning()
  await Promise.all([staffSends("+91-test-cleaner-c", "DONE"), A.completeHousekeepingTask(id)])
  assert.deepEqual([(await taskOf("r1")).status, await stock()], ["COMPLETED", 8])
})

// ---------- tasks from before Week 9 ----------

const OLD = /old cleaning task, so it cannot be changed/
const everything = async () => ({
  tasks: await prisma.housekeepingTask.findMany({ orderBy: { id: "asc" } }),
  units: await prisma.unit.findMany({ orderBy: { id: "asc" } }),
  stock: await prisma.inventoryItem.findMany({ orderBy: { id: "asc" } }),
  claims: await prisma.messageClaim.count({ where: { key: { startsWith: "housekeeping_stock:" } } }),
})

for (const status of ["PENDING", "ACCEPTED", "IN_PROGRESS"]) {
  test(`ACCEPT and DONE change nothing on an old ${status} task, with or without its reference or a photo`, { skip }, async () => {
    const old = await oldTask({ status, startedAt: status === "IN_PROGRESS" ? NOW : null })
    const was = await everything()
    for (const command of ["ACCEPT", "DONE", "RESOLVE", "START"]) {
      for (const text of [command, `${command} ${old.id.slice(-6).toUpperCase()}`]) {
        assert.match((await staffSends("+91-test-cleaner-c", text)) ?? "", OLD, text)
        assert.match((await staffSends("+91-test-cleaner-c", text, "https://example.com/a.jpg")) ?? "", OLD, text)
        assert.deepEqual(await everything(), was, text)
      }
    }
    assert.deepEqual(whatsapp, [])
  })
}

test("eighteen old tasks stay exactly as they are through every command, also many at once", { skip }, async () => {
  const statuses = ["PENDING", "ACCEPTED", "IN_PROGRESS", "COMPLETED"]
  const old = []
  for (let i = 0; i < 18; i++) old.push(await oldTask({ status: statuses[i % 4], unitId: `wonder-${1 + (i % 2)}` }))
  const was = await everything()
  await Promise.all(old.flatMap((t) => ["ACCEPT", "DONE"].map((c) => staffSends("+91-test-cleaner-c", `${c} ${t.id.slice(-6)}`))))
  for (const text of ["ACCEPT", "DONE", "START", "RESOLVE"]) await staffSends("+91-test-cleaner-c", text)
  assert.deepEqual(await everything(), was)
})

test("an old task does not get in the way of a new one", { skip }, async () => {
  for (const status of ["PENDING", "IN_PROGRESS"]) {
    await prisma.housekeepingTask.deleteMany(); await prisma.reservation.deleteMany(); await setRoom("wonder-1", "DIRTY")
    const old = await oldTask({ status })
    const id = await cleaning("r1", "wonder-1", false)
    await guestLeft("r1")
    assert.match((await staffSends("+91-test-cleaner-c", "ACCEPT")) ?? "", /Task Accepted/)
    assert.equal((await taskOf("r1")).status, "IN_PROGRESS")
    // A started old task leaves it unclear which job is meant, so DONE needs the reference.
    if (status === "IN_PROGRESS") {
      assert.match((await staffSends("+91-test-cleaner-c", "DONE")) ?? "", /Which job/)
      assert.equal((await taskOf("r1")).status, "IN_PROGRESS")
    }
    assert.match((await staffSends("+91-test-cleaner-c", status === "PENDING" ? "DONE" : `DONE ${id.slice(-6)}`)) ?? "", /Amazing work/)
    assert.equal((await taskOf("r1")).status, "COMPLETED")
    assert.deepEqual(await prisma.housekeepingTask.findUnique({ where: { id: old.id } }), old)
  }
})

// ---------- the board ----------

test("the board offers one step at a time, and none for older or finished tasks", { skip }, async () => {
  const soon = new Date(Date.now() + DAY)
  const past = { checkIn: new Date(Date.now() - 2 * DAY), checkOut: new Date(Date.now() - HOUR) }
  for (const id of ["ready", "nobody", "staying", "started", "done", "started-gone"]) { await booking(id, "wonder-1", past); await T.ensureCheckoutTask(id) }
  await setTask("nobody", { assignedToId: null })
  await prisma.reservation.update({ where: { id: "staying" }, data: { checkOut: soon } })
  for (const id of ["started", "started-gone"]) await setTask(id, { status: "IN_PROGRESS", startedAt: NOW })
  await prisma.reservation.update({ where: { id: "started-gone" }, data: { status: "CANCELLED" } })
  await setTask("done", { status: "COMPLETED" })
  const old = await oldTask()
  const { initialData, teamMembers } = (await board()).props
  const shows = async (taskId: string) => {
    const html = renderToStaticMarkup(createElement(modal, { ticket: initialData.find((c: any) => c.id === taskId), isOpen: true, onClose: () => {}, teamMembers }))
    const button = (text: string) => { const m = html.match(new RegExp(`<button[^>]*>${text}</button>`)); return m ? (/ disabled=""/.test(m[0]) ? "off" : "on") : null }
    return [button("Start cleaning"), button("Mark as cleaned"), html.includes("The guest has not checked out yet.") || html.includes("Assign an active housekeeper first.")]
  }
  const idOf = async (r: string) => (await taskOf(r)).id
  assert.deepEqual(await shows(await idOf("ready")), ["on", null, false])
  assert.deepEqual(await shows(await idOf("nobody")), ["off", null, true])
  assert.deepEqual(await shows(await idOf("staying")), ["off", null, true])
  assert.deepEqual(await shows(await idOf("started")), [null, "on", false])
  assert.deepEqual(await shows(await idOf("started-gone")), [null, "on", false])
  assert.deepEqual(await shows(await idOf("done")), [null, null, false])
  assert.deepEqual(await shows(old.id), [null, null, false])
})
