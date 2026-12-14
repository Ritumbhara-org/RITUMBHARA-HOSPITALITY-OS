// X-Twilio-Signature verification for the inbound WhatsApp webhook. SERVER-ONLY.
//
// TWILIO_WEBHOOK_URL must be the exact public URL Twilio calls (the signature is computed over it). The request's
// own URL is not used: behind Vercel it can differ from the configured one.
//
// It must match the "When a message comes in" URL in the Twilio console character for character: scheme, host, path,
// trailing slash and query string.
//
// TWILIO_SIGNATURE_MODE:
//   unset / "enforce"  anything but VALID is refused with 403. So is any unrecognised value: this fails closed.
//   "log"              for diagnosing a URL mismatch, and only when set on purpose. A request that does not verify is
//                      recorded and acknowledged, and NOTHING is done with it: no commands, no replies, no feedback.

import twilio from "twilio"

export type SignatureResult = "VALID" | "INVALID" | "MISSING" | "UNCONFIGURED"
export type SignatureMode = "log" | "enforce"

type Env = Record<string, string | undefined>

export function signatureMode(env: Env = process.env): SignatureMode {
  const v = (env.TWILIO_SIGNATURE_MODE || "").trim().toLowerCase()
  return v === "log" ? "log" : "enforce"
}

export function verifyTwilioSignature(input: { signature: string | null; params: URLSearchParams }, env: Env = process.env): SignatureResult {
  const authToken = (env.TWILIO_AUTH_TOKEN || "").trim()
  const url = (env.TWILIO_WEBHOOK_URL || "").trim()
  if (!authToken || !url) return "UNCONFIGURED"
  if (!input.signature) return "MISSING"
  try {
    return twilio.validateRequest(authToken, input.signature, url, Object.fromEntries(input.params.entries())) ? "VALID" : "INVALID"
  } catch {
    return "INVALID"
  }
}
