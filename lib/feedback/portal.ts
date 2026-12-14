// Feedback from the guest portal (/stay/<id>). SERVER-ONLY.
//
// No WhatsApp code is asked for, on purpose: a guest who has left must be able to complain. The booking id in the
// link is the key, so it is accepted only for a stay that is over, and the answer says nothing about the booking.
// Whether the sender had proved their number is recorded for staff. Someone else with the link may have written
// first, so nothing later is refused or thrown away: it is kept as an update (record.ts). Without a verified number
// it does not stop the WhatsApp request or reminders (answered.ts).

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { feedbackConfig } from "./config"
import { DAY, checkoutTime, feedbackPhone } from "./rules"
import { recordStayMessage } from "./record"
import { flagForReview, submissionReasons } from "./review"

export const portalFeedbackSchema = z.object({
  text: z.string().trim().min(3).max(2000),
  rating: z.number().int().min(1).max(5).nullish(),
  kind: z.enum(["addition", "correction"]).nullish(),
})

export type PortalState = "open" | "submitted" | "closed"

const PORTAL_WINDOW_MS = 30 * DAY

export async function portalState(reservationId: string, now: Date = new Date()): Promise<PortalState> {
  const config = feedbackConfig()
  // Only the switch and the start date: the form must work even when WhatsApp or its templates do not.
  if (!config.switchedOn || !config.startAt) return "closed"
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { feedback: true } })
  if (!r) return "closed"
  // CONFIRMED too: nothing marks a direct booking as left unless staff do. Those are flagged for review.
  if (r.status !== "CHECKED_OUT" && r.status !== "CHECKED_IN" && r.status !== "CONFIRMED") return "closed"
  const left = checkoutTime(r.checkOut)
  if (r.status !== "CHECKED_OUT" && left > now) return "closed"
  if (left < config.startAt || now.getTime() - left.getTime() > PORTAL_WINDOW_MS) return "closed"
  // "submitted" still accepts more: the same eligibility applies to it.
  return r.feedback ? "submitted" : "open"
}

export type PortalResult = { ok: true; feedbackId: string } | { ok: false; status: 400 | 403; error: string }

const CLOSED = { ok: false as const, status: 403 as const, error: "Feedback is not open for this stay." }

export async function submitPortalFeedback(
  reservationId: string,
  body: unknown,
  now: Date = new Date(),
  sender: { verified: boolean } = { verified: false },
): Promise<PortalResult> {
  const parsed = portalFeedbackSchema.safeParse(body)
  if (!parsed.success) return { ok: false, status: 400, error: "Please write between 3 and 2000 characters." }
  const state = await portalState(reservationId, now)
  if (state === "closed") return CLOSED

  const { text } = parsed.data
  const rating = parsed.data.rating ?? null
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { guest: true, unit: { include: { property: true } } } })
  if (!r) return CLOSED
  const reasons = state === "open" ? await submissionReasons(text, r, now) : []
  const recorded = await recordStayMessage(
    { reservationId, guestId: r.guestId, propertyId: r.propertyId, phone: feedbackPhone(r.guest?.phone) },
    { source: "PORTAL", kind: parsed.data.kind === "correction" ? "CORRECTION" : "ADDITION", text, rating, senderVerified: sender.verified },
    now,
  )
  if (!recorded) return CLOSED
  // Later messages are flagged when they are processed.
  if (recorded.created) await flagForReview(recorded.feedbackId, reasons).catch(() => console.error("[Feedback] could not flag", recorded.feedbackId))
  return { ok: true, feedbackId: recorded.feedbackId }
}
