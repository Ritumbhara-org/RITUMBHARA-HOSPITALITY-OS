// Who can reopen a ticket, against a real PostgreSQL database. The WhatsApp webhook, the staff command handler, the
// AI handler and the portal chat are real; only the model and outbound sending are faked, so the "model" can be made
// to return any ticket ID an attacker might talk it into.
// Needs TICKET_TEST_DATABASE_URL, or FEEDBACK_TEST_DATABASE_URL (same scratch database). The tests TRUNCATE tables:
// never point this at a real database. FEEDBACK_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import twilio from "twilio"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const DB_URL = process.env.TICKET_TEST_DATABASE_URL || process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "no scratch database URL set"

const TABLES = ["TwilioInboundEvent", "TicketAuditLog", "Ticket", "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property"]
const WEBHOOK = "https://os.example.com/api/whatsapp/webhook"
const TOKEN = "test-auth-token"
const HOUR = 3600000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR)

// Placeholder numbers that cannot belong to anyone.
const ALICE = "+10000000001"
const BOB = "+10000000002"
const STAFF = "+10000000003"

let prisma: any
let modelSays: unknown[] = []
const sent: { to: string; text: string }[] = []

let session = ""

before(async () => {
  if (skip) return
  process.env.ADMIN_SESSION_SECRET = "test-only-session-secret-0123456789abcdef"
  Object.assign(process.env, { TWILIO_AUTH_TOKEN: TOKEN, TWILIO_WEBHOOK_URL: WEBHOOK, TWILIO_SIGNATURE_MODE: "enforce" })
  for (const name of ["FEEDBACK_ENABLED", "WHATSAPP_PROVIDER", "GUEST_MESSAGES_ASK_URL", "WEBSITE_LEAD_BOT_URL"]) delete process.env[name]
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
  mock.module(mod("lib/ai/groq.ts"), {
    namedExports: { ai: { chat: { completions: { create: async () => ({ choices: [{ message: modelSays.length > 1 ? modelSays.shift() : modelSays[0] }] }) } } } },
  })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: { sendWhatsAppMessage: async (to: string, _type: string, text: string) => { sent.push({ to, text }); return { success: true } } },
  })
  mock.module(mod("lib/operations/round-robin.ts"), { namedExports: { assignTicketRoundRobin: async () => {} } })
  mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => (session ? { value: session } : undefined) }) } })
})

after(async () => {
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  sent.length = 0
  for (const [id, name] of [["p1", "Villa 65"], ["p2", "Other"]]) {
    await prisma.property.create({ data: { id, name, slug: id, address: "a", city: "c", state: "s", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  }
  for (const [id, propertyId] of [["u1", "p1"], ["u2", "p1"], ["u3", "p2"]]) {
    await prisma.unit.create({ data: { id, propertyId, name: id, type: "Studio", floor: "1", capacity: 2 } })
  }
})

interface StayOptions { phone?: string; name?: string; unitId?: string; guestId?: string; inHours?: number; outHours?: number; status?: string }

/** A booking that, unless told otherwise, started a day ago and ends tomorrow. */
async function stay(o: StayOptions = {}) {
  const guestId = o.guestId ?? (await prisma.guest.create({ data: { name: o.name ?? "Alice", phone: o.phone ?? ALICE } })).id
  return prisma.reservation.create({
    data: { guestId, unitId: o.unitId ?? "u1", propertyId: o.unitId === "u3" ? "p2" : "p1", status: o.status ?? "CHECKED_IN", source: "DIRECT", totalAmount: 1, checkIn: ago(o.inHours ?? 24), checkOut: ago(o.outHours ?? -24) },
  })
}

/** A resolved towel request raised during the given booking. */
function ticket(of: { guestId: string; unitId: string; propertyId: string }, over: Record<string, unknown> = {}) {
  return prisma.ticket.create({
    data: {
      propertyId: of.propertyId, unitId: of.unitId, guestId: of.guestId, reporterId: of.guestId, reporterType: "GUEST",
      category: "HOUSEKEEPING", description: "towels", priority: "MEDIUM", status: "RESOLVED", slaDeadline: new Date(), createdAt: ago(2), ...over,
    },
  })
}

const staffMember = (over: Record<string, unknown> = {}) =>
  prisma.teamMember.create({ data: { name: "Ravi", phone: STAFF, whatsappNumber: STAFF, role: "STAFF", department: "FRONT_DESK", propertyId: "p1", ...over } })

const reopenAnswer = (ticketId: unknown) => ({ content: JSON.stringify({ intent: "REOPEN_ISSUE", replyText: "We will check it again.", ticketId }) })

async function chat(from: string, ticketId: unknown) {
  modelSays = [reopenAnswer(ticketId)]
  const { handleGuestAIChat } = await import("../lib/whatsapp/ai-handler")
  await handleGuestAIChat(from, "it is still not fixed")
}

const statusOf = async (id: string) => (await prisma.ticket.findUnique({ where: { id } })).status
const audits = () => prisma.ticketAuditLog.count()
const refused = () => /couldn't reopen/.test(sent.at(-1)?.text ?? "")

test("a guest reopens their own ticket from the current stay", { skip }, async () => {
  const mine = await stay()
  const t = await ticket(mine)
  await chat("whatsapp:" + ALICE, t.id)
  assert.equal(await statusOf(t.id), "REOPENED")
  const log = await prisma.ticketAuditLog.findFirst()
  assert.deepEqual([await audits(), log.actorType, log.actorId], [1, "GUEST", mine.guestId])
  assert.equal(sent.at(-1)!.text, "We will check it again.")
})

test("a guest cannot reopen another guest's ticket, even knowing its ID", { skip }, async () => {
  await stay()
  const bobs = await stay({ phone: BOB, name: "Bob", unitId: "u2" })
  const t = await ticket(bobs)
  await chat(ALICE, t.id)
  assert.deepEqual([await statusOf(t.id), await audits(), refused()], ["RESOLVED", 0, true])
})

test("a guest cannot reopen their own ticket from another booking", { skip }, async () => {
  const past = await stay({ inHours: 30 * 24, outHours: 27 * 24, status: "CHECKED_OUT" })
  const old = await ticket(past, { createdAt: ago(28 * 24) })
  const now = await stay({ guestId: past.guestId, unitId: "u2" })
  await chat(ALICE, old.id)
  assert.deepEqual([await statusOf(old.id), refused()], ["RESOLVED", true])
  // Same guest, same room, but raised long before this booking; and one with no room at all.
  const earlier = await ticket(now, { createdAt: ago(28 * 24) })
  const roomless = await ticket(now, { unitId: null })
  await chat(ALICE, earlier.id)
  await chat(ALICE, roomless.id)
  assert.deepEqual([await statusOf(earlier.id), await statusOf(roomless.id), await audits()], ["RESOLVED", "RESOLVED", 0])
})

test("after checkout the guest has two days, then the ticket stays closed", { skip }, async () => {
  const recent = await stay({ inHours: 72, outHours: 24, status: "CHECKED_OUT" })
  const t = await ticket(recent, { createdAt: ago(30) })
  await chat(ALICE, t.id)
  assert.equal(await statusOf(t.id), "REOPENED")

  await prisma.ticket.update({ where: { id: t.id }, data: { status: "RESOLVED", createdAt: ago(80) } })
  await prisma.reservation.update({ where: { id: recent.id }, data: { checkIn: ago(96), checkOut: ago(72) } })
  await chat(ALICE, t.id)
  assert.deepEqual([await statusOf(t.id), refused()], ["RESOLVED", true])
})

test("a cancelled booking gives no access", { skip }, async () => {
  const cancelled = await stay({ status: "CANCELLED" })
  const t = await ticket(cancelled)
  await chat(ALICE, t.id)
  assert.equal(await statusOf(t.id), "RESOLVED")
})

test("invalid, malformed and nonexistent references are all refused the same way", { skip }, async () => {
  const mine = await stay()
  const t = await ticket(mine)
  const replies: string[] = []
  for (const reference of [undefined, null, "", "nope", "clzzzzzzzzzzzzzzzzzzzzzzz", t.id + " ", t.id.slice(0, 10), `${t.id},${t.id}`, "x".repeat(500), 42, [t.id], { id: t.id }, { not: "x" }]) {
    sent.length = 0
    await chat(ALICE, reference)
    assert.equal(refused(), true, JSON.stringify(reference))
    replies.push(sent.at(-1)!.text)
  }
  assert.equal(new Set(replies).size, 1)
  assert.deepEqual([await statusOf(t.id), await audits()], ["RESOLVED", 0])
})

test("no sender identity means nothing happens, even against blank stored numbers", { skip }, async () => {
  const blank = await stay({ phone: "not given" })
  const t = await ticket(blank)
  await staffMember({ whatsappNumber: "" })
  for (const from of ["", "whatsapp:", "   ", "not given", "123"]) await chat(from, t.id)
  assert.deepEqual([await statusOf(t.id), await audits(), sent.length], ["RESOLVED", 0, 0])
  const { handleWhatsAppAction } = await import("../lib/whatsapp/action-handler")
  assert.equal(await handleWhatsAppAction("", "RESOLVE"), null)
})

test("one number with current bookings under different names is ambiguous; the same name twice is not", { skip }, async () => {
  const alice = await stay()
  const t = await ticket(alice)
  const other = await stay({ name: "Carol", unitId: "u2" })
  await chat(ALICE, t.id)
  assert.deepEqual([await statusOf(t.id), refused()], ["RESOLVED", true])
  await prisma.guest.update({ where: { id: other.guestId }, data: { name: "  alice " } })
  await chat(ALICE, t.id)
  assert.equal(await statusOf(t.id), "REOPENED")
})

test("internal complaint tickets cannot be reopened from chat by the guest or by staff", { skip }, async () => {
  const mine = await stay()
  const complaint = await ticket(mine, { category: "GUEST_COMPLAINT" })
  const relabelled = await ticket(mine, { category: "MAINTENANCE", subcategory: "FEEDBACK: ROOM" })
  await chat(ALICE, complaint.id)
  await chat(ALICE, relabelled.id)
  await staffMember()
  await chat(STAFF, complaint.id)
  assert.deepEqual([await statusOf(complaint.id), await statusOf(relabelled.id), await audits()], ["RESOLVED", "RESOLVED", 0])
})

test("a ticket still being worked on is not flipped to reopened", { skip }, async () => {
  const mine = await stay()
  const t = await ticket(mine, { status: "IN_PROGRESS" })
  await chat(ALICE, t.id)
  assert.deepEqual([await statusOf(t.id), await audits(), refused()], ["IN_PROGRESS", 0, false])
})

test("repeated and parallel messages reopen once", { skip }, async () => {
  const mine = await stay()
  const t = await ticket(mine)
  modelSays = [reopenAnswer(t.id)]
  const { handleGuestAIChat } = await import("../lib/whatsapp/ai-handler")
  await Promise.all([1, 2, 3, 4].map(() => handleGuestAIChat(ALICE, "still broken")))
  await chat(ALICE, t.id)
  assert.deepEqual([await statusOf(t.id), await audits()], ["REOPENED", 1])
})

function inbound(from: string, body: string, sid: string) {
  const params = { From: "whatsapp:" + from, Body: body, MessageSid: sid }
  return new Request(WEBHOOK, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilio.getExpectedTwilioSignature(TOKEN, WEBHOOK, params) },
    body: new URLSearchParams(params).toString(),
  })
}

test("the same WhatsApp message delivered twice is handled once", { skip }, async () => {
  const mine = await stay()
  const t = await ticket(mine)
  modelSays = [reopenAnswer(t.id)]
  const { POST } = await import("../app/api/whatsapp/webhook/route")
  assert.equal((await POST(inbound(ALICE, "still broken", "SM" + "1".repeat(32)))).status, 200)
  await prisma.ticket.update({ where: { id: t.id }, data: { status: "RESOLVED" } })
  assert.equal((await POST(inbound(ALICE, "still broken", "SM" + "1".repeat(32)))).status, 200)
  assert.deepEqual([await statusOf(t.id), await audits(), sent.length], ["RESOLVED", 1, 1])
})

test("staff can reopen at their own property; not elsewhere, and not once inactive", { skip }, async () => {
  const here = await ticket(await stay())
  const there = await ticket(await stay({ phone: BOB, name: "Bob", unitId: "u3" }))
  const member = await staffMember()

  await chat(STAFF, there.id)
  assert.deepEqual([await statusOf(there.id), refused()], ["RESOLVED", true])
  assert.match(sent.at(-1)!.text, /Operations board/)
  await chat(STAFF, here.id)
  assert.equal(await statusOf(here.id), "REOPENED")
  assert.deepEqual((await prisma.ticketAuditLog.findMany()).map((l: any) => [l.actorType, l.actorId]), [["TEAM", member.id]])

  await prisma.ticket.update({ where: { id: here.id }, data: { status: "RESOLVED" } })
  await prisma.teamMember.update({ where: { id: member.id }, data: { isActive: false } })
  await chat(STAFF, here.id)
  assert.equal(await statusOf(here.id), "RESOLVED")
})

test("staff WhatsApp commands still work, including on an internal ticket assigned to them", { skip }, async () => {
  const member = await staffMember()
  const t = await ticket(await stay(), { category: "GUEST_COMPLAINT", status: "ASSIGNED", assignedToId: member.id })
  const { POST } = await import("../app/api/whatsapp/webhook/route")
  await POST(inbound(STAFF, "ACCEPT", "SM" + "2".repeat(32)))
  assert.equal(await statusOf(t.id), "ACKNOWLEDGED")
  // A guest sending the same command changes nothing.
  modelSays = [{ content: JSON.stringify({ intent: "ANSWER_QUESTION", replyText: "ok" }) }]
  await POST(inbound(ALICE, "RESOLVE", "SM" + "3".repeat(32)))
  assert.equal(await statusOf(t.id), "ACKNOWLEDGED")
  await POST(inbound(STAFF, "RESOLVE", "SM" + "4".repeat(32)))
  assert.equal(await statusOf(t.id), "RESOLVED")
})

async function portalReopen(reservationId: string) {
  // A real verified session for this booking, so it is the ownership rules that are being tested.
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, select: { guest: { select: { phone: true } } } })
  const { createStayToken } = await import("../lib/guests/portal-auth")
  session = createStayToken(reservationId, r.guest.phone)!.token
  modelSays = [{ tool_calls: [{ id: "t1", function: { name: "reopen_ticket", arguments: '{"reason":"still broken"}' } }] }, { content: "ok" }]
  const { POST } = await import("../app/api/stay/[id]/chat/route")
  return POST(
    new Request("https://os.example.com/api/stay/x/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "still broken" }] }) }),
    { params: Promise.resolve({ id: reservationId }) },
  )
}

test("portal chat reopens only a ticket from that booking, while the stay is current", { skip }, async () => {
  const past = await stay({ inHours: 30 * 24, outHours: 27 * 24, status: "CHECKED_OUT" })
  const old = await ticket(past, { createdAt: ago(28 * 24) })
  const now = await stay({ guestId: past.guestId, unitId: "u2" })
  const bobs = await ticket(await stay({ phone: BOB, name: "Bob", unitId: "u3" }))

  // The current booking's link cannot reach the old booking's ticket, and the old link is no longer live.
  await portalReopen(now.id)
  await portalReopen(past.id)
  assert.deepEqual([await statusOf(old.id), await statusOf(bobs.id), await audits()], ["RESOLVED", "RESOLVED", 0])

  const mine = await ticket(now)
  await Promise.all([portalReopen(now.id), portalReopen(now.id)])
  assert.deepEqual([await statusOf(mine.id), await statusOf(old.id), await audits()], ["REOPENED", "RESOLVED", 1])
})
