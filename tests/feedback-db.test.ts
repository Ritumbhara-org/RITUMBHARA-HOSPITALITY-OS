// Week 8 feedback end to end against a real PostgreSQL database. Twilio, the AI model and email are faked;
// everything else (the webhook route, the portal, tickets, locks and unique constraints) is real.
// Needs FEEDBACK_TEST_DATABASE_URL (a scratch database with the OS schema and prisma/sql/2026-12-13_guest_feedback.sql).
// The tests TRUNCATE tables: never point this at a real database. FEEDBACK_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import twilio from "twilio"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href
const DB_URL = process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "FEEDBACK_TEST_DATABASE_URL not set"

const TABLES = [
  "Feedback", "FeedbackSend", "FeedbackRequest", "GuestMessagingPreference", "TwilioInboundEvent", "TicketAuditLog", "Ticket",
  "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property",
]
const WEBHOOK = "https://os.example.com/api/whatsapp/webhook"
const TOKEN = "test-auth-token"
const ist = (s: string) => new Date(s + "+05:30")
const NOON = ist("2026-12-21T13:00:00")

let prisma: any
let L: {
  requests: typeof import("../lib/feedback/requests")
  inbound: typeof import("../lib/feedback/inbound")
  process: typeof import("../lib/feedback/process")
  portal: typeof import("../lib/feedback/portal")
  transport: typeof import("../lib/feedback/transport")
  classify: typeof import("../lib/feedback/classify")
  store: typeof import("../lib/feedback/store")
}

const sends: { to: string; contentSid: string }[] = []
let sendOutcome: "ok" | "rejected" | "unknown" = "ok"
let modelAnswer: () => string
const emails: { subject: string; text: string; key: string | null }[] = []
let emailStatus = 200
const aiChats: string[] = []
const realFetch = globalThis.fetch

const verdict = (over: object = {}) =>
  JSON.stringify({ sentiment: "NEGATIVE", issueTypes: ["CLEANLINESS"], isComplaint: true, summary: "The bathroom was not clean.", suggestedReply: "We are sorry about this.", ...over })

before(async () => {
  if (skip) return
  Object.assign(process.env, {
    FEEDBACK_ENABLED: "true",
    FEEDBACK_START_AT: "2026-12-20",
    FEEDBACK_ASK_TEMPLATE_SID: "HX" + "a".repeat(32),
    FEEDBACK_FINAL_TEMPLATE_SID: "HX" + "b".repeat(32),
    FEEDBACK_TEAM_EMAIL: "team@example.com",
    TWILIO_ACCOUNT_SID: "ACtest",
    TWILIO_AUTH_TOKEN: TOKEN,
    TWILIO_WHATSAPP_NUMBER: "+910000000000",
    TWILIO_WEBHOOK_URL: WEBHOOK,
    TWILIO_SIGNATURE_MODE: "enforce",
    RESEND_API_KEY: "re_test",
    INBOX_FROM_EMAIL: "os@example.com",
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
  mock.module(mod("lib/whatsapp/ai-handler.ts"), { namedExports: { handleGuestAIChat: async (p: string) => { aiChats.push(p) } } })
  mock.module(mod("lib/whatsapp/action-handler.ts"), { namedExports: { handleWhatsAppAction: async () => null } })
  L = {
    requests: await import("../lib/feedback/requests"),
    inbound: await import("../lib/feedback/inbound"),
    process: await import("../lib/feedback/process"),
    portal: await import("../lib/feedback/portal"),
    transport: await import("../lib/feedback/transport"),
    classify: await import("../lib/feedback/classify"),
    store: await import("../lib/feedback/store"),
  }
  L.transport.setFeedbackTransport(async (m) => {
    sends.push({ to: m.to, contentSid: m.contentSid })
    await new Promise((r) => setTimeout(r, 5))
    return sendOutcome === "ok" ? { ok: true, sid: "SM" + sends.length + "-" + Math.random().toString(36).slice(2) } : { ok: false, kind: sendOutcome, error: "test" }
  })
  L.classify.setFeedbackModel(async () => modelAnswer())
  globalThis.fetch = (async (url: any, init: any) => {
    if (!String(url).includes("api.resend.com")) return realFetch(url, init)
    const body = JSON.parse(init.body)
    emails.push({ subject: body.subject, text: body.text, key: init.headers["Idempotency-Key"] ?? null })
    return new Response(JSON.stringify(emailStatus === 200 ? { id: "e1" } : { message: "down" }), { status: emailStatus })
  }) as typeof fetch
})

after(async () => {
  globalThis.fetch = realFetch
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  sends.length = 0
  emails.length = 0
  aiChats.length = 0
  sendOutcome = "ok"
  emailStatus = 200
  modelAnswer = () => verdict()
  await prisma.property.create({ data: { id: "p1", name: "Villa 65", slug: "villa-65", address: "a", city: "Alwar", state: "RJ", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "Room 1", type: "Studio", floor: "1", capacity: 2 } })
})

async function stay(over: { phone?: string; status?: string; checkOut?: Date } = {}) {
  const guest = await prisma.guest.create({ data: { name: "Asha Rao", phone: over.phone ?? "+919876543210" } })
  return prisma.reservation.create({
    data: {
      guestId: guest.id, unitId: "u1", propertyId: "p1", status: over.status ?? "CHECKED_OUT", source: "DIRECT", totalAmount: 1,
      checkIn: ist("2026-12-19T14:00:00"), checkOut: over.checkOut ?? ist("2026-12-21T11:00:00"),
    },
  })
}

async function asked(over: Parameters<typeof stay>[0] = {}) {
  const reservation = await stay(over)
  const made = await L.requests.createRequestForReservation(reservation.id, NOON)
  assert.equal(made.created, true)
  const requestId = (made as { requestId: string }).requestId
  await L.requests.sendDue(requestId, NOON)
  return { reservation, requestId }
}

const tap = (payload: string, sid: string, now = NOON) => L.inbound.handleFeedbackInbound({ from: "+919876543210", text: "button", buttonPayload: payload, messageSid: sid, now })
const say = (text: string, sid: string, now = NOON) => L.inbound.handleFeedbackInbound({ from: "+919876543210", text, messageSid: sid, now })
const request = (id: string) => prisma.feedbackRequest.findUnique({ where: { id }, include: { sends: true } })
const later = (days: number) => new Date(NOON.getTime() + days * 86400000)

test("duplicate checkout events create one request and send one message", { skip }, async () => {
  const r = await stay()
  const results = await Promise.all([1, 2, 3].map(() => L.requests.createRequestForReservation(r.id, NOON)))
  assert.equal(results.filter((x) => x.created).length, 1)
  const id = (await prisma.feedbackRequest.findFirst()).id
  await Promise.all([L.requests.sendDue(id, NOON), L.requests.sendDue(id, NOON)])
  assert.equal(sends.length, 1)
})

test("two schedulers running at once send each message once", { skip }, async () => {
  for (let i = 0; i < 4; i++) await stay({ phone: `+91987654321${i}` })
  const jobs = await import("../lib/feedback/jobs")
  await Promise.all([jobs.runFeedbackJobs(NOON), jobs.runFeedbackJobs(NOON)])
  assert.equal(sends.length, 4)
  assert.equal(new Set(sends.map((s) => s.to)).size, 4)
})

test("historical, cancelled, missing and invalid phone bookings are never messaged", { skip }, async () => {
  await stay({ checkOut: ist("2026-12-19T11:00:00") })
  await stay({ status: "CANCELLED" })
  await stay({ phone: "" })
  await stay({ phone: "12345" })
  await stay({ status: "CONFIRMED" })
  assert.equal(await L.requests.createDueRequests(NOON), 0)
  assert.equal(await prisma.feedbackRequest.count(), 0)
})

test("nothing goes out outside 10:00-20:00 IST", { skip }, async () => {
  const night = ist("2026-12-21T22:00:00")
  const r = await stay({ checkOut: ist("2026-12-21T19:00:00") })
  const made = (await L.requests.createRequestForReservation(r.id, night)) as { requestId: string }
  assert.equal((await request(made.requestId)).nextSendAt.getTime(), ist("2026-12-22T10:00:00").getTime())
  await L.requests.sendAllDue(night)
  assert.equal(sends.length, 0)
  await L.requests.sendAllDue(ist("2026-12-22T10:00:00"))
  assert.equal(sends.length, 1)
})

test("a guest who ignores the message is never reminded", { skip }, async () => {
  await asked()
  for (const d of [1, 2, 3, 10]) await L.requests.sendAllDue(later(d))
  assert.equal(sends.length, 1)
})

test("at most one request and two reminders, the last without a reminder button", { skip }, async () => {
  const { requestId } = await asked()
  assert.equal((await tap("fb_remind", "SM-a"))!.reply, L.inbound.REPLIES.remind)
  assert.equal((await tap("fb_remind", "SM-b"))!.reply, L.inbound.REPLIES.alreadyScheduled)
  await L.requests.sendAllDue(later(1))
  await tap("fb_remind", "SM-c", later(1))
  await L.requests.sendAllDue(later(2))
  assert.equal((await tap("fb_remind", "SM-d", later(2)))!.reply, L.inbound.REPLIES.noMoreReminders)
  await L.requests.sendAllDue(later(5))
  assert.equal(sends.length, 3)
  assert.equal(sends[2].contentSid, process.env.FEEDBACK_FINAL_TEMPLATE_SID)
  assert.equal((await request(requestId)).remindersSent, 2)
})

test("never remind: cancels what is pending, lasts across bookings, safe to tap twice", { skip }, async () => {
  const { requestId } = await asked()
  await tap("fb_remind", "SM-a")
  assert.equal((await tap("fb_never", "SM-b"))!.reply, L.inbound.REPLIES.optedOut)
  assert.equal((await tap("fb_never", "SM-c"))!.reply, L.inbound.REPLIES.alreadyOptedOut)
  assert.equal((await request(requestId)).status, "OPTED_OUT")
  await L.requests.sendAllDue(later(1))
  const next = await stay({ phone: "098765 43210", checkOut: later(5) })
  const made = await L.requests.createRequestForReservation(next.id, later(6))
  assert.equal((made as { status: string }).status, "SUPPRESSED")
  await L.requests.sendAllDue(later(6))
  assert.equal(sends.length, 1)
})

test("an opt-out stored after scheduling is honoured at send time", { skip }, async () => {
  const r = await stay()
  const made = (await L.requests.createRequestForReservation(r.id, NOON)) as { requestId: string }
  await prisma.guestMessagingPreference.create({ data: { phone: "+919876543210", feedbackOptOut: true } })
  await L.requests.sendDue(made.requestId, NOON)
  assert.equal(sends.length, 0)
})

test("a refused send is retried up to three times; an unconfirmed one is not", { skip }, async () => {
  sendOutcome = "rejected"
  const { requestId } = await asked()
  await L.requests.sendAllDue(later(1))
  await L.requests.sendAllDue(later(2))
  await L.requests.sendAllDue(later(3))
  assert.equal(sends.length, 3)
  assert.equal((await request(requestId)).status, "FAILED")
  assert.equal((await request(requestId)).sends.length, 1)

  sendOutcome = "unknown"
  sends.length = 0
  await prisma.feedbackRequest.deleteMany()
  await asked({ phone: "+919876500000" })
  await L.requests.sendAllDue(later(1))
  assert.equal(sends.length, 1)
})

test("feedback is stored once, stops reminders, and becomes one ticket, one alert and one email", { skip }, async () => {
  const { reservation, requestId } = await asked()
  await tap("fb_share", "SM-share")
  const got = await say("2/5 the bathroom was dirty", "SM-text")
  assert.equal(got!.reply, L.inbound.REPLIES.thanks)
  await Promise.all([L.process.processFeedback(got!.feedbackId!, NOON), L.process.processFeedback(got!.feedbackId!, NOON)])
  await L.process.processPending(later(1))

  const f = await prisma.feedback.findUnique({ where: { id: got!.feedbackId } })
  assert.deepEqual([f.reservationId, f.propertyId, f.source, f.rating, f.sentiment, f.classifyStatus], [reservation.id, "p1", "WHATSAPP", 2, "NEGATIVE", "DONE"])
  assert.equal(f.suggestedReply, "We are sorry about this.")
  const tickets = await prisma.ticket.findMany({ include: { auditLogs: true } })
  assert.equal(tickets.length, 1)
  assert.deepEqual([tickets[0].category, tickets[0].priority, tickets[0].assignedToId, tickets[0].id === f.ticketId], ["GUEST_COMPLAINT", "HIGH", null, true])
  assert.equal(tickets[0].auditLogs.length, 1)
  assert.equal(await prisma.adminNotification.count({ where: { type: "FEEDBACK_COMPLAINT" } }), 1)
  assert.equal(emails.length, 1)
  assert.match(emails[0].text, new RegExp(tickets[0].id))
  assert.match(emails[0].text, /Villa 65/)
  assert.doesNotMatch(emails[0].subject + emails[0].text, /Asha|9876543210/)
  assert.equal(emails[0].key, `feedback-complaint-${f.id}`)

  assert.equal((await request(requestId)).status, "SUBMITTED")
  assert.equal((await tap("fb_remind", "SM-late"))!.reply, L.inbound.REPLIES.alreadySubmitted)
  await L.requests.sendAllDue(later(1))
  assert.equal(sends.length, 1)
  const second = await L.portal.submitPortalFeedback(reservation.id, { text: "another one" }, NOON)
  assert.equal(second.ok, false)
  assert.equal((second as { status: number }).status, 409)
})

test("a positive review gets a suggested reply and no ticket", { skip }, async () => {
  modelAnswer = () => verdict({ sentiment: "POSITIVE", isComplaint: false, issueTypes: ["STAFF"], summary: "Liked the staff." })
  const r = await stay()
  const res = await L.portal.submitPortalFeedback(r.id, { text: "Great staff, loved it", rating: 5 }, NOON)
  assert.equal(res.ok, true)
  await L.process.processFeedback((res as { feedbackId: string }).feedbackId, NOON)
  const f = await prisma.feedback.findFirst()
  assert.equal(f.sentiment, "POSITIVE")
  assert.ok(f.suggestedReply)
  assert.equal(await prisma.ticket.count(), 0)
  assert.equal(emails.length, 0)
  assert.equal(sends.length, 0, "the suggested reply is never sent")
})

test("portal: validates input and refuses cancelled, current and old stays", { skip }, async () => {
  const ok = await stay()
  assert.equal((await L.portal.submitPortalFeedback(ok.id, { text: "x" }, NOON)).ok, false)
  assert.equal((await L.portal.submitPortalFeedback(ok.id, { text: "fine", rating: 9 }, NOON)).ok, false)
  assert.equal((await L.portal.submitPortalFeedback("nope", { text: "fine stay" }, NOON)).ok, false)
  for (const over of [{ status: "CANCELLED" }, { status: "CHECKED_IN", checkOut: later(1) }, { checkOut: ist("2026-12-01T11:00:00") }]) {
    const r = await stay(over)
    assert.equal(await L.portal.portalState(r.id, NOON), "closed")
  }
})

test("invalid AI output is retried, then falls back to a safe reply and still raises a serious complaint", { skip }, async () => {
  modelAnswer = () => "this is not json"
  const r = await stay()
  const res = (await L.portal.submitPortalFeedback(r.id, { text: "The room was filthy" }, NOON)) as { feedbackId: string }
  await L.process.processFeedback(res.feedbackId, NOON)
  let f = await prisma.feedback.findFirst()
  assert.deepEqual([f.classifyStatus, f.classifyTries, f.ticketId], ["PENDING", 1, null])
  for (let d = 1; d <= 4; d++) await L.process.processPending(later(d))
  f = await prisma.feedback.findFirst()
  assert.deepEqual([f.classifyStatus, f.classifyTries, f.isComplaint, f.sentiment], ["FAILED", 5, true, null])
  assert.equal(f.suggestedReply, L.process.FALLBACK_REPLY)
  assert.equal(await prisma.ticket.count(), 1)
})

test("a failed complaint email is retried and sent once", { skip }, async () => {
  emailStatus = 500
  const r = await stay()
  const res = (await L.portal.submitPortalFeedback(r.id, { text: "AC did not work" }, NOON)) as { feedbackId: string }
  await L.process.processFeedback(res.feedbackId, NOON)
  let f = await prisma.feedback.findFirst()
  assert.equal(f.teamEmailedAt, null)
  assert.ok(f.emailError)
  emailStatus = 200
  await L.process.processPending(later(1))
  await L.process.processPending(later(2))
  f = await prisma.feedback.findFirst()
  assert.ok(f.teamEmailedAt)
  assert.equal(emails.length, 2)
  assert.equal(await prisma.ticket.count(), 1)
})

test("an existing open ticket does not swallow the complaint", { skip }, async () => {
  const r = await stay()
  await prisma.ticket.create({ data: { propertyId: "p1", guestId: r.guestId, reporterId: r.guestId, reporterType: "GUEST", category: "MAINTENANCE", description: "tap", priority: "MEDIUM", slaDeadline: later(1) } })
  const res = (await L.portal.submitPortalFeedback(r.id, { text: "Dirty bathroom" }, NOON)) as { feedbackId: string }
  await L.process.processFeedback(res.feedbackId, NOON)
  assert.equal(await prisma.ticket.count(), 2)
  const log = await prisma.ticketAuditLog.findFirst({ where: { action: "CREATED_FROM_FEEDBACK" } })
  assert.match(log.notes, /1 other open ticket/)
})

test("an expired button does nothing; unrelated messages are left to the normal chat", { skip }, async () => {
  await asked()
  assert.equal((await tap("fb_remind", "SM-old", later(20)))!.reply, L.inbound.REPLIES.expired)
  modelAnswer = () => JSON.stringify({ isFeedback: false })
  assert.equal(await say("Can I book again next month?", "SM-q"), null)
  assert.equal(await L.inbound.handleFeedbackInbound({ from: "+911111111111", text: "hello", messageSid: "SM-x", now: NOON }), null)
  assert.equal(await prisma.feedback.count(), 0)
})

function webhook(fields: Record<string, string>, signature?: string) {
  const sig = signature ?? twilio.getExpectedTwilioSignature(TOKEN, WEBHOOK, fields)
  return new Request(WEBHOOK, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": sig }, body: new URLSearchParams(fields).toString() })
}

test("webhook: a forged message is refused and writes nothing", { skip }, async () => {
  const { POST } = await import("../app/api/whatsapp/webhook/route")
  const res = await POST(webhook({ From: "whatsapp:+919876543210", Body: "never remind", ButtonPayload: "fb_never", MessageSid: "SM1" }, "forged"))
  assert.equal(res.status, 403)
  assert.equal(await prisma.whatsAppMessage.count(), 0)
  assert.equal(await prisma.twilioInboundEvent.count(), 0)
  assert.equal(await prisma.guestMessagingPreference.count(), 0)
})

test("webhook: a Twilio retry of the same message is processed once", { skip }, async () => {
  await asked({ checkOut: new Date(Date.now() - 3 * 3600000) }).catch(() => {})
  const { POST } = await import("../app/api/whatsapp/webhook/route")
  const fields = { From: "whatsapp:+919876543210", Body: "Never remind me", ButtonPayload: "fb_never", MessageSid: "SM-dup" }
  const [a, b] = await Promise.all([POST(webhook(fields)), POST(webhook(fields))])
  const c = await POST(webhook(fields))
  const bodies = [await a.text(), await b.text(), await c.text()]
  assert.equal(bodies.filter((t) => t.includes("<Message>")).length, 1)
  assert.equal(await prisma.twilioInboundEvent.count(), 1)
  assert.equal(await prisma.whatsAppMessage.count({ where: { direction: "INBOUND" } }), 1)
  assert.equal((await prisma.guestMessagingPreference.findFirst()).feedbackOptOut, true)
  assert.equal(aiChats.length, 0)
})

test("webhook: with log mode, an unsigned message cannot trigger a feedback action", { skip }, async () => {
  const { POST } = await import("../app/api/whatsapp/webhook/route")
  process.env.TWILIO_SIGNATURE_MODE = "log"
  try {
    const res = await POST(webhook({ From: "whatsapp:+919876543210", Body: "x", ButtonPayload: "fb_never", MessageSid: "SM2" }, "forged"))
    assert.equal(res.status, 200)
    assert.equal(await prisma.guestMessagingPreference.count(), 0)
  } finally {
    process.env.TWILIO_SIGNATURE_MODE = "enforce"
  }
})

test("resolving a feedback ticket sends the guest nothing", { skip }, async () => {
  const listeners = await import("../lib/whatsapp/listeners")
  const { eventBus } = await import("../lib/events/bus")
  listeners.initWhatsAppListeners()
  const r = await stay()
  const res = (await L.portal.submitPortalFeedback(r.id, { text: "Dirty room" }, NOON)) as { feedbackId: string }
  await L.process.processFeedback(res.feedbackId, NOON)
  const ticket = await prisma.ticket.findFirst()
  await (eventBus as any).emit("TICKET_RESOLVED", { ticketId: ticket.id, guestId: r.guestId })
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(await prisma.whatsAppMessage.count({ where: { direction: "OUTBOUND" } }), 0)
})
