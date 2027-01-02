// Scheduled automations, alerts that clear themselves, the backlog page's numbers and the closing of old stays, against a
// real PostgreSQL database. WhatsApp and push are faked. Needs AUTOMATION_TEST_DATABASE_URL: a scratch LOCAL database with
// the OS schema and every file in prisma/sql. The tests TRUNCATE tables, so any other host is refused.
// AUTOMATION_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const DB_URL = process.env.AUTOMATION_TEST_DATABASE_URL || ""
const skip = !DB_URL && "AUTOMATION_TEST_DATABASE_URL not set"
const TABLES = ["SyncLog", "MessageClaim", "LoyaltyAuditLog", "LoyaltyNotification", "MemberTierHistory", "PointAllocation", "PointTransaction", "Membership", "GuestMessagingPreference", "HousekeepingTask", "TicketAuditLog", "Ticket", "AdminNotification", "WhatsAppMessage", "InboxConversation", "TeamMember", "Reservation", "Guest", "Unit", "Property"]
const HOUR = 3600_000
const DAY = 24 * HOUR
const ist = (s: string) => new Date(s + "+05:30")
const ON = { AUTOMATION_GUEST_MESSAGES: "on" }

let prisma: any
let cron: typeof import("../lib/events/cron")
let stays: typeof import("../lib/reservations/stale-stays")
const sent: { to: string; template?: string; text: string }[] = []
let outcome: () => Promise<{ success: boolean }> = async () => ({ success: true })

before(async () => {
  if (skip) return
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(DB_URL).hostname), "refusing to run: not a local database")
  for (const name of ["FEEDBACK_ENABLED", "WHATSAPP_PROVIDER", "ARRIVAL_WIFI_ENABLED", "AUTOMATION_GUEST_MESSAGES", "TICKET_ALERTS_START_AT", "HOUSEKEEPING_START_AT", "LOYALTY_PROGRAM_START"]) delete process.env[name]
  if (process.env.AUTOMATION_TEST_PRISMA_WASM === "1") {
    const pg = require("pg")
    const { PrismaPg } = require("@prisma/adapter-pg")
    const { PrismaClient } = require("@prisma/client/wasm")
    prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: DB_URL, max: 10 })) })
  } else {
    const { PrismaClient } = require("@prisma/client")
    prisma = new PrismaClient({ datasourceUrl: DB_URL })
  }
  for (const method of ["log", "warn", "error"] as const) mock.method(console, method, () => {})
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: {
      // Like the real one: every try is logged.
      sendWhatsAppMessage: async (to: string, type: string, text: string, template?: string, entity?: string, entityId?: string) => {
        const result = await outcome()
        if (result.success) sent.push({ to, template, text })
        await prisma.whatsAppMessage.create({ data: { direction: "OUTBOUND", from: "x", to, messageType: type, content: text, templateName: template, status: result.success ? "DELIVERED" : "FAILED", relatedEntityType: entity, relatedEntityId: entityId } })
        return result
      },
    },
  })
  mock.module(mod("lib/notifications/push.ts"), { namedExports: { sendPushToAdmin: async () => 0 } })
  cron = await import(mod("lib/events/cron.ts"))
  stays = await import(mod("lib/reservations/stale-stays.ts"))
})

after(async () => { await prisma?.$disconnect() })

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  sent.length = 0
  outcome = async () => ({ success: true })
  await prisma.property.create({ data: { id: "p1", name: "Villa", slug: "p1", address: "a", city: "c", state: "s", country: "IN", phone: "1", email: "a@example.com", timezone: "Asia/Kolkata" } })
  for (const id of ["u1", "u2"]) await prisma.unit.create({ data: { id, propertyId: "p1", name: id.toUpperCase(), type: "Studio", floor: "1", capacity: 2, status: "OCCUPIED" } })
})

let n = 0
async function stay(checkIn: string, checkOut: string, status: string, extra: any = {}, phone = `+9190000${String(++n).padStart(5, "0")}`) {
  const guest = await prisma.guest.create({ data: { name: "Test Guest", phone } })
  return prisma.reservation.create({ data: { guestId: guest.id, unitId: "u1", propertyId: "p1", checkIn: ist(checkIn), checkOut: ist(checkOut), status, source: "OTA", totalAmount: 5000, ...extra } })
}
const ticket = (extra: any = {}) =>
  prisma.ticket.create({ data: { propertyId: "p1", unitId: "u1", reporterId: "g", reporterType: "GUEST", category: "MAINTENANCE", description: "Fan is noisy", priority: "HIGH", status: "OPEN", createdAt: ist("2027-01-05T09:00:00"), slaDeadline: ist("2027-01-05T10:00:00"), ...extra } })
const templates = () => sent.map((m) => m.template).sort()

// ---------- guest messages ----------

test("nothing is sent until the switch is on: the run only counts", { skip }, async () => {
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  for (const env of [{}, { AUTOMATION_GUEST_MESSAGES: "true" }, { AUTOMATION_GUEST_MESSAGES: "" }]) {
    const run = await cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env })
    assert.deepEqual(run.preArrival, { would_send: 1 })
  }
  assert.equal(sent.length, 0)
  assert.equal(await prisma.messageClaim.count(), 0)
})

test("arrivals of today and tomorrow in India get one message; others get none", { skip }, async () => {
  const today = await stay("2027-01-05T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  const tomorrowLate = await stay("2027-01-06T23:30:00", "2027-01-07T11:00:00", "CONFIRMED")
  await stay("2027-01-07T00:30:00", "2027-01-08T11:00:00", "CONFIRMED") // still 6 January in UTC
  await stay("2027-01-04T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CANCELLED")
  const now = ist("2027-01-05T10:00:00")
  assert.deepEqual((await cron.runAutomations({ now, env: ON })).preArrival, { sent: 2 })
  assert.deepEqual((await cron.runAutomations({ now, env: ON })).preArrival, { already_sent: 2 })
  const ids = (await prisma.whatsAppMessage.findMany()).map((m: any) => m.relatedEntityId).sort()
  assert.deepEqual(ids, [today.id, tomorrowLate.id].sort())
})

test("checkout instructions go in the morning, only to guests who are in and leave today", { skip }, async () => {
  await stay("2027-01-03T14:00:00", "2027-01-05T11:00:00", "CHECKED_IN")
  await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN") // an old stay nobody closed
  await stay("2027-01-03T14:00:00", "2027-01-06T11:00:00", "CHECKED_IN")
  await stay("2027-01-03T14:00:00", "2027-01-05T11:00:00", "CHECKED_OUT")
  assert.deepEqual((await cron.runAutomations({ now: ist("2027-01-05T06:59:00"), env: ON })).checkout, {})
  assert.deepEqual((await cron.runAutomations({ now: ist("2027-01-05T10:00:00"), env: ON })).checkout, {})
  assert.deepEqual((await cron.runAutomations({ now: ist("2027-01-05T07:30:00"), env: ON })).checkout, { sent: 1 })
  assert.deepEqual(templates(), ["checkout_instructions"])
})

test("no messages at night", { skip }, async () => {
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  for (const t of ["00:10", "06:59", "20:00", "23:59"]) await cron.runAutomations({ now: ist(`2027-01-05T${t}:00`), env: ON })
  assert.equal(sent.length, 0)
})

test("a guest who opted out, or has no number, gets nothing", { skip }, async () => {
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED", {}, "9000012345") // stored without the country code
  await prisma.guestMessagingPreference.create({ data: { phone: "+919000012345", feedbackOptOut: true } })
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED", {}, "")
  assert.deepEqual((await cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env: ON })).preArrival, { opted_out: 1, no_phone: 1 })
  assert.equal(sent.length, 0)
})

test("when the opt-outs cannot be read, nothing is sent and the run reports a failure", { skip }, async () => {
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  await prisma.$executeRawUnsafe('ALTER TABLE "GuestMessagingPreference" RENAME TO "away"')
  try {
    const run = await cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env: ON })
    assert.equal(run.status, "partial")
    assert.equal(sent.length, 0)
  } finally {
    await prisma.$executeRawUnsafe('ALTER TABLE "away" RENAME TO "GuestMessagingPreference"')
  }
})

test("a booking event and the scheduled job share one message", { skip }, async () => {
  const r = await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  const { eventBus } = await import("../lib/events/bus")
  await eventBus.emit("UPCOMING_CHECK_IN", { reservationId: r.id, guestId: r.guestId, propertyId: "p1", externalBookingId: "x", status: r.status, checkIn: r.checkIn, checkOut: r.checkOut })
  assert.deepEqual((await cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env: ON })).preArrival, { already_sent: 1 })
  assert.equal(sent.length, 1)
})

test("a refused message is tried again by later runs, three times at most", { skip }, async () => {
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  let tries = 0
  outcome = async () => { tries++; return { success: false } }
  const now = ist("2027-01-05T14:00:00")
  for (let i = 0; i < 3; i++) {
    const run = await cron.runAutomations({ now, env: ON })
    assert.deepEqual([run.status, run.preArrival], ["partial", { failed: 1 }])
  }
  assert.deepEqual((await cron.runAutomations({ now, env: ON })).preArrival, { gave_up: 1 })
  assert.equal(tries, 3)
})

// ---------- running ----------

test("runs that start together: one works, the others stand back, and each guest gets one message", { skip }, async () => {
  for (let i = 0; i < 4; i++) await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  outcome = async () => { await new Promise((r) => setTimeout(r, 30)); return { success: true } }
  const runs = await Promise.all(Array.from({ length: 6 }, () => cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env: ON })))
  assert.ok(runs.some((r) => r.status === "busy"))
  assert.equal(sent.length, 4)
  assert.equal(await prisma.messageClaim.count({ where: { key: "automations:run" } }), 0, "the lock is given back")
})

test("a lock left by a crashed run expires", { skip }, async () => {
  await prisma.messageClaim.create({ data: { key: "automations:run", createdAt: new Date(Date.now() - 60_000) } })
  assert.equal((await cron.runAutomations({ now: ist("2027-01-05T14:00:00") })).status, "busy")
  await prisma.messageClaim.update({ where: { key: "automations:run" }, data: { createdAt: new Date(Date.now() - 6 * 60_000) } })
  assert.equal((await cron.runAutomations({ now: ist("2027-01-05T14:00:00") })).status, "done")
})

test("every run is logged, and one failing part does not stop the others", { skip }, async () => {
  await ticket()
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  await prisma.$executeRawUnsafe('ALTER TABLE "TicketAuditLog" RENAME TO "away"')
  let run
  try {
    run = await cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env: { ...ON, TICKET_ALERTS_START_AT: "2027-01-01" } })
  } finally {
    await prisma.$executeRawUnsafe('ALTER TABLE "away" RENAME TO "TicketAuditLog"')
  }
  assert.equal(run.status, "partial")
  assert.match(run.errors[0], /^tickets: /)
  assert.deepEqual(run.preArrival, { sent: 1 })
  assert.equal((await prisma.ticket.findFirst()).status, "OPEN", "the escalation was rolled back with its log entry")
  const log = await prisma.syncLog.findFirst()
  assert.deepEqual([log.source, log.status, log.recordsCreated, !!log.completedAt], ["AUTOMATIONS", "FAILED", 1, true])
})

test("a dry run writes nothing at all", { skip }, async () => {
  await ticket()
  await stay("2027-01-06T14:00:00", "2027-01-07T11:00:00", "CONFIRMED")
  await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN")
  const run = await cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env: { ...ON, TICKET_ALERTS_START_AT: "2027-01-01" }, dryRun: true })
  assert.deepEqual([run.status, run.preArrival, run.tickets, run.staysNotCheckedOut], ["dry_run", { would_send: 1 }, { would_escalate: 1 }, 1])
  assert.deepEqual([sent.length, await prisma.syncLog.count(), await prisma.messageClaim.count(), await prisma.adminNotification.count(), await prisma.ticketAuditLog.count()], [0, 0, 0, 0, 0])
})

// ---------- tickets ----------

test("old tickets are never touched: no start date means off, and only tickets made after it count", { skip }, async () => {
  await ticket({ createdAt: ist("2026-10-30T09:00:00"), slaDeadline: ist("2026-10-31T09:00:00") })
  for (const env of [{}, { TICKET_ALERTS_START_AT: "soon" }, { TICKET_ALERTS_START_AT: "2027-01-04" }]) {
    assert.deepEqual((await cron.runAutomations({ now: ist("2027-01-05T14:00:00"), env })).tickets, { left_for_staff: 1 })
  }
  assert.equal((await prisma.ticket.findFirst()).status, "OPEN")
  assert.equal(await prisma.adminNotification.count(), 0)
})

test("a late ticket is escalated and announced once; finished ones are not", { skip }, async () => {
  const late = { createdAt: new Date(Date.now() - 2 * HOUR), slaDeadline: new Date(Date.now() - HOUR) }
  const t = await ticket(late)
  for (const status of ["RESOLVED", "VERIFIED", "CLOSED"]) await ticket({ ...late, status })
  const env = { TICKET_ALERTS_START_AT: "2026-01-01" }
  assert.deepEqual((await cron.runAutomations({ now: new Date(), env })).tickets, { escalated: 1, announced: 1 })
  assert.deepEqual((await cron.runAutomations({ now: new Date(), env })).tickets, {})
  const bells = await prisma.adminNotification.findMany({ where: { type: "SLA_BREACHED" } })
  assert.deepEqual(bells.map((b: any) => [b.groupKey, b.count]), [[`sla:${t.id}`, 1]])
  const log = await prisma.ticketAuditLog.findMany()
  assert.deepEqual(log.map((l: any) => [l.ticketId, l.fromStatus, l.toStatus]), [[t.id, "OPEN", "ESCALATED"]])
})

test("an escalation whose alert was lost is announced by the next run", { skip }, async () => {
  const t = await ticket({ status: "ESCALATED" })
  await prisma.ticketAuditLog.create({ data: { ticketId: t.id, action: "TICKET_ESCALATED", actorId: "system", actorType: "MANAGEMENT", toStatus: "ESCALATED" } })
  assert.deepEqual((await cron.runAutomations({ now: new Date(), env: { TICKET_ALERTS_START_AT: "2027-01-01" } })).tickets, { announced: 1 })
})

test("unaccepted tickets are passed on three times on their first day, and old ones not at all", { skip }, async () => {
  const SECRET = "automation-test-secret-123"
  process.env.CRON_SECRET = SECRET
  for (const id of ["a", "b"]) await prisma.teamMember.create({ data: { id, name: id, role: "STAFF", department: "Housekeeping", whatsappNumber: "+919000000002", phone: "+919000000002", propertyId: "p1" } })
  const fresh = await ticket({ status: "ASSIGNED", assignedToId: "a", createdAt: new Date() })
  const old = await ticket({ status: "ASSIGNED", assignedToId: "a", createdAt: new Date(Date.now() - 3 * DAY) })
  const { GET } = await import(mod("app/api/cron/escalate-tickets/route.ts"))
  const counts: number[] = []
  for (let i = 0; i < 5; i++) {
    await prisma.$executeRawUnsafe(`UPDATE "Ticket" SET "updatedAt" = now() - interval '1 day'`)
    counts.push((await (await GET(new Request("https://x.test/", { headers: { authorization: `Bearer ${SECRET}` } }))).json()).escalatedCount)
  }
  assert.deepEqual(counts, [1, 1, 1, 0, 0])
  assert.equal(await prisma.ticketAuditLog.count({ where: { ticketId: fresh.id } }), 3)
  assert.equal(await prisma.ticketAuditLog.count({ where: { ticketId: old.id } }), 0)
})

// ---------- alerts that clear themselves ----------

const bell = (groupKey: string) => prisma.adminNotification.create({ data: { type: "X", title: "t", groupKey } })
const unread = async () => (await prisma.adminNotification.findMany({ where: { readAt: null } })).map((b: any) => b.groupKey).sort()

test("opening or closing a conversation clears its own alert and no other", { skip }, async () => {
  const inbox = await import("../lib/inbox/service")
  const [a, b] = await Promise.all(["1", "2"].map((t) => prisma.inboxConversation.create({ data: { channel: "AIRBNB", externalThreadId: t } })))
  for (const key of [`inbox:${a.id}`, `inbox:${b.id}`, "wa:919000000009", "wa:919000000008"]) await bell(key)
  await inbox.markConversationRead(a.id)
  assert.deepEqual(await unread(), [`inbox:${b.id}`, "wa:919000000008", "wa:919000000009"].sort())
  await inbox.setConversationStatus(b.id, "CLOSED")
  await inbox.markConversationRead("wa:+919000000009")
  assert.deepEqual(await unread(), ["wa:919000000008"])
})

test("finishing a cleaning or a ticket clears its alerts; other ticket changes do not", { skip }, async () => {
  const { eventBus } = await import("../lib/events/bus")
  for (const key of ["housekeeping-overdue:t1", "housekeeping-overdue:t2", "ticket:k1", "sla:k1", "ticket:k2"]) await bell(key)
  await eventBus.emit("HOUSEKEEPING_TASK_COMPLETED", { taskId: "t1", unitId: "u1", propertyId: "p1" })
  await eventBus.emit("TICKET_UPDATED", { ticketId: "k2", propertyId: "p1", priority: "HIGH", status: "IN_PROGRESS" })
  await eventBus.emit("TICKET_UPDATED", { ticketId: "k1", propertyId: "p1", priority: "HIGH", status: "CLOSED" })
  assert.deepEqual(await unread(), ["housekeeping-overdue:t2", "ticket:k2"])
})

// ---------- stays nobody checked out ----------

const NOW = ist("2027-01-05T14:00:00")

test("the team is reminded once a day about open stays, and nobody is checked out", { skip }, async () => {
  await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN")
  await stay("2027-01-03T14:00:00", "2027-01-05T12:30:00", "CHECKED_IN") // inside the two hours of grace
  for (const t of ["11:00", "13:00", "15:00"]) assert.equal((await cron.runAutomations({ now: ist(`2027-01-05T${t}:00`) })).staysNotCheckedOut, 1 + (t === "15:00" ? 1 : 0))
  const bells = await prisma.adminNotification.findMany()
  assert.deepEqual(bells.map((b: any) => [b.type, b.count, b.href]), [["STAYS_NOT_CHECKED_OUT", 1, "/operations/backlog"]])
  assert.equal(await prisma.reservation.count({ where: { status: "CHECKED_IN" } }), 2)
})

test("the preview lists only stays past checkout, with what closing them touches and no guest details", { skip }, async () => {
  const old = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN")
  await stay("2026-12-05T14:00:00", "2027-01-08T11:00:00", "CHECKED_IN") // the next guest, still in
  await stay("2026-12-03T14:00:00", "2026-12-06T11:00:00", "CHECKED_IN", { unitId: "u2" }, "")
  const rows = await stays.previewStaleStays(prisma, NOW)
  assert.deepEqual(rows.map((r) => [r.unit, r.daysPast, r.laterStayBegan, r.hasPhone, r.cleaning]), [["U1", 31, true, true, "none"], ["U2", 30, false, false, "none"]])
  assert.equal(rows[0].reservationId, old.id)
  assert.doesNotMatch(JSON.stringify(rows), /Test Guest|\+91/)
})

test("closing touches only the listed stays: no room, task, event, message, points or membership", { skip }, async () => {
  const a = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN", { taxAmount: 0, paidAmount: 5000, paymentStatus: "PAID" })
  const b = await stay("2026-12-03T14:00:00", "2026-12-06T11:00:00", "CHECKED_IN", { unitId: "u2" })
  const current = await stay("2027-01-03T14:00:00", "2027-01-08T11:00:00", "CHECKED_IN")
  const result = await stays.closeStays(prisma, [a.id, a.id, current.id, "missing"], "Asha", NOW)
  assert.deepEqual(result.closed, [a.id])
  assert.deepEqual(result.skipped.map((s) => s.reason), ["not_past_checkout", "not_found"])
  const status = async (id: string) => (await prisma.reservation.findUnique({ where: { id } })).status
  assert.deepEqual([await status(a.id), await status(b.id), await status(current.id)], ["CHECKED_OUT", "CHECKED_IN", "CHECKED_IN"])
  assert.equal(await prisma.unit.count({ where: { status: "OCCUPIED" } }), 2)

  // What runs later must not undo the quiet: the daily loyalty job and a direct reconcile.
  const { reconcileRecentReservations } = await import("../lib/loyalty/jobs")
  const { reconcileReservation } = await import("../lib/loyalty/earning")
  await reconcileRecentReservations(NOW)
  assert.equal((await reconcileReservation(a.id, NOW)).reason, "held")
  for (const table of ["membership", "pointTransaction", "loyaltyNotification", "housekeepingTask", "adminNotification"]) assert.equal(await prisma[table].count(), 0, table)
  assert.equal(sent.length, 0)

  const audit = await prisma.loyaltyAuditLog.findMany()
  assert.deepEqual(audit.map((x: any) => [x.actor, x.action, x.details.reservationId, x.details.batch]), [["Asha", "STAY_CLOSED_LATE", a.id, result.batch]])
  assert.doesNotMatch(JSON.stringify(audit), /Test Guest|\+91/)
})

test("without the hold the same stay would earn points: the hold is what keeps it quiet, also for the tier", { skip }, async () => {
  const { reconcileReservation } = await import("../lib/loyalty/earning")
  const { qualifyingSpend } = await import("../lib/loyalty/members")
  const r = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN", { totalAmount: 90000 }, "+919000077777")
  const { closed } = await stays.closeStays(prisma, [r.id], "Asha", NOW)
  const member = { phone: "+919000077777", guestId: null }
  assert.equal(closed.length, 1)
  assert.equal(await qualifyingSpend(prisma, member, NOW), 0)
  await prisma.messageClaim.deleteMany({ where: { key: `loyalty_hold:${r.id}` } })
  assert.ok((await qualifyingSpend(prisma, member, NOW)) > 0)
  assert.equal((await reconcileReservation(r.id, NOW)).action, "earned")
})

test("stays that already have points, or that staff checked out meanwhile, are left alone", { skip }, async () => {
  const r = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN")
  const m = await prisma.membership.create({ data: { phone: "+919000066666", tier: "STAR", points: 0, membershipNumber: "RBM-1", referralCode: "RBAAAAAA" } })
  await prisma.pointTransaction.create({ data: { membershipId: m.id, reservationId: r.id, amount: 1, type: "ADJUSTMENT", description: "x", idempotencyKey: "x" } })
  const done = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_OUT")
  assert.deepEqual((await stays.closeStays(prisma, [r.id, done.id], "Asha", NOW)).skipped.map((s) => s.reason), ["has_points", "changed"])
  await assert.rejects(() => stays.closeStays(prisma, [r.id], " ", NOW), /who confirmed/)
})

test("two people closing the same list at once write one record each stay", { skip }, async () => {
  const r = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN")
  const runs = await Promise.all([1, 2, 3].map(() => stays.closeStays(prisma, [r.id], "Asha", NOW)))
  assert.equal(runs.flatMap((x) => x.closed).length, 1)
  assert.equal(await prisma.loyaltyAuditLog.count(), 1)
})

test("a batch can be put back once, and a stay changed since is not touched", { skip }, async () => {
  const a = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN")
  const b = await stay("2026-12-03T14:00:00", "2026-12-05T11:00:00", "CHECKED_IN")
  const { batch } = await stays.closeStays(prisma, [a.id, b.id], "Asha", NOW)
  await prisma.reservation.update({ where: { id: b.id }, data: { status: "CANCELLED" } })
  assert.deepEqual(await stays.undoStays(prisma, batch, "Asha"), { reopened: [a.id], skipped: [b.id] })
  assert.equal((await prisma.reservation.findUnique({ where: { id: a.id } })).status, "CHECKED_IN")
  assert.equal(await prisma.messageClaim.count({ where: { key: `loyalty_hold:${a.id}` } }), 0)
  assert.deepEqual((await stays.undoStays(prisma, batch, "Asha")).reopened, [])
})

// ---------- backlog page ----------

test("the backlog counts overdue work, explains it, and changes nothing", { skip }, async () => {
  const { getBacklog } = await import("../lib/operations/backlog")
  const old = await stay("2026-12-28T14:00:00", "2026-12-30T11:00:00", "CHECKED_IN")
  const next = await stay("2026-12-30T14:00:00", "2027-01-09T11:00:00", "CHECKED_IN")
  const task = (reservationId: string, checkOut: string, extra: any = {}) =>
    prisma.housekeepingTask.create({ data: { unitId: "u1", propertyId: "p1", type: "CHECKOUT_CLEAN", status: "PENDING", scheduledFor: ist(checkOut), reservationId, dueAt: new Date(ist(checkOut).getTime() + 3 * HOUR), ...extra } })
  await task(old.id, "2026-12-30T11:00:00")
  await task(next.id, "2027-01-09T11:00:00") // not due yet
  await ticket({ status: "ASSIGNED" })
  await ticket({ status: "CLOSED" })
  await bell("a")
  const b = await getBacklog(NOW, prisma)
  assert.deepEqual(b.stays.map((s) => [s.reservationId, s.cleaning]), [[old.id, "open"]])
  assert.deepEqual(b.cleaning, [{ property: "Villa", overdue: 1, notStarted: 1, unassigned: 1, laterStay: 1 }])
  assert.deepEqual(b.tickets.map((t) => [t.status, t.assignee, t.place]), [["ASSIGNED", null, "U1"]])
  assert.deepEqual(b.notifications.map((x) => [x.type, x.unread]), [["X", 1]])
  assert.doesNotMatch(JSON.stringify(b), /Test Guest|\+91/)
  assert.equal(await prisma.adminNotification.count({ where: { readAt: null } }), 1)
})
