// Week 9 step 1 against a real PostgreSQL database: one cleaning task per booking, older tasks unaffected.
// Needs HOUSEKEEPING_TEST_DATABASE_URL: a scratch LOCAL database with the OS schema and
// prisma/sql/2026-12-24_housekeeping_checkout_tasks.sql. The tests TRUNCATE tables, so any other host is refused.
// HOUSEKEEPING_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"

const DB_URL = process.env.HOUSEKEEPING_TEST_DATABASE_URL || ""
const skip = !DB_URL && "HOUSEKEEPING_TEST_DATABASE_URL not set"
let prisma: any

const HOUR = 60 * 60 * 1000
const checkOut = new Date("2026-12-28T11:00:00+05:30")
const legacy = (over: object = {}) =>
  prisma.housekeepingTask.create({ data: { propertyId: "p1", unitId: "u1", type: "CHECKOUT_CLEAN", scheduledFor: new Date("2026-10-16T04:30:00Z"), ...over } })
const forBooking = (reservationId: string) => legacy({ reservationId, scheduledFor: checkOut, dueAt: new Date(checkOut.getTime() + 3 * HOUR) })
const booking = (id: string) =>
  prisma.reservation.create({ data: { id, guestId: "g1", unitId: "u1", propertyId: "p1", checkIn: new Date("2026-12-27T14:00:00+05:30"), checkOut, status: "CONFIRMED", source: "OTA", totalAmount: 0 } })

before(async () => {
  if (skip) return
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(DB_URL).hostname), "refusing to run: not a local database")
  if (process.env.HOUSEKEEPING_TEST_PRISMA_WASM === "1") {
    const pg = require("pg")
    const { PrismaPg } = require("@prisma/adapter-pg")
    const { PrismaClient } = require("@prisma/client/wasm")
    prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: DB_URL, max: 10 })) })
  } else {
    const { PrismaClient } = require("@prisma/client")
    prisma = new PrismaClient({ datasourceUrl: DB_URL })
  }
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe('TRUNCATE "HousekeepingTask", "Reservation", "Guest", "Unit", "Property" CASCADE')
  await prisma.property.create({ data: { id: "p1", name: "Test", slug: "test", address: "-", city: "-", state: "-", country: "IN", phone: "-", email: "t@example.com", timezone: "Asia/Kolkata" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "Unit 1", type: "Studio", floor: "1", capacity: 2 } })
  await prisma.guest.create({ data: { id: "g1", name: "Test Guest", phone: "" } })
  await booking("r1")
})

after(async () => { if (prisma) await prisma.$disconnect() })

test("many older tasks can have no booking, even in one unit", { skip }, async () => {
  await legacy()
  await legacy()
  const rows = await prisma.housekeepingTask.findMany()
  assert.equal(rows.length, 2)
  for (const r of rows) assert.deepEqual([r.reservationId, r.dueAt, r.overdueAlertedAt], [null, null, null])
})

test("an older open task in the unit does not stop a task for a new booking", { skip }, async () => {
  await legacy()
  const task = await forBooking("r1")
  assert.equal(task.dueAt.toISOString(), "2026-12-28T08:30:00.000Z") // 14:00 IST
})

test("a booking gets one task, even when created twenty times at once", { skip }, async () => {
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => forBooking("r1")))
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1)
  for (const r of results) if (r.status === "rejected") assert.equal(r.reason.code, "P2002")
  assert.equal(await prisma.housekeepingTask.count({ where: { reservationId: "r1" } }), 1)
})

test("two bookings in one unit get a task each", { skip }, async () => {
  await booking("r2")
  await forBooking("r1")
  await forBooking("r2")
  assert.equal(await prisma.housekeepingTask.count(), 2)
})

test("a task cannot point at a booking that does not exist", { skip }, async () => {
  await assert.rejects(forBooking("missing"), (e: any) => e.code === "P2003")
})

test("deleting a booking keeps its task", { skip }, async () => {
  const task = await forBooking("r1")
  await prisma.reservation.delete({ where: { id: "r1" } })
  assert.equal((await prisma.housekeepingTask.findUnique({ where: { id: task.id } })).reservationId, null)
})
