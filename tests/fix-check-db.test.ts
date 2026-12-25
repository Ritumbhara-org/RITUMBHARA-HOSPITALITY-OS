// "Is it fixed?" against a real PostgreSQL database. Only outbound sending and the model are faked.
// Same scratch database and rules as ticket-ownership-db.test.ts: the tests TRUNCATE tables.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */
import { test, mock, before, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const DB_URL = process.env.TICKET_TEST_DATABASE_URL || process.env.FEEDBACK_TEST_DATABASE_URL || ""
const skip = !DB_URL && "no scratch database URL set"
const TABLES = ["MessageClaim", "TicketAuditLog", "Ticket", "AdminNotification", "WhatsAppMessage", "TeamMember", "Reservation", "Guest", "Unit", "Property"]
const HOUR = 3600000
const ago = (hours: number) => new Date(Date.now() - hours * HOUR)
const ALICE = "+10000000001"
const BOB = "+10000000002"
const STAFF = "+10000000003"

let prisma: any
let modelCalls = 0
let textFails = false

before(async () => {
  if (skip) return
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
  mock.module(mod("lib/ai/groq.ts"), {
    namedExports: { ai: { chat: { completions: { create: async () => { modelCalls++; return { choices: [{ message: { content: JSON.stringify({ intent: "ANSWER_QUESTION", replyText: "Hello!" }) } }] } } } } } },
  })
  mock.module(mod("lib/whatsapp/client.ts"), {
    namedExports: {
      sendWhatsAppMessage: async (to: string, messageType: string, content: string, templateName?: string, relatedEntityType?: string, relatedEntityId?: string) => {
        const status = textFails && messageType === "text" ? "FAILED" : "DELIVERED"
        await prisma.whatsAppMessage.create({ data: { direction: "OUTBOUND", from: "OS", to, messageType, content, templateName, status, relatedEntityType, relatedEntityId } })
        return { success: status !== "FAILED", status }
      },
    },
  })
})

after(async () => { await prisma?.$disconnect() })

beforeEach(async () => {
  if (skip) return
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`)
  modelCalls = 0
  textFails = false
  await prisma.property.create({ data: { id: "p1", name: "Villa", slug: "p1", address: "a", city: "c", state: "s", country: "IN", phone: "1", email: "a@b.c", timezone: "Asia/Kolkata" } })
  await prisma.unit.create({ data: { id: "u1", propertyId: "p1", name: "204", type: "Studio", floor: "2", capacity: 2 } })
  await prisma.teamMember.create({ data: { id: "s1", name: "Ravi", phone: STAFF, whatsappNumber: STAFF, role: "STAFF", department: "Housekeeping", propertyId: "p1" } })
  for (const [id, name, phone] of [["g1", "Alice", ALICE], ["g2", "Bob", BOB]]) await prisma.guest.create({ data: { id, name, phone } })
  await prisma.reservation.create({ data: { guestId: "g1", unitId: "u1", propertyId: "p1", status: "CHECKED_IN", source: "DIRECT", totalAmount: 1, checkIn: ago(24), checkOut: ago(-24) } })
})

const wrote = (hours: number, from = "whatsapp:" + ALICE) =>
  prisma.whatsAppMessage.create({ data: { direction: "INBOUND", from, to: "OS", messageType: "text", content: "AC is not cooling", status: "RECEIVED", createdAt: ago(hours) } })
const ticket = (over: Record<string, unknown> = {}) =>
  prisma.ticket.create({ data: { propertyId: "p1", unitId: "u1", guestId: "g1", reporterId: "g1", reporterType: "GUEST", category: "MAINTENANCE", description: "AC not cooling", priority: "MEDIUM", status: "ACKNOWLEDGED", assignedToId: "s1", slaDeadline: new Date(), ...over } })
const staffDone = async () => {
  const { handleWhatsAppAction } = await import("../lib/whatsapp/action-handler")
  return handleWhatsAppAction(STAFF, "DONE", null)
}
const say = async (text: string, from = "whatsapp:" + ALICE) => {
  const { handleGuestAIChat } = await import("../lib/whatsapp/ai-handler")
  return handleGuestAIChat(from, text)
}
const now = (id: string) => prisma.ticket.findUnique({ where: { id } })
const out = (to = ALICE) => prisma.whatsAppMessage.findMany({ where: { direction: "OUTBOUND", to: { contains: to } }, orderBy: { createdAt: "asc" } })

test("DONE asks the guest, and YES closes the ticket", { skip }, async () => {
  await wrote(1)
  const t = await ticket()
  await staffDone()
  const [asked, ...more] = await out()
  assert.match(asked.content, /Is it fixed\? Reply YES or NO/)
  assert.deepEqual([more.length, (await now(t.id)).status], [0, "RESOLVED"])
  await say("Yes")
  const after = await now(t.id)
  assert.equal(after.status, "CLOSED")
  assert.ok(after.closedAt)
  const log = await prisma.ticketAuditLog.findFirst({ where: { action: "GUEST_CONFIRMED_FIXED" } })
  assert.deepEqual([log.actorType, log.actorId, modelCalls], ["GUEST", "g1", 0])
  // A second YES answers nothing: it is ordinary chat.
  await say("Yes")
  assert.equal(modelCalls, 1)
})

test("NO reopens it, tells the assignee, and the next DONE asks again", { skip }, async () => {
  await wrote(1)
  const t = await ticket()
  await staffDone()
  await say("no")
  const after = await now(t.id)
  assert.deepEqual([after.status, after.resolvedAt, after.assignedToId], ["REOPENED", null, "s1"])
  assert.match((await out(STAFF)).at(-1).content, /TICKET REOPENED/)
  await staffDone()
  assert.match((await out()).at(-1).content, /Is it fixed\?/)
  await say("haan")
  assert.equal((await now(t.id)).status, "CLOSED")
})

test("outside the 24-hour window, or when the text fails, the template goes out and nothing is asked", { skip }, async () => {
  await wrote(24)
  await wrote(1, "whatsapp:" + BOB)
  const t = await ticket()
  await staffDone()
  let sent = await out()
  assert.deepEqual(sent.map((m: any) => m.templateName), ["ticket_resolved"])
  await say("yes")
  assert.deepEqual([(await now(t.id)).status, modelCalls], ["RESOLVED", 1])

  await prisma.whatsAppMessage.deleteMany({})
  await wrote(1)
  textFails = true
  await ticket()
  await staffDone()
  sent = await out()
  assert.deepEqual(sent.map((m: any) => [m.templateName, m.status]), [[null, "FAILED"], ["ticket_resolved", "DELIVERED"]])
})

test("a YES that is not an answer to the question changes nothing", { skip }, async () => {
  await wrote(1)
  const t = await ticket()
  await staffDone()
  await say("yes", "whatsapp:" + BOB)
  assert.equal((await now(t.id)).status, "RESOLVED")
  await say("yes but the tap leaks")
  // The chat has now said something else, so a later bare YES is about that.
  await say("yes")
  assert.deepEqual([(await now(t.id)).status, modelCalls], ["RESOLVED", 3])
})

test("complaints are never asked about, and parallel answers settle it once", { skip }, async () => {
  await wrote(1)
  await ticket({ category: "GUEST_COMPLAINT" })
  await staffDone()
  assert.equal((await out()).length, 0)
  const t = await ticket()
  await staffDone()
  await Promise.all([say("yes"), say("yes"), say("yes")])
  assert.equal((await now(t.id)).status, "CLOSED")
  assert.equal(await prisma.ticketAuditLog.count({ where: { action: "GUEST_CONFIRMED_FIXED" } }), 1)
})
