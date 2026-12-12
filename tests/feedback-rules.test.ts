// Pure rules for post-checkout feedback: no database, no network.
import { test } from "node:test"
import assert from "node:assert/strict"
import { feedbackConfig } from "../lib/feedback/config"
import { checkoutEligibility, checkoutTime, feedbackPhone, inSendWindow, nextSendTime } from "../lib/feedback/rules"
import { classificationSchema, likelyComplaint, looksLikeFeedback, parseClassification, redact } from "../lib/feedback/classify"
import { complaintPriority } from "../lib/feedback/tickets"
import { feedbackButton, parseRating } from "../lib/feedback/inbound"
import { isInternalTicket } from "../lib/tickets/guest-visibility"
import { signatureMode, verifyTwilioSignature } from "../lib/twilio/signature"
import twilio from "twilio"

const ist = (s: string) => new Date(s + "+05:30")

const FULL = {
  FEEDBACK_ENABLED: "true",
  FEEDBACK_START_AT: "2026-12-20",
  FEEDBACK_ASK_TEMPLATE_SID: "HX" + "a".repeat(32),
  FEEDBACK_FINAL_TEMPLATE_SID: "HX" + "b".repeat(32),
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "token",
  TWILIO_WHATSAPP_NUMBER: "+910000000000",
  TWILIO_WEBHOOK_URL: "https://os.example.com/api/whatsapp/webhook",
  TWILIO_SIGNATURE_MODE: "enforce",
}

test("config fails closed: off by default, and anything missing keeps it off", () => {
  assert.equal(feedbackConfig({}).enabled, false)
  assert.equal(feedbackConfig(FULL).enabled, true)
  assert.equal(feedbackConfig({ ...FULL, FEEDBACK_ENABLED: "" }).enabled, false)
  // The signature mode is the one setting that is safe when empty: it then enforces.
  assert.equal(feedbackConfig({ ...FULL, TWILIO_SIGNATURE_MODE: "" }).enabled, true)
  for (const key of Object.keys(FULL).filter((k) => k !== "FEEDBACK_ENABLED" && k !== "TWILIO_SIGNATURE_MODE")) {
    const c = feedbackConfig({ ...FULL, [key]: "" })
    assert.equal(c.enabled, false, key)
    assert.ok(c.problems.join(" ").includes(key), key)
  }
  assert.equal(feedbackConfig({ ...FULL, TWILIO_SIGNATURE_MODE: "log" }).enabled, false)
  assert.equal(feedbackConfig({ ...FULL, WHATSAPP_PROVIDER: "meta" }).enabled, false)
})

test("sending hours are 10:00 to 20:00 IST", () => {
  assert.equal(inSendWindow(ist("2026-12-21T09:59:59")), false)
  assert.equal(inSendWindow(ist("2026-12-21T10:00:00")), true)
  assert.equal(inSendWindow(ist("2026-12-21T19:59:59")), true)
  assert.equal(inSendWindow(ist("2026-12-21T20:00:00")), false)
  assert.equal(nextSendTime(ist("2026-12-21T07:00:00")).getTime(), ist("2026-12-21T10:00:00").getTime())
  assert.equal(nextSendTime(ist("2026-12-31T23:00:00")).getTime(), ist("2027-01-01T10:00:00").getTime())
  assert.equal(nextSendTime(ist("2026-12-21T12:00:00")).getTime(), ist("2026-12-21T12:00:00").getTime())
})

test("checkout eligibility: date-only checkout, start date, age, status", () => {
  assert.equal(checkoutTime(new Date("2026-12-21T00:00:00Z")).getTime(), ist("2026-12-21T12:00:00").getTime())
  const start = ist("2026-12-20T00:00:00")
  const r = (status: string, checkOut: Date) => ({ status, checkOut, updatedAt: checkOut })
  const now = ist("2026-12-21T16:00:00")
  assert.deepEqual(checkoutEligibility(r("CHECKED_OUT", ist("2026-12-21T11:00:00")), start, now), { ok: true })
  assert.deepEqual(checkoutEligibility(r("CHECKED_IN", ist("2026-12-21T11:00:00")), start, now), { ok: true })
  assert.deepEqual(checkoutEligibility(r("CHECKED_IN", ist("2026-12-21T15:00:00")), start, now), { ok: false, reason: "not_checked_out" })
  assert.deepEqual(checkoutEligibility(r("CANCELLED", ist("2026-12-21T11:00:00")), start, now), { ok: false, reason: "status" })
  assert.deepEqual(checkoutEligibility(r("CONFIRMED", ist("2026-12-21T11:00:00")), start, now), { ok: false, reason: "status" })
  assert.deepEqual(checkoutEligibility(r("CHECKED_OUT", ist("2026-12-19T11:00:00")), start, now), { ok: false, reason: "before_start" })
  assert.deepEqual(checkoutEligibility(r("CHECKED_OUT", ist("2026-12-21T11:00:00")), start, ist("2026-12-25T12:00:00")), { ok: false, reason: "too_old" })
})

test("phone numbers: missing and invalid are refused, Indian formats are normalised", () => {
  assert.equal(feedbackPhone("98765 43210"), "+919876543210")
  assert.equal(feedbackPhone("whatsapp:+919876543210"), "+919876543210")
  for (const bad of ["", null, undefined, "12345", "N/A", "+91 12345 67890", "0000000000"]) assert.equal(feedbackPhone(bad), null, String(bad))
})

test("AI output is validated: bad JSON and wrong shapes are rejected, values are normalised", () => {
  const good = { sentiment: "negative", issueTypes: ["cleanliness", "CLEANLINESS"], isComplaint: true, summary: "Room was dirty.", suggestedReply: "Sorry." }
  const parsed = parseClassification(JSON.stringify(good))
  assert.equal(parsed.sentiment, "NEGATIVE")
  assert.deepEqual(parsed.issueTypes, ["CLEANLINESS"])
  assert.deepEqual(parseClassification(JSON.stringify({ ...good, issueTypes: [] })).issueTypes, ["OTHER"])
  for (const bad of ["", "not json", "{}", JSON.stringify({ ...good, sentiment: "ANGRY" }), JSON.stringify({ ...good, isComplaint: "yes" }), JSON.stringify({ ...good, issueTypes: ["PARKING"] })]) {
    assert.throws(() => parseClassification(bad), bad)
  }
  assert.equal(classificationSchema.safeParse(null).success, false)
})

test("fallback complaint detection, priority, redaction, rating and buttons", () => {
  assert.equal(likelyComplaint("The bathroom was dirty", null), true)
  assert.equal(likelyComplaint("Lovely stay", 5), false)
  assert.equal(likelyComplaint("ok", 2), true)
  assert.equal(looksLikeFeedback("The room was very clean"), true)
  assert.equal(looksLikeFeedback("Can I book the room again?"), false)
  assert.equal(complaintPriority({ text: "something was stolen", rating: null, sentiment: "NEUTRAL" }), "CRITICAL")
  assert.equal(complaintPriority({ text: "bad", rating: 1, sentiment: null }), "HIGH")
  assert.equal(complaintPriority({ text: "tap drips", rating: 4, sentiment: "NEUTRAL" }), "MEDIUM")
  const red = redact("Asha Rao called from +91 98765 43210 or asha@example.com", "Asha Rao")
  assert.doesNotMatch(red, /Asha|Rao|98765|example\.com/)
  assert.equal(parseRating("4/5 great"), 4)
  assert.equal(parseRating("5 stars"), 5)
  assert.equal(parseRating("2 out of 5. The bathroom was dirty"), 2)
  assert.equal(parseRating("2, not great"), 2)
  assert.equal(parseRating("We were 3 people"), null)
  assert.equal(feedbackButton("fb_never"), "never")
  assert.equal(feedbackButton("something"), null)
})

test("feedback and guest complaint tickets are internal", () => {
  assert.equal(isInternalTicket({ category: "GUEST_COMPLAINT", subcategory: null }), true)
  // Still internal if staff re-categorise it.
  assert.equal(isInternalTicket({ category: "PLUMBING", subcategory: "FEEDBACK: ROOM" }), true)
  assert.equal(isInternalTicket({ category: "PLUMBING", subcategory: "Tap" }), false)
})

test("Twilio signature: valid, forged, missing, unconfigured; only an explicit log switches enforcement off", () => {
  const env = { TWILIO_AUTH_TOKEN: "test-token", TWILIO_WEBHOOK_URL: "https://os.example.com/api/whatsapp/webhook" }
  const params = new URLSearchParams("From=whatsapp%3A%2B919876543210&Body=hi")
  const signature = twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, env.TWILIO_WEBHOOK_URL, Object.fromEntries(params))
  assert.equal(verifyTwilioSignature({ signature, params }, env), "VALID")
  assert.equal(verifyTwilioSignature({ signature: "forged", params }, env), "INVALID")
  assert.equal(verifyTwilioSignature({ signature: null, params }, env), "MISSING")
  assert.equal(verifyTwilioSignature({ signature, params }, {}), "UNCONFIGURED")
  assert.equal(signatureMode({}), "enforce")
  assert.equal(signatureMode({ TWILIO_SIGNATURE_MODE: "  " }), "enforce")
  assert.equal(signatureMode({ TWILIO_SIGNATURE_MODE: "LOG" }), "log")
  assert.equal(signatureMode({ TWILIO_SIGNATURE_MODE: "enforec" }), "enforce")
})
