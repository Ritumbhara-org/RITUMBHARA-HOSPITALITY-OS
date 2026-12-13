// Booking-reference checks, guest-portal verification, the arrival-day Wi-Fi job and the Hostex correction, against a
// real PostgreSQL database. Outbound messages, the model and Hostex are faked. Same scratch database variables as
// tests/guest-identity-db.test.ts. The tests TRUNCATE tables: never point this at a real database.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const DB_URL = process.env.TICKET_TEST_DATABASE_URL || process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "no scratch database URL set"

const TABLES = ["BookingAccessCheck", "ArrivalWifiSend", "LoyaltyOtp", "FeedbackRequest", "Membership", "TicketAuditLog", "Ticket", "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property"]
const HOUR = 3600000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR)
// Placeholder numbers that cannot belong to anyone.
const PHONE = "+919000000001"
const SECRET = /wifipass-|gate-u|door-u|guide-u/

let prisma: any
let modelSays: any
let prompts = 0
const sent: { text: string; logged: string }[] = []
const jar = new Map<string, string>()
const codes: string[] = []
const templates: any[] = []
const logs: string[] = []
let templateOutcome: any
let hostex: any[] = []
let admin = true

before(async () => {
  if (skip) return
  process.env.ADMIN_SESSION_SECRET = "test-only-session-secret-0123456789abcdef"
  for (const name of ["BOOKING_CODE_SECRET", "MEMBER_SESSION_SECRET", "LOYALTY_OTP_SECRET", "FEEDBACK_ENABLED", "WHATSAPP_PROVIDER"]) delete process.env[name]
  if (process.env.FEEDBACK_TEST_PRISMA_WASM === "1") {
    const pg = require("pg")
    const { PrismaPg } = require("@prisma/adapter-pg")
    const { PrismaClient } = require("@prisma/client/wasm")
    prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: DB_URL, max: 10 })) })
  } else {
    const { PrismaClient } = require("@prisma/client")
    prisma = new PrismaClient({ datasourceUrl: DB_URL })
  }
  for (const method of ["log", "warn", "error"] as const) {
    const original = console[method].bind(console)
    mock.method(console, method, (...args: unknown[]) => { logs.push(args.map(String).join(" ")); if (process.env.SHOW_LOGS) original(...args) })
  }
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/ai/groq.ts"), {
    namedExports: { ai: { chat: { completions: { create: async () => { prompts++; return { choices: [{ message: modelSays }] } } } } } },
  })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: {
      sendWhatsAppMessage: async (_to: string, _type: string, text: string, _n?: string, _e?: string, _i?: string, _v?: unknown, options?: { logContent?: string }) => {
        sent.push({ text, logged: options?.logContent ?? text })
        return { success: true }
      },
    },
  })
  mock.module(mod("lib/operations/round-robin.ts"), { namedExports: { assignTicketRoundRobin: async () => {} } })
  mock.module("next/headers", { namedExports: { cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }) } })
  mock.module("next/cache", { namedExports: { revalidatePath: () => {} } })
  mock.module(mod("lib/loyalty/notify.ts"), { namedExports: { sendOtpMessage: async (_to: string, code: string) => { codes.push(code); return { ok: true } } } })
  mock.module(mod("lib/feedback/transport.ts"), { namedExports: { sendTemplate: async (message: any) => { templates.push(message); return templateOutcome } } })
  mock.module(mod("lib/hostex/client.ts"), {
    namedExports: {
      getReservation: async (code: string) => hostex.find((r) => r.reservation_code === code) ?? null,
      listReservations: async () => hostex,
    },
  })
  mock.module(mod("lib/auth/guard.ts"), {
    namedExports: { requireAdmin: async () => { if (!admin) throw new Error("unauthorized"); return { u: "desk" } } },
  })
})

after(async () => {
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  sent.length = 0; codes.length = 0; templates.length = 0; logs.length = 0; jar.clear(); prompts = 0; admin = true
  templateOutcome = { ok: true, sid: "SM" + "1".repeat(32) }
  await prisma.property.create({ data: { id: "p1", name: "Villa", slug: "p1", address: "a", city: "c", state: "s", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  for (const id of ["u1", "u2"]) {
    await prisma.unit.create({ data: { id, propertyId: "p1", name: id, type: "Studio", floor: "1", capacity: 2, wifiNetwork: `net-${id}`, wifiPassword: `wifipass-${id}`, gateAccessCode: `gate-${id}`, doorLockCode: `door-${id}`, checkInGuide: `guide-${id}` } })
  }
})

async function stay(o: { name?: string; phone?: string; unitId?: string; status?: string; checkIn?: Date; checkOut?: Date; code?: string } = {}) {
  const guest = await prisma.guest.create({ data: { name: o.name ?? "Alice", phone: o.phone ?? PHONE } })
  return prisma.reservation.create({
    data: {
      guestId: guest.id, unitId: o.unitId ?? "u1", propertyId: "p1", status: o.status ?? "CHECKED_IN", source: "OTA", totalAmount: 1,
      checkIn: o.checkIn ?? ago(24), checkOut: o.checkOut ?? ago(-24), hostexReservationCode: o.code ?? null,
    },
  })
}

async function chat(text: string, items: string[] = ["ENTRY"]) {
  modelSays = { content: JSON.stringify({ intent: "SHARE_ACCESS", accessItems: items, replyText: "x" }) }
  sent.length = 0
  const { handleGuestAIChat } = await import("../lib/whatsapp/ai-handler")
  await handleGuestAIChat(PHONE, text)
  return sent.at(-1)?.text ?? ""
}

// ---------- booking reference before gate and door codes ----------

test("the reference accepts the OS code or the whole channel code, and no part of it", { skip }, async () => {
  const { bookingCode, referenceMatches, looksLikeReference } = await import("../lib/guests/booking-code")
  const booking = { id: "r1", hostexReservationCode: "0-HMTEST1234-abc" }
  const code = bookingCode("r1")!
  assert.match(code, /^RB-[A-Z2-9]{8}$/)
  assert.notEqual(code, bookingCode("r2"))
  for (const right of [code, code.toLowerCase(), `my booking reference is ${code}.`, "0-HMTEST1234-abc", "Ref: 0-hmtest1234-abc"]) {
    assert.ok(referenceMatches(booking, right), right)
  }
  for (const wrong of ["abc", "0", "HMTEST123", "HMTEST1234", bookingCode("r2")!, "RB-", ""]) assert.ok(!referenceMatches(booking, wrong), wrong)
  assert.ok(looksLikeReference("HM99999999"))
  for (const chatter of ["AC in room 101 is broken", "thanks", "wifi", "call me"]) assert.ok(!looksLikeReference(chatter), chatter)
  assert.equal(bookingCode("r1", { ADMIN_SESSION_SECRET: "short" }), null)
})

test("codes need the reference; asking for Wi-Fi does not", { skip }, async () => {
  await stay({ code: "HMTEST1234" })
  const both = await chat("wifi and door code", ["WIFI", "ENTRY"])
  assert.match(both, /wifipass-u1[\s\S]*booking reference/)
  assert.doesNotMatch(both, /gate-|door-|guide-/)
  assert.doesNotMatch(sent[0].logged, SECRET)
  assert.match(await chat("HMTEST1234"), /gate-u1[\s\S]*door-u1/)
  assert.doesNotMatch(sent[0].logged, SECRET)
  assert.match(await chat("door code again"), /door-u1/)
  assert.doesNotMatch(logs.join("\n"), SECRET)
})

test("five wrong references lock the booking, even against the right one, and staff are told", { skip }, async () => {
  await stay({ code: "HMTEST1234" })
  await chat("door code")
  for (let i = 0; i < 4; i++) assert.match(await chat(`HMWRONG00${i}`), /doesn't match/)
  assert.match(await chat("HMWRONG009"), /team has been asked/)
  assert.doesNotMatch(await chat("HMTEST1234"), SECRET)
  assert.doesNotMatch(await chat("door code"), SECRET)
  assert.equal(await prisma.ticket.count({ where: { subcategory: "IDENTITY_CHECK" } }), 1)
  assert.equal((await prisma.bookingAccessCheck.findFirst()).failedAttempts, 5)
})

test("parallel wrong guesses cannot go past the limit", { skip }, async () => {
  await stay()
  await chat("door code")
  const { answerReference } = await import("../lib/guests/access-check")
  const { resolveGuestIdentity } = await import("../lib/guests/identity")
  const identity: any = await resolveGuestIdentity(PHONE)
  await Promise.all(Array.from({ length: 12 }, (_, i) => answerReference(identity.stay, PHONE, `WRONG000${i}`)))
  assert.equal((await prisma.bookingAccessCheck.findFirst()).failedAttempts, 5)
})

test("a right reference never settles an ambiguous number", { skip }, async () => {
  await stay({ code: "HMTEST1234" })
  await stay({ name: "Bob", unitId: "u2" })
  assert.doesNotMatch(await chat("HMTEST1234"), SECRET)
  assert.match(sent[0].text, /can't share/)
})

test("a confirmed reference before the entry window gives no codes", { skip }, async () => {
  await stay({ code: "HMTEST1234", status: "CONFIRMED", checkIn: ago(-10), checkOut: ago(-48) })
  assert.match(await chat("HMTEST1234"), /2 hours before check-in/)
  assert.doesNotMatch(sent[0].text, SECRET)
})

// ---------- guest portal verification ----------

async function post(route: string, id: string, body: object = {}, headers: Record<string, string> = {}) {
  const { POST } = await import(`../app/api/stay/[id]/${route}/route`)
  return POST(new Request("https://os.example.com/api/stay/x", { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })
}

test("the portal code goes to the booking's number and opens only that booking", { skip }, async () => {
  const mine = await stay()
  const other = await stay({ name: "Bob", phone: "+919000000002", unitId: "u2" })
  const requested = await post("verify/request", mine.id, { phone: "+919999999999" })
  assert.equal(requested.status, 200)
  assert.doesNotMatch(JSON.stringify(await requested.json()), /9000000001|\d{6}/)
  assert.equal((await post("verify/confirm", mine.id, { code: codes[0] === "000000" ? "111111" : "000000" })).status, 400)
  const ok = await post("verify/confirm", mine.id, { code: codes[0] })
  assert.equal(ok.status, 200)
  const cookie = ok.headers.get("set-cookie")!
  assert.match(cookie, /rb_stay_session=[^;]+;[^\n]*HttpOnly/i)
  jar.set("rb_stay_session", decodeURIComponent(cookie.match(/rb_stay_session=([^;]+)/)![1]))

  const { stayViewer, createStayToken, readStayToken } = await import("../lib/guests/portal-auth")
  assert.equal(await stayViewer(mine.id), PHONE)
  assert.equal(await stayViewer(other.id), null)
  // A changed number on the booking ends the session; an expired or edited token is refused.
  await prisma.guest.update({ where: { id: mine.guestId }, data: { phone: "+919000000003" } })
  assert.equal(await stayViewer(mine.id), null)
  const token = createStayToken(mine.id, PHONE, Date.now() - 13 * HOUR)!.token
  assert.equal(readStayToken(token, mine.id), null)
  assert.equal(readStayToken(createStayToken(mine.id, PHONE)!.token + "x", mine.id), null)
  assert.ok(!logs.join("\n").includes(codes[0]))
})

test("verification refuses other sites, cancelled bookings and repeat requests", { skip }, async () => {
  const r = await stay()
  assert.equal((await post("verify/request", r.id, {}, { origin: "https://evil.example.com" })).status, 403)
  assert.equal((await post("verify/request", r.id)).status, 200)
  assert.equal((await post("verify/request", r.id)).status, 429)
  await prisma.reservation.update({ where: { id: r.id }, data: { status: "CANCELLED" } })
  assert.equal((await post("verify/request", r.id)).status, 404)
  assert.equal((await post("verify/confirm", r.id, { code: codes[0] })).status, 404)
})

test("joining rewards and attaching a referral need verification", { skip }, async () => {
  const r = await stay()
  const res = await post("membership/join", r.id, { referralCode: "ABC" })
  assert.equal(res.status, 400)
  assert.match((await res.json()).error, /verify your number/)
  assert.equal(await prisma.membership.count(), 0)
})

test("cancelled and long-finished bookings take no requests or chat", { skip }, async () => {
  const body = { category: "HOUSEKEEPING", description: "towels" }
  const gone = await stay({ status: "CANCELLED" })
  const old = await stay({ status: "CHECKED_OUT", checkIn: ago(24 * 45), checkOut: ago(24 * 40) })
  for (const r of [gone, old]) {
    assert.equal((await post("tickets", r.id, body)).status, 404)
    assert.equal((await post("chat", r.id, { messages: [{ role: "user", content: "hi" }] })).status, 404)
  }
  const live = await stay()
  assert.equal((await post("tickets", live.id, { ...body, category: "NOPE" })).status, 400)
  assert.equal((await post("tickets", live.id, { ...body, description: "x".repeat(1001) })).status, 400)
  assert.deepEqual([prompts, await prisma.ticket.count()], [0, 0])
})

// ---------- arrival-day Wi-Fi ----------

const today = () => new Date(Date.now() + 5.5 * HOUR).toISOString().slice(0, 10)
const istNow = (time: string) => new Date(`${today()}T${time}:00+05:30`)
const arrivalEnv = {
  ARRIVAL_WIFI_ENABLED: "true", ARRIVAL_WIFI_TEMPLATE_SID: "HX" + "a".repeat(32), TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "test", TWILIO_WHATSAPP_NUMBER: "+10000000000", TWILIO_STATUS_CALLBACK_URL: "https://os.example.com/api/whatsapp/status",
}
async function arrival(now = istNow("11:00")) {
  Object.assign(process.env, arrivalEnv)
  try {
    const { runArrivalWifi } = await import("../lib/guests/arrival-wifi-job")
    return await runArrivalWifi(now)
  } finally {
    for (const k of Object.keys(arrivalEnv)) delete process.env[k]
  }
}
const arriving = (o: Parameters<typeof stay>[0] = {}) =>
  stay({ status: "CONFIRMED", checkIn: new Date(today()), checkOut: new Date(Date.parse(today()) + 48 * HOUR), ...o })

test("arrival message: off by default, inside 10-20 IST only, once per booking", { skip }, async () => {
  await arriving()
  const { runArrivalWifi } = await import("../lib/guests/arrival-wifi-job")
  assert.equal((await runArrivalWifi(istNow("11:00"))).skipped, "not enabled")
  for (const time of ["09:59", "20:00", "23:00"]) assert.equal((await arrival(istNow(time))).sent, 0, time)
  assert.equal(templates.length, 0)
  // One environment for both runs: the helper restores it after each call, which raced when two ran together.
  Object.assign(process.env, arrivalEnv)
  const runs = await Promise.all([runArrivalWifi(istNow("11:00")), runArrivalWifi(istNow("11:00"))]).finally(() => {
    for (const k of Object.keys(arrivalEnv)) delete process.env[k]
  })
  assert.equal(runs[0].sent + runs[1].sent, 1)
  assert.equal((await arrival()).sent, 0)
  assert.equal(templates.length, 1)
  assert.deepEqual([templates[0].variables["3"], templates[0].variables["4"]], ["net-u1", "wifipass-u1"])
  assert.match(templates[0].statusCallback, /send=/)
  const stored = JSON.stringify([await prisma.whatsAppMessage.findMany(), await prisma.arrivalWifiSend.findMany(), logs])
  assert.doesNotMatch(stored, SECRET)
})

test("arrival message: not for tomorrow, cancelled, ambiguous or unconfigured rooms", { skip }, async () => {
  await arriving({ checkIn: new Date(Date.parse(today()) + 24 * HOUR), phone: "+919000000004" })
  await arriving({ status: "CANCELLED", phone: "+919000000005" })
  await arriving()
  await arriving({ name: "Bob", unitId: "u2" })
  await prisma.unit.update({ where: { id: "u2" }, data: { wifiPassword: null } })
  await arriving({ name: "Cara", phone: "+919000000006", unitId: "u2" })
  await arrival()
  assert.equal(templates.length, 0)
})

test("arrival message: a refused send is retried three times, an uncertain one never", { skip }, async () => {
  await arriving()
  templateOutcome = { ok: false, kind: "rejected", error: "Twilio 400" }
  for (let i = 0; i < 5; i++) await arrival()
  assert.equal(templates.length, 3)
  await prisma.arrivalWifiSend.deleteMany()
  templates.length = 0
  templateOutcome = { ok: false, kind: "unknown", error: "Twilio network" }
  await arrival()
  await arrival()
  assert.equal(templates.length, 1)
})

test("arrival delivery reports move forward only, and an undelivered message is not resent", { skip }, async () => {
  await arriving()
  await arrival()
  const { recordArrivalDelivery } = await import("../lib/guests/arrival-wifi-job")
  const messageSid = templateOutcome.sid
  assert.equal(await recordArrivalDelivery({ messageSid: "SMother", status: "delivered" }), false)
  await recordArrivalDelivery({ messageSid, status: "undelivered" })
  assert.equal((await prisma.arrivalWifiSend.findFirst()).status, "UNDELIVERED")
  await arrival()
  assert.equal(templates.length, 1)
  await recordArrivalDelivery({ messageSid, status: "read" })
  await recordArrivalDelivery({ messageSid, status: "sent" })
  const row = await prisma.arrivalWifiSend.findFirst()
  assert.deepEqual([row.status, row.deliveryStatus], ["SENT", "read"])
})

// ---------- Hostex guest correction ----------

async function mismatched() {
  const booking = await stay({ name: "Wrong Person", code: "H1", status: "CONFIRMED", checkIn: ago(-24), checkOut: ago(-48) })
  const sibling = await prisma.reservation.create({
    data: { guestId: booking.guestId, unitId: "u2", propertyId: "p1", status: "CONFIRMED", source: "DIRECT", totalAmount: 1, checkIn: ago(-200), checkOut: ago(-220) },
  })
  // An existing record that matches Hostex exactly: it must not receive the booking.
  const namesake = await prisma.guest.create({ data: { name: "Real Person", phone: "+919000000009" } })
  hostex = [{ reservation_code: "H1", guest_name: "Real Person", guest_phone: "+919000000009" }]
  return { booking, sibling, namesake }
}

test("the review lists mismatches and changes nothing", { skip }, async () => {
  const { booking } = await mismatched()
  const { loadGuestLinkReview } = await import("../lib/hostex/guest-fix")
  const review = await loadGuestLinkReview()
  assert.equal(review.rows.length, 1)
  assert.deepEqual(review.rows[0].reasons, ["NAME", "PHONE"])
  assert.equal((await prisma.reservation.findUnique({ where: { id: booking.id } })).guestId, booking.guestId)
})

test("a correction gives one booking a new record and merges nothing", { skip }, async () => {
  const { booking, sibling, namesake } = await mismatched()
  const { giveBookingItsOwnGuest } = await import("../lib/hostex/guest-fix")
  assert.deepEqual(await giveBookingItsOwnGuest(booking.id), { ok: true })
  const moved = await prisma.reservation.findUnique({ where: { id: booking.id }, include: { guest: true } })
  assert.ok(![booking.guestId, namesake.id].includes(moved.guestId))
  assert.deepEqual([moved.guest.name, moved.guest.phone], ["Real Person", "+919000000009"])
  assert.equal((await prisma.reservation.findUnique({ where: { id: sibling.id } })).guestId, booking.guestId)
  assert.equal((await prisma.guest.findUnique({ where: { id: booking.guestId } })).name, "Wrong Person")
  assert.deepEqual(await giveBookingItsOwnGuest(booking.id), { ok: false, reason: "no_longer_differs" })
  assert.doesNotMatch(logs.join("\n"), /Real Person|Wrong Person|9000000009/)
})

test("a correction needs a Hostex name, keeps no old number, and only an admin can run it", { skip }, async () => {
  const { booking } = await mismatched()
  const { giveBookingItsOwnGuest } = await import("../lib/hostex/guest-fix")
  hostex = [{ reservation_code: "H1", guest_name: "", guest_phone: "+919000000009" }]
  assert.deepEqual(await giveBookingItsOwnGuest(booking.id), { ok: false, reason: "no_name" })
  hostex = [{ reservation_code: "H1", guest_name: "Real Person", guest_phone: null }]
  admin = false
  const { correctGuestLinkAction } = await import("../app/actions/hostex-review")
  const form = new FormData()
  form.set("reservationId", booking.id)
  form.set("confirmed", "on")
  await assert.rejects(() => correctGuestLinkAction(form), /unauthorized/)
  assert.equal((await prisma.reservation.findUnique({ where: { id: booking.id } })).guestId, booking.guestId)
  await giveBookingItsOwnGuest(booking.id)
  assert.equal((await prisma.reservation.findUnique({ where: { id: booking.id }, include: { guest: true } })).guest.phone, "")
})
