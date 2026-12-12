// Sends one approved WhatsApp template through Twilio. SERVER-ONLY.
//
// Unlike lib/whatsapp/client it never falls back to free text (outside the 24-hour window that fails anyway),
// never reports success without credentials, and returns the message SID so replies can be matched.

import twilio from "twilio"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { resolveWhatsAppProvider } from "@/lib/whatsapp/meta/config"
import { isTwilioSendBlocked } from "@/lib/twilio/preview-guard"

export interface TemplateMessage {
  to: string // E.164
  contentSid: string
  variables: Record<string, string>
  statusCallback?: string // where Twilio reports delivery
}

// "rejected": Twilio definitely did not take the message, so trying again cannot duplicate it.
// "unknown": it may or may not have gone (timeout, network, server error), so it is not sent again.
export type SendOutcome = { ok: true; sid: string } | { ok: false; kind: "rejected" | "unknown"; error: string }

export type FeedbackTransport = (message: TemplateMessage) => Promise<SendOutcome>

const twilioTransport: FeedbackTransport = async (message) => {
  if (resolveWhatsAppProvider() === "meta") return { ok: false, kind: "rejected", error: "provider is not Twilio" }
  if (isTwilioSendBlocked()) return { ok: false, kind: "rejected", error: "sending is disabled on Preview" }
  const accountSid = process.env.TWILIO_ACCOUNT_SID
  const authToken = process.env.TWILIO_AUTH_TOKEN
  const from = process.env.TWILIO_WHATSAPP_NUMBER
  if (!accountSid || !authToken || !from) return { ok: false, kind: "rejected", error: "Twilio is not configured" }
  try {
    const client = twilio(accountSid, authToken, { timeout: 10_000 })
    const created = await client.messages.create({
      from: `whatsapp:${normalizePhoneNumber(from)}`,
      to: `whatsapp:${message.to}`,
      contentSid: message.contentSid,
      contentVariables: JSON.stringify(message.variables),
      ...(message.statusCallback ? { statusCallback: message.statusCallback } : {}),
    })
    return { ok: true, sid: created.sid }
  } catch (error) {
    const e = error as { status?: number; code?: number | string }
    const rejected = typeof e.status === "number" && e.status >= 400 && e.status < 500
    return { ok: false, kind: rejected ? "rejected" : "unknown", error: `Twilio ${e.status ?? "network"} ${e.code ?? ""}`.trim() }
  }
}

let transport: FeedbackTransport = twilioTransport

/** Tests only. Pass nothing to restore Twilio. */
export function setFeedbackTransport(next?: FeedbackTransport): void {
  transport = next ?? twilioTransport
}

export function sendTemplate(message: TemplateMessage): Promise<SendOutcome> {
  return transport(message)
}
