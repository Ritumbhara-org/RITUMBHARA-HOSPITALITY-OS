// A friendly line for messages that ask nothing. Invented guests, wording as guests really write.
import { test } from "node:test"
import assert from "node:assert/strict"
import { CHAT, chatKind, chatReply, type Chat } from "../lib/brain/chat-replies"
import type { Situation } from "../lib/brain/fixed-replies"
import { SIGN_OFF, holdsContact } from "../lib/brain/auto-rules"

const B = { booked: true, past: false, arriving: true }, E = { ...B, booked: false }
const at = (question: string, x: Partial<Situation> = {}): Situation => ({ question, booked: true, arriving: true, danger: false, phone: "+919876543210", said: [], ...x })
const all = (kind: Chat | null, x: typeof B, list: string[]) => { for (const q of list) assert.equal(chatKind(q, x), kind, q) }

test("a booked guest who asks nothing gets the line that fits", () => {
  all("welcome", B, ["Ok", "Okayyy", "Thanks", "Yahh sure 😊 thanks", "Alright understood, thanks", "ok np"])
  all("seeYou", B, ["We will reach location by 7 PM", "I’ll check in at around 5:30 pm", "We are on the way", "I will checkin at 10.30 pm", "Running a little late I'll reach in 20 minutes"])
  all("early", B, ["hii, the check in time is 10 am.", "I'm reaching at 9 am", "9am"])
  all("arrived", B, ["We have reached", "I have reached"])
  all("inside", B, ["Hii, checked in", "Check in done"])
  all("loved", B, ["Thank you. It was nice. Liked the place.", "It was so good and fantastic... Will definitely love to come again"])
  all("photo", B, ["(attachment — open in Hostex)", "(attachment — open in Hostex)\nThis is the id of the guest"])
  all("noted", B, ["2 guests", "I am sending the id of guest"])
})

test("before booking: an invitation, a goodbye, or that the team will reply", () => {
  all("book", E, ["hey i wanna book your bnb", "I am interested in this property", "Ok booking it for 21 to 24"])
  all("cancelled", E, ["I have cancelled the booking", "Not interested\nThank you"])
  all("enquiry", E, ["Cancel booking", "I want to book it for today\nBut it's showing unavailable", "But its showing 7k", "my money got deducted and booking wasn't confirmed"])
  all("early", E, ["9am", "10:30"])
})

test("questions, problems, danger and the site's own notices never get a friendly line", () => {
  all(null, B, ["Can I bring my dog?", "Geyser is not working", "There was no geyser", "Every furniture is crying", "They kept disturbing us", "There is a fire", "I have fever", "Alteration request accepted", "The reservation has been cancelled."])
  assert.equal(chatReply(at("Ok", { danger: true }), false), null)
})

test("after the stay only thanks are answered", () => {
  const P = { ...B, booked: false, past: true }
  all("loved", P, ["Thanks a lot", "It was a lovely stay"])
  all(null, P, ["Ok", "I will share it", "(attachment — open in Hostex)"])
})

test("each line once a day; ok after any of them is left in peace; Hinglish gets Hinglish", () => {
  const first = chatReply(at("We will reach by 7 pm"), false)!
  assert.equal(first.text, CHAT.seeYou.en)
  const said = [first.text + SIGN_OFF]
  assert.equal(chatReply(at("We will reach by 8 pm", { said }), false), null)
  assert.equal(chatReply(at("Ok thanks", { said }), false), null)
  assert.equal(chatReply(at("It was nice .", { said }), false)!.kind, "loved")
  assert.equal(chatReply(at("But its showing 7k", { booked: false, said: ["Thanks for asking! Our team will get back to you here soon." + SIGN_OFF] }), false), null)
  assert.equal(chatReply(at("hum kal 7 pm baje reach karenge"), false)!.text, CHAT.seeYou.hinglish)
})

test("no line holds a number, a link or a promise about price or dates", () => {
  for (const [kind, lines] of Object.entries(CHAT)) for (const l of Object.values(lines)) { assert.ok(!holdsContact(l), l); if (kind !== "early") assert.doesNotMatch(l, /\d|₹|free/, l) }
})
