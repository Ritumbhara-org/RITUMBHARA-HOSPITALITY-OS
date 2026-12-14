// Urgent messages, the Needs review list, the complaint fallback, voice notes and assistant failures, through the
// real Twilio webhook against a real PostgreSQL database. Twilio, the AI model, push and email are faked. Needs
// FEEDBACK_TEST_DATABASE_URL (a scratch database with the OS schema and the prisma/sql files of 2026-12-13 to
// 2026-12-18). The tests TRUNCATE tables.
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
  "GuestMessageAudit", "GuestMessage", "SafetyIncident", "FeedbackUpdate", "Feedback", "FeedbackSend", "FeedbackRequest",
  "GuestMessagingPreference", "TwilioInboundEvent", "TicketAuditLog", "Ticket", "HousekeepingTask", "AdminNotification",
  "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property",
]
const WEBHOOK = "https://os.example.com/api/whatsapp/webhook"
const TOKEN = "test-auth-token"
const GUEST = "+919876543210"
const STAFF = "+919800000001"
const OTHER_PROPERTY_STAFF = "+919800000009"

let prisma: any
let POST: (req: Request) => Promise<Response>
let L: {
  incidents: typeof import("../lib/safety/incidents")
  review: typeof import("../lib/safety/review")
  replies: typeof import("../lib/safety/replies")
  classify: typeof import("../lib/feedback/classify")
  visibility: typeof import("../lib/tickets/guest-visibility")
  process: typeof import("../lib/feedback/process")
}

type Sent = { to: string; template?: string; content: string; variables?: Record<string, string> }
const staffAlerts: Sent[] = []
const guestTexts: Sent[] = []
const emails: { subject: string; text: string }[] = []
const pushes: { title: string; body?: string | null }[] = []
let whatsappStatus = "DELIVERED"
let emailStatus = 200
let pushAccepts = 1
let chatAnswer: () => string
const chatCalls: string[] = []
const realFetch = globalThis.fetch

const answer = (over: object = {}) => JSON.stringify({ intent: "ANSWER_QUESTION", replyText: "Happy to help.", ...over })

before(async () => {
  if (skip) return
  Object.assign(process.env, {
    FEEDBACK_ENABLED: "true",
    FEEDBACK_START_AT: "2020-01-01",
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
    CRON_SECRET: "cron-test-secret-0123456789",
  })
  delete process.env.WHATSAPP_PROVIDER
  delete process.env.WEBSITE_LEAD_BOT_URL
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
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: {
      sendWhatsAppMessage: async (to: string, _type: string, content: string, template?: string, _e?: string, _id?: string, variables?: Record<string, string>) => {
        ;(template === "ticket_assigned" ? staffAlerts : guestTexts).push({ to, content, template, variables })
        return { success: whatsappStatus !== "FAILED", status: whatsappStatus }
      },
    },
  })
  mock.module(mod("lib/notifications/push.ts"), {
    namedExports: {
      pushConfig: () => ({ publicKey: "p", privateKey: "k", subject: "mailto:a@b.c" }),
      sendPushToAdmin: async (m: { title: string; body?: string | null }) => {
        pushes.push(m)
        return pushAccepts
      },
    },
  })
  mock.module(mod("lib/ai/groq.ts"), {
    namedExports: {
      ai: {
        chat: {
          completions: {
            create: async (input: any) => {
              chatCalls.push(input.messages.at(-1).content)
              return { choices: [{ message: { content: chatAnswer() } }] }
            },
          },
        },
      },
    },
  })
  ;({ POST } = await import("../app/api/whatsapp/webhook/route"))
  L = {
    incidents: await import("../lib/safety/incidents"),
    review: await import("../lib/safety/review"),
    replies: await import("../lib/safety/replies"),
    classify: await import("../lib/feedback/classify"),
    visibility: await import("../lib/tickets/guest-visibility"),
    process: await import("../lib/feedback/process"),
  }
  // Post-checkout classifier: says "not feedback" and "no complaint" unless a test says otherwise.
  L.classify.setFeedbackModel(async () => JSON.stringify({ isFeedback: false }))
  globalThis.fetch = (async (url: any, init: any) => {
    if (!String(url).includes("api.resend.com")) return realFetch(url, init)
    const body = JSON.parse(init.body)
    emails.push({ subject: body.subject, text: body.text })
    return new Response(JSON.stringify(emailStatus === 200 ? { id: "e1" } : { message: "down" }), { status: emailStatus })
  }) as typeof fetch
})

after(async () => {
  globalThis.fetch = realFetch
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await new Promise((r) => setTimeout(r, 150)) // work started after the previous reply
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  staffAlerts.length = guestTexts.length = emails.length = pushes.length = chatCalls.length = 0
  whatsappStatus = "DELIVERED"
  emailStatus = 200
  pushAccepts = 1
  chatAnswer = () => answer()
  process.env.FEEDBACK_ENABLED = "true"
  for (const [id, name] of [["p1", "Villa 65"], ["p2", "Lake House"]]) {
    await prisma.property.create({ data: { id, name, slug: id, address: "a", city: "Alwar", state: "RJ", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  }
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "Room 1", type: "Studio", floor: "1", capacity: 2, wifiPassword: "secret-wifi-77" } })
  await prisma.unit.create({ data: { id: "u2", propertyId: "p2", name: "Room 2", type: "Studio", floor: "1", capacity: 2 } })
  const member = (id: string, propertyId: string, number: string) =>
    prisma.teamMember.create({ data: { id, name: "Staff " + id, phone: number, whatsappNumber: number, role: "MANAGER", department: "Front Desk", propertyId } })
  await member("t1", "p1", STAFF)
  await member("t2", "p2", OTHER_PROPERTY_STAFF)
})

const days = (n: number) => new Date(Date.now() + n * 24 * 3_600_000)

async function stay(over: { phone?: string; from?: number; to?: number; status?: string; unit?: "u1" | "u2" } = {}) {
  const guest = await prisma.guest.create({ data: { name: "Asha Rao", phone: over.phone ?? GUEST } })
  const unit = over.unit ?? "u1"
  return prisma.reservation.create({
    data: {
      guestId: guest.id, unitId: unit, propertyId: unit === "u1" ? "p1" : "p2", status: over.status ?? "CHECKED_IN", source: "DIRECT", totalAmount: 1,
      checkIn: days(over.from ?? -1), checkOut: days(over.to ?? 2),
    },
  })
}
const past = (from: number, to: number, unit: "u1" | "u2" = "u1") => stay({ from, to, status: "CHECKED_OUT", unit })

let sid = 0
const nextSid = () => "SM" + String(++sid).padStart(32, "0")

async function send(text: string, over: { from?: string; sid?: string; media?: string[] } = {}) {
  const params: Record<string, string> = {
    From: "whatsapp:" + (over.from ?? GUEST),
    Body: text,
    MessageSid: over.sid ?? nextSid(),
    NumMedia: String(over.media?.length ?? 0),
  }
  over.media?.forEach((type, i) => {
    params["MediaUrl" + i] = "https://api.twilio.com/media/" + i
    params["MediaContentType" + i] = type
  })
  const res = await POST(
    new Request(WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilio.getExpectedTwilioSignature(TOKEN, WEBHOOK, params) },
      body: new URLSearchParams(params).toString(),
    }),
  )
  const body = await res.text()
  return { status: res.status, body }
}

const incidents = () => prisma.safetyIncident.findMany({ include: { ticket: true, audits: true, messages: true }, orderBy: { createdAt: "asc" } })
const tickets = () => prisma.ticket.findMany()
const queued = () => prisma.guestMessage.findMany({ where: { status: "NEEDS_REVIEW" } })
const THEFT = "Someone stole my laptop from the room"
const says = (r: { body: string }, reply: string) => r.body.includes(reply.split("\n")[0].replace(/'/g, "&apos;")) || r.body.includes(reply.split("\n")[0])
const minutes = (from: Date, n: number) => new Date(from.getTime() + n * 60_000)

test("urgent message in a stay: one critical internal ticket, the property's team alerted, a fixed reply", { skip }, async () => {
  await stay()
  const res = await send(THEFT)
  assert.ok(says(res, L.replies.URGENT_NOTIFIED))
  assert.equal(chatCalls.length, 0, "no model answers an urgent message")

  const [i] = await incidents()
  assert.equal(i.propertyId, "p1")
  assert.ok(i.notifiedAt)
  assert.equal(i.messages[0].text, THEFT)
  assert.deepEqual([i.ticket.category, i.ticket.priority, i.ticket.status], ["SAFETY", "CRITICAL", "OPEN"])
  assert.equal(L.visibility.isInternalTicket(i.ticket), true)
  assert.equal((await tickets()).length, 1)
  assert.deepEqual(staffAlerts.map((a) => a.to), [STAFF], "only this property's team")
  assert.deepEqual(
    i.audits.filter((a: any) => a.action === "ALERT_FIRST").map((a: any) => `${a.channel}:${a.outcome}`).sort(),
    ["dashboard:accepted", "email:accepted", "push:accepted", "whatsapp:accepted"],
  )

  const bells = await prisma.adminNotification.findMany()
  const outgoing = JSON.stringify([staffAlerts.map((a) => [a.content, a.variables]), emails, pushes, bells.map((b: any) => [b.title, b.body]), i.audits, i.ticket.description])
  for (const secret of ["Asha", "Rao", "9876543210", "laptop", "secret-wifi-77"]) assert.equal(outgoing.includes(secret), false, secret)
  assert.ok(outgoing.includes("Villa 65") && outgoing.includes("Room 1") && outgoing.includes(i.code))
})

test("one channel failing does not stop the others, and the guest is told the truth", { skip }, async () => {
  for (const broken of ["whatsapp", "email", "push"]) {
    await prisma.$executeRawUnsafe(`TRUNCATE "GuestMessageAudit", "GuestMessage", "SafetyIncident", "TicketAuditLog", "Ticket", "Reservation", "Guest" CASCADE`)
    await stay()
    whatsappStatus = broken === "whatsapp" ? "FAILED" : "DELIVERED"
    emailStatus = broken === "email" ? 500 : 200
    pushAccepts = broken === "push" ? 0 : 1
    assert.ok(says(await send(THEFT), L.replies.URGENT_NOTIFIED), broken)
    const [i] = await incidents()
    assert.ok(i.audits.some((a: any) => a.channel === broken && a.outcome === "failed"), broken)
  }
})

test("every channel failing: no claim that the team knows, and the next message tries again", { skip }, async () => {
  await stay()
  whatsappStatus = "FAILED"
  emailStatus = 500
  pushAccepts = 0
  const res = await send(THEFT)
  assert.ok(says(res, L.replies.URGENT_UNCONFIRMED))
  let [i] = await incidents()
  assert.equal(i.notifiedAt, null)
  assert.ok(i.lastFailedAt)
  assert.equal(i.ticket.status, "OPEN")

  whatsappStatus = "DELIVERED"
  assert.ok(says(await send("please help, the thief is still here, theft"), L.replies.URGENT_NOTIFIED))
  ;[i] = await incidents()
  assert.ok(i.notifiedAt)
  assert.equal(i.messages.length, 2)
  assert.equal((await tickets()).length, 1)
})

test("a sandbox or blocked WhatsApp send is not counted as an alert", { skip }, async () => {
  await stay()
  whatsappStatus = "SANDBOX_DELIVERED"
  emailStatus = 500
  pushAccepts = 0
  assert.ok(says(await send(THEFT), L.replies.URGENT_UNCONFIRMED))
  const [i] = await incidents()
  assert.ok(i.audits.some((a: any) => a.channel === "whatsapp" && a.outcome === "not_configured"))
})

test("urgency is checked with feedback switched off, in Hinglish and Hindi", { skip }, async () => {
  process.env.FEEDBACK_ENABLED = "false"
  await stay()
  assert.ok(says(await send("mere room me chori ho gayi"), L.replies.URGENT_NOTIFIED))
  assert.ok(says(await send("कमरे में आग लग गई है"), L.replies.URGENT_NOTIFIED))
  assert.equal((await incidents()).length, 1)
  assert.equal((await tickets()).length, 1)
})

test("redelivery and messages arriving together make one incident and one ticket", { skip }, async () => {
  await stay()
  const first = nextSid()
  await send(THEFT, { sid: first })
  await send(THEFT, { sid: first })
  await Promise.all([send("theft again"), send("police please"), send("my bag was stolen")])
  const all = await incidents()
  assert.equal(all.length, 1)
  assert.equal((await tickets()).length, 1)
  assert.equal(all[0].messages.length, 4)
  assert.equal(staffAlerts.length, 1, "follow-ups within ten minutes do not alert again")
})

test("an urgent message after checkout is feedback too, on the same ticket", { skip }, async () => {
  const r = await stay({ from: -3, to: -1, status: "CHECKED_OUT" })
  assert.ok(says(await send("My wallet was stolen during the stay, very bad"), L.replies.URGENT_NOTIFIED))
  const f = await prisma.feedback.findUnique({ where: { reservationId: r.id } })
  await L.process.processFeedback(f.id)
  await L.process.processFeedback(f.id)
  const all = await tickets()
  assert.equal(all.length, 1)
  assert.equal((await prisma.feedback.findUnique({ where: { id: f.id } })).ticketId, all[0].id)
  assert.equal(all[0].description.startsWith("[Safety alert"), true)
})

test("a stay's open complaint ticket is raised, not doubled", { skip }, async () => {
  const r = await stay({ from: -3, to: -1, status: "CHECKED_OUT" })
  await prisma.feedbackRequest.create({ data: { reservationId: r.id, guestId: r.guestId, propertyId: "p1", phone: GUEST, status: "AWAITING", lastSentAt: new Date() } })
  L.classify.setFeedbackModel(async () => JSON.stringify({ isFeedback: true }))
  await send("The bathroom was filthy")
  L.classify.setFeedbackModel(async () => JSON.stringify({ isFeedback: false }))
  const f = await prisma.feedback.findUnique({ where: { reservationId: r.id } })
  await L.process.processFeedback(f.id)
  await new Promise((done) => setTimeout(done, 200))
  assert.equal((await tickets()).length, 1)
  await send("Also my camera was stolen")
  await new Promise((done) => setTimeout(done, 300))
  const all = await tickets()
  assert.equal(all.length, 1)
  assert.equal(all[0].priority, "CRITICAL")
  assert.equal((await incidents())[0].ticketId, all[0].id)
})

test("re-alerts at 10, 20 and 30 minutes, then overdue at 40; runs at the same time do it once; never closed", { skip }, async () => {
  await stay()
  await send(THEFT)
  const [{ createdAt: start }] = await incidents()
  assert.deepEqual(await L.incidents.runSafetyJobs(minutes(start, 9)), { reAlerted: 0, overdue: 0 })
  for (const [n, at] of [[1, 10], [2, 20], [3, 30]]) {
    const runs = await Promise.all([L.incidents.runSafetyJobs(minutes(start, at)), L.incidents.runSafetyJobs(minutes(start, at))])
    assert.equal(runs[0].reAlerted + runs[1].reAlerted, 1)
    assert.equal(staffAlerts.length, 1 + n)
  }
  assert.equal(L.incidents.isOverdue((await incidents())[0], minutes(start, 39)), false)
  const last = await Promise.all([L.incidents.runSafetyJobs(minutes(start, 40)), L.incidents.runSafetyJobs(minutes(start, 40))])
  assert.equal(last[0].overdue + last[1].overdue, 1)
  assert.deepEqual(await L.incidents.runSafetyJobs(minutes(start, 500)), { reAlerted: 0, overdue: 0 })
  const [i] = await incidents()
  assert.ok(i.overdueAt)
  assert.equal(i.acknowledgedAt, null)
  assert.equal(i.ticket.status, "ESCALATED")
  assert.equal(staffAlerts.length, 4, "the overdue mark does not message staff again")
  assert.ok((await prisma.adminNotification.findMany()).some((b: any) => b.title.startsWith("OVERDUE")))
})

test("the scheduled route runs the re-alerts", { skip }, async () => {
  await stay()
  await send(THEFT)
  await prisma.safetyIncident.updateMany({ data: { nextAlertAt: new Date(Date.now() - 1000) } })
  const { GET } = await import("../app/api/cron/escalate-tickets/route")
  const res = await GET(new Request("https://os.example.com/api/cron/escalate-tickets", { headers: { authorization: "Bearer cron-test-secret-0123456789" } }))
  assert.deepEqual((await res.json()).safety, { reAlerted: 1, overdue: 0 })
})

test("acknowledgement is recorded once and stops the re-alerts", { skip }, async () => {
  await stay()
  await send(THEFT)
  const [i] = await incidents()
  const results = await Promise.all([L.incidents.acknowledge(i.id, "Ravi (admin)"), L.incidents.acknowledge(i.id, "Meena (admin)")])
  assert.equal(results.filter((r) => r.already).length, 1)
  const [after1] = await incidents()
  assert.equal(after1.audits.filter((a: any) => a.action === "ACKNOWLEDGED").length, 1)
  assert.match(after1.acknowledgedBy, /^(Ravi|Meena)/)
  assert.equal(after1.ticket.status, "ACKNOWLEDGED")
  assert.deepEqual(await L.incidents.runSafetyJobs(minutes(i.createdAt, 60)), { reAlerted: 0, overdue: 0 })
})

test("staff acknowledge by replying ACCEPT; another property's staff cannot; two open alerts ask for the reference", { skip }, async () => {
  await stay()
  await send(THEFT)
  await send("ACCEPT", { from: OTHER_PROPERTY_STAFF })
  assert.equal((await incidents())[0].acknowledgedAt, null)

  await stay({ phone: "+919876500002" })
  await send("fire in the kitchen", { from: "+919876500002" })
  const open = await incidents()
  const asked = await send("ACCEPT", { from: STAFF })
  assert.ok(asked.body.includes(open[0].code) && asked.body.includes(open[1].code))
  assert.equal((await incidents()).filter((x: any) => x.acknowledgedAt).length, 0)

  const done = await send(`ACK ${open[0].code}`, { from: STAFF })
  assert.ok(done.body.includes("acknowledged"))
  const [one] = await incidents()
  assert.equal(one.acknowledgedBy, "Staff t1 (WhatsApp)")
  assert.ok((await send(`ack ${open[0].code}`, { from: STAFF })).body.includes("already"))
  await send("accept", { from: STAFF })
  assert.equal((await incidents()).filter((x: any) => x.acknowledgedAt).length, 2)
})

test("working the ticket on the board counts as acknowledging it", { skip }, async () => {
  await stay()
  await send(THEFT)
  const [i] = await incidents()
  await L.incidents.acknowledgeByTicket(i.ticketId, "admin (Operations board)")
  assert.equal((await incidents())[0].acknowledgedBy, "admin (Operations board)")
})

test("an incident that cannot be saved is still alerted", { skip }, async () => {
  await stay()
  await prisma.$executeRawUnsafe(`ALTER TABLE "SafetyIncident" RENAME TO "SafetyIncident_away"`)
  try {
    assert.ok(says(await send(THEFT), L.replies.URGENT_NOTIFIED))
    assert.equal(staffAlerts.length, 1)
    assert.equal(emails.length >= 1, true)
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "SafetyIncident_away" RENAME TO "SafetyIncident"`)
  }
})

test("unknown number: admin only, waits in review; attaching needs a reason, files one ticket and tells that team", { skip }, async () => {
  const r = await stay({ phone: "+919800011111" })
  assert.ok(says(await send(THEFT), L.replies.URGENT_NOTIFIED))
  let [i] = await incidents()
  assert.equal(i.propertyId, null)
  assert.equal((await tickets()).length, 0)
  assert.equal(staffAlerts.length, 0)
  const [m] = await queued()
  assert.equal(m.text, THEFT)

  const refused = await L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)" })
  assert.equal(refused.ok, false)
  const both = await Promise.all([
    L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)", reason: "Called back, same guest" }),
    L.review.attachMessage(m.id, r.id, { actor: "Meena (admin)", reason: "Same guest" }),
  ])
  assert.equal(both.filter((x) => x.ok).length, 1)
  assert.equal((await L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)", reason: "again" })).ok, false)
  assert.equal((await tickets()).length, 1)
  ;[i] = await incidents()
  assert.equal(i.propertyId, "p1")
  assert.deepEqual(staffAlerts.map((a) => a.to), [STAFF])
  const row = await prisma.guestMessage.findUnique({ where: { id: m.id }, include: { audits: true } })
  assert.equal(row.status, "ATTACHED")
  assert.ok(row.handledAt && row.handledBy && row.handledReason)
  assert.ok(row.audits.some((a: any) => a.action === "ATTACHED" && a.detail.includes("number differs")))
  assert.equal(await prisma.feedback.count(), 0)
})

test("two recent stays: kept for review, attached to neither until staff choose; one ticket", { skip }, async () => {
  const a = await past(-4, -2, "u1")
  await prisma.reservation.create({
    data: { guestId: a.guestId, unitId: "u2", propertyId: "p2", status: "CHECKED_OUT", source: "DIRECT", totalAmount: 1, checkIn: days(-2), checkOut: days(-1) },
  })
  await send("The room was filthy")
  const [m] = await queued()
  assert.deepEqual([m.reasons, m.reservationId, m.text], [["UNCLEAR_STAY"], null, "The room was filthy"])
  assert.equal(await prisma.feedback.count(), 0)
  assert.equal((await tickets()).length, 0)

  const res = await L.review.attachMessage(m.id, a.id, { actor: "Ravi (admin)", complaint: true })
  assert.equal(res.ok, true)
  await new Promise((done) => setTimeout(done, 100))
  assert.equal((await tickets()).length, 1)
  const f = await prisma.feedback.findUnique({ where: { reservationId: a.id } })
  assert.equal(f.text, "The room was filthy")
  assert.equal(f.ticketId, (await tickets())[0].id)
  assert.equal((await queued()).length, 0)
})

test("attaching from a number that is not on the booking never becomes the guest's feedback", { skip }, async () => {
  const r = await past(-3, -1)
  await prisma.feedbackRequest.create({ data: { reservationId: r.id, guestId: r.guestId, propertyId: "p1", phone: GUEST, status: "AWAITING" } })
  await L.review.queueMessage({ phone: "+919811122233", externalId: nextSid(), text: "The AC was broken", reason: "POSSIBLE_COMPLAINT" })
  const [m] = await queued()
  assert.equal((await L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)", reason: "Spouse of the guest", complaint: true })).ok, true)
  assert.equal(await prisma.feedback.count(), 0)
  assert.equal((await prisma.feedbackRequest.findUnique({ where: { reservationId: r.id } })).status, "AWAITING")
  assert.equal((await tickets()).length, 1)
})

test("several complaint messages attached to one stay make one ticket, even at the same moment", { skip }, async () => {
  const r = await stay()
  for (const text of ["no hot water", "AC still not working", "paani nahi aa raha"]) await send(text)
  const [a, b, c] = await queued()
  const attach = (id: string) => L.review.attachMessage(id, r.id, { actor: "Ravi (admin)", complaint: true })
  assert.equal((await Promise.all([attach(a.id), attach(b.id)])).every((x) => x.ok), true)
  assert.equal((await attach(c.id)).ok, true)
  assert.equal((await tickets()).length, 1)
  assert.equal(await prisma.ticketAuditLog.count({ where: { action: "GUEST_MESSAGE_ADDED" } }), 2)
})

test("dismissing needs a reason, is recorded, and keeps the message", { skip }, async () => {
  await stay()
  await send("no hot water")
  const [m] = await queued()
  assert.equal((await L.review.dismissMessage(m.id, "Ravi (admin)", "  ")).ok, false)
  assert.equal((await L.review.dismissMessage(m.id, "Ravi (admin)", "Fixed on the phone")).ok, true)
  assert.equal((await L.review.dismissMessage(m.id, "Meena (admin)", "again")).ok, false)
  const row = await prisma.guestMessage.findUnique({ where: { id: m.id } })
  assert.deepEqual([row.status, row.handledBy, row.text], ["DISMISSED", "Ravi (admin)", "no hot water"])
})

test("a complaint the chat assistant calls a question still reaches a person, with no ticket", { skip }, async () => {
  await stay()
  for (const text of ["no hot water", "AC still not working", "paani nahi aa raha"]) await send(text)
  const rows = await queued()
  assert.equal(rows.length, 3)
  assert.ok(rows.every((m: any) => m.reasons.includes("POSSIBLE_COMPLAINT")))
  assert.equal((await tickets()).length, 0)
  assert.equal(guestTexts.every((t) => t.content === "Happy to help."), true)
})

test("ordinary questions create nothing, and a complaint the assistant ticketed is not queued as well", { skip }, async () => {
  await stay()
  for (const text of ["What time is checkout?", "Is there parking?", "Can I get early check-in?", "hello"]) await send(text)
  assert.equal((await queued()).length, 0)
  assert.equal((await tickets()).length, 0)

  chatAnswer = () => answer({ intent: "ESCALATE_ISSUE", escalationCategory: "MAINTENANCE", ticketDescription: "No hot water" })
  await send("no hot water")
  assert.equal((await tickets()).length, 1)
  assert.equal((await queued()).length, 0)
})

test("after checkout, a problem the model calls 'not feedback' is queued", { skip }, async () => {
  await past(-3, -1)
  await send("the geyser was leaking all night")
  const rows = await queued()
  assert.equal(rows.length, 1)
  assert.equal((await tickets()).length, 0)
})

test("when the assistant fails the guest sees no internal detail, and the message is queued", { skip }, async () => {
  await stay()
  chatAnswer = () => {
    throw new Error("401 invalid API key for groq organisation org_123")
  }
  await send("Can you book me a cab?")
  assert.deepEqual(guestTexts.map((t) => t.content), [L.replies.AI_UNAVAILABLE])
  assert.doesNotMatch(guestTexts[0].content, /api|key|401|groq|brain|restriction/i)
  const [m] = await queued()
  assert.deepEqual(m.reasons, ["AI_UNAVAILABLE"])
  assert.equal((await tickets()).length, 0)
  chatAnswer = () => "not json"
  await send("And an extra pillow?")
  assert.equal((await queued()).length, 2)
})

test("a voice note or photo without text is saved for staff, never rejected", { skip }, async () => {
  await stay()
  const res = await send("", { media: ["audio/ogg"] })
  assert.equal(res.status, 200)
  assert.ok(res.body.includes("saved your voice note"))
  const [m] = await queued()
  assert.deepEqual([m.reasons, m.mediaTypes, m.media.length], [["MEDIA"], ["audio/ogg"], 1])
  assert.ok(await prisma.whatsAppMessage.findFirst({ where: { direction: "INBOUND", content: "[Media: audio/ogg]" } }))
  assert.equal(chatCalls.length, 0)
  const bells = await prisma.adminNotification.findMany()
  assert.equal(JSON.stringify(bells).includes("twilio.com"), false)
})

test("a staff photo without a caption changes nothing; an urgent caption keeps its photo", { skip }, async () => {
  await stay()
  await prisma.ticket.create({ data: { id: "work", propertyId: "p1", reporterId: "x", reporterType: "TEAM", category: "MAINTENANCE", description: "Fix tap", priority: "LOW", status: "ASSIGNED", assignedToId: "t1", slaDeadline: days(1) } })
  const res = await send("", { from: STAFF, media: ["image/jpeg"] })
  assert.ok(res.body.includes("caption"))
  assert.equal((await prisma.ticket.findUnique({ where: { id: "work" } })).status, "ASSIGNED")

  await send("someone broke in", { media: ["image/jpeg"] })
  assert.equal((await incidents())[0].messages[0].media.length, 1)
})

test("media that cannot be saved is not reported as saved", { skip }, async () => {
  await stay()
  await prisma.$executeRawUnsafe(`ALTER TABLE "GuestMessage" RENAME TO "GuestMessage_away"`)
  try {
    const res = await send("", { media: ["audio/ogg"] })
    assert.ok(res.body.includes("could not save"))
    assert.equal((await prisma.adminNotification.findMany()).length, 1)
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "GuestMessage_away" RENAME TO "GuestMessage"`)
  }
})

test("opt-out in an urgent message is still honoured", { skip }, async () => {
  const r = await past(-3, -1)
  await prisma.feedbackRequest.create({ data: { reservationId: r.id, guestId: r.guestId, propertyId: "p1", phone: GUEST, status: "AWAITING" } })
  const res = await send("Never remind me. My passport was stolen at your place")
  assert.ok(res.body.includes("send feedback reminders"))
  assert.equal((await prisma.guestMessagingPreference.findUnique({ where: { phone: GUEST } })).feedbackOptOut, true)
  assert.equal((await incidents()).length, 1)
})
