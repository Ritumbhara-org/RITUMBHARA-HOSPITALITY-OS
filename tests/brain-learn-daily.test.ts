// The daily learning run: which chats, whose words, and that nothing is approved by itself. Invented chats.
import { test, mock, before } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { pairsFrom } from "../lib/brain/learn"

const mod = (p: string) => pathToFileURL(path.join(path.resolve(__dirname, ".."), p)).href
const m = (direction: string, body: string, senderName: string | null = null) => ({ conversationId: "c", direction, body, senderName })

test("people teach, machines do not", () => {
  const q = m("INBOUND", "Is there parking for a car?")
  assert.deepEqual(pairsFrom([q, m("OUTBOUND", "Yes, in the basement.", "HostGPT")]), [])
  assert.deepEqual(pairsFrom([q, m("OUTBOUND", "Please call our manager.", "Auto reply")]), [])
  assert.deepEqual(pairsFrom([q, m("OUTBOUND", "Let me check with my team.", "HostGPT"), m("OUTBOUND", "Yes, near the gate.", "Host")]), [{ q: "Is there parking for a car?", a: "Yes, near the gate." }])
})

const s = { calls: [] as unknown[][], notes: [] as { title: string; body: string; href: string | null }[], fail: "" }
let daily: typeof import("../lib/brain/learn-daily")
before(async () => {
  mock.module(mod("lib/brain/learn.ts"), { namedExports: { learnFromMessages: async (unitId: string, _ask: unknown, chats: unknown) => { s.calls.push([unitId, chats]); if (unitId === s.fail) throw new Error("x"); return { proposed: unitId === "u1" ? 2 : 0, read: 3 } } } })
  mock.module(mod("lib/hostex/sync.ts"), { namedExports: { HOSTEX_THREAD_PREFIX: "hostex:" } })
  mock.module(mod("lib/notifications/service.ts"), { namedExports: { notifyAdmin: async (d: never) => { s.notes.push(d) } } })
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: {
    inboxConversation: { findMany: async () => [{ id: "a", reservation: { unitId: "u1" } }, { id: "b", reservation: null }, { id: "c", reservation: null }, { id: "d", reservation: { unitId: "u1" } }] },
    autoReply: { findMany: async () => [{ conversationId: "b", unitId: "u2" }] },
    unit: { findMany: async () => [{ name: "Studio 1" }] },
  } } })
  mock.method(console, "error", () => {})
  daily = await import("../lib/brain/learn-daily")
})

test("each unit reads only its new chats; the admin is told once; a failure or the time limit stops nothing else", async () => {
  const now = new Date("2027-02-10T15:35:00Z")
  const since = new Date("2027-02-08T15:35:00Z")
  assert.deepEqual(await daily.learnDaily({ deadline: Date.now() + 9e5, now }), { units: 2, proposed: 2, failed: 0, skipped: 0 })
  assert.deepEqual(s.calls, [["u1", { ids: ["a", "d"], since }], ["u2", { ids: ["b"], since }]])
  assert.deepEqual([s.notes.length, s.notes[0].title, s.notes[0].href], [1, "2 new facts for the AI Brain", "/brains"])
  s.fail = "u1"
  assert.deepEqual(await daily.learnDaily({ deadline: Date.now() + 9e5, now }), { units: 1, proposed: 0, failed: 1, skipped: 0 })
  assert.equal(s.notes.length, 1, "nothing learned, nobody disturbed")
  assert.equal((await daily.learnDaily({ deadline: 0, now })).skipped, 2)
})
