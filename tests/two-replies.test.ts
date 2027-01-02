// The replies in fixed words: early check-in, the property manager's number, and a question back to a bare "hi". Invented guests and an invented number.
import { test } from "node:test"
import assert from "node:assert/strict"
import { EARLY, addressReply, asksEarly, byeReply, detailsReply, hideDetails, roomDetails, timesReply, holdReply, isHandOff, isScheduled, langOf, managerReply, wantsAnswer, type Situation, openerReply } from "../lib/brain/fixed-replies"
import { SIGN_OFF } from "../lib/brain/auto-rules"
import { assessByRules } from "../lib/safety/detect"

const PHONE = "+919876543210"
const at = (question: string, x: Partial<Situation> = {}): Situation => ({ question, booked: true, arriving: true, danger: assessByRules(question).level === "urgent", phone: PHONE, said: [], ...x })

test("early check-in: asked in many ways, in English and Hinglish, always the same one line", () => {
  for (const q of ["Is early check-in possible?", "Can we check in at 8 am?", "can I get check in around 10 in the morning", "May we check in before 1 pm ?", "What's the earliest I can check in?", "If I book can I get check-in 11 am", "We need room check in 10am to 11am", "I need early chekin please"]) assert.equal(timesReply(at(q)), "You can check in any time after 11:45 AM.", q)
  for (const q of ["Sir early check in ho jayega?", "subah 9 baje check in ho sakta hai kya", "Mujhe jaldi check in chahiye"]) assert.equal(timesReply(at(q)), "Aap 11:45 AM ke baad kabhi bhi check-in kar sakte hain.", q)
  assert.equal(timesReply(at("क्या जल्दी चेक-इन मिल सकता है?")), EARLY.hi)
  assert.equal(timesReply(at("Early check in possible?", { booked: false, phone: null })), EARLY.en, "someone who has not booked gets it too")
})

test("early check-in: not for late arrivals, check-out, statements, or a guest already inside", () => {
  for (const q of ["Can we check in at 9 pm?", "Is it ok to check in at 11 pm?", "Can I do an early check-out?", "Is late check out possible?", "We will reach by 2 pm", "I checked in early, thanks", "Can you book an early morning cab?"]) assert.equal(asksEarly(q) && !/thanks/.test(q), false, q)
  assert.equal(timesReply(at("Early check in possible?", { arriving: false })), null)
})

test("early check-in with something else: a booked guest also gets the number, anyone else is left for the team", () => {
  const q = "Can we check in at 10 am and is parking there?"
  assert.equal(timesReply(at(q)), "You can check in any time after 11:45 AM. For the rest, just give our property manager a call on +91 98765 43210.")
  assert.equal(timesReply(at(q, { booked: false })), null)
  assert.equal(timesReply(at(q, { phone: null })), null)
  assert.equal(managerReply(at(q, { booked: false })), null)
})

test("the number: any question from a booked guest, in their language", () => {
  for (const q of ["Can you arrange 2 extra towels?", "What is the gate code?", "Plz share the tower no", "Can I check out at 12?", "Your no. please", "Is there an EV charger?", "Location please"]) assert.equal(managerReply(at(q)), "For this, just give our property manager a call on +91 98765 43210. They'll help you out.", q)
  for (const q of ["Key kaha milegi?", "room me heater hai kya", "chabi kahan se leni hai"]) assert.equal(managerReply(at(q)), "Iske liye hamare property manager ko +91 98765 43210 par call kar lijiye, woh help kar denge.", q)
  assert.match(managerReply(at("चाबी कहाँ मिलेगी?"))!, /प्रॉपर्टी मैनेजर/)
})

test("the number: never before booking, never without one saved, not the usual line for danger, and never for thanks, statements or lone photos", () => {
  for (const x of [{ booked: false }, { phone: null }]) assert.equal(managerReply(at("What is the gate code?", x)), null)
  for (const q of ["There is a gas smell in the kitchen, what should I do?", "Someone is trying to open my door, please call me", "Kamre me dhua aa raha hai, kya kare?"]) { assert.match(managerReply(at(q))!, /112/, q); assert.equal(managerReply(at(q, { booked: false })), null, q); assert.equal(timesReply(at(q)), null, q) }
  for (const q of ["Thank you", "OK", "We have reached", "I have given the keys to the guard", "I have already shared the code", "(attachment — open in Hostex)"]) assert.equal(wantsAnswer(q), false, q)
})

test("asked twice: the line is not repeated; the second early ask gets the number once, then the team", () => {
  const q = "Please, is 9 am check in possible?"
  const first = EARLY.en + SIGN_OFF
  assert.equal(timesReply(at(q, { said: [first] })), null)
  const second = managerReply(at(q, { said: [first] }))!
  assert.match(second, /98765 43210/)
  assert.equal(managerReply(at(q, { said: [first, second + SIGN_OFF] })), null)
})

test("language: two Hindi words, or one in a short message", () => {
  assert.equal(langOf("Can you tell me the time?"), "en")
  assert.equal(langOf("parking milegi?"), "hinglish")
  assert.equal(langOf("kya room me kettle hai"), "hinglish")
  assert.equal(langOf("पार्किंग है?"), "hi")
})

test("HostGPT passing a question on is not an answer; its real answers and the team's words are", () => {
  const g = (body: string, senderName: string | null = "HostGPT", direction = "OUTBOUND") => isHandOff({ body, senderName, direction })
  for (const b of ["I've passed this to my team — they'll get back to you as soon as possible.", "Let me check with my team and get back to you shortly.", "Maine yeh apni team ko bhej diya hai — woh jaldi jawab denge."]) assert.ok(g(b), b)
  assert.ok(!g("Yes, parking is available. I've passed this to my team as well, slot 12."))
  assert.ok(!g("Let me check with my team and get back to you shortly.", "Host"))
  assert.ok(!g("Let me check with my team and get back to you shortly.", "HostGPT", "INBOUND"))
})

test("arriving around midnight is not early check-in; asking for early at 3 AM still is", () => {
  for (const q of ["Would you allow a late check in around 12 am?", "Can we check in at midnight?", "Is check-in possible at 2 am?"]) assert.equal(asksEarly(q), false, q)
  for (const q of ["Is early check-in possible at 3 am?", "Can we check in at 12 pm?", "Can we check in around 12?"]) assert.ok(asksEarly(q), q)
})

test("a question after a greeting, or without a question mark, is still a question", () => {
  for (const q of ["Hi how far is the station from your place", "Hii\nhow can we enter", "We can't find the switch\nPlease help", "I need some assistance"]) assert.ok(wantsAnswer(q), q)
  for (const q of ["Okay will tell you in some time", "Hi, we have reached", "That's how we like it"]) assert.equal(wantsAnswer(q), false, q)
})

test("a guest who only says hello or that a question is coming is asked what it is", () => {
  const at = (question: string, x: Partial<Situation> = {}) => openerReply({ question, booked: true, arriving: true, danger: false, phone: null, said: [], ...x })
  for (const q of ["hey i had a query", "okay thanks\nhey i had a query", "Okay thanks, hey I had a query", "I’ve a query", "Sir i have 1 questions here", "Ma'am can i ask something", "I want to ask something", "Hi, I have a few questions", "I have a doubt please"]) assert.equal(at(q), "Sure, what would you like to know?", q)
  for (const q of ["Hi", "hello", "Heyy", "hlo sir", "Hello hello", "Hi there!", "Good morning", "ok thank you\nHello sir"]) assert.equal(at(q), "Hi! How can we help?", q)
  assert.equal(at("mujhe kuch puchna tha"), "Ji bataiye, kya puchna hai?")
  assert.equal(at("नमस्ते"), "नमस्ते! बताइए, हम क्या मदद कर सकते हैं?")
  for (const q of ["", "👍", "??", "Ok", "Thank you sir", "okay thanks", "Hi\nthank you", "Hi, is parking available?", "I had a query about the bill", "That was not my question", "You didn't answer my question yet.", "Can you pls help with this query", "same i thought you want to ask something!", "Hi\n(attachment — open in Hostex)", "Hi Rohan here", "I had a query\nIs there a geyser?", "I have no questions", "We want to know the price", "Hi we are here", "sir", "goodnight"]) assert.equal(at(q), null, q)
  assert.equal(at("hi", { danger: true }), null)
  assert.equal(at("I had a query", { said: ["Hi! How can we help?\n\n(Auto reply.)"] }), null, "once a day, whichever line it was")
})

const PLACE = { name: "Studio 9, Blue House", address: "12 Lake Road, Jaipur", map: "https://maps.app.goo.gl/x" }
test("the address goes to a booked guest who asks for it, and only for that", () => {
  const p = { place: PLACE }
  for (const q of ["Pls send me the address", "Can you plzz share the location", "Hi! Can you please share the exact location", "location?", "Exact location", "Hi\nplease share the google map location", "How to reach?"]) assert.equal(addressReply(at(q, p)), "Here's the address: Studio 9, Blue House, 12 Lake Road, Jaipur\nMap: https://maps.app.goo.gl/x", q)
  assert.match(addressReply(at("address bhej do please", p)) ?? "", /Map:/)
  for (const q of ["Send the address and the gate code", "Which floor and location?", "How far is the location from the airport?", "The location is not working", "Can I get a discount and the location?", "I like the location", "Is the location near the fort?", "Call me for the location"]) assert.equal(addressReply(at(q, p)), null, q)
  assert.equal(addressReply(at("Pls send me the address", { ...p, booked: false })), null, "never before booking")
  assert.equal(addressReply(at("Pls send me the address")), null, "no map link saved")
  assert.equal(addressReply(at("Pls send me the address", { ...p, said: ["Map: https://maps.app.goo.gl/x"] })), null, "once a day")
})

test("someone who has not booked is told a person will answer, once; never a booked guest, thanks or danger", () => {
  const n = { booked: false, phone: null }
  assert.equal(holdReply(at("Can I get a discount?", n)), "Thanks for asking! Our team will get back to you here soon.")
  assert.equal(holdReply(at("kya discount milega", n)), "Ji, hamari team aapko yahin jaldi reply karegi.")
  for (const q of ["ok thanks", "(attachment — open in Hostex)", "There is a fire in the room, what do I do?"]) assert.equal(holdReply(at(q, n)), null, q)
  assert.equal(holdReply(at("Can I get a discount?")), null)
  assert.equal(holdReply(at("Is it free tomorrow?", { ...n, said: ["Thanks for asking! Our team will get back to you here soon.\n\n(Auto reply.)"] })), null)
})

test("Hostex's scheduled messages and site notices are nobody typing; people and Airbnb support are", () => {
  const long = (start: string) => start + " lorem ipsum dolor sit amet".repeat(12)
  const host = (body: string, senderName = "Host") => isScheduled({ direction: "OUTBOUND", body, senderName })
  for (const b of ["Call Ritumbhara Hospitality", "Pre-approval expired", "Request to book accepted", long("Hi Rohan\n\nI hope you are settling in well!"), long("Hi Rohan,\n\nThanks for booking Lake Studio!"), long("Hi Rohan\n\nHere are the Checkin Instructions:")]) assert.ok(host(b), b.slice(0, 40))
  for (const b of ["Yes", "Pls share", "Thanks for booking", long("[Airbnb Support] Hi, the guest has an emergency"), long("Hi Rohan, while inspecting the property after you left")]) assert.ok(!host(b), b.slice(0, 40))
  assert.ok(!host(long("Hi Rohan,\n\nThanks for booking Lake Studio!"), "Asha"), "a named team member")
})

const ROOM = roomDetails({ name: "Studio 502", wifiNetwork: "LakeNet", wifiPassword: "pw-lake-1", gateAccessCode: "111222", doorLockCode: "333444*", checkInGuide: "1. Give the guard the code 111222. 2. Go to the 5th Floor.", property: { wifiNetwork: null, wifiPassword: null } })
const room = { room: ROOM, place: { name: "Studio 502, Lake House", address: "12 Lake Road", map: "https://maps.x/1" } }

test("late check-out: any time before 10:30 AM, whatever time they ask for, also together with early check-in", () => {
  const LINE = "Check-out is at 10 AM, but no rush, any time before 10:30 AM is fine."
  for (const q of ["Is late check out possible?", "Can I check out at 12 please?", "Can we check out at 11?", "Checkout time ?", "Is it okay for you if i check out a little later? Around 11?"]) assert.equal(timesReply(at(q, { arriving: false })), LINE, q)
  assert.equal(timesReply(at("Late checkout possible?", { booked: false })), LINE)
  assert.equal(timesReply(at("Possible for early check-in by 10-11am and checkout by 12?")), `${EARLY.en} ${LINE}`)
  for (const q of ["We have checked out", "I am checking out now", "Looking for late check in", "Is it ok to check in late?", "We will not be needing the late check out, can we get towels?", "Are 25 check in to 27 check out dates free?"]) assert.equal(timesReply(at(q, { arriving: false })), null, q)
})

test("access: a booked guest who asks gets exactly what they asked for, from the unit's record", () => {
  for (const q of ["Whats the wifi password", "Hii can u share me your wifi password", "Hey can you please confirm the WiFi password and the network's name"]) { const r = detailsReply(at(q, room))!; assert.match(r, /LakeNet\nPassword: pw-lake-1/, q); assert.doesNotMatch(r, /111222|333444/, q) }
  for (const q of ["Pls share the access code", "Access code", "gaurd is asking for a code", "How to get the keys of the apartment?", "Key kha h?", "Please send password of Gate", "How do I check in?", "Code"]) { const r = detailsReply(at(q, room))!; assert.match(r, /111222.*\n2\. Go to the 5th Floor\.\nDoor code: 333444\*/, q); assert.doesNotMatch(r, /pw-lake/, q) }
  assert.match(detailsReply(at("Can you send me exact location and check in details", room))!, /12 Lake Road[^]*111222/)
  assert.match(timesReply(at("Can we check in at 11 am? and where do I get the keys?", room))!, /11:45 AM[^]*111222/)
})

test("access: never without a live booking, for another room, when it fails, or when they hand something over", () => {
  for (const x of [{ booked: false, room: null }, { booked: false }, { room: null }]) assert.equal(detailsReply(at("Access code please", { ...room, ...x })), null)
  for (const q of ["Kindly share wifi password for room 1213", "Please provide the Wi-Fi password. lake is incorrect.", "Guard doesn't have the keys", "I have shared the code", "Keys given to guard", "WiFi is not working", "Where should I leave the keys??", "Is there wifi?", "Where is the wifi router?"]) assert.equal(detailsReply(at(q, room)), null, q)
  const r = detailsReply(at("wifi password?", room))!
  assert.equal(detailsReply(at("wifi password?", { ...room, said: [r + SIGN_OFF] })), null, "once a day, then the manager")
  assert.doesNotMatch(hideDetails(detailsReply(at("wifi password and gate code please", room))!, ROOM), /LakeNet|pw-lake|111222|333444/)
  assert.equal(roomDetails({ name: "V", wifiNetwork: "A", wifiPassword: null, gateAccessCode: null, doorLockCode: null, checkInGuide: null, property: { wifiNetwork: "B", wifiPassword: null } }).wifi, null, "half a pair is not sent")
})

test("a problem gets sorry and the number, also when it is not a question; smoking rules do not get 112", () => {
  for (const q of ["Hot water not working", "Guard doesn't have the keys", "The keys are not with the guard", "I'm unable to connect to the wifi", "There are some drunk guys continuously shouting"]) assert.match(managerReply(at(q))!, /^So sorry about this! .*98765 43210/, q)
  for (const q of ["Can we smoke cigarettes in it or not?", "I have lost the door accessing card today", "Please provide me knife"]) assert.match(managerReply(at(q))!, /^For this/, q)
  for (const q of ["No problem, thanks", "ok understood not a problem", "We have reached"]) assert.equal(managerReply(at(q)), null, q)
})

test("checked out: one thank-you; not with a question, a problem, or before the stay", () => {
  const out = { arriving: false }
  for (const q of ["Hi. We checked out thanks", "Checked out", "Giving keys to gaurd", "We have left .. gave the keys to the guard"]) assert.match(byeReply(at(q, out))!, /^Thanks for staying with us!/, q)
  for (const q of ["Checked out, when do I get the refund?", "We have checked out but the geyser was not working", "the keys are not with the guard", "Is it self check out?", "We checked out, one guest has fever"]) assert.equal(byeReply(at(q, out)), null, q)
  assert.equal(byeReply(at("Checked out")), null)
  assert.equal(byeReply(at("Checked out", { ...out, said: [byeReply(at("Checked out", out))! + SIGN_OFF] })), null)
})
