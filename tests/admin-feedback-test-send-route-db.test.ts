// app/api/admin/feedback-test-send against a real PostgreSQL database: the successful exact-reservation path,
// that a repeat call cannot create a duplicate FeedbackRequest/FeedbackSend, the existing-request "resume" path
// (a request created earlier - e.g. outside the send window - gets sendDue() called on it instead of just being
// reported as "exists"), that resuming is itself idempotent, that a request which is no longer SCHEDULED is never
// resumed or sent, and that an expired test override blocks resuming before the existing request is even looked
// up. Twilio is faked.
// Needs FEEDBACK_TEST_DATABASE_URL (a scratch database with the OS schema and prisma/sql/2026-12-13_guest_feedback.sql).
// The tests TRUNCATE tables: never point this at a real database. FEEDBACK_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href
const DB_URL = process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "FEEDBACK_TEST_DATABASE_URL not set"

const TABLES = [
  "FeedbackUpdate", "Feedback", "FeedbackSend", "FeedbackRequest", "GuestMessagingPreference", "TwilioInboundEvent", "TicketAuditLog", "Ticket",
  "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property",
]
const ist = (s: string) => new Date(s + "+05:30")
const NOON = ist("2026-12-21T13:00:00")
const RESERVATION_ID = "wk8test_reservation_riyaan"
const PHONE = "+918712308682"

let prisma: any
let transport: typeof import("../lib/feedback/transport")
let route: typeof import("../app/api/admin/feedback-test-send/route")
const sends: { to: string; contentSid: string }[] = []

let guardDenied = false
mock.module(mod("lib/auth/guard.ts"), {
  namedExports: { adminApiGuard: async () => (guardDenied ? (new Response("{}", { status: 401 }) as unknown as Response) : null) },
})

before(async () => {
  if (skip) return
  Object.assign(process.env, {
    FEEDBACK_ENABLED: "true",
    FEEDBACK_START_AT: "2026-12-20",
    FEEDBACK_ASK_TEMPLATE_SID: "HX" + "a".repeat(32),
    FEEDBACK_FINAL_TEMPLATE_SID: "HX" + "b".repeat(32),
    FEEDBACK_TEAM_EMAIL: "team@example.com",
    TWILIO_ACCOUNT_SID: "ACtest",
    TWILIO_AUTH_TOKEN: "test-auth-token",
    TWILIO_WHATSAPP_NUMBER: "+910000000000",
    TWILIO_WEBHOOK_URL: "https://os.example.com/api/whatsapp/webhook",
    TWILIO_SIGNATURE_MODE: "enforce",
    RESEND_API_KEY: "re_test",
    INBOX_FROM_EMAIL: "os@example.com",
    FEEDBACK_TEST_RESERVATION_ID: RESERVATION_ID,
    FEEDBACK_TEST_OVERRIDE_EXPIRES_AT: new Date(NOON.getTime() + 3_600_000).toISOString(),
  })
  delete process.env.WHATSAPP_PROVIDER
  if (process.env.FEEDBACK_TEST_PRISMA_WASM === "1") {
    const pg = require("pg")
    const { PrismaPg } = require("@prisma/adapter-pg")
    const { PrismaClient } = require("@prisma/client/wasm")
    prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: DB_URL, max: 10 })) })
  } else {
    const { PrismaClient } = require("@prisma/client")
    prisma = new PrismaClient({ datasourceUrl: DB_URL })
  }
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  transport = await import("../lib/feedback/transport")
  transport.setFeedbackTransport(async (m) => {
    sends.push({ to: m.to, contentSid: m.contentSid })
    return { ok: true, sid: "SM" + sends.length }
  })
  route = await import("../app/api/admin/feedback-test-send/route")
})

after(async () => {
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  sends.length = 0
  guardDenied = false
  await prisma.property.create({ data: { id: "p1", name: "Wonder Megacity Alwar", slug: "wonder-megacity-alwar", address: "a", city: "Alwar", state: "RJ", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "Studio 807", type: "Studio", floor: "8", capacity: 2 } })
  const guest = await prisma.guest.create({ data: { id: "wk8test_guest_riyaan", name: "Riyaan (Week 8 test)", phone: PHONE } })
  await prisma.reservation.create({
    data: {
      id: RESERVATION_ID, guestId: guest.id, unitId: "u1", propertyId: "p1", status: "CHECKED_OUT", source: "DIRECT", totalAmount: 1,
      checkIn: ist("2026-12-19T14:00:00"), checkOut: ist("2026-12-21T11:30:00"),
    },
  })
})

test(
  "authorized, active override, eligible test reservation: creates exactly one FeedbackRequest and sends exactly one WhatsApp message to the test guest",
  { skip },
  async () => {
    const res = await route.POST()
    const body = (await res.json()) as any
    assert.equal(body.ok, true)
    assert.equal(body.status, "SCHEDULED")
    assert.equal(body.send?.ok, true)

    const request = await prisma.feedbackRequest.findUnique({ where: { reservationId: RESERVATION_ID }, include: { sends: true } })
    assert.ok(request, "a FeedbackRequest was created for the test reservation")
    assert.equal(request.sends.length, 1)
    assert.equal(sends.length, 1)
    assert.equal(sends[0].to, PHONE) // exactly the test guest's phone number, nothing else

    // Unit, Guest and Reservation are untouched.
    const unit = await prisma.unit.findUnique({ where: { id: "u1" } })
    assert.equal(unit.status, null)
    const reservation = await prisma.reservation.findUnique({ where: { id: RESERVATION_ID } })
    assert.equal(reservation.status, "CHECKED_OUT")
  },
)

test("repeat calls cannot create a duplicate request or a duplicate send", { skip }, async () => {
  const first = (await (await route.POST()).json()) as any
  assert.equal(first.ok, true)
  assert.equal(sends.length, 1)

  const second = (await (await route.POST()).json()) as any
  assert.equal(second.ok, false)
  assert.equal(second.stage, "create")
  assert.equal(second.result?.created, false)

  const third = (await (await route.POST()).json()) as any
  assert.equal(third.ok, false)

  const requests = await prisma.feedbackRequest.findMany({ where: { reservationId: RESERVATION_ID } })
  assert.equal(requests.length, 1)
  const allSends = await prisma.feedbackSend.findMany({ where: { requestId: requests[0].id } })
  assert.equal(allSends.length, 1)
  assert.equal(sends.length, 1) // Twilio was called exactly once across all three calls
})

test(
  'existing SCHEDULED request (e.g. created earlier outside the send window): the route resumes it - instead of ' +
    "just reporting \"exists\" - and sends exactly once",
  { skip },
  async () => {
    // Simulate an earlier call that created the request but could not send yet: insert it directly, already due.
    const existing = await prisma.feedbackRequest.create({
      data: {
        reservationId: RESERVATION_ID, guestId: "wk8test_guest_riyaan", propertyId: "p1", phone: PHONE,
        status: "SCHEDULED", nextSendAt: new Date(NOON.getTime() - 60_000), createdAt: new Date(NOON.getTime() - 60_000),
      },
    })

    const res = await route.POST()
    const body = (await res.json()) as any
    assert.equal(body.ok, true)
    assert.equal(body.resumed, true)
    assert.equal(body.requestId, existing.id)
    assert.equal(body.status, "SCHEDULED") // the status at the moment it was looked up, before sendDue() ran
    assert.equal(body.send, "sent")

    const requests = await prisma.feedbackRequest.findMany({ where: { reservationId: RESERVATION_ID } })
    assert.equal(requests.length, 1) // no duplicate FeedbackRequest was created
    const allSends = await prisma.feedbackSend.findMany({ where: { requestId: existing.id } })
    assert.equal(allSends.length, 1)
    assert.equal(sends.length, 1)
    assert.equal(sends[0].to, PHONE)
  },
)

test("repeat calls on the resumed path cannot create a duplicate send", { skip }, async () => {
  const existing = await prisma.feedbackRequest.create({
    data: {
      reservationId: RESERVATION_ID, guestId: "wk8test_guest_riyaan", propertyId: "p1", phone: PHONE,
      status: "SCHEDULED", nextSendAt: new Date(NOON.getTime() - 60_000), createdAt: new Date(NOON.getTime() - 60_000),
    },
  })

  const first = (await (await route.POST()).json()) as any
  assert.equal(first.ok, true)
  assert.equal(first.resumed, true)
  assert.equal(sends.length, 1)

  // The request is now AWAITING (claimed and sent), not SCHEDULED - it must not be resumed again.
  const second = (await (await route.POST()).json()) as any
  assert.equal(second.ok, false)
  assert.notEqual(second.resumed, true)
  const third = (await (await route.POST()).json()) as any
  assert.equal(third.ok, false)
  assert.notEqual(third.resumed, true)

  const requests = await prisma.feedbackRequest.findMany({ where: { reservationId: RESERVATION_ID } })
  assert.equal(requests.length, 1)
  const allSends = await prisma.feedbackSend.findMany({ where: { requestId: existing.id } })
  assert.equal(allSends.length, 1)
  assert.equal(sends.length, 1) // Twilio was called exactly once across all three calls
})

test("an existing request that is no longer SCHEDULED (e.g. CANCELLED) is never resumed or sent", { skip }, async () => {
  const existing = await prisma.feedbackRequest.create({
    data: {
      reservationId: RESERVATION_ID, guestId: "wk8test_guest_riyaan", propertyId: "p1", phone: PHONE,
      status: "CANCELLED", statusReason: "Another request is already open for this number", createdAt: NOON,
    },
  })

  const res = await route.POST()
  const body = (await res.json()) as any
  assert.equal(body.ok, false)
  assert.notEqual(body.resumed, true)
  assert.equal(sends.length, 0)

  const row = await prisma.feedbackRequest.findUnique({ where: { id: existing.id } })
  assert.equal(row.status, "CANCELLED") // untouched - sendDue() was never called
})

test("expired test override: an existing SCHEDULED, due request is not resumed - refused before it is even looked up", { skip }, async () => {
  await prisma.feedbackRequest.create({
    data: {
      reservationId: RESERVATION_ID, guestId: "wk8test_guest_riyaan", propertyId: "p1", phone: PHONE,
      status: "SCHEDULED", nextSendAt: new Date(NOON.getTime() - 60_000), createdAt: new Date(NOON.getTime() - 60_000),
    },
  })
  const original = process.env.FEEDBACK_TEST_OVERRIDE_EXPIRES_AT
  process.env.FEEDBACK_TEST_OVERRIDE_EXPIRES_AT = new Date(NOON.getTime() - 60_000).toISOString() // already expired
  try {
    const res = await route.POST()
    assert.equal(res.status, 409)
    assert.deepEqual(await res.json(), { ok: false, error: "test_override_not_active" })
    assert.equal(sends.length, 0)

    const row = await prisma.feedbackRequest.findUnique({ where: { reservationId: RESERVATION_ID } })
    assert.equal(row.status, "SCHEDULED") // untouched - the route never reached the existing-request lookup
  } finally {
    process.env.FEEDBACK_TEST_OVERRIDE_EXPIRES_AT = original
  }
})

test("signed out: refused before any database work, even with an active override", { skip }, async () => {
  guardDenied = true
  const res = await route.POST()
  assert.equal(res.status, 401)
  assert.equal(await prisma.feedbackRequest.count(), 0)
  assert.equal(sends.length, 0)
})
