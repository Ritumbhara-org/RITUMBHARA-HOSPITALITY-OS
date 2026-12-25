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
  "FeedbackUpdate", "Feedback", "FeedbackSend", "FeedbackRequest", "GuestMessagingPreference", "TwilioInboundEvent", "TicketAuditLog", "Ticket",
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
  assert.equal(second.ok, true)
  assert.deepEqual([await prisma.feedback.count(), await prisma.feedbackUpdate.count()], [1, 1])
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

test("invalid AI output raises the complaint at once, is retried, then falls back to a safe reply and still raises a serious complaint", { skip }, async () => {
  modelAnswer = () => "this is not json"
  const r = await stay()
  const res = (await L.portal.submitPortalFeedback(r.id, { text: "The room was filthy" }, NOON)) as { feedbackId: string }
  await L.process.processFeedback(res.feedbackId, NOON)
  let f = await prisma.feedback.findFirst()
  assert.deepEqual([f.classifyStatus, f.classifyTries, !!f.ticketId], ["PENDING", 1, true])
  assert.equal(emails.length, 1, "the team is told on the first failure, not after 50 minutes")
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

// ---------- regressions from the engineering review ----------

/** Stored feedback that has not been processed yet. */
async function stored(text: string, over: { rating?: number; phone?: string; createdAt?: Date } = {}) {
  const r = await stay({ phone: over.phone ?? "+91" + String(9000000000 + Math.floor(Math.random() * 1e8)) })
  return prisma.feedback.create({
    data: { source: "PORTAL", externalId: `portal:${r.id}`, reservationId: r.id, guestId: r.guestId, propertyId: "p1", text, rating: over.rating ?? null, createdAt: over.createdAt ?? NOON },
  })
}

async function withEnv(vars: Record<string, string>, run: () => Promise<void>) {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try {
    await run()
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test("queue: with email not set up, the oldest ten complaints do not block newer ones", { skip }, async () => {
  await withEnv({ FEEDBACK_TEAM_EMAIL: "" }, async () => {
    for (let i = 0; i < 10; i++) await stored("The room was filthy " + i, { createdAt: new Date(NOON.getTime() + i * 1000) })
    await L.process.processPending(later(0.1))
    const newest = await stored("The bathroom was dirty", { createdAt: later(0.2) })
    for (let i = 0; i < 2; i++) await L.process.processPending(later(1 + i))
    const f = await prisma.feedback.findUnique({ where: { id: newest.id } })
    assert.deepEqual([f.classifyStatus, !!f.ticketId, !!f.bellNotifiedAt], ["DONE", true, true])
    assert.equal(await prisma.ticket.count(), 11)
    assert.equal(emails.length, 0)
  })
  // Once email is set up the backlog goes out, ten a run, none twice.
  await L.process.processPending(later(5))
  await L.process.processPending(later(6))
  assert.equal(emails.length, 11)
  assert.equal(new Set(emails.map((e) => e.key)).size, 11)
})

test("queue: a ticket that keeps failing is retried a limited number of times and holds nobody up", { skip }, async () => {
  const bad = await stored("The room was filthy", { createdAt: NOON })
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE FUNCTION w8_refuse() RETURNS trigger AS $f$ BEGIN IF NEW.description LIKE '%POISON%' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $f$ LANGUAGE plpgsql`,
  )
  await prisma.$executeRawUnsafe(`CREATE TRIGGER w8_refuse BEFORE INSERT ON "Ticket" FOR EACH ROW EXECUTE FUNCTION w8_refuse()`)
  try {
    await prisma.feedback.update({ where: { id: bad.id }, data: { classifyStatus: "DONE", isComplaint: true, summary: "POISON" } })
    const good = await stored("The bathroom was dirty", { createdAt: later(0.1) })
    await L.process.processPending(later(1))
    assert.equal(!!(await prisma.feedback.findUnique({ where: { id: good.id } })).ticketId, true)
    for (let h = 2; h < 20; h++) await L.process.processPending(later(h * 2))
    const f = await prisma.feedback.findUnique({ where: { id: bad.id } })
    assert.deepEqual([f.ticketId, f.ticketTries], [null, L.process.MAX_TICKET_TRIES])
    assert.equal(await prisma.adminNotification.count({ where: { type: "FEEDBACK_TICKET_FAILED" } }), 1)
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER w8_refuse ON "Ticket"`)
  }
})

test("queue: two sweeps at once make one ticket, one bell and one email", { skip }, async () => {
  await stored("The room was filthy")
  await Promise.all([L.process.processPending(later(1)), L.process.processPending(later(1))])
  const bells = await prisma.adminNotification.findMany()
  assert.deepEqual([await prisma.ticket.count(), emails.length, bells.length], [1, 1, 1], JSON.stringify({ emails: emails.map((e) => e.subject), bells: bells.map((b: any) => [b.type, b.count, b.title]) }))
})

test("AI down: the ticket is raised on the first attempt and updated when classification succeeds", { skip }, async () => {
  modelAnswer = () => { throw new Error("groq unavailable") }
  const f = await stored("AC was not cooling at all")
  await L.process.processFeedback(f.id, NOON)
  let ticket = await prisma.ticket.findFirst()
  assert.deepEqual([ticket.priority, ticket.status], ["MEDIUM", "OPEN"])
  assert.equal(emails.length, 1)
  modelAnswer = () => verdict({ issueTypes: ["FACILITIES"], summary: "The air conditioning did not cool." })
  await L.process.processPending(later(1))
  ticket = await prisma.ticket.findFirst()
  assert.equal(await prisma.ticket.count(), 1)
  assert.match(ticket.description, /air conditioning/)
  assert.equal(ticket.priority, "HIGH")
  assert.equal(emails.length, 2, "told again because the priority went up")
  assert.notEqual(emails[0].key, emails[1].key)
})

test("AI down: plain praise raises nothing, and a feedback nobody processed is still picked up", { skip }, async () => {
  modelAnswer = () => { throw new Error("groq unavailable") }
  const praise = await stored("Loved the stay, great place", { rating: 5 })
  await L.process.processFeedback(praise.id, NOON)
  assert.equal(await prisma.ticket.count(), 0)
  // As if the run that should have handled it died: still PENDING, never attempted, over ten minutes old.
  await stored("Geyser did not work", { createdAt: NOON })
  await L.process.processPending(later(1))
  assert.equal(await prisma.ticket.count(), 1)
})

test("bell: a low rating's early bell shows the real summary once classification finishes", { skip }, async () => {
  modelAnswer = () => verdict({ summary: "The bathroom was not clean." })
  const f = await stored("The bathroom was dirty and the AC was loud", { rating: 2 })
  await L.process.processFeedback(f.id, NOON)
  const bells = await prisma.adminNotification.findMany({ where: { type: "FEEDBACK_COMPLAINT" } })
  assert.equal(bells.length, 1)
  assert.equal(bells[0].body, "The bathroom was not clean.")
  assert.doesNotMatch(bells[0].body, /not been classified/)
  assert.equal(bells[0].count, 1, "the text changed; it was not raised again")
  assert.equal((await prisma.feedback.findUnique({ where: { id: f.id } })).classifyStatus, "DONE")
})

test("bell: placeholder stays while classification is down, is replaced when it recovers, and a read bell is left alone", { skip }, async () => {
  modelAnswer = () => { throw new Error("groq unavailable") }
  const f = await stored("Worst stay ever, nothing worked", { rating: 1 })
  await L.process.processFeedback(f.id, NOON)
  const bell = await prisma.adminNotification.findFirst({ where: { type: "FEEDBACK_COMPLAINT" } })
  assert.match(bell.body, /not been classified yet/, "still true while the model is down")

  const other = await stored("The AC rattled all night", { rating: 2 })
  await L.process.processFeedback(other.id, NOON)
  const bells = await prisma.adminNotification.findMany({ where: { type: "FEEDBACK_COMPLAINT" }, orderBy: { createdAt: "asc" } })
  assert.equal(bells.length, 2)
  await prisma.adminNotification.update({ where: { id: bells[0].id }, data: { readAt: NOON } })

  modelAnswer = () => verdict({ summary: "The guest had a poor stay." })
  await L.process.processPending(later(1))
  const [read, unread] = await Promise.all(bells.map((b: { id: string }) => prisma.adminNotification.findUnique({ where: { id: b.id } })))
  assert.match(read.body, /not been classified yet/, "a bell the team already read is not rewritten")
  assert.equal(unread.body, "The guest had a poor stay.")
  assert.equal(await prisma.adminNotification.count({ where: { type: "FEEDBACK_COMPLAINT" } }), 2)
})

test("a safety report is ticketed before the model is even asked", { skip }, async () => {
  let ticketsWhenAsked = -1
  const f = await stored("My laptop was stolen from the room")
  L.classify.setFeedbackModel(async () => { ticketsWhenAsked = await prisma.ticket.count(); return verdict() })
  try {
    await L.process.processFeedback(f.id, NOON)
  } finally {
    L.classify.setFeedbackModel(async () => modelAnswer())
  }
  assert.equal(ticketsWhenAsked, 1)
  assert.equal((await prisma.ticket.findFirst()).priority, "CRITICAL")
})

/** Asked for feedback, then answered. Returns the stored feedback id. */
async function answered(text: string) {
  const { reservation } = await asked()
  await tap("fb_share", "SM-share")
  modelAnswer = () => verdict()
  const reply = await say(text, "SM-first")
  await L.process.processFeedback(reply!.feedbackId!, later(0.1))
  return { id: reply!.feedbackId!, reservation }
}

test("follow-up: 'my bag was stolen' hours later raises the same ticket and alerts again, once", { skip }, async () => {
  const { id } = await answered("The sheets were stained")
  assert.equal((await prisma.ticket.findFirst()).priority, "HIGH")
  const before = emails.length
  modelAnswer = () => verdict({ issueTypes: ["OTHER"], summary: "A bag was stolen." })
  const reply = await L.inbound.handleFeedbackInbound({ from: "+919876543210", text: "my bag was stolen", messageSid: "SM-f1", now: later(5) })
  assert.equal(reply!.reply, L.inbound.REPLIES.urgent)
  await L.process.processFeedback(id, later(5))
  // The same words again change nothing.
  await L.inbound.handleFeedbackInbound({ from: "+919876543210", text: "my bag was stolen", messageSid: "SM-f2", now: later(5.1) })
  await L.process.processPending(later(6))
  const ticket = await prisma.ticket.findFirst()
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal(ticket.priority, "CRITICAL")
  assert.match(ticket.description, /stolen/)
  assert.equal(emails.length, before + 1)
  assert.equal((await prisma.feedback.findUnique({ where: { id } })).text, "The sheets were stained", "the original is not edited")
  const later_ = await prisma.feedbackUpdate.findMany()
  assert.deepEqual(later_.map((u: any) => [u.text, u.source, u.senderVerified, u.repeats]), [["my bag was stolen", "WHATSAPP", true, 1]])
})

test("follow-up: a resolved complaint is reopened by an urgent message, not by an ordinary one", { skip }, async () => {
  await answered("The sheets were stained")
  await prisma.ticket.updateMany({ data: { status: "RESOLVED" } })
  assert.equal(await L.inbound.handleFeedbackInbound({ from: "+919876543210", text: "also the soap was missing", messageSid: "SM-f1", now: later(5) }), null)
  await L.inbound.handleFeedbackInbound({ from: "+919876543210", text: "my wallet was stolen there", messageSid: "SM-f2", now: later(6) })
  assert.equal((await prisma.ticket.findFirst()).status, "REOPENED")
})

test("follow-up: during a new stay an urgent message goes to the live chat instead", { skip }, async () => {
  const { reservation } = await answered("The sheets were stained")
  await prisma.reservation.create({
    data: { guestId: reservation.guestId, unitId: "u1", propertyId: "p1", status: "CHECKED_IN", source: "DIRECT", totalAmount: 1, checkIn: later(1), checkOut: later(48) },
  })
  assert.equal(await L.inbound.handleFeedbackInbound({ from: "+919876543210", text: "my bag was stolen", messageSid: "SM-f1", now: later(5) }), null)
})

test("opt-out after Share Feedback stops reminders and is not stored as feedback", { skip }, async () => {
  await asked()
  await tap("fb_share", "SM-share")
  const reply = await say("Never remind me please", "SM-no")
  assert.equal(reply!.reply, L.inbound.REPLIES.optedOut)
  assert.equal(await prisma.feedback.count(), 0)
  assert.equal((await prisma.guestMessagingPreference.findFirst()).feedbackOptOut, true)
  assert.equal((await prisma.feedbackRequest.findFirst()).status, "OPTED_OUT")
})

test("opt-out with a complaint does both", { skip }, async () => {
  await asked()
  await tap("fb_share", "SM-share")
  const reply = await say("The bathroom was filthy. Don't message me again.", "SM-both")
  assert.ok(reply!.feedbackId)
  assert.equal((await prisma.feedback.findFirst()).text, "The bathroom was filthy.")
  assert.equal((await prisma.guestMessagingPreference.findFirst()).feedbackOptOut, true)
})

async function breakFeedbackInserts() {
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION w8_nosave() RETURNS trigger AS $f$ BEGIN RAISE EXCEPTION 'disk full'; END $f$ LANGUAGE plpgsql`)
  await prisma.$executeRawUnsafe(`CREATE TRIGGER w8_nosave BEFORE INSERT ON "Feedback" FOR EACH ROW EXECUTE FUNCTION w8_nosave()`)
  return () => prisma.$executeRawUnsafe(`DROP TRIGGER w8_nosave ON "Feedback"`)
}

/** A guest who has been asked and tapped Share, with the request dated to the real clock the webhook uses. */
async function ready() {
  const { reservation, requestId } = await asked()
  // The stay too: a message is only matched to a stay that has started.
  await prisma.reservation.update({ where: { id: reservation.id }, data: { checkIn: new Date(Date.now() - 48 * 3600000), checkOut: new Date(Date.now() - 3600000) } })
  await prisma.feedbackRequest.update({ where: { id: requestId }, data: { shareRequestedAt: new Date(), lastSentAt: new Date(), createdAt: new Date() } })
}

test("save failure: the text is kept, the guest is told, and it is saved once", { skip }, async () => {
  await ready()
  const { POST } = await import("../app/api/whatsapp/webhook/route")
  const { retryUnsaved } = await import("../lib/feedback/retry")
  const repair = await breakFeedbackInserts()
  const fields = { From: "whatsapp:+919876543210", Body: "The shower was broken", MessageSid: "SM-save-1" }
  try {
    const res = await POST(webhook(fields))
    assert.match(await res.text(), /save it shortly/)
    assert.equal(aiChats.length, 0, "not handed to the chat AI")
    let row = await prisma.twilioInboundEvent.findUnique({ where: { messageSid: "SM-save-1" } })
    assert.deepEqual([row.status, row.text], ["RETRY", "The shower was broken"])
    assert.equal(await retryUnsaved(new Date(Date.now() + 3 * 60000)), 0, "still failing: kept for later")
    row = await prisma.twilioInboundEvent.findUnique({ where: { messageSid: "SM-save-1" } })
    assert.deepEqual([row.status, row.retryTries, row.text], ["RETRY", 1, "The shower was broken"])
  } finally {
    await repair()
  }
  const at = new Date(Date.now() + 60 * 60000)
  await Promise.all([retryUnsaved(at), retryUnsaved(at)])
  await POST(webhook(fields))
  assert.equal(await prisma.feedback.count(), 1)
  assert.equal((await prisma.feedback.findFirst()).text, "The shower was broken")
  const row = await prisma.twilioInboundEvent.findUnique({ where: { messageSid: "SM-save-1" } })
  assert.deepEqual([row.status, row.text, row.fromPhone], ["DONE", null, null])
})

test("save failure: after the last try the text is kept and a person is told", { skip }, async () => {
  await ready()
  const { POST } = await import("../app/api/whatsapp/webhook/route")
  const { retryUnsaved, MAX_SAVE_TRIES } = await import("../lib/feedback/retry")
  const repair = await breakFeedbackInserts()
  try {
    await POST(webhook({ From: "whatsapp:+919876543210", Body: "The shower was broken", MessageSid: "SM-save-2" }))
    for (let i = 1; i <= MAX_SAVE_TRIES + 2; i++) await retryUnsaved(new Date(Date.now() + i * 24 * 3600000))
    const row = await prisma.twilioInboundEvent.findUnique({ where: { messageSid: "SM-save-2" } })
    assert.deepEqual([row.status, row.retryTries, row.text], ["RETRY_FAILED", MAX_SAVE_TRIES, "The shower was broken"])
    assert.equal(await prisma.adminNotification.count({ where: { type: "FEEDBACK_SAVE_FAILED" } }), 1)
  } finally {
    await repair()
  }
})

test("portal: a failed save stores nothing and a second try saves once", { skip }, async () => {
  const r = await stay()
  const repair = await breakFeedbackInserts()
  try {
    await assert.rejects(L.portal.submitPortalFeedback(r.id, { text: "Dirty room" }, NOON))
  } finally {
    await repair()
  }
  assert.equal((await L.portal.submitPortalFeedback(r.id, { text: "Dirty room" }, NOON)).ok, true)
  assert.equal((await L.portal.submitPortalFeedback(r.id, { text: "Dirty room" }, NOON)).ok, true)
  assert.deepEqual([await prisma.feedback.count(), await prisma.feedbackUpdate.count(), (await prisma.feedback.findFirst()).repeats], [1, 0, 1])
})

test("delivery: an undelivered message is not shown as waiting for the guest", { skip }, async () => {
  const { recordDeliveryStatus, requestDisplayStatus } = await import("../lib/feedback/delivery")
  const { requestId } = await asked()
  const load = () => prisma.feedbackRequest.findUnique({ where: { id: requestId }, include: { sends: true } })
  let request = await load()
  const { providerSid, id: sendId } = request.sends[0]
  assert.equal(requestDisplayStatus(request), "UNCONFIRMED")

  await recordDeliveryStatus({ messageSid: providerSid, status: "sent", sendId }, later(0.1))
  await recordDeliveryStatus({ messageSid: providerSid, status: "undelivered", errorCode: "63016", sendId }, later(0.2))
  // A late, older callback does not undo it.
  assert.equal(await recordDeliveryStatus({ messageSid: providerSid, status: "sent", sendId }, later(0.3)), "ignored")
  request = await load()
  assert.equal(request.status, "FAILED")
  assert.match(request.statusReason, /63016/)
  assert.deepEqual([request.sends[0].status, request.sends[0].deliveryStatus, request.sends[0].deliveryErrorCode], ["FAILED", "undelivered", "63016"])
  assert.equal((await prisma.whatsAppMessage.findFirst({ where: { providerMessageId: providerSid } })).status, "UNDELIVERED")
  await L.requests.sendAllDue(later(48))
  assert.equal(sends.length, 1, "not resent on its own")

  // Proof of delivery outranks the earlier failure.
  await recordDeliveryStatus({ messageSid: providerSid, status: "delivered", sendId }, later(1))
  request = await load()
  assert.equal(requestDisplayStatus(request), "AWAITING")
})

test("delivery: a callback finds a send whose SID was never stored, and ignores strangers", { skip }, async () => {
  const { recordDeliveryStatus } = await import("../lib/feedback/delivery")
  sendOutcome = "unknown"
  await asked()
  const send = await prisma.feedbackSend.findFirst()
  assert.equal(send.providerSid, null)
  assert.equal(await recordDeliveryStatus({ messageSid: "SM-late", status: "delivered", sendId: send.id }), "updated")
  assert.equal((await prisma.feedbackSend.findFirst()).providerSid, "SM-late")
  assert.equal(await recordDeliveryStatus({ messageSid: "SM-other", status: "failed", sendId: send.id }), "ignored")
  assert.equal(await recordDeliveryStatus({ messageSid: "SM-unrelated", status: "delivered" }), "unknown")
})

test("portal chat and board: an internal complaint ticket is never the one reopened", { skip }, async () => {
  const r = await stay()
  const mine = (over: object) => ({ propertyId: "p1", guestId: r.guestId, reporterId: r.guestId, reporterType: "GUEST", priority: "MEDIUM", status: "RESOLVED", slaDeadline: later(1), ...over })
  const towel = await prisma.ticket.create({ data: mine({ category: "HOUSEKEEPING", description: "towels" }) })
  await new Promise((resolve) => setTimeout(resolve, 10))
  const complaint = await prisma.ticket.create({ data: mine({ category: "GUEST_COMPLAINT", description: "internal" }) })
  await new Promise((resolve) => setTimeout(resolve, 10))
  const relabelled = await prisma.ticket.create({ data: mine({ category: "MAINTENANCE", subcategory: "FEEDBACK: ROOM", description: "internal" }) })
  const { isInternalTicket } = await import("../lib/tickets/guest-visibility")
  const closed = await prisma.ticket.findMany({ where: { guestId: r.guestId, status: { in: ["RESOLVED", "CLOSED"] } }, orderBy: { updatedAt: "desc" } })
  assert.deepEqual(closed.map((t: any) => t.id), [relabelled.id, complaint.id, towel.id])
  assert.equal(closed.find((t: any) => !isInternalTicket(t)).id, towel.id)
})

test("ownership: another number's urgent message cannot reach this guest's complaint ticket", { skip }, async () => {
  await answered("The sheets were stained")
  await prisma.ticket.updateMany({ data: { status: "RESOLVED" } })
  const send = await prisma.feedbackSend.findFirst()
  const snapshot = async () => JSON.stringify(await prisma.ticket.findMany())
  const before = await snapshot()
  for (const [i, from] of ["+910000000009", "", "whatsapp:"].entries()) {
    assert.equal(await L.inbound.handleFeedbackInbound({ from, text: "my bag was stolen", repliedToSid: send.providerSid, messageSid: "SM-x" + i, now: later(1) }), null)
  }
  assert.equal(await snapshot(), before)
})

test("WhatsApp after a web submission: the guest's complaint is kept as an update on one ticket", { skip }, async () => {
  const { reservation } = await asked()
  modelAnswer = () => verdict({ sentiment: "POSITIVE", isComplaint: false, summary: "Liked the stay." })
  const first = (await L.portal.submitPortalFeedback(reservation.id, { text: "All good", rating: 5 }, NOON)) as { feedbackId: string }
  await L.process.processFeedback(first.feedbackId, NOON)
  assert.equal(await prisma.ticket.count(), 0)

  modelAnswer = () => JSON.stringify({ isFeedback: false })
  assert.equal(await say("Can I book again next month?", "SM-q", later(1)), null, "a question still goes to the chat")

  assert.equal((await tap("fb_share", "SM-share", later(2)))!.reply, L.inbound.REPLIES.share)
  modelAnswer = () => verdict({ summary: "The room was dirty." })
  const reply = await say("The room was dirty when we arrived", "SM-own", later(3))
  assert.equal(reply!.reply, L.inbound.REPLIES.added)
  await L.process.processFeedback(reply!.feedbackId!, later(3))

  assert.equal((await prisma.feedback.findFirst()).text, "All good")
  // The question is kept on the record too, marked as such; the complaint is the other message.
  const [q, u] = await prisma.feedbackUpdate.findMany({ orderBy: { sequence: "asc" } })
  assert.deepEqual([q.flags, q.isComplaint], [["CHAT"], false])
  assert.deepEqual([u.source, u.senderVerified, u.flags.includes("CONFLICT")], ["WHATSAPP", true, true])
  assert.equal(await prisma.ticket.count(), 1)

  // The same provider message delivered again adds nothing.
  await say("The room was dirty when we arrived", "SM-own", later(3.1))
  assert.deepEqual([await prisma.feedbackUpdate.count(), (await prisma.feedbackUpdate.findUnique({ where: { externalId: "SM-own" } })).repeats], [2, 0])
  assert.equal(sends.length, 1, "nothing else was sent to the guest")
})

