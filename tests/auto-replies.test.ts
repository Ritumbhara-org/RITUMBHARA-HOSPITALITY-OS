// Automatic replies: which messages may be answered, and that nothing is sent twice, over the team, or in Watch. Invented chats.
import { test, mock, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { SIGN_OFF, holdsContact, leftFor } from "../lib/brain/auto-rules"

test("plain questions about the place may be answered", () => {
  for (const q of ["Is parking available?", "Can I bring my dog?", "Do you provide towels?", "Is there wifi?", "kya geyser hai", "How far is the airport?", "What time is housekeeping?", "Is breakfast included?", "Will the AC run on power backup?", "Is there a swimming pool", "Should I share our IDs here?", "Which floor is it on?", "Are unmarried couples on local ids allowed?", "Is there an option for cooking?"]) assert.equal(leftFor(q), null, q)
})

test("everything that needs a person is left, with the reason", () => {
  const cases: Record<string, string[]> = {
    money_or_booking: ["Can I get a discount?", "Is it available for today?", "I want to shift the date", "What about payment??", "kitna lagega", "Can we extend one more night?", "How much for one night?"],
    access: ["What is the wifi password?", "How to get the keys of the apartment?", "Can you share the exact location?", "How far is it and what is the gate code?"],
    timing: ["Is early arrival ok?", "Can I checkout around 12?", "Can I leave my bags?", "Is 11 possible?", "What's the earliest for the room?", "Can I get the flat around 8-9 am?"],
    problem: ["The guard says he does not have it, what to do? it isn't working", "Any update?", "Geyser nahi chal raha?", "Where is our ID?", "Can I get it back?", "There was no geyser in the bathroom?"],
    wants_person: ["Can I get your no.?", "Please share your contact number?", "Can someone call me?", "Can we talk"],
    request: ["Can you arrange 4 towels for us?", "Can you send more photos?", "Can you please clean the kitchen?"],
    unclear: ["Is it possible?", "What do you think?", "204, right?", "??"],
    not_question: ["OK", "Thank you", "Hi", "Got it", "I saw", ""],
    attachment: ["(attachment — open in Hostex)"],
  }
  for (const [why, list] of Object.entries(cases)) for (const q of list) assert.equal(leftFor(q), why, q)
})

test("links, emails and phone numbers are caught in a reply; times and distances are not", () => {
  for (const r of ["See https://x.in", "mail a@b.co", "Call 98765 43210"]) assert.ok(holdsContact(r), r)
  for (const r of ["Housekeeping is 1 PM to 6 PM.", "About 14 km away.", "On 200 ft Road, 15 to 20 minutes away."]) assert.ok(!holdsContact(r), r)
})

const NOW = new Date("2027-01-05T08:00:00Z")
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000)
interface M { id: string; direction: string; body: string; createdAt: Date; senderName?: string | null }
const s = { mode: "ON" as string | null, messages: [] as M[], booking: null as object | null, rows: [] as Record<string, unknown>[], sent: [] as string[], asked: [] as Record<string, unknown>[], during: () => {}, syncs: 0, answer: {} as object, live: null as string | null, phone: null as string | null, read: [] as unknown[], map: null as string | null }
let auto: typeof import("../lib/brain/auto")
const mod = (p: string) => pathToFileURL(path.join(path.resolve(__dirname, ".."), p)).href
before(async () => {
  const prisma = {
    autoReplySetting: { findUnique: async () => (s.mode ? { mode: s.mode } : null) },
    inboxConversation: { update: async ({ data }: { data: object }) => { s.read.push(data); return {} }, findFirst: async () => ({ id: "c1", channel: "AIRBNB", lastReadAt: null, guestName: "Rohan", reservation: s.booking, messages: [...s.messages].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()) }) },
    inboxMessage: { updateMany: async () => ({ count: 1 }) },
    unit: { findUnique: async ({ where }: { where: { id?: string } }) => ({ id: "u9", ...(where.id ? { name: "Studio 9", googleMapsUrl: s.map, wifiNetwork: "LakeNet", wifiPassword: "pw-lake-1", gateAccessCode: null, doorLockCode: "333444", checkInGuide: null, property: { name: "Blue House", address: "12 Lake Road", googleMapsUrl: null, wifiNetwork: null, wifiPassword: null } } : {}) }) },
    propertyManagerPhone: { findUnique: async () => (s.phone ? { phone: s.phone } : null) },
    autoReply: {
      create: async ({ data }: { data: Record<string, unknown> }) => { if (s.rows.some((r) => r.messageId === data.messageId)) throw { code: "P2002" }; const r = { id: `r${s.rows.length}`, createdAt: NOW, ...data }; s.rows.push(r); return r },
      update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(s.rows.find((r) => r.id === where.id)!, data),
      findMany: async () => s.rows.filter((r) => r.outcome === "SENT"),
    },
  }
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/hostex/client.ts"), { namedExports: { getConversation: async () => ({ id: "h", activities: [{ property: { id: 7 } }] }) } })
  mock.module(mod("lib/hostex/sync.ts"), { namedExports: { HOSTEX_THREAD_PREFIX: "hostex:", syncHostexConversation: async () => { s.syncs++; if (s.syncs === 2) s.during() } } })
  mock.module(mod("lib/brain/answer.ts"), { namedExports: { askBrain: async () => { throw new Error("not in tests") } } })
  auto = await import("../lib/brain/auto")
})
beforeEach(() => Object.assign(s, {
  mode: "ON", rows: [], sent: [], asked: [], syncs: 0, during: () => {}, live: null, phone: null, read: [], map: null,
  messages: [{ id: "m1", direction: "INBOUND", body: "Can I bring my dog?", createdAt: ago(1) }],
  booking: { id: "b", unitId: "u1", propertyId: "p1", status: "CONFIRMED", checkIn: new Date("2027-01-06T08:30:00Z"), checkOut: new Date("2027-01-08T05:30:00Z") },
  answer: { outcome: "ANSWERED", reply: "Yes, pets are allowed.", used: [], topic: "Pets", id: "q1" },
}))
const go = (wait: () => void = () => {}) => auto.autoReply("h", {
  wait: async () => wait(), now: () => NOW,
  ask: (async (i: Record<string, unknown>) => { s.asked.push(i); return s.answer }) as never,
  distance: async () => s.live,
  send: async (_k, text) => { s.sent.push(text); return { success: true } },
})

test("on: a known answer is sent once, marked as automated, even when the event repeats", async () => {
  assert.equal(await go(), "sent")
  assert.equal(await go(), "duplicate")
  assert.deepEqual(s.sent, ["Hi Rohan! Yes, pets are allowed." + SIGN_OFF])
  assert.deepEqual([s.asked[0].unitId, s.asked[0].strict, s.asked[0].enquiry], ["u1", true, false])
})

test("watch writes the reply and sends nothing; off and missing do nothing at all", async () => {
  s.mode = "WATCH"
  assert.equal(await go(), "would_send")
  assert.deepEqual([s.sent.length, s.rows[0].reply], [0, "Yes, pets are allowed."])
  for (const m of ["OFF", null, "on"]) { s.mode = m; s.rows = []; assert.equal(await go(), "off"); assert.equal(s.rows.length, 0) }
})

test("the team or the guest writing first stops it, during the wait and at the last look", async () => {
  assert.equal(await go(() => s.messages.push({ id: "h1", direction: "OUTBOUND", body: "Yes!", createdAt: ago(0) })), "moved_on")
  s.messages = [{ id: "m2", direction: "INBOUND", body: "Can I bring my dog?", createdAt: ago(1) }]; s.syncs = 0
  s.during = () => { s.messages.push({ id: "h2", direction: "OUTBOUND", body: "Sure", createdAt: ago(0) }) }
  assert.equal(await go(), "left_answered_already")
  s.messages = [{ id: "m3", direction: "INBOUND", body: "Can I bring my dog?", createdAt: ago(1) }]; s.syncs = 0; s.during = () => { s.mode = "OFF" }
  assert.equal(await go(), "left_answered_already")
  assert.equal(s.sent.length, 0)
})

test("left for the team: unknown, safety, over limit, team in the chat, past stay, a link in the reply", async () => {
  const run = async (id: string, set: () => void) => { s.syncs = 0; s.messages = [{ id, direction: "INBOUND", body: "Can I bring my dog?", createdAt: ago(1) }]; set(); return go() }
  const ok = s.answer
  assert.equal(await run("a", () => { s.answer = { outcome: "NOT_KNOWN", reply: "Let me check", used: [], topic: "", id: "q" } }), "left_not_known")
  assert.equal(await run("b", () => { s.answer = { outcome: "HELD", reply: "", used: [], topic: "", id: "q" } }), "left_safety")
  assert.equal(await run("c", () => { s.answer = { ...ok, reply: "See https://maps.x" } }), "left_contact")
  assert.equal(await run("d", () => { s.answer = ok; s.messages.push({ id: "h", direction: "OUTBOUND", body: "Hello", createdAt: ago(5) }) }), "left_team_talking")
  assert.equal(await run("e", () => { s.messages.push({ id: "h", direction: "OUTBOUND", body: "Hi" + SIGN_OFF, createdAt: ago(5) }) }), "sent", "its own reply is not the team")
  assert.equal(await run("f", () => { s.booking = { ...s.booking, status: "CANCELLED" } }), "left_past_stay")
  assert.equal(await run("g", () => { s.booking = { ...s.booking, status: "CHECKED_IN", checkOut: new Date("2027-01-03T05:30:00Z") } }), "left_past_stay")
  s.rows = Array.from({ length: 5 }, (_, i) => ({ id: `x${i}`, messageId: `x${i}`, outcome: "SENT" }))
  assert.equal(await run("i", () => { s.booking = { ...s.booking, checkOut: new Date("2027-01-08T05:30:00Z") } }), "left_enough_today")
  assert.equal(s.sent.length, 1)
})

test("several messages in a row are one question; one risky line leaves them all", async () => {
  s.messages.push({ id: "m0", direction: "INBOUND", body: "Hi, one question", createdAt: ago(2) })
  await go()
  assert.equal(s.asked[0].question, "Hi, one question\nCan I bring my dog?")
  s.messages = [{ id: "n0", direction: "INBOUND", body: "Also can I get a discount?", createdAt: ago(2) }, { id: "n1", direction: "INBOUND", body: "Can I bring my dog?", createdAt: ago(1) }]
  assert.equal(await go(), "left_money_or_booking")
})

test("someone who has not booked is answered as an enquiry, about the listing they asked on; old messages are ignored", async () => {
  s.booking = null
  assert.equal(await go(), "sent")
  assert.deepEqual([s.asked[0].unitId, s.asked[0].enquiry], ["u9", true])
  s.messages = [{ id: "old", direction: "INBOUND", body: "Can I bring my dog?", createdAt: ago(60) }]
  assert.equal(await go(), "nothing_new")
})

const PHONE = "+919876543210"
const NUMBER = "For this, just give our property manager a call on +91 98765 43210. They'll help you out."
const ask = (body: string, id = body) => { s.messages = [{ id, direction: "INBOUND", body, createdAt: ago(1) }]; s.syncs = 0 }

test("two replies: early check-in and the number are sent, a brain answer is only written down", async () => {
  Object.assign(s, { mode: "FIXED", phone: PHONE })
  ask("Is early check-in possible?")
  assert.equal(await go(), "sent")
  ask("Can you arrange 2 extra towels?")
  assert.equal(await go(), "sent")
  assert.deepEqual(s.read, [{ lastReadAt: null }], "after a number the chat stays unread for the team")
  ask("Can I bring my dog?")
  assert.equal(await go(), "would_send")
  assert.deepEqual(s.sent, ["Hi Rohan! You can check in any time after 11:45 AM." + SIGN_OFF, "Hi Rohan! " + NUMBER + SIGN_OFF])
  assert.equal(s.asked.length, 1, "the two replies use no model")
  assert.ok(!JSON.stringify(s.rows).includes("98765"), "the log hides the number")
})

test("the brain is asked first; only when it does not know does a booked guest get the number", async () => {
  Object.assign(s, { mode: "FIXED", phone: PHONE, answer: { outcome: "NOT_KNOWN", reply: "", used: [], topic: "", id: "q" } })
  assert.equal(await go(), "sent")
  assert.deepEqual([s.sent, s.rows[0].brainQuestionId], [["Hi Rohan! " + NUMBER + SIGN_OFF], "q"])
  s.booking = null
  ask("Can I bring my dog?", "x2")
  assert.equal(await go(), "sent", "not booked: the holding line")
  assert.doesNotMatch(s.sent[1].replace(SIGN_OFF, ""), /\d/)
  s.answer = { outcome: "HELD", reply: "", used: [], topic: "", id: "q" }; ask("Can I bring my dog?", "x3")
  assert.equal(await go(), "left_safety")
  assert.equal(s.sent.length, 2)
})

test("no number before booking, after the stay, when cancelled, or when none is saved; Watch sends neither", async () => {
  const q = "Can you arrange 2 extra towels?"
  const run = async (id: string, x: object) => { ask(q, id); Object.assign(s, { mode: "FIXED", phone: PHONE }, x); return go() }
  const b = s.booking!
  assert.equal(await run("1", { booking: null }), "sent")
  assert.doesNotMatch(s.sent[0].replace(SIGN_OFF, ""), /\d/, "the holding line, no number"); s.sent = []; s.rows = []
  assert.equal(await run("2", { booking: { ...b, status: "CANCELLED" } }), "left_request")
  assert.equal(await run("3", { booking: { ...b, status: "CHECKED_OUT" } }), "left_request")
  assert.equal(await run("4", { booking: b, phone: null }), "left_request")
  assert.equal(await run("5", { booking: b, mode: "WATCH" }), "would_send")
  assert.equal(s.sent.length, 0)
})

test("HostGPT handing a question on does not stop us; its real answer, or the team, does", async () => {
  const gpt = (body: string, senderName = "HostGPT") => s.messages.push({ id: body, direction: "OUTBOUND", body, createdAt: ago(0), senderName })
  Object.assign(s, { mode: "FIXED", phone: PHONE })
  ask("Is early check-in possible?", "h1")
  assert.equal(await go(() => gpt("I've passed this to my team — they'll get back to you as soon as possible.")), "sent")
  ask("Is early check-in possible?", "h2")
  assert.equal(await go(() => gpt("Yes, from 12 PM.")), "moved_on")
  ask("Is early check-in possible?", "h3")
  assert.equal(await go(() => gpt("Let me check with my team", "Host")), "moved_on")
  ask("Can you arrange 2 extra towels?", "h4")
  s.messages.push({ id: "g", direction: "OUTBOUND", body: "Hi! How can I help?", createdAt: ago(3), senderName: "HostGPT" })
  assert.equal(await go(), "sent", "HostGPT talking is not the team talking")
  ask("Can you arrange 2 extra towels?", "h5")
  s.messages.push({ id: "t", direction: "OUTBOUND", body: "Hello", createdAt: ago(3), senderName: "Host" })
  assert.equal(await go(), "left_team_talking")
})

test("set replies: a distance goes out from a fact, else from the map, else the manager's number", async () => {
  const ask = (id: string) => { s.mode = "FIXED"; s.syncs = 0; s.messages = [{ id, direction: "INBOUND", body: "How far is the old fort?", createdAt: ago(1) }] }
  ask("d1"); s.answer = { outcome: "ANSWERED", reply: "About 5 km.", used: [], topic: "Location and directions", id: "q" }
  assert.equal(await go(), "sent")
  ask("d2"); s.answer = { outcome: "NOT_KNOWN", reply: "", used: [], topic: "", id: "q" }; s.live = "Old Fort is about 19 km from us."; s.phone = "+919876543210"
  assert.equal(await go(), "sent")
  ask("d3"); s.live = null
  assert.equal(await go(), "sent")
  assert.match(s.sent[0], /5 km/); assert.match(s.sent[1], /19 km/); assert.match(s.sent[2], /98765 43210/)
})

test("set replies: price before booking points to the site, once; a booked guest and a discount do not get it", async () => {
  const ask = (id: string, body = "Price?") => { s.mode = "FIXED"; s.syncs = 0; s.messages = [...s.messages.filter((m) => m.direction === "OUTBOUND"), { id, direction: "INBOUND", body, createdAt: ago(1) }] }
  const booking = s.booking
  s.booking = null; ask("p1")
  assert.equal(await go(), "sent")
  assert.equal(s.asked.length, 0, "no model")
  assert.match(s.sent[0], /Airbnb/); assert.doesNotMatch(s.sent[0].replace(SIGN_OFF, ""), /\d|₹/)
  s.messages = [{ id: "o", direction: "OUTBOUND", body: s.sent[0], createdAt: ago(30) }]; ask("p2", "price for 2 nights")
  assert.equal(await go(), "sent", "the price line is not repeated, a person is promised")
  assert.match(s.sent.pop()!, /^Thanks for the message! Our team/)
  s.messages = []; ask("p3", "Any discount on the price?")
  assert.equal(await go(), "sent")
  assert.match(s.sent[1], /Our team will get back/); assert.doesNotMatch(s.sent[1], /Airbnb/)
  s.booking = booking; s.messages = []; ask("p4")
  assert.equal(await go(), "left_money_or_booking")
  s.booking = { ...booking, checkIn: new Date("2026-12-01T08:30:00Z"), checkOut: new Date("2026-12-03T05:30:00Z") }; s.messages = []; ask("p5")
  assert.equal(await go(), "sent", "a past guest asks about a new stay")
})

test("the older sign-off still marks a reply as ours", async () => {
  s.messages.push({ id: "h", direction: "OUTBOUND", body: "Hi\n\n(Automated reply. Ask for our team any time.)", createdAt: ago(5) })
  assert.equal(await go(), "sent")
})

test("a bare hi or 'I had a query' gets a question back in Set replies and On, once, and stays unread", async () => {
  for (const mode of ["FIXED", "ON"]) {
    Object.assign(s, { mode, phone: PHONE, rows: [], sent: [], asked: [], read: [] })
    ask("hey i had a query", "q" + mode)
    assert.equal(await go(), "sent")
    assert.deepEqual(s.sent, ["Hi Rohan! Sure, what would you like to know?" + SIGN_OFF])
    assert.deepEqual([s.asked.length, s.read.length], [0, 1], "no model, chat unread")
  }
  // The question that follows is handled as its own question, and our own line does not count as the team talking.
  s.mode = "ON"; s.syncs = 0
  s.messages.push({ id: "o", direction: "OUTBOUND", body: s.sent[0], createdAt: ago(0.9) }, { id: "next", direction: "INBOUND", body: "Can I bring my dog?", createdAt: ago(0.5) })
  assert.equal(await go(), "sent")
  assert.equal(s.asked[0].question, "Can I bring my dog?")
  s.syncs = 0; s.messages = [{ id: "o2", direction: "OUTBOUND", body: s.sent[0], createdAt: ago(60) }, { id: "again", direction: "INBOUND", body: "Hello", createdAt: ago(1) }]
  assert.equal(await go(), "left_not_question", "not twice in a day")
})

test("no question back in Watch, over the team, or after the stay", async () => {
  s.mode = "WATCH"; ask("Hi", "w")
  assert.equal(await go(), "would_send")
  s.mode = "FIXED"; ask("Hi", "t"); s.messages.push({ id: "h", direction: "OUTBOUND", body: "Good morning", createdAt: ago(5) })
  assert.equal(await go(), "left_team_talking")
  ask("Hi", "past"); s.booking = { ...s.booking, checkIn: new Date("2026-12-01T08:30:00Z"), checkOut: new Date("2026-12-03T05:30:00Z") }
  assert.equal(await go(), "left_not_question")
  assert.equal(s.sent.length, 0)
})

test("a question right after Hostex's own booking messages is answered; the address needs no model", async () => {
  Object.assign(s, { mode: "FIXED", map: "https://maps.app.goo.gl/x" })
  ask("Pls send me the address", "a1")
  s.messages.push({ id: "t1", direction: "OUTBOUND", senderName: "Host", body: "Hi Rohan,\n\nThanks for booking Lake Studio! We are thrilled to host you." + " More about the stay.".repeat(12), createdAt: ago(1.1) }, { id: "t2", direction: "OUTBOUND", senderName: "Host", body: "Call Ritumbhara Hospitality", createdAt: ago(0.5) })
  assert.equal(await go(), "sent")
  assert.match(s.sent[0], /^Hi Rohan! Here's the address: Studio 9, Blue House, 12 Lake Road\nMap: https/)
  assert.equal(s.asked.length, 0)
})

test("before booking, a question for a person gets one holding line and the chat stays unread", async () => {
  s.booking = null; ask("Can I get a discount?", "h1")
  assert.equal(await go(), "sent")
  assert.match(s.sent[0], /Our team will get back to you here soon/)
  assert.equal(s.read.length, 1)
  ask("Can I bring my dog?", "h2"); s.answer = { outcome: "NOT_KNOWN", reply: "", used: [], topic: "", id: "q" }
  assert.equal(await go(), "sent", "also when the brain does not know")
  s.messages = [{ id: "o", direction: "OUTBOUND", body: s.sent[0], createdAt: ago(30) }, { id: "h3", direction: "INBOUND", body: "Any discount please?", createdAt: ago(1) }]; s.syncs = 0
  assert.equal(await go(), "left_money_or_booking", "not twice")
})

test("codes go to a confirmed guest and stay out of our log; not after check-out time, and not when it is cancelled meanwhile", async () => {
  Object.assign(s, { mode: "FIXED", phone: PHONE })
  ask("wifi password please", "w1")
  assert.equal(await go(), "sent")
  assert.match(s.sent[0], /^Hi Rohan! Here's the Wi-Fi:\nNetwork: LakeNet\nPassword: pw-lake-1/)
  assert.doesNotMatch(JSON.stringify(s.rows), /pw-lake|LakeNet/)
  assert.equal(s.asked.length, 0, "no model")
  const booking = s.booking!
  ask("door code please", "w2"); s.booking = { ...booking, status: "CHECKED_IN", checkIn: ago(3000), checkOut: ago(30) }
  assert.equal(await go(), "sent")
  assert.match(s.sent[1], /98765/); assert.doesNotMatch(s.sent[1], /333444/)
  ask("door code please", "w3"); s.booking = booking; s.during = () => { s.booking = { ...booking, status: "CANCELLED" } }
  assert.equal(await go(), "left_answered_already")
  s.during = () => {}; s.booking = null; ask("door code please", "w4")
  assert.equal(await go(), "sent")
  assert.doesNotMatch(s.sent[2], /333444|98765/)
})

test("earlier codes in the chat never reach the model; danger gets no greeting", async () => {
  ask("Can I bring my dog?", "e1"); s.messages.push({ id: "o", direction: "OUTBOUND", body: "Here's the Wi-Fi:\nNetwork: LakeNet\nPassword: pw-lake-1" + SIGN_OFF, createdAt: ago(60) })
  assert.equal(await go(), "sent")
  assert.doesNotMatch(String(s.asked[0].earlier), /pw-lake/)
  s.phone = PHONE; ask("There is a fire in the kitchen", "e2")
  assert.equal(await go(), "sent")
  assert.match(s.sent[1], /^Please call our property manager.*right away.*112/)
})

test("a message that asks nothing is answered like a host would, and stops after three replies a day", async () => {
  Object.assign(s, { mode: "FIXED", phone: PHONE })
  ask("We will reach by 7 PM", "c1")
  assert.equal(await go(), "sent")
  assert.match(s.sent[0], /^Hi Rohan! Great, thanks for telling us!/)
  assert.deepEqual([s.asked.length, s.read.length], [0, 1], "no model, and the team still sees it")
  s.rows = Array.from({ length: 3 }, (_, i) => ({ id: `y${i}`, messageId: `y${i}`, outcome: "SENT" }))
  ask("It was nice .", "c2")
  assert.equal(await go(), "left_enough_today")
  s.mode = "ON"; ask("What time is housekeeping?", "c3")
  assert.equal(await go(), "sent", "a real question still gets its answer")
  s.rows = []; ask("Ok thanks", "c4"); s.messages.push({ id: "h", direction: "OUTBOUND", body: "Sure", createdAt: ago(3) })
  assert.equal(await go(), "left_team_talking")
})
