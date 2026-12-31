// The team's writing style, the price answer, and early check-in. Invented chats and dates.
import { test, mock } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { answerText, earlyState, offerText } from "../lib/inbox/early-rules"
import { asksStayPrice, priceReply } from "../lib/inbox/voice"

test("only the plain price-of-the-stay question is answered", () => {
  for (const q of ["Price?", "Hi\nprice please", "How much for one night?", "What is the rent for 2 nights?", "price for 24 dec to 26 dec for 2 guests", "kitna hai ek raat ka", "Can you share the price"]) assert.ok(asksStayPrice(q, false), q)
  for (const q of ["Any discount?", "Best price can you give?", "How much for late checkout?", "Is there any extra charge for the kitchen?", "How much for the chef?", "Price and is it available?", "How much time will it take?", "Can you do 1500 per night?", "Is the price refundable?", "Price? also the geyser is not working", "Prices is different after open", "Is this the price for 2 days?", "Hi", "कीमत?"]) assert.ok(!asksStayPrice(q, false), q)
  assert.ok(!asksStayPrice("How much?", true), "after the host wrote, it is about what the host said")
  assert.ok(asksStayPrice("room rent", true))
})

test("the price reply points to the site and never holds an amount", () => {
  for (const seed of ["a", "b", "c", "d", "e"]) for (const q of ["Price?", "kitna hai"]) {
    const r = priceReply("AIRBNB", q, seed)!
    assert.match(r, /Airbnb/); assert.doesNotMatch(r, /\d|₹|https?:/)
    assert.equal(priceReply("AIRBNB", q, seed), r)
  }
  assert.match(priceReply("BOOKING_COM", "price", "a")!, /Booking\.com/)
  assert.equal(priceReply("WHATSAPP", "price", "a"), null)
})

test("early check-in is offered only when the night before can no longer sell", () => {
  const x = { checkIn: "2027-02-10", today: "2027-02-09", hour: 20, nightBooked: false, nightOpen: true as boolean | null }
  assert.equal(earlyState(x), "free")
  assert.equal(earlyState({ ...x, hour: 18 }), "too_soon")
  assert.equal(earlyState({ ...x, today: "2027-02-07" }), "too_soon")
  assert.equal(earlyState({ ...x, nightBooked: true }), "taken")
  assert.equal(earlyState({ ...x, nightOpen: false }), "closed")
  assert.equal(earlyState({ ...x, today: "2027-02-10", hour: 7 }), "free")
  assert.equal(earlyState({ ...x, today: "2027-02-10", nightBooked: true }), "taken")
})

test("what is said: Airbnb guests pay on Airbnb, and nothing is offered when it can't be given", () => {
  assert.match(offerText("Asha", "AIRBNB"), /^Hi Asha, .*₹600.*on Airbnb/)
  assert.doesNotMatch(offerText(null, "AGODA"), /Airbnb/)
  for (const s of ["taken", "too_soon", "closed"] as const) assert.doesNotMatch(answerText(s, "AIRBNB").draft, /₹|8 AM/)
  assert.match(answerText("free", "AIRBNB").draft, /₹600/)
})

test("tonight's list: empty units only, evening only; closing checks again", async () => {
  const mod = (p: string) => pathToFileURL(path.join(path.resolve(__dirname, ".."), p)).href
  const at = (d: string, h: string) => new Date(`${d}T${h}:00+05:30`)
  const stay = (id: string, unitId: string, a: string, b: string) => ({ id, unitId, checkIn: at(a, "13:00"), checkOut: at(b, "10:00"), guest: "Asha", source: "Airbnb", kind: "booking" as const })
  let stays = [stay("r1", "u1", "2027-02-10", "2027-02-12"), stay("r2", "u2", "2027-02-10", "2027-02-11"), stay("r0", "u2", "2027-02-08", "2027-02-10"), stay("r3", "u3", "2027-02-10", "2027-02-11")]
  const closed: unknown[] = []
  mock.module(mod("lib/hostex/calendar-live.ts"), { namedExports: { loadStays: async (_a: string, _b: string, ids?: string[]) => stays.filter((s) => (!ids || ids.includes(s.unitId)) && (!ids || s.checkIn < at("2027-02-10", "00:00"))) } })
  mock.module(mod("lib/hostex/calendar-edit.ts"), { namedExports: { closeNightsForBooking: async (...a: unknown[]) => { closed.push(a.slice(1)); return true } } })
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: {
    hostexCalendarDay: { findMany: async () => [{ unitId: "u3" }], findFirst: async () => ({ available: true }) },
    reservation: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, source: "Airbnb", sourceDetail: null, guest: { name: "Asha Rao" }, unit: { name: "U" }, inboxConversations: [{ id: "c1", channel: "AIRBNB" }] })),
      findUnique: async () => ({ status: "CONFIRMED", checkIn: at("2027-02-10", "13:00"), unit: { id: "u1", hostexPropertyId: 5 } }),
    },
  } } })
  const early = await import("../lib/inbox/early")
  assert.deepEqual(await early.tonightsOffers(at("2027-02-09", "18:30")), [])
  const night = at("2027-02-09", "19:30")
  assert.deepEqual((await early.tonightsOffers(night)).map((o) => [o.reservationId, o.conversationKey]), [["r1", "c1"]])
  assert.equal(await early.holdTonight("r1", "admin", night), null)
  assert.deepEqual(closed, [[["2027-02-09"], "admin"]])
  assert.match((await early.holdTonight("r1", "admin", at("2027-02-08", "19:30")))!, /evening before/)
  stays = [...stays, stay("late", "u1", "2027-02-09", "2027-02-10")]
  assert.match((await early.holdTonight("r1", "admin", night))!, /no longer free/)
  assert.equal(closed.length, 1)
})
