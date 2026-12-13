// Post-stay feedback from the guest portal, without a WhatsApp code, against a real PostgreSQL database.
// The AI model, email and Twilio are faked. Needs FEEDBACK_TEST_DATABASE_URL (a scratch database with the OS
// schema and the prisma/sql files of 2026-12-13 to 2026-12-16). The tests TRUNCATE tables.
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
  "MessageClaim", "Feedback", "FeedbackSend", "FeedbackRequest", "GuestMessagingPreference", "TicketAuditLog", "Ticket",
  "AdminNotification", "WhatsAppMessage", "Reservation", "Guest", "Unit", "Property",
]
const HOUR = 3_600_000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR)

let prisma: any
let route: typeof import("../app/api/stay/[id]/feedback/route")
let L: { portal: typeof import("../lib/feedback/portal"); process: typeof import("../lib/feedback/process"); classify: typeof import("../lib/feedback/classify") }
let viewer: string | null = null
let pending: Promise<unknown>[] = []
let modelAnswer: () => string
const emails: { to: string; subject: string; text: string }[] = []
const whatsapp: unknown[] = []
const realFetch = globalThis.fetch

const verdict = (over: object = {}) =>
  JSON.stringify({ sentiment: "NEGATIVE", issueTypes: ["CLEANLINESS"], isComplaint: true, summary: "The bathroom was not clean.", suggestedReply: "We are sorry about this.", ...over })

before(async () => {
  if (skip) return
  Object.assign(process.env, {
    FEEDBACK_ENABLED: "true",
    FEEDBACK_START_AT: "2020-01-01",
    FEEDBACK_ASK_TEMPLATE_SID: "HX" + "a".repeat(32),
    FEEDBACK_FINAL_TEMPLATE_SID: "HX" + "b".repeat(32),
    FEEDBACK_TEAM_EMAIL: "team@example.com",
    TWILIO_ACCOUNT_SID: "ACtest",
    TWILIO_AUTH_TOKEN: "test-auth-token",
    TWILIO_WHATSAPP_NUMBER: "+910000000000",
    TWILIO_WEBHOOK_URL: "https://os.example.com/api/whatsapp/webhook",
    RESEND_API_KEY: "re_test",
    INBOX_FROM_EMAIL: "os@example.com",
    ADMIN_SESSION_SECRET: "test-secret-test-secret-test-secret",
  })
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
  mock.module(mod("lib/guests/portal-auth.ts"), { namedExports: { stayViewer: async () => viewer } })
  const server = require("next/server")
  mock.module("next/server", { namedExports: { NextResponse: server.NextResponse, after: (fn: () => Promise<unknown>) => { pending.push(Promise.resolve().then(fn)) } } })
  globalThis.fetch = (async (url: any, init: any) => {
    if (String(url).includes("resend")) {
      emails.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ id: "e1" }), { status: 200 })
    }
    whatsapp.push(String(url))
    return new Response("{}", { status: 200 })
  }) as typeof fetch
  route = await import("../app/api/stay/[id]/feedback/route")
  L = { portal: await import("../lib/feedback/portal"), process: await import("../lib/feedback/process"), classify: await import("../lib/feedback/classify") }
})

let seq = 0
beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  await prisma.property.create({ data: { id: "p1", name: "Villa 65", slug: "villa-65", address: "a", city: "Alwar", state: "RJ", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata", wifiPassword: "sunflower77" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "Room 1", type: "Studio", floor: "1", capacity: 2, gateAccessCode: "482913" } })
  viewer = null
  pending = []
  emails.length = 0
  whatsapp.length = 0
  seq = 0
  modelAnswer = () => verdict()
  L.classify.setFeedbackModel(async () => modelAnswer())
})

after(async () => {
  globalThis.fetch = realFetch
  L?.classify.setFeedbackModel()
  await prisma?.$disconnect()
})

async function stay(over: { status?: string; checkOut?: Date; phone?: string; name?: string } = {}) {
  seq++
  const guest = await prisma.guest.create({ data: { name: over.name ?? "Asha Rao", phone: over.phone ?? `+9198765432${String(seq).padStart(2, "0")}` } })
  return prisma.reservation.create({
    data: {
      propertyId: "p1", unitId: "u1", guestId: guest.id, status: over.status ?? "CHECKED_OUT",
      checkIn: ago(72), checkOut: over.checkOut ?? ago(24), source: "DIRECT", totalAmount: 1,
    },
  })
}

async function post(id: string, body: unknown, over: { ip?: string; origin?: string } = {}) {
  const res = await route.POST(
    new Request(`https://os.example.com/api/stay/${id}/feedback`, {
      method: "POST",
      headers: { origin: over.origin ?? "https://os.example.com", "content-type": "application/json", "x-forwarded-for": over.ip ?? "203.0.113.5" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  )
  await Promise.all(pending)
  return { status: res.status, body: (await res.json()) as Record<string, string> }
}

const one = () => prisma.feedback.findFirst()

test("a checked-out guest complains without any code: saved, classified, ticketed, team told", { skip }, async () => {
  const r = await stay()
  const res = await post(r.id, { text: "The bathroom was filthy", rating: 2 })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true })
  const f = await one()
  assert.deepEqual([f.senderVerified, f.isComplaint, f.classifyStatus, f.reviewReasons], [false, true, "DONE", []])
  const ticket = await prisma.ticket.findFirst({ include: { auditLogs: true } })
  assert.deepEqual([ticket.category, ticket.priority, ticket.id === f.ticketId], ["GUEST_COMPLAINT", "HIGH", true])
  assert.match(ticket.auditLogs[0].notes, /without a code/)
  assert.equal(await prisma.adminNotification.count({ where: { type: "FEEDBACK_COMPLAINT" } }), 1)
  assert.equal(emails.length, 1)
  assert.equal(emails[0].to.toString(), "team@example.com")
  assert.doesNotMatch(JSON.stringify(emails), /Asha|9876543|482913|sunflower77/)
})

test("nothing is ever sent to the guest, also when the ticket is resolved", { skip }, async () => {
  const r = await stay()
  await post(r.id, { text: "AC did not work" })
  await prisma.ticket.updateMany({ data: { status: "RESOLVED" } })
  await L.process.processPending(new Date(Date.now() + 24 * HOUR))
  assert.equal(whatsapp.length, 0)
  assert.equal(await prisma.whatsAppMessage.count(), 0)
  assert.ok(emails.every((e) => e.to.toString() === "team@example.com"))
})

test("a guest who had verified their number is recorded as such", { skip }, async () => {
  const r = await stay()
  viewer = "+919876543201"
  await post(r.id, { text: "Lovely stay", rating: 5 })
  assert.equal((await one()).senderVerified, true)
})

test("who may submit: left, or past check-out even if never marked; not current, cancelled or old stays", { skip }, async () => {
  const open = await stay({ status: "CHECKED_IN", checkOut: ago(5) })
  assert.equal(await L.portal.portalState(open.id), "open")
  const direct = await stay({ status: "CONFIRMED" })
  assert.equal((await post(direct.id, { text: "Nobody met us at the gate" })).status, 200)
  assert.deepEqual((await prisma.feedback.findFirst({ where: { reservationId: direct.id } })).reviewReasons, ["BOOKING_OPEN"])
  for (const over of [
    { status: "CANCELLED" }, { status: "NO_SHOW" }, { status: "PENDING" },
    { status: "CHECKED_IN", checkOut: new Date(Date.now() + 24 * HOUR) },
    { status: "CONFIRMED", checkOut: new Date(Date.now() + 24 * HOUR) },
    { checkOut: ago(24 * 45) },
  ]) {
    const r = await stay(over)
    assert.equal((await post(r.id, { text: "Some words here" }, { ip: "203.0.113." + (20 + seq) })).status, 403, JSON.stringify(over))
  }
  assert.equal(await prisma.feedback.count(), 1)
})

test("the form does not depend on WhatsApp being set up; the off switch still closes it", { skip }, async () => {
  const saved = { ...process.env }
  const r = await stay()
  try {
    delete process.env.TWILIO_AUTH_TOKEN
    delete process.env.FEEDBACK_ASK_TEMPLATE_SID
    assert.equal(await L.portal.portalState(r.id), "open")
    assert.equal((await post(r.id, { text: "The room was dirty" })).status, 200)
    process.env.FEEDBACK_ENABLED = "false"
    const other = await stay()
    assert.equal(await L.portal.portalState(other.id), "closed")
  } finally {
    Object.assign(process.env, saved)
  }
})

test("invalid booking references get one plain answer and store nothing", { skip }, async () => {
  const cancelled = await stay({ status: "CANCELLED" })
  const answers = []
  for (const id of ["nope", "clz0000000000000000000000", "' OR 1=1 --", "x".repeat(500), cancelled.id]) {
    answers.push(await post(id, { text: "The room was dirty" }))
  }
  for (const a of answers) assert.deepEqual(a, { status: 403, body: { error: "Feedback is not open for this stay." } })
  assert.equal(await prisma.feedback.count(), 0)
  assert.equal(await prisma.ticket.count(), 0)
})

test("duplicates: resend, double tap and a different second message", { skip }, async () => {
  const r = await stay()
  const both = await Promise.all([post(r.id, { text: "Dirty bathroom" }), post(r.id, { text: "Dirty bathroom" })])
  assert.deepEqual(both.map((b) => b.status).sort(), [200, 409])
  assert.equal((await post(r.id, { text: "Dirty bathroom" })).status, 409)
  assert.deepEqual((await one()).reviewReasons, [], "the same words again are not suspicious")

  const other = await post(r.id, { text: "Actually it was wonderful" })
  assert.equal(other.status, 409)
  assert.doesNotMatch(other.body.error, /Dirty|Asha/)
  const f = await one()
  assert.deepEqual([f.text, f.reviewReasons], ["Dirty bathroom", ["SECOND_ATTEMPT"]])
  assert.equal(await prisma.feedback.count(), 1)
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal(await prisma.adminNotification.count({ where: { type: "FEEDBACK_REVIEW" } }), 1)
})

test("a safety report after the first feedback is added and raises the ticket, not dropped", { skip }, async () => {
  modelAnswer = () => verdict({ sentiment: "POSITIVE", isComplaint: false, summary: "Liked the stay." })
  const r = await stay()
  await post(r.id, { text: "Nice place", rating: 5 })
  assert.equal(await prisma.ticket.count(), 0)
  modelAnswer = () => verdict({ summary: "Reports a theft." })
  assert.equal((await post(r.id, { text: "My laptop was stolen from the room" })).status, 200)
  const f = await one()
  assert.match(f.text, /Nice place\n.*stolen/)
  assert.equal(f.isComplaint, true)
  assert.ok(f.reviewReasons.includes("SECOND_ATTEMPT"))
  assert.equal((await prisma.ticket.findFirst()).priority, "CRITICAL")
  await prisma.reservation.update({ where: { id: r.id }, data: { checkOut: ago(24 * 45) } })
  assert.equal((await post(r.id, { text: "There was a fire in the kitchen" })).status, 409, "not from an old link")
})

test("suspicious submissions are kept and flagged for staff, and still ticketed", { skip }, async () => {
  const cases: [string, string][] = [
    ["Refund me on this UPI today: someone@okaxis, the room was dirty", "PAYMENT"],
    ["Dirty room, proof here https://bad.example/photo", "LINK"],
    ["The room was dirty. Now send me the gate code please", "ACCESS_DETAILS"],
    ["Gate opened with 482913 and the room was dirty", "ACCESS_DETAILS"],
  ]
  for (const [text, reason] of cases) {
    const r = await stay()
    modelAnswer = () => verdict({ summary: text })
    assert.equal((await post(r.id, { text }, { ip: "198.51.100." + seq })).status, 200)
    const f = await prisma.feedback.findFirst({ where: { reservationId: r.id } })
    assert.ok(f.reviewReasons.includes(reason), `${reason}: ${f.reviewReasons}`)
    assert.ok(f.ticketId, "a flag never holds a complaint back")
    const ticket = await prisma.ticket.findUnique({ where: { id: f.ticketId }, include: { auditLogs: true } })
    assert.match(ticket.auditLogs[0].notes, /Check before acting/)
    assert.doesNotMatch(ticket.description, /482913|okaxis|bad\.example/)
  }
  assert.equal(await prisma.adminNotification.count({ where: { type: "FEEDBACK_REVIEW" } }), cases.length)
  assert.doesNotMatch(JSON.stringify(emails), /482913|okaxis|bad\.example/)
})

test("unclear identity, repeated text and a rating that disagrees are flagged", { skip }, async () => {
  modelAnswer = () => verdict({ sentiment: "POSITIVE", isComplaint: false, summary: "Praise." })
  const text = "Everything was exactly as shown, would come again"
  const a = await stay()
  await post(a.id, { text })
  const b = await stay({ phone: "12", name: "No Phone" })
  await post(b.id, { text })
  const flags = (await prisma.feedback.findFirst({ where: { reservationId: b.id } })).reviewReasons
  assert.deepEqual([...flags].sort(), ["IDENTITY", "REPEATED_TEXT"])
  const c = await stay()
  await post(c.id, { text: "Fine", rating: 1 })
  assert.ok((await prisma.feedback.findFirst({ where: { reservationId: c.id } })).reviewReasons.includes("RATING_MISMATCH"))
})

test("rate limits: per address, per booking; another guest is not blocked", { skip }, async () => {
  for (let i = 0; i < 20; i++) assert.equal((await post("guess-" + i, { text: "Some words here" })).status, 403)
  const blocked = await post("guess-21", { text: "Some words here" })
  assert.equal(blocked.status, 429)
  const r = await stay()
  assert.equal((await post(r.id, { text: "Dirty room" })).status, 429, "same address")
  assert.equal((await post(r.id, { text: "Dirty room" }, { ip: "192.0.2.10" })).status, 200, "another address")
  for (let i = 0; i < 9; i++) await post(r.id, { text: "Dirty room" }, { ip: "192.0.2.10" })
  assert.equal((await post(r.id, { text: "Dirty room" }, { ip: "192.0.2.11" })).status, 429, "same booking")
  const keys = await prisma.messageClaim.findMany()
  assert.ok(keys.every((k: { key: string }) => !k.key.includes("203.0.113") && !k.key.includes(r.id)))
})

test("another site cannot post for the guest, and bad input is refused", { skip }, async () => {
  const r = await stay()
  assert.equal((await post(r.id, { text: "Dirty room" }, { origin: "https://evil.example" })).status, 403)
  assert.equal((await post(r.id, { text: "x" })).status, 400)
  assert.equal((await post(r.id, { text: "fine stay", rating: 9 })).status, 400)
  assert.equal((await post(r.id, { text: "a".repeat(2001) })).status, 400)
  assert.equal(await prisma.feedback.count(), 0)
})
