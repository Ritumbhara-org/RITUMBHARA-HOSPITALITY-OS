// Questions we already know the answer to, and the ones that must still go to a person. Invented messages, codes and places.
import { test } from "node:test"
import assert from "node:assert/strict"
import { KNOWN, hoursIn, knownReply } from "../lib/brain/known-replies"
import { EARLY, LATE, type Situation } from "../lib/brain/fixed-replies"
import { assessByRules } from "../lib/safety/detect"

const facts = ["(this unit) The studio has a king bed. There is a lift. There is a gym.", "(this property) Free parking in any vacant open spot.", "(all units) Pets are allowed.", "(all units) Breakfast is not provided.",
  "(all units) Using the kitchen costs nothing extra.", "(all units) Check-in is self check-in.", "(this property) We're in Lakeside, near the old mill.", "(this property) About 14 km from the city airport and 21 km from the railway station."].map((text) => ({ text }))
const at = (question: string, x: Partial<Situation> = {}): Situation => ({
  question, booked: true, arriving: true, danger: assessByRules(question).level === "urgent", phone: "+919876543210", said: [], facts, sleeps: 2, keysOut: "Hand the keys to the guard.",
  place: { name: "Studio 9, Lake House", address: "1 Lake Road", map: "https://maps.example/x" }, room: { name: "Studio 9", wifi: "LakeNet", entry: "Door code: 333444" }, ...x,
})
const say = (q: string, x: Partial<Situation> = {}) => knownReply(at(q, x))?.text ?? null
const NEW = { booked: false, phone: null, place: null, room: null }

test("clock times are read, other numbers are not", () => {
  assert.deepEqual(hoursIn("we reach at 7 pm"), [19])
  assert.deepEqual(hoursIn("9 30 am"), [9])
  assert.deepEqual(hoursIn("we are 2 people for 3 nights on 12 jan, 4 km away"), [])
})

test("times: the house rules, whatever the hour asked", () => {
  assert.equal(say("What is the check-in time?"), KNOWN.timeIn.en)
  assert.equal(say("Can we check in at 5:30 AM?"), EARLY.en)
  assert.equal(say("May we check in before 1 pm?"), EARLY.en)
  assert.equal(say("Is it okay if we check in at 4 PM?"), KNOWN.anytime.en)
  assert.equal(say("Can we check in around 11 pm?"), KNOWN.lateOk.en)
  assert.equal(say("Our train is at 4, can we check out at 12 pm?"), LATE.en)
  assert.equal(say("Can we check in at 9 am?", { arriving: false }), null, "already inside")
})

test("a fact is sent in its own words, only the sentence asked about, with a yes or sorry first", () => {
  assert.equal(say("Is there a lift?"), "Yes, there is a lift.")
  assert.equal(say("Can I bring my dog?"), "Yes, pets are allowed.")
  assert.equal(say("Do you provide breakfast?"), "Sorry, breakfast is not provided.")
  assert.equal(say("Is there any extra charge for kitchen use?"), "Using the kitchen costs nothing extra.", "a yes would mean the opposite")
  assert.equal(say("Is there a lift?", { facts: [] }), null, "nothing approved, nothing said")
})

test("several questions, one reply; what we do not know goes to a person and the chat stays open", () => {
  assert.equal(say("Can I bring my dog? Is there a lift?"), "There is a lift. Pets are allowed.")
  const r = knownReply(at("Can I bring my dog? Can you book a cab for us?"))!
  assert.match(r.text, /^Yes, pets are allowed\. For the rest, .*98765 43210/)
  assert.equal(r.open, true)
  assert.doesNotMatch(say("Can I bring my dog? Can you book a cab for us?", NEW)!, /\d/, "no number before booking")
})

test("before booking: no address, code or number; after it, the unit's own", () => {
  for (const q of ["Can you share the exact location?", "What is the check in process?", "Can I get your number?"]) {
    const r = say(q, NEW)!
    assert.ok(r, q)
    assert.doesNotMatch(r, /333444|Lake Road|98765|maps\./, q)
  }
  assert.match(say("Which flat number is it?")!, /Studio 9/)
  assert.match(say("The guard is asking for a code")!, /333444/)
  assert.doesNotMatch(say("The code for studio 12?") ?? "", /333444/, "another room is named")
})

test("couples, locals, IDs, dates, guests", () => {
  assert.equal(say("Are unmarried couples allowed?", NEW), KNOWN.couples.en)
  assert.equal(say("Unmarried couple with local id allowed?", NEW), KNOWN.couplesLocals.en)
  assert.equal(say("Is it available for tomorrow?", NEW), KNOWN.dates.en)
  assert.equal(say("Can you accommodate 4 guests?", NEW), "Sorry, this one is for 2 guests only.")
  assert.equal(say("How do I send the ids?"), KNOWN.ids.en)
})

test("a complaint is never answered with a fact", () => {
  for (const q of ["The lift is not working", "Towel is very dirty", "Room is not cleaned, send some person", "I have a complaint about the housekeeping team"]) assert.equal(say(q), null, q)
})

test("a possible danger, a statement, and a line already sent today are left alone", () => {
  for (const q of ["There is a fire in the kitchen", "We will reach location by 7 PM", "Thanks for the address!"]) assert.equal(say(q), null, q)
  assert.equal(say("Can I bring my dog?", { said: ["Hi! Yes, pets are allowed."] }), null)
})

test("things to get ready are promised only before arrival, and the chat stays open", () => {
  assert.deepEqual(knownReply(at("Can you arrange 2 extra towels?")), { text: KNOWN.sure.en, open: true })
  assert.equal(say("Can you arrange 2 extra towels?", { arriving: false }), null)
})
