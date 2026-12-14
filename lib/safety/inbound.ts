// Safety first for a provider route that has no checks of its own (Meta). SERVER-ONLY.
// The Twilio webhook does the same steps inline, together with feedback and opt-out handling.

import { prisma } from "@/lib/prisma"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { assessMessage } from "./assess"
import { acknowledgeFromWhatsApp, escalate } from "./incidents"
import { guestHeldReply, MEDIA_SAVED, MEDIA_UNSAVED, urgentReply } from "./replies"
import { queueMessage } from "./review"

export async function isTeamNumber(phone: string): Promise<boolean> {
  try {
    const sender = normalizePhoneNumber(phone)
    const team = await prisma.teamMember.findMany({ where: { isActive: true }, select: { whatsappNumber: true } })
    return team.some((t: { whatsappNumber: string }) => !!t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === sender)
  } catch {
    return false // when unsure, treat as a guest
  }
}

export interface InboundMessage {
  phone: string
  externalId: string
  text: string
  media: string[]
  mediaTypes: string[]
}

/** The reply when nothing else may answer the message, or null to carry on. Team messages are screened by the task handler. */
export async function screenInbound(message: InboundMessage): Promise<string | null> {
  const { phone, text, media } = message
  if (await isTeamNumber(phone)) {
    return text ? acknowledgeFromWhatsApp(normalizePhoneNumber(phone), text).catch(() => null) : null
  }
  const verdict = await assessMessage(text)
  if (verdict.level === "urgent") {
    try {
      return urgentReply((await escalate({ ...message, category: verdict.category })).notified)
    } catch (error) {
      console.error("[Safety] an urgent message could not be escalated:", (error as Error)?.name)
      return urgentReply(false)
    }
  }
  if (verdict.level === "review") return guestHeldReply(await queueMessage({ ...message, reason: "SAFETY_CHECK" }))
  if (media.length) {
    const saved = await queueMessage({ ...message, reason: "MEDIA" })
    if (!text) return saved ? MEDIA_SAVED : MEDIA_UNSAVED
  }
  return null
}
