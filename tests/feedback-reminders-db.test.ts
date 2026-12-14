// Which feedback stops WhatsApp messages, and which stay a message belongs to, against a real PostgreSQL database.
// Twilio, the AI model and email are faked. Needs FEEDBACK_TEST_DATABASE_URL (a scratch database with the OS schema
// and the prisma/sql files of 2026-12-13 to 2026-12-17). The tests TRUNCATE tables.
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
let duringSend: (() => Promise<unknown>) | null = null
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
    const hook = duringSend
    duringSend = null
    await hook?.()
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
  duringSend = null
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


const PHONE = "+919876543210"
const DIRTY = "The bathroom was filthy and the AC did not work"
const plus = (hours: number) => new Date(NOON.getTime() + hours * 3_600_000)

const web = (id: string, text: string, rating: number, at = plus(1), verified = false) => L.portal.submitPortalFeedback(id, { text, rating }, at, { verified })
const praise = (id: string, at = plus(1)) => web(id, "Lovely stay, all good", 5, at)
const wa = (text: string, sid: string, at: Date, over: Record<string, unknown> = {}) =>
  L.inbound.handleFeedbackInbound({ from: PHONE, text, messageSid: sid, now: at, ...over })
const tapAt = (button: string, sid: string, at: Date) => wa("", sid, at, { buttonPayload: button })
const reqOf = (reservationId: string) => prisma.feedbackRequest.findUnique({ where: { reservationId }, include: { sends: { orderBy: { sequence: "asc" } } } })
const fbOf = (reservationId: string) => prisma.feedback.findUnique({ where: { reservationId }, include: { updates: { orderBy: { sequence: "asc" } } } })
const quote = async (reservationId: string) => ({ repliedToSid: (await reqOf(reservationId)).sends[0].providerSid })
const notFeedback = () => (modelAnswer = () => JSON.stringify({ isFeedback: false }))
async function settle() {
  for (const f of await prisma.feedback.findMany()) await L.process.processFeedback(f.id, plus(200))
}
async function screen() {
  const { feedbackOverview } = await import("../lib/feedback/queries")
  return feedbackOverview({})
}

test("unverified web feedback before the ask: ticketed and flagged to the team, and the ask still goes once", { skip }, async () => {
  const r = await stay()
  await web(r.id, DIRTY, 2, NOON)
  await settle()
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal(emails.length, 1)

  assert.equal(await L.requests.createDueRequests(plus(0.5)), 1)
  await L.requests.sendAllDue(plus(1))
  await L.requests.sendAllDue(plus(2))
  assert.equal(sends.length, 1)
  assert.equal((await reqOf(r.id)).status, "AWAITING")
  const view = await screen()
  assert.equal(view.requests[0].unverifiedWeb, true)
  assert.equal("reservation" in view.requests[0], false, "only the label reaches the screen")
  assert.equal(await L.requests.createDueRequests(plus(3)), 0, "no second request")
})

test("unverified web feedback after 'remind me': the reminder still goes, and the limit holds", { skip }, async () => {
  const { reservation } = await asked()
  assert.equal((await tapAt("fb_remind", "SM1", plus(0.1)))!.reply, L.inbound.REPLIES.remind)
  await praise(reservation.id)
  await web(reservation.id, "Still lovely, thank you", 5, plus(2))
  const scheduled = await reqOf(reservation.id)
  assert.equal(scheduled.status, "SCHEDULED")
  await L.requests.sendAllDue(plus(30))
  assert.equal(sends.length, 2)

  assert.equal((await tapAt("fb_remind", "SM2", plus(31)))!.reply, L.inbound.REPLIES.remind)
  await praise(reservation.id, plus(32))
  await L.requests.sendAllDue(plus(72))
  assert.equal(sends.length, 3)
  assert.equal((await tapAt("fb_remind", "SM3", plus(73)))!.reply, L.inbound.REPLIES.noMoreReminders)
  await L.requests.sendAllDue(plus(120))
  const final = await reqOf(reservation.id)
  assert.deepEqual([sends.length, final.status, final.remindersSent], [3, "EXHAUSTED", 2])

  // A verified answer afterwards leaves the exhausted state as it is.
  await wa("The room was dirty", "SM4", plus(121), await quote(reservation.id))
  await praise(reservation.id, plus(122))
  assert.equal((await reqOf(reservation.id)).status, "EXHAUSTED")
})

test("verified web feedback stops the ask and the reminders, first or later", { skip }, async () => {
  const before = await stay({ phone: "+919876500001" })
  await web(before.id, "Lovely stay, all good", 5, NOON, true)
  assert.equal(await L.requests.createDueRequests(plus(1)), 0)
  assert.equal((await L.requests.createRequestForReservation(before.id, plus(1))).created, false)

  const { reservation } = await asked()
  await tapAt("fb_remind", "SM1", plus(0.1))
  await praise(reservation.id)
  assert.equal((await reqOf(reservation.id)).status, "SCHEDULED")
  // The same words, now from a verified sender.
  await web(reservation.id, "Lovely stay, all good", 5, plus(2), true)
  assert.deepEqual([(await reqOf(reservation.id)).status, (await reqOf(reservation.id)).nextSendAt], ["SUBMITTED", null])
  await L.requests.sendAllDue(plus(40))
  assert.equal(sends.length, 1)
  assert.equal((await screen()).requests.find((x) => x.reservationId === reservation.id)!.unverifiedWeb, false)
})

test("verified WhatsApp feedback stops reminders", { skip }, async () => {
  const { reservation } = await asked()
  await tapAt("fb_remind", "SM1", plus(0.1))
  const reply = await wa("2 " + DIRTY, "SM2", plus(1), await quote(reservation.id))
  assert.equal(reply!.reply, L.inbound.REPLIES.thanks)
  await L.requests.sendAllDue(plus(40))
  assert.deepEqual([sends.length, (await reqOf(reservation.id)).status], [1, "SUBMITTED"])
})

test("WhatsApp after unverified web feedback: an update on the one record and ticket, then reminders stop", { skip }, async () => {
  const { reservation } = await asked()
  await praise(reservation.id)
  const reply = await wa(DIRTY, "SM1", plus(2))
  assert.equal(reply!.reply, L.inbound.REPLIES.added)
  await settle()
  const f = await fbOf(reservation.id)
  assert.equal(f.text, "Lovely stay, all good")
  assert.deepEqual(f.updates.map((u: any) => [u.source, u.senderVerified, u.text]), [["WHATSAPP", true, DIRTY]])
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal((await reqOf(reservation.id)).status, "SUBMITTED")
})

test("web-first before any request: the guest's WhatsApp complaint is still saved", { skip }, async () => {
  const r = await stay()
  await praise(r.id, NOON)
  const reply = await wa(DIRTY, "SM1", plus(1))
  assert.equal(reply!.reply, L.inbound.REPLIES.added)
  await settle()
  assert.equal((await fbOf(r.id)).updates.length, 1)
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal(await L.requests.createDueRequests(plus(2)), 0, "they have now answered")
})

test("every later WhatsApp message is kept; a question still goes to chat, raises nothing and stops nothing", { skip }, async () => {
  const { reservation } = await asked()
  await praise(reservation.id)
  modelAnswer = () => verdict({ sentiment: "POSITIVE", isComplaint: false, summary: "Liked the stay." })
  await settle()
  modelAnswer = () => JSON.stringify({ isFeedback: false, sentiment: "NEUTRAL" })
  assert.equal(await wa("Can I book again next month?", "SM1", plus(2)), null)
  const f = await fbOf(reservation.id)
  assert.deepEqual(f.updates.map((u: any) => [u.text, u.flags, u.isComplaint, !!u.processedAt]), [["Can I book again next month?", ["CHAT"], false, true]])
  assert.equal(await prisma.ticket.count(), 0)
  assert.equal((await reqOf(reservation.id)).status, "AWAITING")
  assert.equal((await screen()).requests[0].unverifiedWeb, true)
})

test("two WhatsApp messages at once before any feedback: both saved, one ticket, no 'already have' reply", { skip }, async () => {
  const { reservation } = await asked()
  const q = await quote(reservation.id)
  const replies = await Promise.all([wa("2", "SMa", plus(1), q), wa(DIRTY, "SMb", plus(1), q)])
  assert.deepEqual(replies.map((x) => x!.reply).sort(), [L.inbound.REPLIES.added, L.inbound.REPLIES.thanks].sort())
  await Promise.all([settle(), settle()])
  const f = await fbOf(reservation.id)
  assert.deepEqual([f.text, ...f.updates.map((u: any) => u.text)].sort(), ["2", DIRTY].sort())
  assert.equal(await prisma.ticket.count(), 1)
})

test("many messages from web and WhatsApp at once are each stored exactly once", { skip }, async () => {
  const { reservation } = await asked()
  const q = await quote(reservation.id)
  const texts = [0, 1, 2, 3, 4, 5].map((i) => `Problem number ${i}: the shower was broken`)
  await Promise.all(texts.map((t, i) => (i % 2 ? web(reservation.id, t, 2, plus(1)) : wa(t, "SM" + i, plus(1), q))))
  await Promise.all([wa(texts[0], "SM0", plus(1.1), q), wa(texts[0], "SM0", plus(1.1), q)])
  const f = await fbOf(reservation.id)
  assert.deepEqual([f.text, ...f.updates.map((u: any) => u.text)].sort(), texts)
  assert.deepEqual(f.updates.map((u: any) => u.sequence), [2, 3, 4, 5, 6])
  await settle()
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal((await reqOf(reservation.id)).status, "SUBMITTED")
})

for (const [name, verified] of [["unverified", false], ["verified", true]] as const) {
  test(`${name} web feedback while a message is being sent: one send, nothing lost, right state`, { skip }, async () => {
    const r = await stay()
    const made = (await L.requests.createRequestForReservation(r.id, NOON)) as { requestId: string }
    duringSend = () => web(r.id, DIRTY, 2, NOON, verified)
    await Promise.all([L.requests.sendDue(made.requestId, NOON), L.requests.sendDue(made.requestId, NOON)])
    const request = await reqOf(r.id)
    assert.deepEqual([sends.length, request.sends.length, request.sends[0].status], [1, 1, "SENT"])
    assert.equal(request.status, verified ? "SUBMITTED" : "AWAITING")
    assert.equal((await fbOf(r.id)).text, DIRTY)
  })
}

test("a verified answer during a send that then fails or is refused is not overwritten", { skip }, async () => {
  for (const [i, outcome] of (["unknown", "rejected"] as const).entries()) {
    const r = await stay({ phone: `+91987650001${i}` })
    const made = (await L.requests.createRequestForReservation(r.id, NOON)) as { requestId: string }
    sendOutcome = outcome
    duringSend = () => web(r.id, DIRTY, 2, NOON, true)
    await L.requests.sendDue(made.requestId, NOON)
    const request = await reqOf(r.id)
    assert.deepEqual([request.status, request.statusReason, request.nextSendAt], ["SUBMITTED", "Feedback received", null])
  }
})

test("web feedback and the sender racing: a verified answer always ends the schedule", { skip }, async () => {
  for (let i = 0; i < 8; i++) {
    const r = await stay({ phone: `+9198765001${String(i).padStart(2, "0")}` })
    const made = (await L.requests.createRequestForReservation(r.id, NOON)) as { requestId: string }
    await Promise.all([L.requests.sendDue(made.requestId, NOON), web(r.id, DIRTY, 2, NOON, true)])
    const request = await reqOf(r.id)
    assert.equal(request.status, "SUBMITTED")
    assert.ok(request.sends.length <= 1)
  }
  const before = sends.length
  await L.requests.sendAllDue(plus(48))
  assert.equal(sends.length, before)
})

test("an opted-out number stays opted out whatever arrives", { skip }, async () => {
  const { reservation } = await asked()
  const q = await quote(reservation.id)
  await tapAt("fb_never", "SM1", plus(0.1))
  await praise(reservation.id)
  await web(reservation.id, "Added after checking", 5, plus(2), true)
  await wa(DIRTY, "SM2", plus(3), q)
  assert.equal((await reqOf(reservation.id)).status, "OPTED_OUT")
  assert.equal((await fbOf(reservation.id)).updates.length, 2)
  await L.requests.sendAllDue(plus(48))
  assert.equal(sends.length, 1)
})

async function returning(secondOut: string) {
  const first = await asked({ checkOut: ist("2026-12-21T09:00:00") })
  const guestId = first.reservation.guestId
  const next = await prisma.reservation.create({
    data: { guestId, unitId: "u1", propertyId: "p1", status: "CHECKED_OUT", source: "DIRECT", totalAmount: 1, checkIn: ist("2026-12-27T14:00:00"), checkOut: ist(secondOut) },
  })
  return { old: first.reservation, next }
}
const after2 = ist("2026-12-28T13:00:00")

test("returning guest: an urgent report goes to the new stay, never the old one", { skip }, async () => {
  const { old, next } = await returning("2026-12-28T11:00:00")
  await praise(next.id, ist("2026-12-28T12:00:00"))
  const reply = await wa("My bag was stolen from the room", "SM1", after2)
  assert.equal(reply!.reply, L.inbound.REPLIES.urgent)
  assert.equal(await fbOf(old.id), null)
  assert.equal((await fbOf(next.id)).updates[0].text, "My bag was stolen from the room")
})

test("returning guest: with no feedback or request yet on the new stay, an urgent report is saved there", { skip }, async () => {
  const { old, next } = await returning("2026-12-28T11:00:00")
  await wa("My bag was stolen from the room", "SM1", after2)
  assert.equal(await fbOf(old.id), null)
  assert.equal((await fbOf(next.id)).text, "My bag was stolen from the room")
})

test("returning guest: quoting the old message after a newer stay goes to staff, attached to nothing", { skip }, async () => {
  const { old, next } = await returning("2026-12-28T11:00:00")
  const reply = await wa(DIRTY, "SM1", after2, await quote(old.id))
  assert.equal(reply!.reply, L.inbound.REPLIES.routed)
  assert.deepEqual([await fbOf(old.id), await fbOf(next.id)], [null, null])
  const alert = await prisma.adminNotification.findFirst({ where: { type: "FEEDBACK_REVIEW" } })
  assert.deepEqual([alert.severity, alert.href], ["ACTION", "/inbox"])
  assert.equal(emails.length, 0)
})

test("two stays ending close together: not guessed; urgent alerts and emails the team", { skip }, async () => {
  const { reservation } = await asked()
  const other = await prisma.reservation.create({
    data: { guestId: reservation.guestId, unitId: "u1", propertyId: "p1", status: "CHECKED_OUT", source: "DIRECT", totalAmount: 1, checkIn: reservation.checkIn, checkOut: reservation.checkOut },
  })
  const reply = await wa("My wallet was stolen", "SM1", plus(1))
  assert.equal(reply!.reply, L.inbound.REPLIES.routed)
  assert.equal(await prisma.feedback.count(), 0)
  assert.equal((await prisma.adminNotification.findFirst()).severity, "CRITICAL")
  assert.equal(emails.length, 1)
  assert.doesNotMatch(JSON.stringify(emails), /Asha|9876543/)
  // Replying to our own message says which one is meant.
  const clear = await wa("My wallet was stolen", "SM2", plus(2), await quote(reservation.id))
  assert.equal(clear!.reply, L.inbound.REPLIES.urgent)
  assert.equal(await fbOf(other.id), null)
  // Something that is not feedback is left to the chat.
  notFeedback()
  assert.equal(await wa("What time do you open?", "SM3", plus(3)), null)
})

test("during a new stay a message goes to live chat and is not added to the old feedback", { skip }, async () => {
  const { reservation } = await asked()
  await praise(reservation.id)
  await prisma.reservation.create({
    data: { guestId: reservation.guestId, unitId: "u1", propertyId: "p1", status: "CONFIRMED", source: "DIRECT", totalAmount: 1, checkIn: plus(2), checkOut: plus(48) },
  })
  assert.equal(await wa(DIRTY, "SM1", plus(5)), null)
  assert.equal(await wa("My bag was stolen", "SM2", plus(6)), null)
  assert.equal((await fbOf(reservation.id)).updates.length, 0)
})

test("Share Feedback tapped during a new stay: the text goes to staff, not silently to chat", { skip }, async () => {
  const { reservation } = await asked()
  await prisma.reservation.create({
    data: { guestId: reservation.guestId, unitId: "u1", propertyId: "p1", status: "CHECKED_IN", source: "DIRECT", totalAmount: 1, checkIn: plus(2), checkOut: plus(48) },
  })
  await tapAt("fb_share", "SM0", plus(3))
  const reply = await wa("The room was very small", "SM1", plus(4))
  assert.equal(reply!.reply, L.inbound.REPLIES.routed)
  assert.equal(await prisma.feedback.count(), 0)
})

test("a number written with spaces still finds the stay they are in now", { skip }, async () => {
  const { reservation } = await asked()
  await prisma.guest.update({ where: { id: reservation.guestId }, data: { phone: "+91 98765 43210" } })
  await prisma.reservation.create({
    data: { guestId: reservation.guestId, unitId: "u1", propertyId: "p1", status: "CHECKED_IN", source: "DIRECT", totalAmount: 1, checkIn: plus(2), checkOut: plus(48) },
  })
  assert.equal(await wa("My bag was stolen", "SM1", plus(5)), null)
  assert.equal(await prisma.feedback.count(), 0)
})

test("an unconfirmed newer booking sends the message to staff, not to the older stay", { skip }, async () => {
  const { reservation } = await asked()
  const next = await prisma.reservation.create({
    data: { guestId: reservation.guestId, unitId: "u1", propertyId: "p1", status: "PENDING", source: "DIRECT", totalAmount: 1, checkIn: plus(2), checkOut: plus(48) },
  })
  assert.equal((await wa("My bag was stolen", "SM1", plus(5)))!.reply, L.inbound.REPLIES.routed)
  assert.deepEqual([await fbOf(reservation.id), await fbOf(next.id)], [null, null])
})

test("a number the guest no longer has is not matched to their new stay", { skip }, async () => {
  const { reservation } = await asked()
  await prisma.guest.update({ where: { id: reservation.guestId }, data: { phone: "+919999900000" } })
  const next = await prisma.reservation.create({
    data: { guestId: reservation.guestId, unitId: "u1", propertyId: "p1", status: "CHECKED_OUT", source: "DIRECT", totalAmount: 1, checkIn: plus(2), checkOut: plus(20) },
  })
  await wa("My bag was stolen", "SM1", plus(30))
  assert.equal(await fbOf(next.id), null)
})

test("no reply to a guest carries a booking detail", { skip }, async () => {
  const { reservation } = await asked()
  await prisma.unit.update({ where: { id: "u1" }, data: { gateAccessCode: "482913" } })
  const q = await quote(reservation.id)
  const replies = [
    await tapAt("fb_share", "SM0", plus(0.1)),
    await wa(DIRTY, "SM1", plus(1), q),
    await wa("Also the fan was broken", "SM2", plus(2), q),
    await wa("My bag was stolen", "SM3", plus(3), q),
  ]
  const portal = await web(reservation.id, "One more thing", 3, plus(4))
  for (const reply of replies) assert.ok(Object.values(L.inbound.REPLIES).includes(reply!.reply as never), "a fixed sentence")
  assert.doesNotMatch(JSON.stringify([...Object.values(L.inbound.REPLIES), portal]), /Asha|9876543|482913|Villa|Room 1|2026/)
})
