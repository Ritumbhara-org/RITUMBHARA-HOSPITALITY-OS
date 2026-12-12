// Classify a feedback, then raise the ticket and notify. SERVER-ONLY. Safe to repeat at every step.

import { prisma } from "@/lib/prisma"
import { classifyFeedback, likelyComplaint, redact } from "./classify"
import { ensureComplaintTicket } from "./tickets"
import { emailTeam, notifyBell } from "./notify"

export const MAX_CLASSIFY_TRIES = 5

export const FALLBACK_REPLY =
  "Thank you for taking the time to share your feedback about your stay. We have noted it and our team will look into it."

async function classify(feedbackId: string, now: Date): Promise<void> {
  const claimed = await prisma.feedback.updateMany({
    where: {
      id: feedbackId,
      classifyStatus: "PENDING",
      AND: [{ OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] }, { OR: [{ nextClassifyAt: null }, { nextClassifyAt: { lte: now } }] }],
    },
    data: { lockedUntil: new Date(now.getTime() + 2 * 60 * 1000), classifyTries: { increment: 1 } },
  })
  if (claimed.count !== 1) return
  const f = await prisma.feedback.findUnique({ where: { id: feedbackId }, include: { guest: true } })
  if (!f) return

  // Only write the result if the text is still the text that was classified (a guest may have added to it).
  const where = { id: feedbackId, text: f.text }
  try {
    const c = await classifyFeedback(f.text, f.rating)
    await prisma.feedback.updateMany({
      where,
      data: {
        sentiment: c.sentiment,
        issueTypes: c.issueTypes,
        isComplaint: c.isComplaint || (f.rating !== null && f.rating <= 2) || !!f.ticketId,
        summary: redact(c.summary, f.guest?.name).slice(0, 400),
        suggestedReply: c.suggestedReply,
        classifyStatus: "DONE",
        classifyError: null,
        nextClassifyAt: null,
        lockedUntil: null,
      },
    })
  } catch (error) {
    const message = (error instanceof Error ? error.message : "classification failed").slice(0, 200)
    const giveUp = f.classifyTries >= MAX_CLASSIFY_TRIES
    const complaint = likelyComplaint(f.text, f.rating) || !!f.ticketId
    await prisma.feedback.updateMany({
      where,
      data: giveUp
        ? {
            classifyStatus: "FAILED",
            classifyError: message,
            isComplaint: complaint,
            issueTypes: ["OTHER"],
            summary: complaint ? "A guest reported a problem. Automatic classification failed, so please read the feedback." : null,
            suggestedReply: FALLBACK_REPLY,
            lockedUntil: null,
          }
        : { classifyError: message, nextClassifyAt: new Date(now.getTime() + f.classifyTries * 5 * 60 * 1000), lockedUntil: null },
    })
    console.error("[Feedback] classification failed for", feedbackId)
  }
}

/** Ticket, bell and email for a complaint that has been classified. */
export async function followUp(feedbackId: string, now: Date = new Date()): Promise<void> {
  const ticket = await ensureComplaintTicket(feedbackId, now)
  if (!ticket) return
  await notifyBell(feedbackId, now)
  await emailTeam(feedbackId, now)
}

export async function processFeedback(feedbackId: string, now: Date = new Date()): Promise<void> {
  try {
    await classify(feedbackId, now)
    await followUp(feedbackId, now)
  } catch {
    console.error("[Feedback] processing failed for", feedbackId)
  }
}

/** The cron sweep: anything not classified, ticketed or notified yet. */
export async function processPending(now: Date = new Date(), limit = 10): Promise<number> {
  const rows = await prisma.feedback.findMany({
    where: {
      OR: [
        { classifyStatus: "PENDING", OR: [{ nextClassifyAt: null }, { nextClassifyAt: { lte: now } }] },
        { isComplaint: true, ticketId: null },
        { ticketId: { not: null }, bellNotifiedAt: null },
        { ticketId: { not: null }, teamEmailedAt: null, teamEmailAttempts: { lt: 5 }, OR: [{ nextEmailAt: null }, { nextEmailAt: { lte: now } }] },
      ],
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: limit,
  })
  const startedAt = Date.now()
  let done = 0
  for (const row of rows) {
    if (Date.now() - startedAt > 20_000) break
    await processFeedback(row.id, now)
    done++
  }
  return done
}
