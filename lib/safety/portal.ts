// Safety first for the booking page chat: an urgent or unclear message never reaches the model. SERVER-ONLY.

import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { reportEmergency } from "@/lib/guests/requests"
import { assessMessage } from "./assess"
import { guestHeldReply, urgentReply } from "./replies"
import { queueMessage } from "./review"

const HOUR = 60 * 60 * 1000
/** Anyone with the page link can chat, so one booking cannot flood the review list. */
const MAX_HELD_PER_HOUR = 5

interface Stay {
  id: string
  guestId: string
  unitId: string
  unit: { propertyId: string; name: string }
}

async function hold(stay: Stay, text: string, viewer: string | null): Promise<boolean> {
  const prefix = `portal-${stay.id}-`
  const externalId = prefix + createHash("sha256").update(`${text}\n${Math.floor(Date.now() / HOUR)}`).digest("hex").slice(0, 24)
  const [same, recent] = await Promise.all([
    prisma.guestMessage.findUnique({ where: { externalId }, select: { id: true } }),
    prisma.guestMessage.count({ where: { externalId: { startsWith: prefix }, createdAt: { gte: new Date(Date.now() - HOUR) } } }),
  ])
  if (same) return true
  if (recent >= MAX_HELD_PER_HOUR) return false
  // Without a verified session nobody's number is attached to the words.
  const from = `[Booking page chat, ${stay.unit.name}${viewer ? "" : ", not verified"}]`
  return queueMessage({ phone: viewer ?? "", externalId, text: `${from} ${text}`, reason: "SAFETY_CHECK" })
}

/** The fixed reply when the model must not answer, or null to carry on. */
export async function screenPortalMessage(stay: Stay, text: string, viewer: string | null): Promise<string | null> {
  const verdict = await assessMessage(text)
  if (verdict.level === "none") return null
  if (verdict.level === "review") return guestHeldReply(await hold(stay, text, viewer))
  try {
    // The same path as the "Report an emergency" button, with its limits and unverified marking.
    const result = await reportEmergency(stay, { type: verdict.category, details: text.slice(0, 500), verified: !!viewer })
    return result.ok ? urgentReply(result.alerted) : urgentReply(false)
  } catch (error) {
    console.error("[Safety] a booking page emergency could not be reported:", (error as Error)?.name)
    return urgentReply(false)
  }
}
