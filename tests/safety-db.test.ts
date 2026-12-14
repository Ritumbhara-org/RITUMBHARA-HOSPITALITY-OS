// Urgent messages, the Needs review list, the complaint fallback, voice notes and assistant failures, through the
// real Twilio webhook against a real PostgreSQL database. Twilio, the AI model, push and email are faked. Needs
// FEEDBACK_TEST_DATABASE_URL (a scratch database with the OS schema and the prisma/sql files of 2026-12-13 to
// 2026-12-19). The tests TRUNCATE tables.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import twilio from "twilio"
import { QUIET } from "./fixtures/safety-phrases"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href
const DB_URL = process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "FEEDBACK_TEST_DATABASE_URL not set"

const TABLES = [
  "SafetyAlertAttempt", "GuestMessageAudit", "GuestMessage", "SafetyIncident", "FeedbackUpdate", "Feedback", "FeedbackSend", "FeedbackRequest",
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
  assess: typeof import("../lib/safety/assess")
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
let onSend: (() => Promise<void>) | null = null
let cookie: string | undefined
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
  // The real admin guard, with the cookie and the page cache faked.
  mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => (cookie ? { value: cookie } : undefined) }), headers: async () => new Headers() } })
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: {
      sendWhatsAppMessage: async (to: string, _type: string, content: string, template?: string, _e?: string, _id?: string, variables?: Record<string, string>) => {
        if (template === "ticket_assigned" && onSend) await onSend()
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
    assess: await import("../lib/safety/assess"),
  }
  L.assess.setSafetyModel(async () => null) // the rules alone, unless a test says otherwise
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
  onSend = null
  cookie = undefined
  L.assess.setSafetyModel(async () => null)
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

async function send(text: string, over: { from?: string; sid?: string; media?: string[]; extra?: Record<string, string> } = {}) {
  const params: Record<string, string> = {
    From: "whatsapp:" + (over.from ?? GUEST),
    Body: text,
    MessageSid: over.sid ?? nextSid(),
    NumMedia: String(over.media?.length ?? 0),
    ...over.extra,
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

const incidents = () => prisma.safetyIncident.findMany({ include: { ticket: true, audits: true, messages: true, attempts: true }, orderBy: { createdAt: "asc" } })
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
    i.attempts.map((a: any) => `${a.stage}:${a.channel}:${a.status}`).sort(),
    ["first:dashboard:ACCEPTED", "first:email:ACCEPTED", "first:push:ACCEPTED", "first:whatsapp:ACCEPTED"],
  )
  assert.match(staffAlerts[0].variables!["2"], new RegExp(`ACK ${i.code}`))

  const bells = await prisma.adminNotification.findMany()
  const outgoing = JSON.stringify([staffAlerts.map((a) => [a.content, a.variables]), emails, pushes, bells.map((b: any) => [b.title, b.body]), i.audits, i.attempts, i.ticket.description])
  for (const secret of ["Asha", "Rao", "9876543210", "laptop", "secret-wifi-77"]) assert.equal(outgoing.includes(secret), false, secret)
  assert.ok(outgoing.includes("Villa 65") && outgoing.includes("Room 1") && outgoing.includes(i.code))
})

test("one channel failing does not stop the others, and the guest is told the truth", { skip }, async () => {
  for (const broken of ["whatsapp", "email", "push"]) {
    await prisma.$executeRawUnsafe(`TRUNCATE "SafetyAlertAttempt", "GuestMessageAudit", "GuestMessage", "SafetyIncident", "TicketAuditLog", "Ticket", "Reservation", "Guest" CASCADE`)
    await stay()
    whatsappStatus = broken === "whatsapp" ? "FAILED" : "DELIVERED"
    emailStatus = broken === "email" ? 500 : 200
    pushAccepts = broken === "push" ? 0 : 1
    assert.ok(says(await send(THEFT), L.replies.URGENT_NOTIFIED), broken)
    const [i] = await incidents()
    assert.ok(i.attempts.some((a: any) => a.channel === broken && a.status === "FAILED"), broken)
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
  assert.ok(i.attempts.some((a: any) => a.channel === "whatsapp" && a.status === "NOT_CONFIGURED"))
})

test("urgency is checked with feedback switched off, in Hinglish and Hindi", { skip }, async () => {
  process.env.FEEDBACK_ENABLED = "false"
  await stay()
  assert.ok(says(await send("mere room me chori ho gayi"), L.replies.URGENT_NOTIFIED))
  assert.ok(says(await send("कमरे में आग लग गई है"), L.replies.URGENT_NOTIFIED))
  assert.deepEqual((await incidents()).map((i: any) => i.category).sort(), ["FIRE", "SECURITY"], "a different emergency is its own case")
  assert.equal((await tickets()).length, 2)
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
  assert.deepEqual(await L.incidents.runSafetyJobs(minutes(start, 9)), { reAlerted: 0, overdue: 0, interrupted: 0 })
  for (const [n, at] of [[1, 10], [2, 20], [3, 30]]) {
    const runs = await Promise.all([L.incidents.runSafetyJobs(minutes(start, at)), L.incidents.runSafetyJobs(minutes(start, at))])
    assert.equal(runs[0].reAlerted + runs[1].reAlerted, 1)
    assert.equal(staffAlerts.length, 1 + n)
  }
  assert.equal(L.incidents.isOverdue((await incidents())[0], minutes(start, 39)), false)
  const last = await Promise.all([L.incidents.runSafetyJobs(minutes(start, 40)), L.incidents.runSafetyJobs(minutes(start, 40))])
  assert.equal(last[0].overdue + last[1].overdue, 1)
  assert.deepEqual(await L.incidents.runSafetyJobs(minutes(start, 500)), { reAlerted: 0, overdue: 0, interrupted: 0 })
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
  const ago = new Date(Date.now() - 11 * 60_000)
  await prisma.safetyIncident.updateMany({ data: { createdAt: ago, lastAlertAt: ago, nextAlertAt: new Date(Date.now() - 60_000) } })
  const { GET } = await import("../app/api/cron/escalate-tickets/route")
  const res = await GET(new Request("https://os.example.com/api/cron/escalate-tickets", { headers: { authorization: "Bearer cron-test-secret-0123456789" } }))
  assert.deepEqual((await res.json()).safety, { reAlerted: 1, overdue: 0, interrupted: 0 })
})

test("acknowledgement is recorded once and stops the re-alerts", { skip }, async () => {
  await stay()
  await send(THEFT)
  const [i] = await incidents()
  const results = await Promise.all([L.incidents.acknowledge(i.id, "Ravi (admin)"), L.incidents.acknowledge(i.id, "Meena (admin)")])
  assert.equal(results.filter((r) => r.ok && r.already).length, 1)
  const [after1] = await incidents()
  assert.equal(after1.audits.filter((a: any) => a.action === "ACKNOWLEDGED").length, 1)
  assert.match(after1.acknowledgedBy, /^(Ravi|Meena)/)
  assert.equal(after1.ticket.status, "ACKNOWLEDGED")
  assert.deepEqual(await L.incidents.runSafetyJobs(minutes(i.createdAt, 60)), { reAlerted: 0, overdue: 0, interrupted: 0 })
})

test("only ACK <ref> from that property's staff acknowledges; ACCEPT and bad references never do", { skip }, async () => {
  await stay()
  await send(THEFT)
  const [{ code }] = await incidents()
  const open = async () => (await incidents())[0].acknowledgedAt === null

  const hint = await send("ACCEPT", { from: STAFF })
  assert.ok(hint.body.includes(`ACK ${code}`) && hint.body.includes("does not acknowledge"))
  for (const text of ["accept " + code, `ACCEPT ${code}`, "ACK", `ACK ${code}X`, "ACK ZZZZZZ", `please ack ${code}`, `ACK ${code} and ${code}`]) {
    await send(text, { from: STAFF })
    assert.equal(await open(), true, text)
  }
  await send(`ACK ${code}`, { from: OTHER_PROPERTY_STAFF })
  await send(`ACK ${code}`, { from: "+919800000055" })
  await prisma.teamMember.update({ where: { id: "t1" }, data: { isActive: false } })
  await send(`ACK ${code}`, { from: STAFF })
  assert.equal(await open(), true, "another property, a stranger and an inactive member cannot")
  await prisma.teamMember.update({ where: { id: "t1" }, data: { isActive: true } })

  assert.ok((await send(`ack ${code.toLowerCase()}`, { from: STAFF })).body.includes("acknowledged"))
  const [one] = await incidents()
  assert.equal(one.acknowledgedBy, "Staff t1 (WhatsApp)")
  assert.equal(one.resolvedAt, null, "acknowledging does not resolve")
  assert.ok((await send(`ACK ${code}`, { from: STAFF })).body.includes("already"))
})

test("ACCEPT still accepts a task and leaves the safety alert open", { skip }, async () => {
  await stay()
  await send(THEFT)
  await prisma.ticket.create({ data: { id: "work", propertyId: "p1", reporterId: "x", reporterType: "TEAM", category: "MAINTENANCE", description: "Fix tap", priority: "LOW", status: "ASSIGNED", assignedToId: "t1", slaDeadline: days(1) } })
  const res = await send("ACCEPT", { from: STAFF })
  assert.equal((await prisma.ticket.findUnique({ where: { id: "work" } })).status, "ACKNOWLEDGED")
  assert.equal((await incidents())[0].acknowledgedAt, null)
  assert.ok(res.body.includes("does not acknowledge"))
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

const report = (text: string, externalId = nextSid()) => ({ phone: GUEST, externalId, text })

for (const every of [5, 10, 15]) {
  test(`a scheduler every ${every} minutes, at any phase and with jitter: three re-alerts, then overdue`, { skip }, async () => {
    const table: string[] = []
    for (const phase of [0.2, every / 2, every - 0.1]) {
      await prisma.$executeRawUnsafe(`TRUNCATE "SafetyAlertAttempt", "GuestMessageAudit", "GuestMessage", "SafetyIncident", "TicketAuditLog", "Ticket", "Reservation", "Guest" CASCADE`)
      staffAlerts.length = 0
      await stay()
      const start = new Date()
      await L.incidents.escalate(report(THEFT), start)
      const sentAt: number[] = []
      let overdueAt = 0
      for (let run = 0; phase + run * every <= 90; run++) {
        const at = phase + run * every + (run % 2 ? 0.5 : -0.15) // up to half a minute of jitter
        const done = await L.incidents.runSafetyJobs(minutes(start, at))
        if (done.reAlerted) sentAt.push(at)
        if (done.overdue) overdueAt = at
      }
      table.push(`phase ${phase.toFixed(1)}: re-alerts at ${sentAt.map((t) => t.toFixed(1)).join(", ")}; overdue at ${overdueAt.toFixed(1)}`)
      assert.equal(sentAt.length, 3, table.at(-1))
      assert.equal(staffAlerts.length, 4)
      sentAt.forEach((t, n) => {
        assert.ok(t >= (n + 1) * 10 - 0.75, `early: ${table.at(-1)}`)
        // One alert per run, never a burst: behind a slow scheduler each one waits for the next run.
        assert.ok(t <= 10 + every + n * Math.max(10, every) + 0.75, `late: ${table.at(-1)}`)
      })
      assert.ok(overdueAt >= 39.25 && overdueAt <= 40 + every + 0.75, table.at(-1))
      assert.equal((await incidents())[0].acknowledgedAt, null)
    }
    console.log(`scheduler every ${every} min\n  ${table.join("\n  ")}`)
  })
}

test("a database without the ESCALATED ticket status still marks the case overdue and sends what is due", { skip }, async () => {
  await stay()
  const start = new Date()
  await L.incidents.escalate(report(THEFT), start)
  // Stand in for the missing enum value: any change to ESCALATED fails.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Ticket" ADD CONSTRAINT zz_no_escalated CHECK (status::text <> 'ESCALATED') NOT VALID`)
  try {
    const done = await L.incidents.runSafetyJobs(minutes(start, 45))
    assert.deepEqual(done, { reAlerted: 1, overdue: 1, interrupted: 0 })
    const [i] = await incidents()
    assert.ok(i.overdueAt)
    assert.equal(i.ticket.status, "OPEN")
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Ticket" DROP CONSTRAINT zz_no_escalated`)
  }
})

test("a follow-up just before the scheduler, or at the same moment, is the one re-alert", { skip }, async () => {
  for (const together of [false, true]) {
    await prisma.$executeRawUnsafe(`TRUNCATE "SafetyAlertAttempt", "GuestMessageAudit", "GuestMessage", "SafetyIncident", "TicketAuditLog", "Ticket", "Reservation", "Guest" CASCADE`)
    staffAlerts.length = 0
    await stay()
    const start = new Date()
    await L.incidents.escalate(report(THEFT), start)
    const at = minutes(start, 10)
    if (together) {
      await Promise.all([L.incidents.escalate(report("theft, still here"), at), L.incidents.runSafetyJobs(at), L.incidents.runSafetyJobs(at), L.incidents.escalate(report("police please"), at)])
    } else {
      await L.incidents.escalate(report("theft, still here"), new Date(at.getTime() - 10_000))
      await L.incidents.runSafetyJobs(at)
    }
    assert.equal(staffAlerts.length, 2, String(together))
    assert.equal((await incidents())[0].reAlerts, 1)
  }
})

test("a new emergency after acknowledgement, or after the chase ended, is a new case that is chased again", { skip }, async () => {
  await stay()
  const start = new Date()
  await L.incidents.escalate(report(THEFT), start)
  await L.incidents.acknowledge((await incidents())[0].id, "Ravi (admin)", minutes(start, 1))
  await L.incidents.escalate(report("someone stole my phone too"), minutes(start, 2))
  let all = await incidents()
  assert.equal(all.length, 2)
  assert.equal(staffAlerts.length, 2)
  assert.equal((await tickets()).length, 1, "same matter, same ticket")
  assert.equal(all[1].acknowledgedAt, null)
  assert.equal((await L.incidents.runSafetyJobs(minutes(start, 12))).reAlerted, 1)

  await L.incidents.runSafetyJobs(minutes(start, 43))
  await L.incidents.escalate(report("theft again"), minutes(start, 44))
  all = await incidents()
  assert.equal(all.length, 3)
  await L.incidents.escalate(report("now there is a fire"), minutes(start, 45))
  assert.equal((await incidents()).length, 4, "another kind of emergency is its own case")
  assert.equal((await tickets()).length, 2)
})

test("every attempt is written before it is sent", { skip }, async () => {
  await stay()
  const seen: string[] = []
  onSend = async () => {
    seen.push(...(await prisma.safetyAlertAttempt.findMany()).map((a: any) => `${a.channel}:${a.channel === "whatsapp" ? a.status : "row"}`))
  }
  await send(THEFT)
  assert.deepEqual(seen.sort(), ["dashboard:row", "email:row", "push:row", "whatsapp:PENDING"])
})

test("an interrupted send is kept as unknown and, if nothing got through, sent again once", { skip }, async () => {
  await stay()
  const start = new Date()
  await L.incidents.escalate(report(THEFT), start)
  // As a process killed between claiming and sending leaves it.
  await prisma.safetyAlertAttempt.updateMany({ data: { status: "PENDING", completedAt: null } })
  await prisma.safetyIncident.updateMany({ data: { notifiedAt: null } })
  staffAlerts.length = 0
  assert.equal((await L.incidents.runSafetyJobs(minutes(start, 1))).interrupted, 0, "a send may still be running")
  const runs = await Promise.all([L.incidents.runSafetyJobs(minutes(start, 3)), L.incidents.runSafetyJobs(minutes(start, 3))])
  assert.equal(runs[0].interrupted + runs[1].interrupted, 4)
  const [i] = await incidents()
  assert.equal(i.attempts.filter((a: any) => a.status === "UNKNOWN").length, 4)
  assert.equal(i.attempts.filter((a: any) => a.stage === "retry").length, 4)
  assert.equal(staffAlerts.length, 1)
  assert.ok(i.notifiedAt)

  // One that is known to have got through is not repeated just because another channel was cut off.
  await prisma.safetyAlertAttempt.updateMany({ where: { channel: "email", stage: "retry" }, data: { status: "PENDING" } })
  staffAlerts.length = 0
  assert.equal((await L.incidents.runSafetyJobs(minutes(start, 6))).interrupted, 1)
  assert.equal(staffAlerts.length, 0)
})

test("a case that cannot be saved still leaves its attempts", { skip }, async () => {
  await stay()
  await prisma.$executeRawUnsafe(`ALTER TABLE "SafetyIncident" RENAME TO "SafetyIncident_away"`)
  try {
    await send(THEFT)
    const rows = await prisma.safetyAlertAttempt.findMany()
    assert.deepEqual(rows.map((a: any) => [a.seq, a.incidentId, a.status]), Array(4).fill([0, null, "ACCEPTED"]))
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "SafetyIncident_away" RENAME TO "SafetyIncident"`)
  }
})

test("resolving needs an acknowledgement and a note, is recorded once, and leaves the ticket alone", { skip }, async () => {
  await stay()
  await send(THEFT)
  const [i] = await incidents()
  assert.deepEqual(await L.incidents.resolve(i.id, "Ravi (admin)", "Police called"), { ok: false, error: "Acknowledge it first" })
  await L.incidents.acknowledge(i.id, "Ravi (admin)")
  assert.equal((await L.incidents.resolve(i.id, "Ravi (admin)", "  ")).ok, false)
  assert.equal((await L.incidents.safetyBoard()).total, 1, "acknowledged is still open")
  const both = await Promise.all([L.incidents.resolve(i.id, "Ravi (admin)", "Laptop found"), L.incidents.resolve(i.id, "Meena (admin)", "Laptop found")])
  assert.equal(both.filter((r) => r.ok && !r.already).length, 1)
  const [done] = await incidents()
  assert.ok(done.resolvedAt && done.resolvedBy && done.resolutionNote === "Laptop found")
  assert.deepEqual(done.audits.map((a: any) => a.action).sort(), ["ACKNOWLEDGED", "INCIDENT_OPENED", "RESOLVED"])
  assert.equal(done.ticket.status, "ACKNOWLEDGED")
  assert.equal((await L.incidents.safetyBoard()).total, 0)
  assert.equal((await L.incidents.safetyBoard({ view: "resolved" })).total, 1)
})

test("working or closing the ticket on the board does not acknowledge the alert", { skip }, async () => {
  await stay()
  await send(THEFT)
  const [i] = await incidents()
  cookie = await session()
  const { updateTicketStatus } = await import("../app/actions/operations")
  await updateTicketStatus(i.ticketId, "CLOSED")
  assert.equal((await incidents())[0].acknowledgedAt, null)
})

async function session() {
  const salt = "0".repeat(32)
  process.env.ADMIN_USERNAME = "desk"
  process.env.ADMIN_SESSION_SECRET = "s".repeat(40)
  const auth = await import("../lib/auth/session")
  process.env.ADMIN_PASSWORD_HASH ||= await auth.hashPassword("test-password-" + salt)
  const config = auth.getAuthConfig()
  assert.ok(config.ok)
  return auth.createSessionToken(config.config).token
}

test("every safety action and booking attachment is refused without an admin session", { skip }, async () => {
  const r = await stay()
  await send(THEFT)
  await send("no hot water")
  const [i] = await incidents()
  const [m] = await queued()
  const actions = await import("../app/actions/safety")
  const attempts = [
    () => actions.acknowledgeSafetyAlert(i.id, "Mallory"),
    () => actions.resolveSafetyAlert(i.id, "Mallory", "done"),
    () => actions.attachGuestMessage(m.id, { reservationId: r.id, staffName: "Mallory", reason: "x", complaint: true }),
    () => actions.dismissGuestMessage(m.id, "Mallory", "x"),
  ]
  await session() // configured, but the visitor has no cookie
  for (const forged of [undefined, "forged.token"]) {
    cookie = forged
    for (const attempt of attempts) await assert.rejects(attempt, /Not signed in/)
  }
  assert.equal((await incidents())[0].acknowledgedAt, null)
  assert.equal((await queued()).length, 1)

  cookie = await session()
  assert.equal((await actions.acknowledgeSafetyAlert(i.id, "  ")).ok, false)
  assert.equal((await actions.acknowledgeSafetyAlert(i.id, "Ravi")).ok, true)
  assert.equal((await actions.resolveSafetyAlert(i.id, "Ravi", "Sorted with the guest")).ok, true)
  assert.equal((await actions.attachGuestMessage(m.id, { reservationId: r.id, staffName: "Ravi", reason: "", complaint: false })).ok, true)
  assert.equal((await incidents())[0].acknowledgedBy, "Ravi (desk)")
})

test("every open case and waiting message can be reached by paging", { skip }, async () => {
  const at = (n: number) => new Date(Date.now() - n * 3_600_000)
  for (let n = 0; n < 45; n++) {
    await prisma.safetyIncident.create({ data: { code: "C" + String(n).padStart(5, "0"), phone: GUEST, createdAt: at(n), lastMessageAt: at(n), acknowledgedAt: n % 2 ? at(n) : null } })
    await prisma.guestMessage.create({ data: { externalId: "m" + n, phone: GUEST, text: "x", reasons: ["MEDIA"], createdAt: at(n) } })
  }
  const cases = new Set<string>()
  const messages = new Set<string>()
  for (let page = 1; page <= 3; page++) {
    const board = await L.incidents.safetyBoard({ page })
    assert.deepEqual([board.total, board.pages, board.unacknowledged], [45, 3, 23])
    if (page === 1) assert.ok(board.items.every((i) => !i.acknowledgedAt) && board.items[0].code === "C00044", "unacknowledged first, oldest first")
    board.items.forEach((i) => cases.add(i.code))
    ;(await L.review.reviewQueue({ page })).messages.forEach((m: any) => messages.add(m.externalId))
  }
  assert.deepEqual([cases.size, messages.size], [45, 45])
})

test("ordinary messages, including ones with alarming words, raise no alert, ticket or safety check", { skip }, async () => {
  await stay()
  for (const text of QUIET) await send(text)
  assert.equal((await incidents()).length, 0)
  assert.equal((await tickets()).length, 0)
  assert.equal(staffAlerts.length, 0)
  assert.equal(await prisma.guestMessage.count({ where: { reasons: { has: "SAFETY_CHECK" } } }), 0)
})

test("an ambiguous message goes to staff; the model can turn it into an alert but not hide a rule's alert", { skip }, async () => {
  await stay()
  await send("I am scared")
  assert.deepEqual((await queued())[0].reasons, ["SAFETY_CHECK"])
  assert.equal((await incidents()).length, 0)

  L.assess.setSafetyModel(async () => JSON.stringify({ level: "urgent", category: "MEDICAL" }))
  assert.ok(says(await send("my friend looks very odd after the food"), L.replies.URGENT_NOTIFIED))
  assert.equal((await incidents())[0].category, "MEDICAL")

  L.assess.setSafetyModel(async () => JSON.stringify({ level: "none" }))
  assert.ok(says(await send(THEFT), L.replies.URGENT_NOTIFIED))
  L.assess.setSafetyModel(async () => { throw new Error("model down") })
  assert.ok(says(await send("fire in the kitchen"), L.replies.URGENT_NOTIFIED))
})

test("a team number gets the same safety handling, task words or not", { skip }, async () => {
  const res = await send("there is a fire in the corridor", { from: STAFF })
  assert.ok(says(res, L.replies.URGENT_NOTIFIED))
  const [i] = await incidents()
  assert.equal(i.propertyId, "p1")

  // Same matter, still being chased: it joins the incident instead of running a command.
  const command = await send("RESOLVE the short circuit is fixed now", { from: STAFF })
  assert.ok(command.body.includes("No task was changed"), command.body)
  const [after, ...more] = await incidents()
  assert.equal(more.length, 0)
  assert.equal(after.messages.length, 2)
})

test("captioned media, staff voice notes and shared locations reach staff review", { skip }, async () => {
  await stay()
  await send("here is a photo of the tap", { media: ["image/jpeg"] })
  const [photo] = await queued()
  assert.deepEqual([photo.reasons.includes("MEDIA"), photo.media.length, photo.text], [true, 1, "here is a photo of the tap"])
  assert.equal(chatCalls.length, 1, "the caption is still answered")

  const res = await send("", { extra: { Latitude: "27.55", Longitude: "76.63" } })
  assert.equal(res.status, 200)
  assert.ok(res.body.includes("saved your location"))
  const location = await prisma.guestMessage.findFirst({ where: { reasons: { has: "LOCATION" } } })
  assert.match(location.text, /27\.55,76\.63/)

  await send("look at this corridor", { from: STAFF, media: ["image/jpeg"] })
  assert.ok(await prisma.guestMessage.findFirst({ where: { phone: STAFF, text: "look at this corridor" } }))
  await send("DONE", { from: STAFF, media: ["image/jpeg"] })
  assert.equal(await prisma.guestMessage.findFirst({ where: { phone: STAFF, text: "DONE" } }), null)

  await send("", { from: STAFF, media: ["audio/ogg"] })
  assert.ok(await prisma.guestMessage.findFirst({ where: { phone: STAFF, reasons: { has: "MEDIA" } } }))
})

test("a complaint ticket staff raised from a message is the one the post-stay feedback uses", { skip }, async () => {
  const r = await past(-3, -1)
  await L.review.queueMessage({ phone: "+919811122233", externalId: nextSid(), text: "The AC was broken", reason: "POSSIBLE_COMPLAINT" })
  const [m] = await queued()
  assert.equal((await L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)", reason: "Spouse", complaint: true })).ok, true)
  await prisma.feedbackRequest.create({ data: { reservationId: r.id, guestId: r.guestId, propertyId: "p1", phone: GUEST, status: "AWAITING", lastSentAt: new Date() } })
  L.classify.setFeedbackModel(async () => JSON.stringify({ isFeedback: true, isComplaint: true, sentiment: "NEGATIVE", summary: "AC broken" }))
  try {
    await send("The AC never worked, very disappointing stay")
    const f = await prisma.feedback.findUnique({ where: { reservationId: r.id } })
    await L.process.processFeedback(f.id)
    await new Promise((done) => setTimeout(done, 200))
    const all = await tickets()
    assert.equal(all.length, 1)
    assert.equal((await prisma.feedback.findUnique({ where: { id: f.id } })).ticketId, all[0].id)
  } finally {
    L.classify.setFeedbackModel(async () => JSON.stringify({ isFeedback: false }))
  }
})

test("after the assistant's ticket, staff choose it or a new issue; nothing is doubled by default", { skip }, async () => {
  const r = await stay()
  chatAnswer = () => answer({ intent: "ESCALATE_ISSUE", escalationCategory: "MAINTENANCE", ticketDescription: "No hot water" })
  await send("no hot water")
  await send("no hot water")
  assert.equal((await tickets()).length, 1, "a repeat joins the open ticket")
  const [ticket] = await tickets()
  await L.review.queueMessage({ phone: GUEST, externalId: nextSid(), text: "still cold", reason: "POSSIBLE_COMPLAINT" })
  const [m] = await queued()
  const refused = await L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)", complaint: true })
  assert.match((refused as any).error, /already has an open ticket/)
  assert.equal((await L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)", complaint: true, ticket: "nope" })).ok, false)
  assert.equal((await L.review.attachMessage(m.id, r.id, { actor: "Ravi (admin)", complaint: true, ticket: ticket.id })).ok, true)
  assert.equal((await tickets()).length, 1)
  await L.review.queueMessage({ phone: GUEST, externalId: nextSid(), text: "also the fan", reason: "POSSIBLE_COMPLAINT" })
  const [next] = await queued()
  assert.equal((await L.review.attachMessage(next.id, r.id, { actor: "Ravi (admin)", complaint: true, ticket: "new" })).ok, true)
  assert.equal((await tickets()).length, 2)
})

test("complaints the assistant files at the same moment make one ticket", { skip }, async () => {
  await stay()
  chatAnswer = () => answer({ intent: "ESCALATE_ISSUE", escalationCategory: "GUEST_COMPLAINT", ticketDescription: "Dirty room" })
  await Promise.all([send("room is dirty"), send("very dirty room"), send("bathroom dirty too")])
  assert.equal((await tickets()).length, 1)
  assert.equal(await prisma.ticketAuditLog.count({ where: { action: "GUEST_MESSAGE_ADDED" } }), 2)
})

test("WhatsApp and the guest portal report the same emergency on one ticket, in either order or together", { skip }, async () => {
  const { reportEmergency } = await import("../lib/guests/requests")
  for (const order of ["whatsapp", "portal", "together"]) {
    await prisma.$executeRawUnsafe(`TRUNCATE "SafetyAlertAttempt", "GuestMessageAudit", "GuestMessage", "SafetyIncident", "TicketAuditLog", "Ticket", "Reservation", "Guest" CASCADE`)
    const r = await stay()
    const full = await prisma.reservation.findUnique({ where: { id: r.id }, include: { unit: true } })
    const portal = () => reportEmergency(full, { type: "FIRE", details: "kitchen", verified: true })
    const chat = () => send("fire in the kitchen")
    if (order === "together") await Promise.all([portal(), chat()])
    else if (order === "portal") { await portal(); await chat() }
    else { await chat(); await portal() }
    assert.equal((await tickets()).length, 1, order)
    assert.equal((await incidents()).length, 1, order)
    // However it arrived, the team member was messaged by WhatsApp.
    assert.ok(staffAlerts.length >= 1, order)
  }
})

// ---- Team messages: safety is decided before any task command (regression for the 14 Dec browser-test defect) ----

const SMOKE = "Done, but there is smoke coming from the room, call the fire brigade."

/** A guest's request assigned to the team member: resolving it messages the guest, so a leak would show. */
async function assigned() {
  const r = await stay()
  return prisma.ticket.create({
    data: {
      propertyId: "p1", unitId: "u1", guestId: r.guestId, reporterId: r.guestId, reporterType: "GUEST", category: "GUEST_REQUEST",
      description: "extra towels", priority: "MEDIUM", status: "ASSIGNED", assignedToId: "t1", slaDeadline: days(1),
    },
  })
}
const cleaning = () => prisma.housekeepingTask.create({
  data: { propertyId: "p1", unitId: "u1", assignedToId: "t1", status: "IN_PROGRESS", type: "CHECKOUT_CLEAN", scheduledFor: new Date() },
})
const settle = () => new Promise((r) => setTimeout(r, 300))
const statusOf = async (id: string) => (await prisma.ticket.findUnique({ where: { id } })).status
const toGuest = () => guestTexts.filter((m) => m.to.includes(GUEST.slice(-10)))
const own = async () => (await incidents()).filter((i: any) => i.phone === STAFF)

for (const text of [SMOKE, "Resolved, but someone is threatening me.", "Fixed, but I can smell gas.", "RESOLVE short circuit fixed."]) {
  test(`team urgent message takes the emergency path: ${text}`, { skip }, async () => {
    const task = await assigned()
    const res = await send(text, { from: STAFF })
    await settle()

    assert.deepEqual(toGuest(), [], "nothing is sent to the guest")
    assert.equal(await statusOf(task.id), "ASSIGNED", "the task stays open")
    const [i, ...more] = await own()
    assert.equal(more.length, 0)
    assert.equal(i.propertyId, "p1")
    assert.equal(i.messages[0].text, text)
    assert.ok(staffAlerts.some((a) => a.variables?.["2"].includes(`ACK ${i.code}`)), "the team is alerted")
    assert.ok(res.body.includes("112") && res.body.includes("No task was changed"), res.body)
  })
}

for (const text of ["Done, but there is a strange smell", "Resolved, the guest fell in the bathroom", "Noted. I am scared to go back in", "complete, lost property box sorted"]) {
  test(`team unclear message is held for review: ${text}`, { skip }, async () => {
    const task = await assigned()
    const res = await send(text, { from: STAFF })
    await settle()

    assert.equal(await statusOf(task.id), "ASSIGNED")
    assert.deepEqual(toGuest(), [])
    assert.equal((await own()).length, 0)
    const [m] = (await queued()).filter((q: any) => q.phone === STAFF)
    assert.deepEqual([m.reasons, m.text], [["SAFETY_CHECK"], text])
    assert.ok(res.body.includes("No task was changed"), res.body)
    assert.equal(chatCalls.length, 0, "no model reads it as a task reply")
  })
}

// ---- Only an exact command acts, and staff words never reach a guest ----

const fixedResolved = (towels = "extra towels") => `Hi Asha Rao, your request "${towels}" has been resolved by our team. Please let us know if you need anything else!`
const refOf = (id: string) => id.slice(-6)
const jobStatus = async (id: string) => (await prisma.housekeepingTask.findUnique({ where: { id } })).status
const staffQueued = async () => (await queued()).filter((q: any) => q.phone === STAFF)

for (const text of ["DONE", "resolve", "  Done  "]) {
  test(`an exact command closes the one open job and the guest gets only the fixed message: ${JSON.stringify(text)}`, { skip }, async () => {
    const task = await assigned()
    await send(text, { from: STAFF })
    await settle()
    assert.equal(await statusOf(task.id), "RESOLVED")
    assert.deepEqual(toGuest().map((m) => [m.template, m.content]), [["ticket_resolved", fixedResolved()]])
    assert.equal((await staffQueued()).length, 0)
  })
}

for (const text of ["Done.", "DONE!", "Done, towel request completed.", "Done, fire extinguisher refilled", "Done, smoke detector battery replaced", "RESOLVE door lock repaired",
  "DONE done", "completed", "fixed", "noted", "ho gaya", "haan ho jayega but extra 200 lagenge", "we don't have extra towels", "RESOLVE 50"]) {
  test(`anything but an exact command leaves the job open and waits for review: ${text}`, { skip }, async () => {
    const task = await assigned()
    const job = await cleaning()
    const res = await send(text, { from: STAFF })
    await settle()
    assert.equal(await statusOf(task.id), "ASSIGNED")
    assert.equal(await jobStatus(job.id), "IN_PROGRESS")
    assert.deepEqual(toGuest(), [])
    assert.equal(chatCalls.length, 0, "no model reads it as a task command")
    assert.equal((await staffQueued())[0].text, text)
    assert.ok(res.body.includes("No task was changed"), res.body)
  })
}

// Emergencies the rules do not recognise. The guarantee must not depend on recognising them.
const MISSED = ["Done, but the curtains have caught alight", "Done. my husband passed out in the bathroom", "RESOLVE she is turning blue",
  "done papa ko dil me bahut dard ho raha hai", "Resolve. the ceiling just came down on the bed", "DONE zzqx qqzv"]

for (const text of MISSED) {
  test(`a missed emergency cannot close a job or reach a guest: ${text}`, { skip }, async () => {
    assert.equal((await L.assess.assessMessage(text)).level, "none", "really is a miss")
    const task = await assigned()
    const job = await cleaning()
    await send(text, { from: STAFF })
    await settle()
    assert.equal(await statusOf(task.id), "ASSIGNED")
    assert.equal(await jobStatus(job.id), "IN_PROGRESS")
    assert.deepEqual(toGuest(), [])
    const [m] = await staffQueued()
    assert.deepEqual([m.reasons, m.text], [["STAFF_UPDATE"], text])
  })
}

test("with two open jobs a bare DONE closes neither; the reference closes exactly that one", { skip }, async () => {
  const task = await assigned()
  const job = await cleaning()
  const ask = await send("DONE", { from: STAFF })
  assert.ok(ask.body.includes(refOf(task.id)) && ask.body.includes(refOf(job.id)), ask.body)
  assert.equal(await statusOf(task.id), "ASSIGNED")
  assert.equal(await jobStatus(job.id), "IN_PROGRESS")

  await send(`DONE ${refOf(job.id)}`, { from: STAFF })
  await settle()
  assert.equal(await jobStatus(job.id), "COMPLETED")
  assert.equal(await statusOf(task.id), "ASSIGNED")
  await send(`resolve #${refOf(task.id).toUpperCase()}`, { from: STAFF })
  await settle()
  assert.equal(await statusOf(task.id), "RESOLVED")
})

for (const text of ["DONE stolen", "resolve attack"]) {
  test(`a word that looks like a reference is still checked for safety: ${text}`, { skip }, async () => {
    const task = await assigned()
    await send(text, { from: STAFF })
    await settle()
    assert.equal(await statusOf(task.id), "ASSIGNED")
    assert.equal((await own()).length, 1)
  })
}

test("the four characters the board shows work as a reference", { skip }, async () => {
  const task = await assigned()
  await send(`DONE ${task.id.slice(-4)}`, { from: STAFF })
  await settle()
  assert.equal(await statusOf(task.id), "RESOLVED")
})

test("an unknown reference, or another property's staff, changes nothing", { skip }, async () => {
  const task = await assigned()
  const unknown = await send("DONE zzzzzz", { from: STAFF })
  assert.ok(unknown.body.includes("No open job of yours"), unknown.body)
  const other = await send(`DONE ${refOf(task.id)}`, { from: OTHER_PROPERTY_STAFF })
  assert.ok(other.body.includes("No open job of yours"), other.body)
  await send("DONE", { from: OTHER_PROPERTY_STAFF })
  await settle()
  assert.equal(await statusOf(task.id), "ASSIGNED")
  assert.deepEqual(toGuest(), [])
  assert.equal((await queued()).filter((q: any) => q.phone === OTHER_PROPERTY_STAFF).length, 1)
})

test("a number that is not on the team cannot close anything", { skip }, async () => {
  const task = await assigned()
  await send(`DONE ${refOf(task.id)}`, { from: "+919811111111" })
  await settle()
  assert.equal(await statusOf(task.id), "ASSIGNED")
})

test("a photo closes a job only with the exact caption", { skip }, async () => {
  const task = await assigned()
  await send("", { from: STAFF, media: ["image/jpeg"] })
  await send("Done, see photo", { from: STAFF, media: ["image/jpeg"] })
  await settle()
  assert.equal(await statusOf(task.id), "ASSIGNED")
  await send("DONE", { from: STAFF, media: ["image/jpeg"] })
  await settle()
  const t = await prisma.ticket.findUnique({ where: { id: task.id } })
  assert.equal(t.status, "RESOLVED")
  assert.ok(String(t.attachments).includes("https://api.twilio.com/media/0"))
})

test("a ticket with an open safety alert is not closed from WhatsApp", { skip }, async () => {
  await stay()
  await send("there is smoke in the room")
  const [i] = await incidents()
  await prisma.ticket.update({ where: { id: i.ticketId }, data: { status: "ASSIGNED", assignedToId: "t1" } })
  const res = await send("DONE", { from: STAFF })
  assert.ok(res.body.includes("open safety alert"), res.body)
  assert.equal(await statusOf(i.ticketId), "ASSIGNED")
  assert.equal((await incidents())[0].resolvedAt, null)
})

test("resolving on the board sends the fixed message, never the note", { skip }, async () => {
  const task = await assigned()
  cookie = await session()
  const { updateTicketStatus } = await import("../app/actions/operations")
  assert.equal((await updateTicketStatus(task.id, "RESOLVED", "internal: guest was rude")).success, true)
  await settle()
  assert.deepEqual(toGuest().map((m) => m.content), [fixedResolved()])
})

// ---- A guest message that may be about safety gets emergency guidance, not a chat answer ----

for (const text of ["something smells odd in here", "there was a loud bang downstairs", "koi ajeeb awaaz aa rahi hai bahar"]) {
  test(`an unclear guest message gets fixed guidance: ${text}`, { skip }, async () => {
    await stay()
    const res = await send(text)
    await settle()
    assert.ok(res.body.includes("112") && res.body.includes("saved your message"), res.body)
    assert.equal(chatCalls.length, 0, "no model answers it")
    assert.equal((await incidents()).length, 0)
    assert.deepEqual((await queued())[0].reasons, ["SAFETY_CHECK"])
  })
}

test("the Meta route handles guest safety messages and staff ACK", { skip }, async () => {
  await stay()
  const { defaultPipelineDeps, processMetaInbound } = await import("../lib/whatsapp/meta/pipeline")
  const replies: { to: string; text: string }[] = []
  const answered: string[] = []
  const run = (over: object) =>
    processMetaInbound(
      { id: "wamid." + nextSid(), phoneNumberId: "1", senderPhone: GUEST, text: "", type: "text", mediaId: null, profileName: null, timestamp: 0, ...over },
      {
        ...defaultPipelineDeps(), logInbound: async () => true, resolveMedia: async (m) => m && "meta-media:" + m,
        guestMessages: async () => null, leadBot: async () => null, guestAI: async (_p, t) => { answered.push(t) },
        send: async (to, text) => !!replies.push({ to, text }),
      },
    )
  assert.equal(await run({ text: "fire in the kitchen" }), "safety")
  assert.equal(await run({ text: "something smells odd in here" }), "safety")
  assert.equal(await run({ type: "audio", mediaId: "v1" }), "safety")
  assert.equal((await incidents()).length, 1)
  assert.ok(replies[0].text.includes("112") && replies[1].text.includes("112"))
  assert.deepEqual(answered, [])
  const [i] = await incidents()
  assert.equal(await run({ senderPhone: STAFF, text: `ACK ${i.code}` }), "safety")
  assert.ok((await incidents())[0].acknowledgedAt)
})

test("every command word is screened, for tickets and cleaning tasks, in three languages", { skip }, async () => {
  const task = await assigned()
  const job = await cleaning()
  const texts = ["ACCEPT fire in the lobby", "start: there is smoke here", "resolve, someone has a knife", "COMPLETE the guest is unconscious", "noted - bijli ka jhatka laga",
    "done ho gaya lekin aag lag gayi", "हो गया, लेकिन कमरे में आग लगी है", "kaam ho gaya, gas ki badbu aa rahi hai", "Done. We can smell gas in the flat"]
  for (const text of texts) {
    const res = await send(text, { from: STAFF })
    assert.ok(res.body.includes("No task was changed"), text)
    assert.equal(await statusOf(task.id), "ASSIGNED", text)
    assert.equal((await prisma.housekeepingTask.findUnique({ where: { id: job.id } })).status, "IN_PROGRESS", text)
  }
  await settle()
  assert.deepEqual(toGuest(), [])
  assert.ok((await own()).length >= 1)
})

test("team messages: the model can only raise, and the rules hold when it is down", { skip }, async () => {
  const task = await assigned()
  L.assess.setSafetyModel(async () => JSON.stringify({ level: "review" }))
  await send("Done, but some guy keeps forcing the handle", { from: STAFF })
  L.assess.setSafetyModel(async () => JSON.stringify({ level: "urgent", category: "SECURITY" }))
  await send("Done, but that guy is back again", { from: STAFF })
  L.assess.setSafetyModel(async () => { throw new Error("model down") })
  await send(SMOKE, { from: STAFF })
  await settle()
  assert.equal(await statusOf(task.id), "ASSIGNED")
  assert.deepEqual(toGuest(), [])
  assert.deepEqual((await own()).map((i: any) => i.category).sort(), ["FIRE", "SECURITY"])
})

test("team emergencies keep the incident rules: repeats join, a new one after acknowledgement is separate, ACK still works", { skip }, async () => {
  await assigned()
  const id = nextSid()
  await Promise.all([send(SMOKE, { from: STAFF, sid: id }), send(SMOKE, { from: STAFF, sid: id })])
  await send("still smoke here", { from: STAFF })
  const [first, ...more] = await own()
  assert.equal(more.length, 0)
  assert.ok((await send(`ACK ${first.code}`, { from: STAFF })).body.includes("acknowledged"))
  assert.equal((await own())[0].resolvedAt, null)
  await send(SMOKE, { from: STAFF })
  assert.equal((await own()).length, 2)
})

test("an exact ACK is never screened, whatever its reference spells", { skip }, async () => {
  await stay()
  const res = await send("ACK HELPME", { from: STAFF })
  assert.ok(res.body.includes("No safety alert with that reference"), res.body)
  assert.equal((await incidents()).length, 0)
})

test("the Meta webhook's team path has the same precedence, voice notes included", { skip }, async () => {
  const task = await assigned()
  const { defaultPipelineDeps, processMetaInbound } = await import("../lib/whatsapp/meta/pipeline")
  const replies: string[] = []
  const run = (over: object) =>
    processMetaInbound(
      { id: "wamid." + nextSid(), phoneNumberId: "1", senderPhone: STAFF, text: "", type: "text", mediaId: null, profileName: null, timestamp: 0, ...over },
      { ...defaultPipelineDeps(), logInbound: async () => true, resolveMedia: async (m) => m && "meta-media:" + m, send: async (_to, text) => !!replies.push(text) },
    )

  assert.equal(await run({ text: SMOKE }), "staff")
  assert.equal(await run({ text: "Done, but there is a strange smell" }), "staff")
  assert.equal(await run({ type: "audio", mediaId: "v1" }), "staff")
  await settle()
  assert.equal(await statusOf(task.id), "ASSIGNED")
  assert.deepEqual(toGuest(), [])
  assert.equal((await own()).length, 1)
  assert.ok((await queued()).some((m: any) => m.reasons.includes("MEDIA")))
  assert.equal(replies.length, 3)
})

// ---- The approved command rules (docs/task-commands.md) ----

const extra = (over: object) =>
  prisma.ticket.create({
    data: {
      propertyId: "p1", unitId: "u1", reporterId: "system", reporterType: "MANAGEMENT", category: "MAINTENANCE",
      description: "AC service", priority: "MEDIUM", status: "ASSIGNED", assignedToId: "t1", slaDeadline: days(1), ...over,
    },
  })
const desk = () => prisma.teamMember.update({ where: { id: "t1" }, data: { department: "FRONT_DESK" } })
const redemption = () => extra({ assignedToId: null, status: "OPEN", category: "GUEST_REQUEST", subcategory: "POINTS_REDEMPTION", description: "redeem points" })

for (const status of ["OPEN", "TRIAGED", "REOPENED", "ESCALATED"]) {
  test(`a ${status} ticket is an open job: a bare DONE closes nothing when there is another`, { skip }, async () => {
    const task = await assigned()
    const other = await extra({ status })
    const res = await send("DONE", { from: STAFF })
    await settle()
    assert.equal(await statusOf(task.id), "ASSIGNED")
    assert.equal(await statusOf(other.id), status)
    assert.ok(res.body.includes(refOf(other.id)), res.body)
  })

  test(`a lone ${status} ticket closes with DONE`, { skip }, async () => {
    const other = await extra({ status })
    await send("DONE", { from: STAFF })
    await settle()
    assert.equal(await statusOf(other.id), "RESOLVED")
  })
}

test("an accepted cleaning task is an open job, and closes with DONE", { skip }, async () => {
  const task = await assigned()
  const job = await prisma.housekeepingTask.create({ data: { propertyId: "p1", unitId: "u1", assignedToId: "t1", status: "ACCEPTED", type: "CHECKOUT_CLEAN", scheduledFor: new Date() } })
  await send("DONE", { from: STAFF })
  assert.equal(await statusOf(task.id), "ASSIGNED")
  assert.equal(await jobStatus(job.id), "ACCEPTED")
  await send(`DONE ${refOf(job.id)}`, { from: STAFF })
  await settle()
  assert.equal(await jobStatus(job.id), "COMPLETED")
})

test("an unassigned redemption counts as an open job for the front desk", { skip }, async () => {
  await desk()
  const task = await assigned()
  const points = await redemption()
  await send("DONE", { from: STAFF })
  await settle()
  assert.equal(await statusOf(task.id), "ASSIGNED")
  assert.equal(await statusOf(points.id), "OPEN")
  await send(`DONE ${refOf(points.id)}`, { from: STAFF })
  await settle()
  assert.equal(await statusOf(points.id), "RESOLVED")
})

test("a redemption nobody was assigned is not closed by a bare DONE", { skip }, async () => {
  await desk()
  const points = await redemption()
  await send("DONE", { from: STAFF })
  assert.equal(await statusOf(points.id), "OPEN")
})

test("a job reference is exactly four or six characters", { skip }, async () => {
  const task = await assigned()
  for (const n of [3, 5, 7]) await send(`DONE ${task.id.slice(-n)}`, { from: STAFF })
  await settle()
  assert.equal(await statusOf(task.id), "ASSIGNED")
})

for (const text of ["COMPLETE", "complete", "Complete."]) {
  test(`COMPLETE does not close a job: ${text}`, { skip }, async () => {
    const task = await assigned()
    await send(text, { from: STAFF })
    await settle()
    assert.equal(await statusOf(task.id), "ASSIGNED")
  })
}

test("a stock alert is not closed from WhatsApp, with or without a stock item", { skip }, async () => {
  const alert = await extra({ category: "INVENTORY", description: "LOW STOCK ALERT: soap" })
  for (const text of ["DONE", `RESOLVE ${refOf(alert.id)}`, "RESOLVE 50"]) await send(text, { from: STAFF })
  await settle()
  assert.equal(await statusOf(alert.id), "ASSIGNED")
})

test("a new issue from staff with open work goes to Needs review and raises no ticket", { skip }, async () => {
  await assigned()
  await send("the tap in room 2 is leaking", { from: STAFF })
  await settle()
  assert.equal((await tickets()).length, 1)
  assert.deepEqual((await staffQueued())[0].reasons, ["STAFF_UPDATE"])
  assert.equal(chatCalls.length, 0)
})

test("a safety incident stays open whatever happens to its ticket, until an admin resolves it", { skip }, async () => {
  await stay()
  await send("there is smoke in the room")
  const [i] = await incidents()
  const state = async () => (await incidents())[0]
  await prisma.ticket.update({ where: { id: i.ticketId }, data: { status: "ASSIGNED", assignedToId: "t1" } })
  await send("DONE", { from: STAFF })
  await send(`ACK ${i.code}`, { from: STAFF })
  await send(`RESOLVE ${i.ticketId.slice(-6)}`, { from: STAFF })
  assert.equal((await state()).resolvedAt, null)
  cookie = await session()
  const { updateTicketStatus } = await import("../app/actions/operations")
  await updateTicketStatus(i.ticketId, "RESOLVED")
  await settle()
  assert.equal((await state()).resolvedAt, null)
  const actions = await import("../app/actions/safety")
  await actions.resolveSafetyAlert(i.id, "Asha", "Checked the room, toaster removed")
  assert.ok((await state()).resolvedAt)
})

// ---- Emergency guidance only where safety may be involved; the booking page chat ----

test("an ordinary guest question gets an ordinary AI reply with no emergency line", { skip }, async () => {
  await stay()
  await send("what time is checkout?")
  await settle()
  assert.deepEqual(toGuest().map((m) => m.content), ["Happy to help."])
})

async function portal(id: string, text: string) {
  const { POST: chat } = await import("../app/api/stay/[id]/chat/route")
  const res = await chat(new Request("https://os.example.com/api/stay/x/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: text }] }) }), { params: Promise.resolve({ id }) })
  return (await res.json()).reply as string
}

test("booking page chat: an emergency alerts the team and no model answers", { skip }, async () => {
  const r = await stay()
  const reply = await portal(r.id, "there is smoke in the room")
  await portal(r.id, "there is smoke in the room")
  await settle()
  assert.ok(reply.includes("112"), reply)
  assert.equal(chatCalls.length, 0)
  const [ticket, ...more] = await tickets()
  assert.equal(more.length, 0)
  assert.deepEqual([ticket.category, ticket.priority, ticket.guestId], ["SAFETY", "CRITICAL", null])
  assert.deepEqual(staffAlerts.map((a) => a.to), [STAFF])
  // It is not closed by a chat command either.
  await prisma.ticket.update({ where: { id: ticket.id }, data: { status: "ASSIGNED", assignedToId: "t1" } })
  await send("DONE", { from: STAFF })
  assert.equal(await statusOf(ticket.id), "ASSIGNED")
})

test("booking page chat: an unclear message gets the fixed reply and goes to Needs review", { skip }, async () => {
  const r = await stay()
  const reply = await portal(r.id, "something smells odd in here")
  await portal(r.id, "something smells odd in here")
  assert.ok(reply.includes("112") && reply.includes("saved your message"), reply)
  assert.equal(chatCalls.length, 0)
  assert.equal((await incidents()).length, 0)
  const [m, ...more] = await queued()
  assert.equal(more.length, 0)
  assert.deepEqual(m.reasons, ["SAFETY_CHECK"])
  assert.ok(m.text.includes("Room 1") && m.text.includes("not verified") && m.text.includes("something smells odd"), m.text)
})

test("booking page chat: one booking cannot flood Needs review", { skip }, async () => {
  const r = await stay()
  let reply = ""
  for (let n = 0; n < 8; n++) reply = await portal(r.id, `something smells odd in here ${"x".repeat(n)}`)
  assert.equal((await queued()).length, 5)
  assert.ok(reply.includes("112") && reply.includes("could not save"), reply)
})

test("booking page chat: an ordinary question is answered as before", { skip }, async () => {
  const r = await stay()
  assert.equal(chatCalls.length, 0)
  await portal(r.id, "what time is checkout?")
  assert.equal(chatCalls.length, 1)
  assert.equal((await queued()).length, 0)
})
