// Guest portal requests: a WhatsApp code for routine ones, an UNVERIFIED path for emergencies, against a real
// PostgreSQL database. Sends, email and the AI are faked. The tests TRUNCATE tables: never point this at a real database.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const DB_URL = process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "no scratch database URL set"
const TABLES = ["MessageClaim", "LoyaltyAuditLog", "LoyaltyNotification", "LoyaltyOtp", "Feedback", "FeedbackRequest", "TicketAuditLog", "Ticket", "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property"]
// Placeholder numbers that cannot belong to anyone.
const GUEST = "+919000000001"
const STAFF = "+919000000009"
const SITE = "https://os.example.test"
const HOUR = 60 * 60 * 1000

let prisma: any
const jar = new Map<string, string>()
const sent: { to: string; text: string; template?: string }[] = []
const codes: string[] = []
const emails: any[] = []
let otpSends = true
let toolsOffered: string[] = []
let modelSays: any = { content: "ok" }

before(async () => {
  if (skip) return
  process.env.ADMIN_SESSION_SECRET = "test-only-session-secret-0123456789abcdef"
  for (const name of ["MEMBER_SESSION_SECRET", "LOYALTY_OTP_SECRET", "FEEDBACK_TEAM_EMAIL", "WHATSAPP_PROVIDER", "NEXT_PUBLIC_APP_URL"]) delete process.env[name]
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
    namedExports: { sendWhatsAppMessage: async (to: string, _type: string, text: string, template?: string) => { sent.push({ to, text, template }); return { success: true } } },
  })
  mock.module(mod("lib/loyalty/notify.ts"), { namedExports: { sendOtpMessage: async (_to: string, code: string) => { if (otpSends) codes.push(code); return { ok: otpSends } } } })
  mock.module(mod("lib/inbox/email-send.ts"), {
    namedExports: { resendConfigured: () => true, sendEmailReply: async (m: any) => { emails.push(m); return { ok: true } }, gmailBridgeConfigured: () => false, sendViaGmailBridge: async () => ({ ok: false }) },
  })
  mock.module(mod("lib/ai/groq.ts"), {
    namedExports: { ai: { chat: { completions: { create: async (args: any) => { if (args.tools) toolsOffered = args.tools.map((t: any) => t.function.name); return { choices: [{ message: modelSays }] } } } } } },
  })
  mock.module("next/headers", { namedExports: { cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }) } })
})

after(async () => {
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  jar.clear(); sent.length = 0; codes.length = 0; emails.length = 0
  otpSends = true; toolsOffered = []; modelSays = { content: "ok" }
  delete process.env.FEEDBACK_TEAM_EMAIL
  await prisma.property.create({ data: { id: "p1", name: "Villa", slug: "p1", address: "12 Test Lane", city: "c", state: "s", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "Room-Secret-7", type: "Studio", floor: "1", capacity: 2, gateAccessCode: "4821", wifiPassword: "test-wifi-pass" } })
  await prisma.teamMember.create({ data: { id: "tm1", name: "Desk", phone: STAFF, whatsappNumber: STAFF, role: "STAFF", department: "Housekeeping", propertyId: "p1" } })
})

async function booking(extra: any = {}) {
  const guest = await prisma.guest.create({ data: { name: "Zubin Placeholder", phone: GUEST } })
  return prisma.reservation.create({
    data: { propertyId: "p1", unitId: "u1", guestId: guest.id, checkIn: new Date(Date.now() - HOUR), checkOut: new Date(Date.now() + 48 * HOUR), status: "CHECKED_IN", source: "DIRECT", totalAmount: 1, ...extra },
  })
}

async function post(route: "tickets" | "emergency" | "chat" | "verify/request" | "verify/confirm", id: string, body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import(`../app/api/stay/[id]/${route}/route`)
  const res = await POST(new Request(`${SITE}/api/stay/${id}/${route}`, { method: "POST", headers: { "Content-Type": "application/json", origin: SITE, ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })
  return { status: res.status as number, body: await res.json(), cookie: res.cookies?.get("rb_stay_session")?.value as string | undefined }
}

/** The real two steps: ask for a code, then send it back. */
async function verify(id: string) {
  assert.equal((await post("verify/request", id, {})).status, 200)
  const res = await post("verify/confirm", id, { code: codes.at(-1) })
  assert.equal(res.status, 200)
  jar.set("rb_stay_session", res.cookie!)
  sent.length = 0
}

const towels = { category: "HOUSEKEEPING", description: "Please bring towels", priority: "MEDIUM" }
const fire = { type: "FIRE", details: "Smoke in the kitchen" }
const tickets = () => prisma.ticket.findMany({ include: { auditLogs: true }, orderBy: { createdAt: "asc" } })
const together = <T>(n: number, run: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => run(i)))

test("verified: a code on the booking's number lets the guest raise a request", { skip }, async () => {
  const r = await booking()
  await verify(r.id)
  const res = await post("tickets", r.id, towels)
  assert.equal(res.status, 200)
  const [ticket] = await tickets()
  assert.equal(ticket.id, res.body.ticketId)
  assert.equal(ticket.guestId, r.guestId)
  assert.equal(ticket.auditLogs[0].action, "CREATED_BY_GUEST")
  assert.equal(await prisma.adminNotification.count(), 1)
})

test("unverified: routine requests are refused, and a booking link alone creates nothing", { skip }, async () => {
  const r = await booking()
  const res = await post("tickets", r.id, towels)
  assert.equal(res.status, 401)
  assert.equal(res.body.code, "VERIFY_REQUIRED")
  assert.equal(await prisma.ticket.count(), 0)
  assert.equal(await prisma.adminNotification.count(), 0)
})

test("expired, foreign, forged and outdated sessions are all refused", { skip }, async () => {
  const r = await booking()
  const other = await booking({ checkIn: new Date(Date.now() + 100 * HOUR), checkOut: new Date(Date.now() + 148 * HOUR) })
  const { createStayToken } = await import("../lib/guests/portal-auth")
  const expired = createStayToken(r.id, GUEST, Date.now() - 13 * HOUR)!.token
  const otherBooking = createStayToken(other.id, GUEST)!.token
  const otherNumber = createStayToken(r.id, "+919000000002")!.token
  const good = createStayToken(r.id, GUEST)!.token
  for (const token of [expired, otherBooking, otherNumber, good.replace(/\.(.)/, (_, c) => (c === "A" ? ".B" : ".A"))]) {
    jar.set("rb_stay_session", token)
    assert.equal((await post("tickets", r.id, towels)).status, 401)
  }
  assert.equal(await prisma.ticket.count(), 0)
  jar.set("rb_stay_session", good)
  assert.equal((await post("tickets", r.id, towels)).status, 200)
})

test("code failures: not sent, wrong, or locked leave the viewer unverified, and emergencies still work", { skip }, async () => {
  const r = await booking()
  otpSends = false
  assert.equal((await post("verify/request", r.id, {})).status, 502)
  assert.equal((await post("tickets", r.id, towels)).status, 401)

  otpSends = true
  await prisma.loyaltyOtp.deleteMany()
  assert.equal((await post("verify/request", r.id, {})).status, 200)
  const wrong = codes.at(-1) === "000000" ? "111111" : "000000"
  for (let i = 0; i < 3; i++) assert.notEqual((await post("verify/confirm", r.id, { code: wrong })).status, 200)
  const locked = await post("verify/confirm", r.id, { code: codes.at(-1) })
  assert.notEqual(locked.status, 200)
  assert.equal(locked.cookie, undefined)
  assert.equal((await post("tickets", r.id, towels)).status, 401)

  assert.equal((await post("emergency", r.id, fire)).status, 200)
  assert.equal((await tickets())[0].subcategory, "EMERGENCY_UNVERIFIED")
})

test("a booking with no usable number cannot get a code, but can report an emergency", { skip }, async () => {
  const r = await booking()
  await prisma.guest.update({ where: { id: r.guestId }, data: { phone: "masked-by-channel" } })
  assert.notEqual((await post("verify/request", r.id, {})).status, 200)
  assert.equal((await post("emergency", r.id, fire)).status, 200)
})

test("unverified emergency: marked, team told at once, nothing about the booking given back", { skip }, async () => {
  const r = await booking()
  process.env.FEEDBACK_TEAM_EMAIL = "team@example.test"
  const res = await post("emergency", r.id, { type: "FIRE", details: "Smoke [urgent] see http://bad.example/x" })
  assert.equal(res.status, 200)
  assert.deepEqual(Object.keys(res.body).sort(), ["message", "success"])
  for (const secret of ["Zubin", "Room-Secret-7", "4821", "test-wifi-pass", "Test Lane", r.id, r.guestId]) assert.ok(!JSON.stringify(res.body).includes(secret), secret)

  const [ticket] = await tickets()
  assert.ok(!JSON.stringify(res.body).includes(ticket.id))
  assert.equal(ticket.subcategory, "EMERGENCY_UNVERIFIED")
  assert.equal(ticket.priority, "CRITICAL")
  assert.equal(ticket.guestId, null)
  assert.equal(ticket.unitId, "u1")
  assert.equal(ticket.description, "UNVERIFIED EMERGENCY - Fire or smoke. Smoke urgent see (link removed)")

  const [alert] = await prisma.adminNotification.findMany()
  assert.equal(alert.severity, "CRITICAL")
  assert.match(alert.title, /^UNVERIFIED emergency/)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].to, STAFF)
  assert.match(sent[0].text, /UNVERIFIED EMERGENCY/)
  assert.equal(emails.length, 1)
  assert.match(emails[0].subject, /UNVERIFIED EMERGENCY/)
  for (const out of [sent[0].text, emails[0].text]) for (const secret of ["4821", "test-wifi-pass", "Zubin", GUEST]) assert.ok(!out.includes(secret), secret)
})

test("emergency reports from a verified guest are not marked unverified", { skip }, async () => {
  const r = await booking()
  await verify(r.id)
  assert.equal((await post("emergency", r.id, fire)).status, 200)
  const [ticket] = await tickets()
  assert.equal(ticket.subcategory, "EMERGENCY")
  assert.equal(ticket.guestId, r.guestId)
  assert.match((await prisma.adminNotification.findFirst()).title, /^Emergency/)
})

test("emergency reports: unknown type, cross-site, old, future-dated and cancelled stays are refused", { skip }, async () => {
  const r = await booking()
  assert.equal((await post("emergency", r.id, { type: "TOWELS" })).status, 400)
  assert.equal((await post("emergency", r.id, fire, { origin: "https://evil.example" })).status, 403)
  assert.equal((await post("tickets", r.id, towels, { origin: "https://evil.example" })).status, 403)
  for (const extra of [
    { checkIn: new Date(Date.now() - 200 * HOUR), checkOut: new Date(Date.now() - 100 * HOUR) },
    { checkIn: new Date(Date.now() + 100 * HOUR), checkOut: new Date(Date.now() + 148 * HOUR) },
    { status: "CANCELLED" },
  ]) {
    const res = await post("emergency", (await booking(extra)).id, fire)
    assert.equal(res.status, 404)
    assert.match(res.body.error, /112.*9503002629/)
  }
  assert.equal((await post("emergency", "no-such-booking", fire)).status, 404)
  assert.equal(await prisma.ticket.count(), 0)
})

test("an unverified report sends the guest nothing, and counts as theirs only after staff verify it", { skip }, async () => {
  const r = await booking()
  await post("emergency", r.id, fire)
  const [ticket] = await tickets()
  const { eventBus } = await import("../lib/events/bus")
  const resolved = { ticketId: ticket.id, propertyId: "p1", unitId: "u1", priority: "CRITICAL", status: "RESOLVED" }
  sent.length = 0
  await prisma.ticket.update({ where: { id: ticket.id }, data: { status: "RESOLVED" } })
  await eventBus.emit("TICKET_RESOLVED", resolved)
  assert.equal(sent.filter((m) => m.to === GUEST).length, 0)

  const { verifyEmergencyReport } = await import("../lib/guests/requests")
  assert.equal((await verifyEmergencyReport(ticket.id, "desk", "ok")).ok, false)
  const results = await together(3, () => verifyEmergencyReport(ticket.id, "desk", "Called the booking's number"))
  assert.equal(results.filter((x) => x.ok).length, 1)
  const [after] = await tickets()
  assert.equal(after.subcategory, "EMERGENCY")
  assert.equal(after.guestId, r.guestId)
  assert.match(after.description, /^EMERGENCY \(verified by staff\) - Fire or smoke/)
  assert.equal(after.auditLogs.filter((l: any) => l.action === "GUEST_VERIFIED_BY_STAFF" && l.actorId === "desk").length, 1)
  assert.equal((await verifyEmergencyReport("nope", "desk", "Called them")).ok, false)
})

test("verifying a report needs an admin session", { skip }, async () => {
  const { verifyGuestReport } = await import("../app/actions/operations")
  await assert.rejects(() => verifyGuestReport("x", "Called them"))
})

test("rate limit: five routine requests an hour, even when they arrive together", { skip }, async () => {
  const r = await booking()
  await verify(r.id)
  const results = await together(9, (i) => post("tickets", r.id, { ...towels, description: `Request ${i}` }))
  assert.equal(results.filter((x) => x.status === 200).length, 5)
  assert.equal(results.filter((x) => x.status === 429).length, 4)
  assert.match(results.find((x) => x.status === 429)!.body.error, /9503002629/)
  assert.equal(await prisma.ticket.count(), 5)
})

test("rate limit: unverified reports are capped and cannot use up the verified guest's allowance", { skip }, async () => {
  const r = await booking()
  const types = ["FIRE", "GAS", "ELECTRICAL", "MEDICAL", "SECURITY", "FLOOD"]
  const results = await together(6, (i) => post("emergency", r.id, { type: types[i] }))
  assert.equal(results.filter((x) => x.status === 200).length, 3)
  assert.equal(results.filter((x) => x.status === 429).length, 3)
  assert.match(results.find((x) => x.status === 429)!.body.error, /112/)
  await verify(r.id)
  assert.equal((await post("emergency", r.id, fire)).status, 200)
  assert.equal((await post("tickets", r.id, towels)).status, 200)
})

test("duplicates: the same routine request sent together or again makes one ticket and one alert", { skip }, async () => {
  const r = await booking()
  await verify(r.id)
  const results = await together(6, () => post("tickets", r.id, towels))
  assert.ok(results.every((x) => x.status === 200))
  assert.equal(new Set(results.map((x) => x.body.ticketId)).size, 1)
  assert.equal(results.filter((x) => x.body.duplicate).length, 5)
  assert.equal((await post("tickets", r.id, { ...towels, description: "  PLEASE bring towels " })).body.duplicate, true)
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal(await prisma.adminNotification.count(), 1)
  // A different request, or the same one after the first is finished, is new.
  assert.equal((await post("tickets", r.id, { ...towels, description: "Extra pillow" })).body.duplicate, undefined)
  await prisma.ticket.updateMany({ data: { status: "RESOLVED" } })
  assert.equal((await post("tickets", r.id, towels)).body.duplicate, undefined)
})

test("duplicates: repeated emergency reports make one ticket; new details are kept and re-alerted, a few times", { skip }, async () => {
  const r = await booking()
  const results = await together(5, () => post("emergency", r.id, fire))
  assert.ok(results.every((x) => x.status === 200))
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal(sent.length, 1)
  assert.equal((await prisma.adminNotification.findFirst()).count, 1)

  for (const details of ["Flames now", "Flames now", "Spreading", "Upstairs too", "And again", "Once more"]) assert.equal((await post("emergency", r.id, { type: "FIRE", details })).status, 200)
  const [ticket] = await tickets()
  const followUps = ticket.auditLogs.filter((l: any) => l.action === "EMERGENCY_FOLLOW_UP")
  assert.equal(followUps.length, 3)
  assert.ok(followUps.every((l: any) => l.notes.startsWith("Unverified follow-up: ")))
  assert.equal((await prisma.adminNotification.findFirst()).count, 4)
  assert.equal(sent.length, 1)
})

test("if no channel reaches the team, the reporter is told to call", { skip }, async () => {
  const r = await booking()
  await prisma.teamMember.deleteMany()
  await prisma.$executeRawUnsafe(`ALTER TABLE "AdminNotification" RENAME TO "AdminNotification_off"`)
  try {
    const res = await post("emergency", r.id, fire)
    assert.equal(res.status, 200)
    assert.match(res.body.message, /could not alert the team.*112.*9503002629/)
    assert.equal(await prisma.ticket.count(), 1)
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "AdminNotification_off" RENAME TO "AdminNotification"`)
  }
})

test("chat: without a session the AI cannot raise or reopen anything, even if it tries", { skip }, async () => {
  const r = await booking()
  await prisma.ticket.create({ data: { id: "old", propertyId: "p1", unitId: "u1", guestId: r.guestId, reporterId: r.guestId, reporterType: "GUEST", category: "MAINTENANCE", description: "Tap", priority: "LOW", status: "RESOLVED", slaDeadline: new Date() } })
  const ask = { messages: [{ role: "user", content: "Bring towels" }] }
  for (const call of [
    { name: "create_ticket", arguments: JSON.stringify({ category: "HOUSEKEEPING", priority: "MEDIUM", description: "Towels" }) },
    { name: "reopen_ticket", arguments: JSON.stringify({ reason: "Still broken" }) },
  ]) {
    modelSays = { tool_calls: [{ id: "c1", function: call }] }
    const res = await post("chat", r.id, ask)
    assert.equal(res.status, 200)
    assert.match(res.body.reply, /verify your number/i)
    assert.equal(res.body.ticketCreated, false)
  }
  assert.deepEqual(toolsOffered, ["share_wifi"])
  assert.equal(await prisma.ticket.count(), 1)
  assert.equal((await prisma.ticket.findUnique({ where: { id: "old" } })).status, "RESOLVED")
})

test("chat: with a session the AI can raise a request, once, within the same limits", { skip }, async () => {
  const r = await booking()
  await verify(r.id)
  modelSays = { tool_calls: [{ id: "c1", function: { name: "create_ticket", arguments: JSON.stringify({ category: "HOUSEKEEPING", priority: "MEDIUM", description: "Towels" }) } }] }
  const ask = { messages: [{ role: "user", content: "Bring towels" }] }
  assert.equal((await post("chat", r.id, ask)).body.ticketCreated, true)
  assert.match((await post("chat", r.id, ask)).body.reply, /already with our team/)
  assert.equal(await prisma.ticket.count(), 1)
  assert.deepEqual(toolsOffered, ["share_wifi", "create_ticket", "reopen_ticket"])
})
