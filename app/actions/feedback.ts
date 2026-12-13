"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/guard"
import { prisma } from "@/lib/prisma"
import { followUp, processFeedback } from "@/lib/feedback/process"
import { emailTeam } from "@/lib/feedback/notify"
import { liftOptOut } from "@/lib/feedback/store"

type ActionResult = { ok: true } | { ok: false; error: string }

const done = (): ActionResult => {
  revalidatePath("/feedback")
  return { ok: true }
}

export async function retryClassification(feedbackId: string): Promise<ActionResult> {
  await requireAdmin()
  await prisma.feedback.updateMany({
    where: { id: String(feedbackId), classifyStatus: "FAILED" },
    data: { classifyStatus: "PENDING", classifyTries: 0, nextClassifyAt: null, lockedUntil: null },
  })
  await processFeedback(String(feedbackId))
  return done()
}

export async function markAsComplaint(feedbackId: string): Promise<ActionResult> {
  await requireAdmin()
  const updated = await prisma.feedback.updateMany({ where: { id: String(feedbackId) }, data: { isComplaint: true } })
  if (!updated.count) return { ok: false, error: "Feedback not found" }
  await followUp(String(feedbackId))
  return done()
}

export async function resendComplaintEmail(feedbackId: string): Promise<ActionResult> {
  await requireAdmin()
  await prisma.feedback.updateMany({ where: { id: String(feedbackId), teamEmailedAt: null }, data: { teamEmailAttempts: 0, nextEmailAt: null } })
  const result = await emailTeam(String(feedbackId))
  revalidatePath("/feedback")
  if (result === "sent" || result === "skipped") return { ok: true }
  return { ok: false, error: result === "not_configured" ? "Email is not set up yet" : "Email could not be sent" }
}

/** Only at the guest's own request. */
export async function allowFeedbackMessages(phone: string): Promise<ActionResult> {
  await requireAdmin()
  await liftOptOut(String(phone))
  return done()
}

/** A person has looked at a flagged feedback. Records who; changes nothing else. */
export async function markFeedbackReviewed(feedbackId: string): Promise<ActionResult> {
  const session = await requireAdmin()
  const updated = await prisma.feedback.updateMany({ where: { id: String(feedbackId), reviewedAt: null }, data: { reviewedAt: new Date(), reviewedBy: session.u } })
  if (!updated.count) return { ok: false, error: "Feedback not found" }
  return done()
}
