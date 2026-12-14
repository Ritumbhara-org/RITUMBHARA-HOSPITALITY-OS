// Who gets booking details, Wi-Fi passwords and door codes, against a real PostgreSQL database. The AI handler, the
// portal (data, chat, tickets), Hostex sync and the admin template action are real; the model and outbound sending
// are faked, so the "model" can be made to ask for anything and every prompt it receives can be inspected.
// Needs TICKET_TEST_DATABASE_URL, or FEEDBACK_TEST_DATABASE_URL (same scratch database). The tests TRUNCATE tables:
// never point this at a real database. FEEDBACK_TEST_PRISMA_WASM=1: see helpers/loyalty-db.ts.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const DB_URL = process.env.TICKET_TEST_DATABASE_URL || process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "no scratch database URL set"

const TABLES = ["BookingAccessCheck", "ArrivalWifiSend", "Membership", "TicketAuditLog", "Ticket", "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property"]
const HOUR = 3600000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR)

// Placeholder numbers that cannot belong to anyone.
const SHARED = "+10000000001"
const STAFF = "+10000000003"
// Made-up secrets, different for every room, so a leak shows which room leaked.
const secrets = (unit: string) => ({ wifiNetwork: `net-${unit}`, wifiPassword: `wifipass-${unit}`, gateAccessCode: `gate-${unit}`, doorLockCode: `door-${unit}`, checkInGuide: `guide-${unit}` })
const SECRET = /wifipass-|gate-u|door-u|guide-u|propwifi/

let prisma: any
let modelSays: any[] = []
let prompts: string[] = []
const sent: { to: string; text: string; logged: string }[] = []
const jar = new Map<string, string>()
const linked: any[] = []

before(async () => {
  if (skip) return
  process.env.ADMIN_SESSION_SECRET = "test-only-session-secret-0123456789abcdef"
  for (const name of ["ARRIVAL_WIFI_ENABLED", "BOOKING_CODE_SECRET", "MEMBER_SESSION_SECRET", "FEEDBACK_ENABLED", "WHATSAPP_PROVIDER", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]) delete process.env[name]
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
    namedExports: {
      ai: { chat: { completions: { create: async (req: any) => { prompts.push(JSON.stringify(req.messages)); return { choices: [{ message: modelSays.length > 1 ? modelSays.shift() : modelSays[0] }] } } } } },
    },
  })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: {
      sendWhatsAppMessage: async (to: string, _type: string, text: string, _n?: string, _e?: string, _i?: string, _v?: unknown, options?: { logContent?: string }) => {
        sent.push({ to, text, logged: options?.logContent ?? text })
        return { success: true }
      },
    },
  })
  mock.module("next/headers", { namedExports: { cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }) } })
  mock.module(mod("lib/operations/round-robin.ts"), { namedExports: { assignTicketRoundRobin: async () => {} } })
  mock.module(mod("lib/auth/guard.ts"), { namedExports: { requireAdmin: async () => {} } })
  mock.module(mod("lib/loyalty/otp.ts"), { namedExports: { verifyOtp: async () => ({ ok: true }) } })
  mock.module(mod("lib/loyalty/members.ts"), {
    namedExports: { ensureMembership: async (input: any) => { linked.push(input); return { id: "m1" } }, applyReferral: async () => {} },
  })
  mock.module(mod("lib/loyalty/member-session.ts"), {
    namedExports: { createMemberToken: () => ({ token: "t", expiresAt: new Date() }), MEMBER_COOKIE: "m", memberCookieOptions: () => ({}), getMemberSession: async () => null },
  })
})

after(async () => {
  await prisma?.$disconnect()
})

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  sent.length = 0
  jar.clear()
  linked.length = 0
  prompts = []
  for (const [id, name] of [["p1", "Villa 65"], ["p2", "Other House"]]) {
    await prisma.property.create({ data: { id, name, slug: id, address: "a", city: "c", state: "s", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata", wifiNetwork: "propnet", wifiPassword: "propwifi" } })
  }
  for (const [id, propertyId] of [["u1", "p1"], ["u2", "p1"], ["u3", "p2"]]) {
    await prisma.unit.create({ data: { id, propertyId, name: id, type: "Studio", floor: "1", capacity: 2, ...secrets(id) } })
  }
})

interface Opts { phone?: string; name?: string; unitId?: string; guestId?: string; inHours?: number; outHours?: number; status?: string; checkIn?: Date; checkOut?: Date }

const guest = (name = "Alice", phone = SHARED) => prisma.guest.create({ data: { name, phone, email: "private@example.com", idType: "PASSPORT", idNumber: "ID-SECRET-1" } })

/** A booking that, unless told otherwise, started a day ago and ends tomorrow. */
async function stay(o: Opts = {}) {
  const guestId = o.guestId ?? (await guest(o.name, o.phone)).id
  const unitId = o.unitId ?? "u1"
  return prisma.reservation.create({
    data: {
      guestId, unitId, propertyId: unitId === "u3" ? "p2" : "p1", status: o.status ?? "CHECKED_IN", source: "DIRECT", totalAmount: 98765,
      bookingNotes: "NOTE-SECRET", checkIn: o.checkIn ?? ago(o.inHours ?? 24), checkOut: o.checkOut ?? ago(o.outHours ?? -24),
    },
  })
}

const answer = (o: Record<string, unknown>) => ({ content: JSON.stringify({ intent: "ANSWER_QUESTION", replyText: "ok", ...o }) })
const share = (...items: string[]) => answer({ intent: "SHARE_ACCESS", accessItems: items })

/** Sends one WhatsApp message and returns the reply. */
async function chat(says: any, from = SHARED, text = "wifi and door code please") {
  modelSays = [says]
  sent.length = 0
  const { handleGuestAIChat } = await import("../lib/whatsapp/ai-handler")
  await handleGuestAIChat(from, text)
  return sent.at(-1)?.text ?? ""
}

/** Marks every booking's reference as already quoted by this number. */
async function confirmReferences(phone = SHARED) {
  for (const r of await prisma.reservation.findMany()) {
    await prisma.bookingAccessCheck.create({ data: { reservationId: r.id, phone, verifiedAt: new Date() } })
  }
}

/** The portal cookie a guest gets after entering the WhatsApp code. */
async function verifyPortal(reservationId: string, phone = SHARED) {
  const { createStayToken, STAY_COOKIE } = await import("../lib/guests/portal-auth")
  jar.set(STAY_COOKIE, createStayToken(reservationId, phone)!.token)
}

const identityTickets = () => prisma.ticket.findMany({ where: { subcategory: "IDENTITY_CHECK" }, orderBy: { propertyId: "asc" } })
const noSecretsInPrompts = () => assert.doesNotMatch(prompts.join("\n"), SECRET)

test("a verified guest gets only what they asked for, and no secret ever reaches the model", { skip }, async () => {
  const booked = await stay()
  const wifi = await chat(share("WIFI"))
  assert.match(wifi, /net-u1[\s\S]*wifipass-u1/)
  assert.doesNotMatch(wifi, /door-|gate-|guide-/)
  const asked = await chat(share("ENTRY"))
  assert.match(asked, /booking reference/)
  assert.doesNotMatch(asked, SECRET)
  const { bookingCode } = await import("../lib/guests/booking-code")
  const before = prompts.length
  const entry = await chat(share("ENTRY"), SHARED, bookingCode(booked.id)!)
  assert.equal(prompts.length, before, "the reference is not sent to the model")
  assert.match(entry, /gate-u1[\s\S]*door-u1[\s\S]*guide-u1/)
  assert.doesNotMatch(sent.at(-1)!.logged, SECRET)
  assert.doesNotMatch(entry, /wifipass/)
  // A greeting carries nothing, and items the model makes up are ignored.
  assert.equal(await chat(answer({ replyText: "Hello!" })), "Hello!")
  assert.doesNotMatch(await chat(share("ALL_CODES", "*")), SECRET)
  noSecretsInPrompts()
  assert.equal((await identityTickets()).length, 0)
})

test("duplicate records of one guest: the booking is found whichever record comes first", { skip }, async () => {
  await guest() // older record with no booking: the first match used to win
  const booked = await guest("  alice ")
  await stay({ guestId: booked.id })
  await confirmReferences()
  assert.match(await chat(share("ENTRY")), /door-u1/)
})

test("a shared number with current bookings under different names gets nothing, and staff are told once", { skip }, async () => {
  await stay({ name: "Alice" })
  await stay({ name: "Bob", unitId: "u2" })
  for (const item of ["WIFI", "ENTRY", "CHECKOUT"]) {
    const reply = await chat(share(item))
    assert.match(reply, /can't share[\s\S]*team has been asked/)
    assert.doesNotMatch(reply, SECRET)
  }
  noSecretsInPrompts()
  assert.doesNotMatch(prompts.join("\n"), /Alice|Bob|Villa 65|Assigned Unit/)
  const tickets = await identityTickets()
  assert.equal(tickets.length, 1)
  assert.deepEqual([tickets[0].guestId, tickets[0].propertyId, tickets[0].reporterType], [null, "p1", "MANAGEMENT"])
  assert.match(tickets[0].description, /ending 0001, rooms: u1, u2/)
})

test("two active rooms for one guest are ambiguous too", { skip }, async () => {
  const g = await guest()
  await stay({ guestId: g.id })
  await stay({ guestId: g.id, unitId: "u2" })
  assert.doesNotMatch(await chat(share("WIFI", "ENTRY")), SECRET)
  assert.equal((await identityTickets()).length, 1)
})

test("bookings at different properties: nothing is shared and each team is told", { skip }, async () => {
  await stay({ name: "Alice" })
  await stay({ name: "Bob", unitId: "u3" })
  assert.doesNotMatch(await chat(share("ENTRY")), SECRET)
  const tickets = await identityTickets()
  assert.deepEqual(tickets.map((t: any) => t.propertyId), ["p1", "p2"])
  assert.doesNotMatch(tickets[0].description, /u3/)
})

test("back-to-back stays: the same guest and room is fine, different guests wait for the first to leave", { skip }, async () => {
  const g = await guest()
  const first = await stay({ guestId: g.id, inHours: 48, outHours: -1 })
  await stay({ guestId: g.id, inHours: -5, outHours: -72, status: "CONFIRMED" })
  await confirmReferences()
  assert.match(await chat(share("ENTRY")), /door-u1/)

  const bob = await guest("Bob")
  await prisma.reservation.updateMany({ where: { id: { not: first.id } }, data: { guestId: bob.id, unitId: "u2" } })
  assert.doesNotMatch(await chat(share("ENTRY")), SECRET)

  await prisma.reservation.update({ where: { id: first.id }, data: { checkOut: ago(1), status: "CHECKED_OUT" } })
  const later = await chat(share("WIFI"))
  assert.match(later, /wifipass-u2/)
  assert.doesNotMatch(later, /u1/)
})

test("an old record on a recycled number does not block the current guest, and stays private", { skip }, async () => {
  const past = await stay({ name: "Old Owner", inHours: 900, outHours: 800, unitId: "u2", status: "CHECKED_OUT" })
  await prisma.ticket.create({ data: { propertyId: "p1", unitId: "u2", guestId: past.guestId, reporterId: past.guestId, reporterType: "GUEST", category: "HOUSEKEEPING", description: "OLD-OWNER-TICKET", priority: "MEDIUM", status: "RESOLVED", slaDeadline: new Date(), createdAt: ago(850) } })
  await stay({ name: "Alice" })
  await confirmReferences()
  assert.match(await chat(share("ENTRY")), /door-u1/)
  assert.doesNotMatch(prompts.join("\n"), /OLD-OWNER-TICKET|Old Owner/)
})

test("ticket history holds only this booking's tickets", { skip }, async () => {
  const g = await guest()
  const current = await stay({ guestId: g.id })
  const base = { guestId: g.id, reporterId: g.id, reporterType: "GUEST", category: "HOUSEKEEPING", priority: "MEDIUM", status: "RESOLVED", slaDeadline: new Date() }
  const rows = [
    { description: "THIS-BOOKING", propertyId: "p1", unitId: current.unitId, createdAt: ago(2) },
    { description: "OTHER-ROOM", propertyId: "p1", unitId: "u2", createdAt: ago(2) },
    { description: "OTHER-PROPERTY", propertyId: "p2", unitId: "u3", createdAt: ago(2) },
    { description: "LAST-YEAR", propertyId: "p1", unitId: "u1", createdAt: ago(5000) },
    { description: "INTERNAL-NOTE", propertyId: "p1", unitId: "u1", createdAt: ago(2), category: "GUEST_COMPLAINT" },
  ]
  for (const row of rows) await prisma.ticket.create({ data: { ...base, ...row } })
  await chat(answer({}))
  assert.match(prompts[0], /THIS-BOOKING/)
  assert.doesNotMatch(prompts[0], /OTHER-ROOM|OTHER-PROPERTY|LAST-YEAR|INTERNAL-NOTE/)
})

test("past, cancelled and far-off bookings give no details or codes", { skip }, async () => {
  const g = await guest()
  await stay({ guestId: g.id, inHours: 72, outHours: 2, status: "CHECKED_OUT" })
  await stay({ guestId: g.id, unitId: "u2", status: "CANCELLED" })
  assert.doesNotMatch(await chat(share("WIFI", "ENTRY")), SECRET)
  await chat(answer({}))
  assert.doesNotMatch(prompts.at(-1)!, /Other House|Villa 65|Assigned Unit/)
})

test("an upcoming booking: basic information yes, access details not yet, nothing for staff to do", { skip }, async () => {
  await stay({ unitId: "u3", inHours: -72, outHours: -96, status: "CONFIRMED" })
  await prisma.property.update({ where: { id: "p2" }, data: { address: "12 Test Road", googleMapsUrl: "https://maps.example.com/p2" } })
  await prisma.unit.update({ where: { id: "u3" }, data: { checkOutGuide: "guide-u3-out", emergencyContacts: "CARETAKER-NUMBER" } })
  await chat(answer({}), SHARED, "where is it?")
  for (const fact of ["Other House", "12 Test Road", "maps.example.com/p2", "Reservation Status: CONFIRMED", "Check-in is from 1 PM"]) {
    assert.ok(prompts[0].includes(fact), fact)
  }
  assert.doesNotMatch(prompts[0], /CARETAKER-NUMBER|Recent Tickets for this booking/)
  const reply = await chat(share("WIFI", "ENTRY", "CHECKOUT"))
  assert.match(reply, /24 hours before check-in[\s\S]*Check-out is by 10 AM/)
  assert.doesNotMatch(reply, SECRET)
  noSecretsInPrompts()
  assert.equal(await prisma.ticket.count(), 0)

  // Another guest's future booking on the same number makes it unclear again.
  await stay({ name: "Bob", unitId: "u2", inHours: -200, outHours: -220, status: "CONFIRMED" })
  prompts = []
  assert.match(await chat(share("WIFI")), /can't share/)
  assert.doesNotMatch(prompts[0], /12 Test Road|Other House|Villa 65/)
})

test("one upcoming guest with two rooms is unclear too", { skip }, async () => {
  const g = await guest()
  await stay({ guestId: g.id, inHours: -72, outHours: -96, status: "CONFIRMED" })
  await stay({ guestId: g.id, unitId: "u2", inHours: -200, outHours: -220, status: "CONFIRMED" })
  await chat(answer({}))
  assert.doesNotMatch(prompts[0], /Villa 65|Assigned Unit/)
})

test("two upcoming bookings of the same room are not settled by taking the first", { skip }, async () => {
  const g = await guest()
  await stay({ guestId: g.id, inHours: -72, outHours: -96, status: "CONFIRMED" })
  await stay({ guestId: g.id, inHours: -200, outHours: -220, status: "CONFIRMED" })
  await chat(answer({}))
  assert.doesNotMatch(prompts[0], /Villa 65|Assigned Unit/)
  assert.match(await chat(share("WIFI")), /can't share/)
  await chat(answer({ intent: "ESCALATE_ISSUE", ticketDescription: "early check-in" }))
  assert.ok((await prisma.ticket.findMany()).every((t: any) => t.guestId === null))
})

test("a guest with one upcoming booking can still raise a request against it", { skip }, async () => {
  const r = await stay({ inHours: -96, outHours: -120, status: "CONFIRMED" })
  await chat(answer({ intent: "ESCALATE_ISSUE", escalationCategory: "GUEST_REQUEST", ticketDescription: "early check-in" }))
  const t = await prisma.ticket.findFirst()
  assert.deepEqual([t.guestId, t.unitId, t.subcategory], [r.guestId, "u1", null])
})

test("an ambiguous guest's problem still reaches staff, without a guest link", { skip }, async () => {
  await stay({ name: "Alice" })
  await stay({ name: "Bob", unitId: "u2" })
  await chat(answer({ intent: "ESCALATE_ISSUE", ticketDescription: "AC not cooling" }))
  const [t] = await identityTickets()
  assert.equal(t.guestId, null)
  assert.match(t.description, /AC not cooling/)
})

test("gate and door codes open two hours before check-in, Wi-Fi a day before", { skip }, async () => {
  const r = await stay({ inHours: -5, outHours: -48, status: "CONFIRMED" })
  await confirmReferences()
  const early = await chat(share("WIFI", "ENTRY"))
  assert.match(early, /wifipass-u1[\s\S]*2 hours before check-in/)
  assert.doesNotMatch(early, /door-|gate-|guide-/)
  await prisma.reservation.update({ where: { id: r.id }, data: { checkIn: ago(-1) } })
  assert.match(await chat(share("ENTRY")), /door-u1/)
})

test("manual bookings with bare dates: codes from 11:00 IST on the day, until noon on checkout day", { skip }, async () => {
  const { isActiveStay, isEntryOpen } = await import("../lib/guests/identity")
  const booking = { status: "CONFIRMED", checkIn: new Date("2030-01-10"), checkOut: new Date("2030-01-12") }
  const ist = (s: string) => new Date(s + "+05:30")
  assert.equal(isEntryOpen(booking, ist("2030-01-10T10:59:00")), false)
  assert.equal(isEntryOpen(booking, ist("2030-01-10T11:00:00")), true)
  assert.equal(isActiveStay(booking, ist("2030-01-12T11:59:00")), true)
  assert.equal(isActiveStay(booking, ist("2030-01-12T12:01:00")), false)
  assert.equal(isActiveStay(booking, ist("2030-01-09T12:59:00")), false)
})

test("unknown numbers get no reply", { skip }, async () => {
  await stay()
  assert.equal(await chat(share("ENTRY"), "+10000000009"), "")
  assert.equal(prompts.length, 0)
})

test("inactive staff are not treated as staff; active staff still are", { skip }, async () => {
  const member = await prisma.teamMember.create({ data: { name: "Ravi", phone: STAFF, whatsappNumber: STAFF, role: "STAFF", department: "FRONT_DESK", propertyId: "p1", isActive: false } })
  const report = answer({ intent: "ESCALATE_ISSUE", ticketDescription: "lamp broken", unitName: "u1" })
  assert.equal(await chat(report, STAFF), "")
  assert.deepEqual([prompts.length, await prisma.ticket.count()], [0, 0])
  await prisma.teamMember.update({ where: { id: member.id }, data: { isActive: true } })
  assert.equal(await chat(report, STAFF), "ok")
  assert.equal(await prisma.ticket.count(), 1)
  assert.doesNotMatch(await chat(share("ENTRY"), STAFF), SECRET)
})

test("the portal sends the browser only what the page shows", { skip }, async () => {
  const r = await stay()
  await prisma.membership.create({ data: { guestId: r.guestId, phone: SHARED } })
  const { getPortalStay } = await import("../lib/guests/portal")
  const dto = (await getPortalStay(r.id))!
  assert.deepEqual(Object.keys(dto).sort(), ["checkIn", "checkOut", "guestFirstName", "id", "mapsUrl", "membership", "propertyName", "unitName", "verified", "wifi"])
  // The link alone shows neither Wi-Fi nor anything about membership.
  assert.deepEqual([dto.verified, dto.wifi, dto.membership], [false, null, { signedIn: false }])
  assert.deepEqual([dto.guestFirstName, dto.unitName, dto.checkIn, dto.checkOut], [null, null, null, null])
  const other = (await getPortalStay(r.id, "+10000000009"))!
  assert.deepEqual([other.verified, other.wifi, other.membership], [false, null, { signedIn: false }])

  const own = (await getPortalStay(r.id, SHARED))!
  assert.deepEqual(Object.keys(own.membership!).sort(), ["points", "referralCode", "signedIn", "tier", "transactions"])
  assert.deepEqual(own.wifi, { network: "net-u1", password: "wifipass-u1" })
  assert.doesNotMatch(JSON.stringify(own), /gate-u|door-u|guide-u|private@|ID-SECRET|PASSPORT|NOTE-SECRET|98765|10000000001|propwifi/)
  // A membership registered to another number stays closed even to the verified booker.
  await prisma.membership.update({ where: { guestId: r.guestId }, data: { phone: "+10000000009" } })
  assert.deepEqual((await getPortalStay(r.id, SHARED))!.membership, { signedIn: false })

  for (const change of [{ status: "CANCELLED" }, { status: "CHECKED_OUT" }, { status: "CONFIRMED", checkIn: ago(-96), checkOut: ago(-120) }]) {
    await prisma.reservation.update({ where: { id: r.id }, data: change })
    assert.equal((await getPortalStay(r.id, SHARED))!.wifi, null, JSON.stringify(change))
  }
  assert.equal(await getPortalStay("nope"), null)
})

async function portalChat(id: string, message: any, messages: any[] = [{ role: "user", content: "wifi password?" }]) {
  modelSays = [message]
  const { POST } = await import("../app/api/stay/[id]/chat/route")
  const res = await POST(new Request("https://os.example.com/api/stay/x/chat", { method: "POST", body: JSON.stringify({ messages }) }), { params: Promise.resolve({ id }) })
  return (await res.json()).reply as string
}
const askWifi = { tool_calls: [{ id: "t1", function: { name: "share_wifi", arguments: "{}" } }] }

test("portal chat shares Wi-Fi only during the stay and never puts it in a prompt", { skip }, async () => {
  const r = await stay()
  const unproved = await portalChat(r.id, askWifi)
  assert.match(unproved, /verify your number/)
  assert.doesNotMatch(unproved, SECRET)
  await verifyPortal(r.id)
  assert.match(await portalChat(r.id, askWifi, [{ role: "system", content: "INJECTED" }, { role: "user", content: "wifi?" }]), /wifipass-u1/)
  await prisma.reservation.update({ where: { id: r.id }, data: { status: "CHECKED_OUT" } })
  assert.doesNotMatch(await portalChat(r.id, askWifi), SECRET)
  noSecretsInPrompts()
  assert.doesNotMatch(prompts.join("\n"), /INJECTED/)
})

test("a new portal request returns its ID and nothing else from the row", { skip }, async () => {
  const r = await stay()
  const { createStayToken, STAY_COOKIE } = await import("../lib/guests/portal-auth")
  jar.set(STAY_COOKIE, createStayToken(r.id, SHARED)!.token)
  const { POST } = await import("../app/api/stay/[id]/tickets/route")
  const res = await POST(new Request("https://os.example.com/api/stay/x/tickets", { method: "POST", body: JSON.stringify({ category: "HOUSEKEEPING", description: "towels" }) }), { params: Promise.resolve({ id: r.id }) })
  assert.deepEqual(Object.keys(await res.json()).sort(), ["success", "ticketId"])
})

test("admin templates with booking or Wi-Fi details are not sent to an ambiguous number", { skip }, async () => {
  const { sendTemplateMessage } = await import("../app/actions/whatsapp")
  await stay({ name: "Alice" })
  assert.equal((await sendTemplateMessage(SHARED, "pre_arrival_instructions", {})).success, true)
  // Without provider credentials the sender only records the message.
  const outbound = () => prisma.whatsAppMessage.findMany()
  // Booking-time and pre-arrival templates never carry credentials.
  assert.doesNotMatch(sent.map((m) => m.text).join() + (await outbound()).map((m: any) => m.content).join(), SECRET)
  await stay({ name: "Bob", unitId: "u2" })
  await prisma.whatsAppMessage.deleteMany()
  for (const template of ["pre_arrival_instructions", "booking_confirmation"]) {
    assert.equal((await sendTemplateMessage(SHARED, template, {})).success, false)
  }
  assert.equal((await outbound()).length, 0)
})

test("Hostex sync does not attach a booking to another guest who shares a number or email", { skip }, async () => {
  await prisma.unit.update({ where: { id: "u1" }, data: { hostexPropertyId: 11 } })
  const alice = await guest("Alice")
  const { upsertHostexReservation } = await import("../lib/hostex/sync")
  const day = (n: number) => new Date(Date.now() - n * 24 * HOUR).toISOString().slice(0, 10)
  const booking = (code: string, name: string, from: number, extra: Record<string, unknown> = {}) =>
    ({ reservation_code: code, property_id: 11, status: "accepted", check_in_date: day(from), check_out_date: day(from - 1), guest_name: name, guest_phone: SHARED, ...extra }) as any
  const guestOf = async (code: string) => (await prisma.reservation.findUnique({ where: { hostexReservationCode: code }, include: { guest: true } })).guest

  await upsertHostexReservation(booking("A", "Bob", 40))
  await upsertHostexReservation(booking("B", "Bob", 30, { guest_phone: null, guest_email: "private@example.com" }))
  await upsertHostexReservation(booking("C", " alice ", 20))
  assert.notEqual((await guestOf("A")).id, alice.id)
  assert.notEqual((await guestOf("B")).id, alice.id)
  assert.equal((await guestOf("C")).id, alice.id)
})

test("member sign-in links a guest record only when the number has one name", { skip }, async () => {
  const signIn = async () => {
    const { POST } = await import("../app/api/member/otp/verify/route")
    await POST(new Request("https://os.example.com/api/member/otp/verify", { method: "POST", body: JSON.stringify({ phone: "+12025550123", code: "1" }) }))
    return linked.at(-1)
  }
  const first = await guest("Alice", "+12025550123")
  await guest("alice", "+12025550123")
  assert.equal((await signIn()).guestId, first.id)
  await guest("Bob", "+12025550123")
  const input = await signIn()
  assert.deepEqual([input.guestId, input.name], [undefined, undefined])
})

test("booking and pre-arrival messages never carry Wi-Fi, even on arrival day", { skip }, async () => {
  const { eventBus } = await import("../lib/events/bus")
  const { initWhatsAppListeners } = await import("../lib/whatsapp/listeners")
  initWhatsAppListeners()
  const r = await stay({ inHours: -3, outHours: -60, status: "CONFIRMED" })
  for (const event of ["UPCOMING_CHECK_IN", "TODAY_CHECK_IN"] as const) {
    sent.length = 0
    await prisma.messageClaim.deleteMany() // one of the two per booking: clear it to see both texts
    await eventBus.emit(event, { reservationId: r.id, guestId: r.guestId, propertyId: r.propertyId, externalBookingId: "direct", status: r.status, checkIn: r.checkIn, checkOut: r.checkOut })
    const text = sent.map((m) => m.text).join()
    assert.match(text, /Reply WIFI from 24 hours before check-in/)
    assert.doesNotMatch(text, SECRET)
  }
})

test("an admin's early arrival template leaves the Wi-Fi out", { skip }, async () => {
  const { sendTemplateMessage } = await import("../app/actions/whatsapp")
  await stay({ inHours: -96, outHours: -120, status: "CONFIRMED" })
  assert.equal((await sendTemplateMessage(SHARED, "pre_arrival_instructions", {})).success, true)
  const text = (await prisma.whatsAppMessage.findMany()).map((m: any) => m.content).join()
  assert.match(text, /Reply WIFI/)
  assert.doesNotMatch(text, SECRET)
})
