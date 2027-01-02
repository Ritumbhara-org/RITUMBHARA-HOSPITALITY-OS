// Unit brains: only approved facts, no invented numbers, no codes, nothing on danger, and honest gaps.
import { test, mock, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { checkDraft, numbersIn, scrub } from "../lib/brain/check"
import { ideasFrom } from "../lib/brain/ideas"
import { topicOf } from "../lib/brain/topics"

const mod = (p: string) => pathToFileURL(path.join(path.resolve(__dirname, ".."), p)).href
interface FactRowT { id: string; unitId: string | null; propertyId: string | null; topic: string; text: string; audience: string; status: string }
const UNIT = { id: "u1", name: "Studio 1210", type: "Studio", floor: "12", capacity: 2, amenities: [], googleMapsUrl: null, emergencyContacts: "Guard at gate\nGate code 4821", propertyId: "p1", wifiPassword: "Sunrise@22", gateAccessCode: "4821", doorLockCode: null, property: { id: "p1", name: "Ashadeep", address: "Jagatpura, Jaipur", city: "Jaipur", googleMapsUrl: null, wifiPassword: null } }
const s = { facts: [] as FactRowT[], log: [] as Record<string, unknown>[], created: [] as Record<string, unknown>[], conversations: [] as unknown[] }
const applies = (f: FactRowT) => f.unitId === "u1" || (!f.unitId && (f.propertyId === "p1" || !f.propertyId))
const prisma = {
  unit: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "u1" ? UNIT : null), findMany: async () => [UNIT] },
  brainFact: {
    findMany: async ({ where }: { where: { status?: unknown; audience?: string } }) => s.facts.filter((f) => applies(f) && (where.status !== "APPROVED" || f.status === "APPROVED") && (!where.audience || f.audience === where.audience)),
    createMany: async ({ data }: { data: Record<string, unknown>[] }) => { s.created.push(...data) },
    create: async ({ data }: { data: Record<string, unknown> }) => { s.created.push(data) },
  },
  brainQuestion: { create: async ({ data }: { data: Record<string, unknown> }) => { s.log.push(data); return { id: "q" + s.log.length } } },
  reservation: { findMany: async () => [{ checkIn: new Date("2027-01-04T08:30:00Z"), checkOut: new Date("2027-01-05T04:30:00Z"), status: "CONFIRMED" }] },
  ticket: { findMany: async () => [] }, housekeepingTask: { findFirst: async () => null },
  inboxConversation: { findMany: async () => s.conversations },
}
let answer: typeof import("../lib/brain/answer")
let learn: typeof import("../lib/brain/learn")
let facts: typeof import("../lib/brain/facts")
let service: typeof import("../lib/brain/service")
before(async () => {
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/ai/groq.ts"), { namedExports: { ai: { chat: { completions: { create: async () => { throw new Error("no network in tests") } } } } } })
  ;[answer, learn, facts, service] = await Promise.all([import("../lib/brain/answer"), import("../lib/brain/learn"), import("../lib/brain/facts"), import("../lib/brain/service")])
})
beforeEach(() => {
  s.facts = [
    { id: "f1", unitId: "u1", propertyId: "p1", topic: "Parking", text: "Free parking in the open area, first come first served.", audience: "GUEST", status: "APPROVED" },
    { id: "f2", unitId: null, propertyId: null, topic: "Parties and noise", text: "Quiet hours are 10 PM to 8 AM.", audience: "GUEST", status: "APPROVED" },
    { id: "f3", unitId: "u1", propertyId: "p1", topic: "Pool", text: "The pool is open till 9 PM.", audience: "GUEST", status: "PROPOSED" },
    { id: "f4", unitId: "u1", propertyId: "p1", topic: "Other", text: "The owner visits on Sundays.", audience: "STAFF", status: "APPROVED" },
  ]
  s.log = []; s.created = []; s.conversations = []
})
const says = (known: boolean, factIds: string[], reply: string) => { const seen: { system: string; user: string }[] = []; return { seen, ask: async (i: { system: string; user: string }) => { seen.push(i); return { known, factIds, reply } } } }
const ask = (question: string, m: { ask: Parameters<typeof answer.askBrain>[1] }, audience: "GUEST" | "STAFF" = "GUEST") => answer.askBrain({ unitId: "u1", question, audience, channel: "ASK" }, m.ask)

test("a reply passes only with real sources and no new numbers, links, contacts or codes", () => {
  const F = [{ id: "a", topic: "x", text: "Parking is free. Quiet hours 10 PM to 8 AM. Deposit 1,500." }]
  const v = (reply: string, ids = ["a"], given = "") => { const r = checkDraft({ known: true, factIds: ids, reply }, F, given); return r.ok ? "ok" : r.why }
  assert.equal(v("Quiet hours are 10:00 PM to 8 AM, deposit ₹1500."), "ok")
  assert.equal(v("रात १० बजे से सुबह ८ बजे तक।"), "ok")
  assert.equal(v("Quiet hours start at 11 PM."), "new_number")
  assert.equal(v("Parking is free on 5 Jan.", ["a"], "check-in 2027-01-05"), "ok")
  assert.deepEqual([v("Parking is free.", []), v("Parking is free.", ["zz"]), v("Call +91 98765 43210"), v("See https://x.in/a"), v("The gate code is 4821"), v(" ")], ["no_source", "bad_source", "contact", "contact", "credential", "empty"])
  assert.deepEqual(numbersIn("24/7, 1,500 and 08:00"), ["24", "7", "1500", "8"])
})

test("the model sees approved facts for its audience only, never a suggestion, a staff note or a code", async () => {
  const m = says(true, ["f1"], "Yes, parking is free, first come first served.")
  const a = await ask("Is there parking?", m)
  assert.deepEqual([a.outcome, a.used.map((f) => f.id), a.topic], ["ANSWERED", ["f1"], "Parking"])
  const seen = m.seen[0].system
  assert.ok(seen.includes("Free parking") && seen.includes("Quiet hours"))
  for (const no of ["pool is open", "owner visits", "4821", "Sunrise@22"]) assert.ok(!seen.includes(no), no)
  const st = says(true, ["live-next"], "Next check-in is 4 Jan, until 5 Jan.")
  assert.equal((await ask("next check-in?", st, "STAFF")).outcome, "ANSWERED")
  assert.ok(st.seen[0].system.includes("owner visits") && !st.seen[0].system.includes("4821"))
})

test("not knowing, inventing and failing never look like an answer; each gap is saved", async () => {
  const no = await ask("Is there a pool?", says(false, [], ""))
  assert.deepEqual([no.outcome, no.reply], ["NOT_KNOWN", answer.NOT_KNOWN_REPLY])
  const made = await ask("Till when is the gate open?", says(true, ["f2"], "The gate is open till 11 PM."))
  assert.deepEqual([made.outcome, made.reply.includes("11")], ["NOT_KNOWN", false])
  assert.equal((await answer.askBrain({ unitId: "u1", question: "Parking?", audience: "GUEST", channel: "ASK" }, async () => { throw new Error("down") })).outcome, "FAILED")
  assert.deepEqual(s.log.map((l) => l.outcome), ["NOT_KNOWN", "NOT_KNOWN", "FAILED"])
})

test("danger never reaches the model", async () => {
  const m = says(true, ["f1"], "All fine!")
  const a = await ask("There is a fire in the kitchen, help!", m)
  assert.deepEqual([a.outcome, a.reply, m.seen.length], ["HELD", "", 0])
})

test("the log keeps no names, numbers, emails, booking codes or passwords", async () => {
  await answer.askBrain({ unitId: "u1", question: "I am Rohan, call 98765 43210 or r@x.in, booking HMABCDEFG2. Parking?", audience: "GUEST", channel: "INBOX", names: ["Rohan Mehta"] }, says(false, [], "").ask)
  assert.equal(s.log[0].question, "I am [name], call [contact] or [contact] booking [booking]. Parking?")
  assert.equal(scrub("wifi password is Sunrise@22"), "[hidden]")
})

test("learning keeps what the team said, and drops prices, codes, new numbers and repeats", async () => {
  const msg = (direction: string, body: string) => ({ conversationId: "c", direction, body })
  s.conversations = [{ id: "c", guestName: "Rohan", messages: [msg("INBOUND", "Is there a washing machine?"), msg("OUTBOUND", "Yes, washing machine is inside the studio"), msg("INBOUND", "And parking please?"), msg("OUTBOUND", "Yes it is free"), msg("INBOUND", "Thanks"), msg("OUTBOUND", "Welcome")] }]
  let prompt = ""
  const r = await learn.learnFromMessages("u1", async (i) => { prompt = i.user; return { facts: [
    { text: "A washing machine is inside the studio.", pair: 2 }, { text: "Free parking in the open area, first come.", pair: 1 }, { text: "The washing machine runs for 45 minutes.", pair: 2 },
    { text: "The door code is 4821.", pair: 1 }, { text: "Laundry costs Rs 100.", pair: 2 }, { text: "The balcony faces the garden.", pair: 9 }, { text: "The guest may check in early.", pair: 2 }] } })
  assert.deepEqual([r, s.created.map((f) => [f.text, f.topic, f.unitId])], [{ proposed: 1, read: 2 }, [["A washing machine is inside the studio.", "Washing machine and laundry", "u1"]]])
  assert.ok(!("status" in s.created[0]), "left at the default, which is PROPOSED")
  assert.ok(!prompt.includes("Welcome"))
})

test("a fact holding any room's password or code cannot be saved", async () => {
  const save = (text: string) => service.saveFact({ unitId: "u1", propertyId: "p1", topic: "", text, audience: "GUEST" }, "admin")
  assert.match(String(await save("Tell the guard 4821 to get the keys.")), /passwords and codes/)
  assert.match(String(await save("Wi-Fi is Sunrise@22")), /passwords and codes/)
  assert.equal(await save("The lift needs an access card from the guard."), null)
  assert.deepEqual([s.created.length, s.created[0].status, s.created[0].topic], [1, "APPROVED", "Keys and entry"])
})

test("with nothing approved the live assistants get nothing new; staff facts need one clear unit", async () => {
  s.facts = s.facts.filter((f) => f.status !== "APPROVED")
  assert.equal(await facts.guestFactLines(UNIT), "")
  assert.ok(String(await facts.staffFactLines("p1", "1210 ka next check-in kab hai")).includes("Next check-in: 4 Jan"))
  assert.ok(!String(await facts.staffFactLines("p1", "1210?")).includes("4821"))
})

test("topics work in English, Hindi and Hinglish", () => {
  assert.deepEqual(["Can we check in at 10 am?", "gaadi kaha park kare", "Are unmarried couples allowed?", "garam pani nahi aa raha", "वाई-फाई नहीं चल रहा", "thanks!"].map(topicOf),
    ["Early check-in", "Parking", "Couples and local IDs", "Hot water", "Wi-Fi", "Other"])
})

test("ideas need enough guests and a real difference between units", () => {
  const row = (unitId: string, topic: string, guests: number, conversations = 40) => ({ unitId, unit: unitId, topic, guests, conversations })
  const got = ideasFrom([row("A", "Hot water", 8), row("B", "Hot water", 1), row("C", "Wi-Fi", 2), row("A", "Early check-in", 12), row("B", "Early check-in", 5)], 60)
  assert.deepEqual(got.map((i) => [i.kind, i.vars.unit ?? i.vars.n]), [["earn", 17], ["fix", "A"]])
  assert.deepEqual(ideasFrom([], 60), [])
})

test("with nobody reading, a number from the guest's own message is not repeated; an enquiry gets no way in", async () => {
  const q = { unitId: "u1", question: "Is parking 500 a day?", audience: "GUEST" as const, channel: "AUTO" as const }
  assert.equal((await answer.askBrain(q, says(true, ["f1"], "Parking is 500 a day.").ask)).outcome, "ANSWERED")
  assert.equal((await answer.askBrain({ ...q, strict: true }, says(true, ["f1"], "Parking is 500 a day.").ask)).outcome, "NOT_KNOWN")
  const m = says(true, ["f1"], "Parking is free.")
  await answer.askBrain({ ...q, enquiry: true }, m.ask)
  assert.ok(!m.seen[0].system.includes("os-address |") && !m.seen[0].system.includes("| Keys and entry |"))
})
