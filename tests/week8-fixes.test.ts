// Regression tests for the problems found in the Week 8 review that need no database.
import { test, mock, before } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import twilio from "twilio"

import { normalizePhoneNumber } from "../lib/utils/phone"
import { feedbackPhone } from "../lib/feedback/rules"
import { splitOptOut } from "../lib/feedback/optout"
import { isUrgent } from "../lib/feedback/tickets"
import { clearlyPositive } from "../lib/feedback/classify"
import { requestDisplayStatus, statusCallbackFor, statusCallbackUrl } from "../lib/feedback/delivery"
import { BOARD_COLUMNS, boardColumn } from "../lib/tickets/board"
import { isPublicPath } from "../lib/auth/policy"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href

// ---------- phone numbers ----------

test("a number with a country code keeps it", () => {
  for (const [input, expected] of [
    ["+65 8123 4567", "+6581234567"], // was +916581234567
    ["+65 9123 4567", "+6591234567"],
    ["whatsapp:+6581234567", "+6581234567"],
    ["'+65 8123-4567", "+6581234567"],
    ["0065 8123 4567", "+6581234567"],
    ["+45 20 12 34 56", "+4520123456"], // also ten digits
    ["+1 (415) 555-0100", "+14155550100"],
    ["+44 (0)7700 900123", "+447700900123"],
    ["+971 50 123 4567", "+971501234567"],
    ["+91 98765 43210", "+919876543210"],
  ]) {
    assert.equal(normalizePhoneNumber(input), expected, input)
  }
})

test("only a number without a country code gets India", () => {
  assert.equal(normalizePhoneNumber("9876543210"), "+919876543210")
  assert.equal(normalizePhoneNumber("098765 43210"), "+919876543210")
  assert.equal(normalizePhoneNumber("919876543210"), "+919876543210")
  assert.equal(normalizePhoneNumber("+09876543210"), "+919876543210")
  assert.equal(normalizePhoneNumber("+919876543210"), "+919876543210")
  for (const empty of ["", "   ", null, undefined, "abc", "+"]) assert.equal(normalizePhoneNumber(empty), "")
})

test("feedback never messages an Indian stranger for a foreign guest", () => {
  assert.equal(feedbackPhone("+65 8123 4567"), "+6581234567")
  assert.equal(feedbackPhone("+91 12345 67890"), null)
})

// ---------- every Twilio send path keeps the country code ----------

const sent: Record<string, string>[] = []
mock.module(mod("lib/prisma.ts"), {
  namedExports: { prisma: { whatsAppMessage: { create: async () => ({}), findFirst: async () => null, updateMany: async () => ({ count: 0 }) } } },
})
mock.module("twilio", {
  defaultExport: Object.assign(() => ({ messages: { create: async (p: Record<string, string>) => { sent.push(p); return { sid: "SMfake" } } } }), {
    validateRequest: twilio.validateRequest,
  }),
})
const recorded: unknown[] = []
mock.module(mod("lib/feedback/delivery.ts"), {
  namedExports: { recordDeliveryStatus: async (u: unknown) => { recorded.push(u) }, statusCallbackUrl, statusCallbackFor, requestDisplayStatus, STATUS_PATH: "/api/whatsapp/status" },
})

before(() => {
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: "ACtest", TWILIO_AUTH_TOKEN: "test-token", TWILIO_WHATSAPP_NUMBER: "+910000000000" })
  delete process.env.WHATSAPP_PROVIDER
  delete process.env.VERCEL
  delete process.env.VERCEL_ENV
})

test("messages with Wi-Fi details go to the foreign number they belong to", async () => {
  const { sendWhatsAppMessage } = await import("../lib/whatsapp/client")
  sent.length = 0
  const variables = { "1": "Wei", "4": "Villa_WiFi", "5": "example-password" }
  await sendWhatsAppMessage("+65 8123 4567", "template", "Wifi: Villa_WiFi", "pre_arrival_instructions", "Reservation", "r1", variables)
  await sendWhatsAppMessage("+65 8123 4567", "text", "Wifi: Villa_WiFi")
  assert.deepEqual(sent.map((m) => m.to), ["whatsapp:+6581234567", "whatsapp:+6581234567"])
})

test("long-stay and loyalty sends keep the country code too", async () => {
  const { sendLongStayWhatsApp } = await import("../lib/long-stay/server")
  sent.length = 0
  await sendLongStayWhatsApp({ to: "+65 8123 4567", kind: "OTP", body: "code", variables: { "1": "000000" }, bookingId: "b1" })
  assert.deepEqual(sent.map((m) => m.to), ["whatsapp:+6581234567"])
})

// ---------- delivery status callback ----------

const HOOK = "https://os.example.com/api/whatsapp/webhook"
const CALLBACK = "https://os.example.com/api/whatsapp/status?send=abc"

test("the status callback URL comes from the webhook's host unless set", () => {
  assert.equal(statusCallbackUrl({ TWILIO_WEBHOOK_URL: HOOK }), "https://os.example.com/api/whatsapp/status")
  assert.equal(statusCallbackUrl({ TWILIO_STATUS_CALLBACK_URL: "https://other.example.com/s", TWILIO_WEBHOOK_URL: HOOK }), "https://other.example.com/s")
  assert.equal(statusCallbackUrl({}), "")
  assert.equal(statusCallbackFor("abc", { TWILIO_WEBHOOK_URL: HOOK }), CALLBACK)
  assert.equal(statusCallbackFor("abc", { TWILIO_WEBHOOK_URL: "http://localhost:3000/x" }), "")
  assert.equal(isPublicPath("/api/whatsapp/status"), true)
})

test("the status callback refuses anything not signed by Twilio, even in log mode", async () => {
  Object.assign(process.env, { TWILIO_WEBHOOK_URL: HOOK, TWILIO_SIGNATURE_MODE: "log" })
  delete process.env.TWILIO_STATUS_CALLBACK_URL
  const { POST } = await import("../app/api/whatsapp/status/route")
  const fields = { MessageSid: "SM123456", MessageStatus: "undelivered", ErrorCode: "63016" }
  const request = (signature: string | null, url = CALLBACK) =>
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...(signature ? { "X-Twilio-Signature": signature } : {}) },
      body: new URLSearchParams(fields).toString(),
    })
  const good = twilio.getExpectedTwilioSignature("test-token", CALLBACK, fields)
  recorded.length = 0
  assert.equal((await POST(request(null))).status, 403)
  assert.equal((await POST(request("forged"))).status, 403)
  // A genuine signature replayed against another send's URL does not verify.
  assert.equal((await POST(request(good, CALLBACK.replace("abc", "other")))).status, 403)
  assert.equal(recorded.length, 0)
  assert.equal((await POST(request(good))).status, 204)
  assert.deepEqual(recorded, [{ messageSid: "SM123456", status: "undelivered", errorCode: "63016", sendId: "abc" }])
})

test("\"Waiting for guest\" only when the message is known to have arrived", () => {
  const show = (deliveryStatus: string | null, shareRequestedAt: Date | null = null) =>
    requestDisplayStatus({ status: "AWAITING", shareRequestedAt, sends: [{ sequence: 0, deliveryStatus: "delivered" }, { sequence: 1, deliveryStatus }] })
  for (const s of [null, "queued", "sent", "undelivered", "failed"]) assert.equal(show(s), "UNCONFIRMED", String(s))
  assert.equal(show("delivered"), "AWAITING")
  assert.equal(show("read"), "AWAITING")
  assert.equal(show(null, new Date()), "AWAITING")
  assert.equal(requestDisplayStatus({ status: "FAILED", shareRequestedAt: null, sends: [] }), "FAILED")
})

// ---------- opt-out wording ----------

test("opt-out wording is recognised in English, Hinglish and Hindi", () => {
  for (const text of [
    "Never remind me please", "never remind me", "Please never remind me again.", "Don't remind me", "don’t message me again",
    "Do not contact me", "Stop", "STOP!", "stop reminders", "Stop sending me these messages", "please stop messaging me", "Unsubscribe",
    "opt out", "I want to unsubscribe", "No more reminders please", "I don't want any more messages", "Remove me from your list",
    "Kindly do not send me reminders", "mat bhejo", "message mat bhejo please", "dobara msg mat karna", "मुझे मैसेज मत भेजें", "रिमाइंडर मत भेजो",
  ]) {
    assert.deepEqual(splitOptOut(text), { optOut: true, rest: "" }, text)
  }
})

test("ordinary feedback is not mistaken for an opt-out", () => {
  for (const text of [
    "We will never forget this stay", "Never had a better breakfast", "Please stop the AC from leaking", "Don't send the cleaner so early",
    "The staff never replied to my message", "Remind me in 1 day", "It was a non-stop party next door", "No complaints at all",
    "Stop by our city some time", "I don't want to leave, loved it",
  ]) {
    assert.equal(splitOptOut(text).optOut, false, text)
  }
})

test("an opt-out with a complaint keeps the complaint", () => {
  assert.deepEqual(splitOptOut("The bathroom was filthy. Never remind me please."), { optOut: true, rest: "The bathroom was filthy." })
  assert.equal(splitOptOut("Room smelt bad but stop sending me reminders").rest, "Room smelt bad")
})

// ---------- urgency and fallback ----------

test("urgent wording", () => {
  for (const text of ["my bag was stolen", "Someone stole my phone", "we were robbed", "there was a fire", "I feel unsafe"]) assert.equal(isUrgent(text), true, text)
  for (const text of ["the hosts stole our hearts", "nice fireplace", "where is the fire extinguisher", "police verification was quick", "great stay"]) {
    assert.equal(isUrgent(text), false, text)
  }
})

test("without the model, only plain praise is held back from the team", () => {
  for (const [text, rating] of [["Loved the stay", 5], ["Great place, very comfortable", null], ["All good", 4]] as const) {
    assert.equal(clearlyPositive(text, rating), true, text)
  }
  for (const [text, rating] of [["AC was not cooling", null], ["Great room but no hot water", 5], ["The geyser sparked", null], ["ok", 2], ["paani nahi aaya", null]] as const) {
    assert.equal(clearlyPositive(text, rating), false, text)
  }
})

// ---------- operations board ----------

test("every ticket status has exactly one board column", () => {
  const statuses = ["OPEN", "TRIAGED", "ASSIGNED", "ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "VERIFIED", "CLOSED", "REOPENED", "ESCALATED"]
  const listed = Object.values(BOARD_COLUMNS).flat()
  assert.deepEqual([...listed].sort(), [...statuses].sort())
  assert.equal(boardColumn("ESCALATED"), "open")
  assert.equal(boardColumn("REOPENED"), "open")
  assert.equal(boardColumn("SOMETHING_NEW"), "open", "an unknown status is shown, not dropped")
})

test("the schema's ticket statuses are the ones the board covers", async () => {
  const fs = await import("node:fs")
  const schema = fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8")
  const values = /enum TicketStatus \{([^}]*)\}/.exec(schema)![1].split(/\s+/).filter(Boolean)
  assert.deepEqual(Object.values(BOARD_COLUMNS).flat().sort(), values.sort())
})
