// The two places a guest can ask to reopen a ticket, run for real with the database and model mocked: neither may
// touch an internal complaint ticket or someone else's. These run without a database; the full ownership cases are
// in ticket-ownership-db.test.ts.
// Run with: node --import tsx --experimental-test-module-mocks --test "tests/**/*.test.ts"
import { test, mock } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href

type Ticket = { id: string; category: string; subcategory?: string | null; status: string; description: string; propertyId: string; unitId: string; guestId: string; createdAt: Date }
const ticket = (id: string, category: string, over: Partial<Ticket> = {}): Ticket => ({ id, category, status: "RESOLVED", description: "d", propertyId: "p1", unitId: "u1", guestId: "g1", createdAt: new Date(), ...over })

const state = { tickets: [] as Ticket[], updated: [] as string[], audited: [] as string[], modelSays: [] as unknown[] }
const guest = { id: "g1", name: "Test Guest", phone: "+10000000000" }
const stay = { id: "r1", guestId: "g1", unitId: "u1", propertyId: "p1", checkIn: new Date(), checkOut: new Date(), status: "CHECKED_IN", guest, unit: { name: "101", propertyId: "p1", type: "ROOM", property: { name: "P", city: "C" } } }

mock.module(mod("lib/prisma.ts"), {
  namedExports: {
    prisma: {
      reservation: { findUnique: async () => stay, findFirst: async () => stay, findMany: async () => [stay] },
      guest: { findMany: async () => [guest] },
      teamMember: { findMany: async () => [] },
      ticket: {
        findMany: async () => state.tickets, // newest first
        findUnique: async ({ where }: { where: { id: string } }) => state.tickets.find((t) => t.id === where.id) ?? null,
        update: async ({ where }: { where: { id: string } }) => { state.updated.push(where.id); return {} },
      },
      ticketAuditLog: { create: async ({ data }: { data: { ticketId: string } }) => { state.audited.push(data.ticketId); return {} } },
    },
  },
})
mock.module(mod("lib/ai/groq.ts"), {
  namedExports: { ai: { chat: { completions: { create: async () => ({ choices: [{ message: state.modelSays.shift() }] }) } } } },
})
mock.module(mod("lib/events/bus.ts"), { namedExports: { eventBus: { emit: async () => {}, on: () => {} } } })
mock.module(mod("lib/whatsapp/client.ts"), { namedExports: { sendWhatsAppMessage: async () => ({}) } })
mock.module(mod("lib/operations/round-robin.ts"), { namedExports: { assignTicketRoundRobin: async () => {} } })

// Reopening from the portal needs a verified session: stand one in, so this stays a test of which ticket is picked.
mock.module(mod("lib/guests/portal-auth.ts"), { namedExports: { stayViewer: async () => guest.phone, isPortalOpen: () => true } })

function reset(tickets: Ticket[]) {
  state.tickets = tickets
  state.updated = []
  state.audited = []
}

async function portalReopen() {
  state.modelSays = [{ tool_calls: [{ id: "t1", function: { name: "reopen_ticket", arguments: '{"reason":"still broken"}' } }] }, { content: "ok" }]
  const { POST } = await import("../app/api/stay/[id]/chat/route")
  const res = await POST(new Request("https://os.example.com/api/stay/r1/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "still broken" }] }) }), { params: Promise.resolve({ id: "r1" }) })
  assert.equal(res.status, 200)
}

async function whatsappReopen(ticketId: string) {
  state.modelSays = [{ content: JSON.stringify({ intent: "REOPEN_ISSUE", replyText: "ok", ticketId }) }]
  const { handleGuestAIChat } = await import("../lib/whatsapp/ai-handler")
  await handleGuestAIChat(guest.phone, "still not fixed")
}

const complaint = ticket("complaint", "GUEST_COMPLAINT")
const relabelled = ticket("relabelled", "MAINTENANCE", { subcategory: "FEEDBACK: ROOM" })
const towels = ticket("towels", "HOUSEKEEPING")

test("portal chat skips newer internal tickets and reopens the guest's own request", async () => {
  reset([complaint, relabelled, towels])
  await portalReopen()
  assert.deepEqual([state.updated, state.audited], [["towels"], ["towels"]])
})

test("portal chat with only internal tickets changes nothing", async () => {
  reset([complaint, relabelled])
  await portalReopen()
  assert.deepEqual([state.updated, state.audited], [[], []])
})

test("WhatsApp chat refuses an internal ticket ID returned by the model, and still reopens a normal one", async () => {
  reset([complaint, relabelled, towels])
  await whatsappReopen("complaint")
  await whatsappReopen("relabelled")
  assert.deepEqual(state.updated, [])
  await whatsappReopen("towels")
  assert.deepEqual(state.updated, ["towels"])
})

test("neither chat reopens another guest's ticket", async () => {
  reset([ticket("theirs", "HOUSEKEEPING", { guestId: "g2" })])
  await whatsappReopen("theirs")
  await portalReopen()
  assert.deepEqual([state.updated, state.audited], [[], []])
})
