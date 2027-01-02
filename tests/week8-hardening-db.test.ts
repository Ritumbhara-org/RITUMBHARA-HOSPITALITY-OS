// Requests that arrive together: automated messages, escalations, codes and the Hostex correction, against a real
// PostgreSQL database. Sends and Hostex are faked. The tests TRUNCATE tables: never point this at a real database.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const DB_URL = process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "no scratch database URL set"
const TABLES = ["MessageClaim", "LoyaltyAuditLog", "LoyaltyNotification", "LoyaltyOtp", "BookingAccessCheck", "FeedbackRequest", "TicketAuditLog", "Ticket", "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property"]
// Placeholder numbers that cannot belong to anyone.
const PHONE = "+919000000001"

let prisma: any
const sent: { template?: string; text: string; vars?: any }[] = []
let succeed = true
let hostex: any[] = []

before(async () => {
  if (skip) return
  process.env.ADMIN_SESSION_SECRET = "test-only-session-secret-0123456789abcdef"
  for (const name of ["BOOKING_CODE_SECRET", "LOYALTY_OTP_SECRET", "FEEDBACK_ENABLED", "WHATSAPP_PROVIDER", "ARRIVAL_WIFI_ENABLED"]) delete process.env[name]
  if (process.env.FEEDBACK_TEST_PRISMA_WASM === "1") {
    const pg = require("pg")
    const { PrismaPg } = require("@prisma/adapter-pg")
    const { PrismaClient } = require("@prisma/client/wasm")
    prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: DB_URL, max: 10 })) })
  } else {
    const { PrismaClient } = require("@prisma/client")
    prisma = new PrismaClient({ datasourceUrl: DB_URL })
  }
  for (const method of ["log", "warn", "error"] as const) { const original = console[method].bind(console); mock.method(console, method, (...args: unknown[]) => { if (process.env.SHOW_LOGS) original(...args) }) }
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: {
      sendWhatsAppMessage: async (_to: string, _type: string, text: string, template?: string, _e?: string, _i?: string, vars?: any) => {
        sent.push({ template, text, vars })
        return { success: succeed }
      },
    },
  })
  mock.module(mod("lib/hostex/client.ts"), {
    namedExports: { getReservation: async (code: string) => hostex.find((r) => r.reservation_code === code) ?? null, listReservations: async () => hostex },
  })
})

after(async () => {
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  sent.length = 0
  succeed = true
  await prisma.property.create({ data: { id: "p1", name: "Villa", slug: "p1", address: "a", city: "c", state: "s", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "u1", type: "Studio", floor: "1", capacity: 2, gateAccessCode: "4821" } })
})

async function booking(extra: any = {}) {
  const guest = await prisma.guest.create({ data: { name: "Test Guest", phone: PHONE } })
  return prisma.reservation.create({
    data: { propertyId: "p1", unitId: "u1", guestId: guest.id, checkIn: new Date(Date.now() + 86400000), checkOut: new Date(Date.now() + 172800000), status: "CONFIRMED", source: "DIRECT", totalAmount: 1, ...extra },
  })
}

const together = <T>(n: number, run: () => Promise<T>) => Promise.all(Array.from({ length: n }, run))

test("automated booking messages go once, however many jobs run together", { skip }, async () => {
  const r = await booking()
  const { eventBus } = await import("../lib/events/bus")
  const payload = { reservationId: r.id, guestId: r.guestId, propertyId: "p1", externalBookingId: "x", status: r.status, checkIn: r.checkIn, checkOut: r.checkOut }
  for (const [event, template] of [["BOOKING_CREATED", "booking_confirmation"], ["UPCOMING_CHECK_IN", "pre_arrival_instructions"], ["UPCOMING_CHECK_OUT", "checkout_instructions"], ["GUEST_CHECKED_OUT", "post_stay_thank_you"]] as const) {
    await together(5, () => eventBus.emit(event, payload))
    assert.equal(sent.filter((m) => m.template === template).length, 1, event)
  }
  // Arrival day after the day-before message: still one.
  await eventBus.emit("TODAY_CHECK_IN", payload)
  assert.equal(sent.filter((m) => m.template === "pre_arrival_instructions").length, 1)
})

test("a failed automated message can be tried again", { skip }, async () => {
  const { sendOnce } = await import("../lib/whatsapp/send-once")
  let calls = 0
  assert.equal(await sendOnce("k", async () => { calls++; return { success: false } }), false)
  await assert.rejects(() => sendOnce("k", async () => { calls++; throw new Error("down") }), /down/)
  assert.equal(await sendOnce("k", async () => { calls++; return { success: true } }), true)
  assert.equal(await sendOnce("k", async () => { calls++; return { success: true } }), false)
  assert.equal(calls, 3)
})

async function ticket(extra: any = {}) {
  const r = await booking()
  return prisma.ticket.create({
    data: { propertyId: "p1", unitId: "u1", guestId: r.guestId, reporterId: r.guestId, reporterType: "GUEST", category: "MAINTENANCE", description: "Fan is noisy", priority: "HIGH", slaDeadline: new Date(Date.now() - 1000), status: "OPEN", ...extra },
  })
}

test("a late ticket alerts managers once when two checks run together", { skip }, async () => {
  const t = await ticket()
  await prisma.teamMember.create({ data: { name: "M", role: "MANAGER", department: "Ops", whatsappNumber: "+919000000002", phone: "+919000000002", propertyId: "p1" } })
  const { runAutomations } = await import("../lib/events/cron")
  await together(4, () => runAutomations({ env: { TICKET_ALERTS_START_AT: "2026-01-01" } }))
  assert.equal(sent.filter((m) => m.template === "sla_breach_alert").length, 1)
  assert.equal(await prisma.ticketAuditLog.count({ where: { ticketId: t.id, action: "TICKET_ESCALATED" } }), 1)
})

test("a resolution is announced once and never carries an entry code", { skip }, async () => {
  const t = await ticket({ status: "RESOLVED" })
  const { eventBus } = await import("../lib/events/bus")
  const payload = { ticketId: t.id, propertyId: "p1", priority: "HIGH", status: "RESOLVED", resolutionNote: "Fixed. Gate code is 4821." }
  await together(4, () => eventBus.emit("TICKET_RESOLVED", payload))
  assert.equal(sent.length, 1)
  assert.doesNotMatch(JSON.stringify(sent), /4821/)
})

test("a failed loyalty message is retried by one run only", { skip }, async () => {
  await prisma.loyaltyNotification.create({ data: { kind: "POINTS_CREDITED", dedupeKey: "d", to: PHONE, body: "b", status: "FAILED", attempts: 1 } })
  await prisma.$executeRawUnsafe(`UPDATE "LoyaltyNotification" SET "updatedAt" = (now() at time zone 'utc') - interval '1 hour'`)
  const { retryFailedNotifications } = await import("../lib/loyalty/notify")
  await together(4, () => retryFailedNotifications())
  assert.equal((await prisma.loyaltyNotification.findFirst()).attempts, 2)
})

test("codes requested or guessed together stay within the limits", { skip }, async () => {
  const otp = await import("../lib/loyalty/otp")
  const issued = await together(6, () => otp.issueOtp({ purpose: "STAY", phone: PHONE, ip: "192.0.2.1" }))
  assert.equal(issued.filter((r) => r.ok).length, 1)
  assert.equal(await prisma.loyaltyOtp.count(), 1)
  const code = (issued.find((r) => r.ok) as { code: string }).code
  const wrong = code === "000000" ? "111111" : "000000"
  const guesses = await together(8, () => otp.verifyOtp({ purpose: "STAY", phone: PHONE, code: wrong }))
  assert.ok(guesses.every((g) => !g.ok))
  assert.equal((await prisma.loyaltyOtp.findFirst()).attempts, otp.OTP_MAX_ATTEMPTS)
  assert.equal((await otp.verifyOtp({ purpose: "STAY", phone: PHONE, code })).ok, false)
})

test("a right code works once, even when sent twice together", { skip }, async () => {
  const otp = await import("../lib/loyalty/otp")
  const issued = await otp.issueOtp({ purpose: "STAY", phone: PHONE })
  assert.ok(issued.ok)
  const results = await together(3, () => otp.verifyOtp({ purpose: "STAY", phone: PHONE, code: issued.code }))
  assert.equal(results.filter((r) => r.ok).length, 1)
})

test("booking references guessed together stop at five tries", { skip }, async () => {
  const r = await booking({ hostexReservationCode: "0-HMABCDEF12-xyz" })
  const { answerReference } = await import("../lib/guests/access-check")
  const { referenceMatches } = await import("../lib/guests/booking-code")
  // Only the whole channel code counts, not a part of it.
  assert.equal(referenceMatches(r, "HMABCDEF12"), false)
  assert.equal(referenceMatches(r, "0-HMABCDEF12-xyz"), true)
  const stay = await prisma.reservation.findUnique({ where: { id: r.id }, include: { guest: true, unit: { include: { property: true } } } })
  await prisma.bookingAccessCheck.create({ data: { reservationId: r.id, phone: PHONE } })
  await together(12, () => answerReference(stay, PHONE, "RB-AAAAAAAA"))
  const row = await prisma.bookingAccessCheck.findFirst()
  assert.equal(row.failedAttempts, 5)
  assert.ok(row.lockedAt)
  const late = await answerReference(stay, PHONE, "0-HMABCDEF12-xyz")
  assert.equal(late?.secret, false)
  assert.equal((await prisma.bookingAccessCheck.findFirst()).verifiedAt, null)
})

test("a Hostex correction leaves a record and refuses a changed source", { skip }, async () => {
  const r = await booking({ hostexReservationCode: "H1" })
  hostex = [{ reservation_code: "H1", guest_name: "Real Person", guest_phone: "+919000000009" }]
  const { giveBookingItsOwnGuest } = await import("../lib/hostex/guest-fix")
  assert.deepEqual(await giveBookingItsOwnGuest(r.id, "desk", "Someone Else|+919000000009"), { ok: false, reason: "changed" })
  const results = await together(3, () => giveBookingItsOwnGuest(r.id, "desk", "Real Person|+919000000009"))
  assert.equal(results.filter((x) => x.ok).length, 1)
  assert.equal(await prisma.guest.count(), 2)
  const log = await prisma.loyaltyAuditLog.findMany()
  assert.equal(log.length, 1)
  assert.equal(log[0].actor, "desk")
  assert.deepEqual(Object.keys(log[0].details).sort(), ["fromGuestId", "reservationId", "toGuestId"])
})

test("the right code sent many times at once works once and never reads as locked", { skip }, async () => {
  const { issueOtp, verifyOtp } = await import("../lib/loyalty/otp")
  const issued = await issueOtp({ purpose: "STAY", phone: PHONE, ip: null })
  assert.ok(issued.ok)
  const results = await together(6, () => verifyOtp({ purpose: "STAY", phone: PHONE, code: (issued as any).code }))
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(results.filter((r) => !r.ok && (r as any).locked).length, 0)
})
