// Classify a feedback, then raise the ticket and notify. SERVER-ONLY. Safe to repeat at every step.
//
// Each step is separate: a step that fails for one feedback is recorded on that row, retried later with a delay,
// and never holds back another step or another guest's complaint.

import { prisma } from "@/lib/prisma"
import { notifyAdmin } from "@/lib/notifications/service"
import { complaintTicketFailed } from "@/lib/notifications/builders"
import { resendConfigured } from "@/lib/inbox/email-send"
import { classifyFeedback, clearlyPositive, redact } from "./classify"
import { feedbackConfig } from "./config"
import { ensureComplaintTicket, isUrgent, refreshTicket } from "./tickets"
import { MAX_BELL_TRIES, MAX_EMAIL_ATTEMPTS, emailTeam, notifyBell } from "./notify"
import { flagForReview } from "./review"
import { holdsCredential, roomSecrets } from "@/lib/guests/redact"

export const MAX_CLASSIFY_TRIES = 5
export const MAX_TICKET_TRIES = 8

export const FALLBACK_REPLY =
  "Thank you for taking the time to share your feedback about your stay. We have noted it and our team will look into it."

const PENDING_SUMMARY = "A guest may have reported a problem. It has not been classified yet, so please read the feedback."

/** Marks a feedback as a complaint without waiting for the model. Does nothing once it has been classified. */
async function raiseWithoutModel(feedbackId: string): Promise<void> {
  await prisma.feedback.updateMany({
    where: { id: feedbackId, classifyStatus: { not: "DONE" }, OR: [{ isComplaint: null }, { isComplaint: false }] },
    data: { isComplaint: true },
  })
  await prisma.feedback.updateMany({ where: { id: feedbackId, classifyStatus: { not: "DONE" }, summary: null }, data: { summary: PENDING_SUMMARY } })
}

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
  const f = await prisma.feedback.findUnique({ where: { id: feedbackId }, include: { guest: true, reservation: { include: { unit: { include: { property: true } } } } } })
  if (!f) return

  // Only write the result if the text is still the text that was classified (a guest may have added to it).
  const where = { id: feedbackId, text: f.text }
  try {
    const c = await classifyFeedback(f.text, f.rating)
    // The summary goes into tickets, alerts and email: never with a code or password in it.
    const summary = redact(c.summary, f.guest?.name).slice(0, 400)
    const safe = holdsCredential(summary, roomSecrets(f.reservation?.unit)) ? "See the feedback record." : summary
    await prisma.feedback.updateMany({
      where,
      data: {
        sentiment: c.sentiment,
        issueTypes: c.issueTypes,
        isComplaint: c.isComplaint || (f.rating !== null && f.rating <= 2) || isUrgent(f.text) || !!f.ticketId,
        summary: safe,
        suggestedReply: c.suggestedReply,
        classifyStatus: "DONE",
        classifyError: null,
        nextClassifyAt: null,
        lockedUntil: null,
      },
    })
    const mismatch = f.rating !== null && ((f.rating >= 4 && c.sentiment === "NEGATIVE") || (f.rating <= 2 && c.sentiment === "POSITIVE"))
    if (mismatch) await flagForReview(feedbackId, ["RATING_MISMATCH"])
  } catch (error) {
    const message = (error instanceof Error ? error.message : "classification failed").slice(0, 200)
    // The complaint goes to the team now. Classification is retried separately.
    if (!clearlyPositive(f.text, f.rating)) await raiseWithoutModel(feedbackId)
    const giveUp = f.classifyTries >= MAX_CLASSIFY_TRIES
    await prisma.feedback.updateMany({
      where,
      data: giveUp
        ? { classifyStatus: "FAILED", classifyError: message, issueTypes: ["OTHER"], suggestedReply: FALLBACK_REPLY, lockedUntil: null }
        : { classifyError: message, nextClassifyAt: new Date(now.getTime() + f.classifyTries * 5 * 60 * 1000), lockedUntil: null },
    })
    if (giveUp) {
      await prisma.feedback.updateMany({ where: { id: feedbackId, isComplaint: null }, data: { isComplaint: false } })
      await flagForReview(feedbackId, ["UNCLASSIFIED"])
    }
    console.error("[Feedback] classification failed for", feedbackId)
  }
}

/** Creates the ticket if one is owed. A failure is counted on the row and retried later, a limited number of times. */
async function raiseTicket(feedbackId: string, now: Date): Promise<boolean> {
  try {
    return !!(await ensureComplaintTicket(feedbackId, now))
  } catch {
    console.error("[Feedback] could not create the ticket for", feedbackId)
    await prisma.feedback.updateMany({ where: { id: feedbackId }, data: { ticketTries: { increment: 1 } } })
    const row = await prisma.feedback.findUnique({ where: { id: feedbackId }, select: { ticketTries: true, propertyId: true } })
    if (!row) return false
    await prisma.feedback.updateMany({
      where: { id: feedbackId },
      data: { nextTicketAt: new Date(now.getTime() + Math.min(row.ticketTries, 12) * 5 * 60 * 1000) },
    })
    if (row.ticketTries === MAX_TICKET_TRIES) await notifyAdmin(complaintTicketFailed({ feedbackId, propertyId: row.propertyId }))
    return false
  }
}

async function isolated(label: string, feedbackId: string, step: () => Promise<unknown>): Promise<void> {
  try {
    await step()
  } catch {
    console.error(`[Feedback] ${label} failed for`, feedbackId)
  }
}

/** Ticket, bell and email for a complaint. A failed bell does not stop the email, and the other way round. */
export async function followUp(feedbackId: string, now: Date = new Date()): Promise<void> {
  if (!(await raiseTicket(feedbackId, now))) return
  await isolated("bell", feedbackId, () => notifyBell(feedbackId, now))
  await isolated("email", feedbackId, () => emailTeam(feedbackId, now))
}

export async function processFeedback(feedbackId: string, now: Date = new Date()): Promise<void> {
  await isolated("processing", feedbackId, async () => {
    // Safety reports and very low ratings do not wait for the model at all.
    const f = await prisma.feedback.findUnique({ where: { id: feedbackId }, select: { text: true, rating: true } })
    if (!f) return
    if (isUrgent(f.text) || (f.rating !== null && f.rating <= 2)) {
      await raiseWithoutModel(feedbackId)
      await followUp(feedbackId, now)
    }
    await isolated("classification", feedbackId, () => classify(feedbackId, now))
    await isolated("ticket update", feedbackId, () => refreshTicket(feedbackId, now))
    await followUp(feedbackId, now)
  })
}

// How long feedback may sit unclassified before the scheduler raises it without the model (covers a run that died).
const UNCLASSIFIED_GRACE_MS = 10 * 60 * 1000

/**
 * The cron sweep. One queue per step, each with its own limit and time budget, so rows that keep failing in one
 * step (email not set up, say) cannot fill the run and starve the others, and a slow model cannot use up the time
 * of the database steps. Classification goes first so a healthy model sets the priority before the team is told;
 * the fallback after it covers whatever the model did not get to.
 */
export async function processPending(now: Date = new Date(), limit = 10): Promise<number> {
  const touched = new Set<string>()
  const due = (field: string) => ({ OR: [{ [field]: null }, { [field]: { lte: now } }] })

  async function drain(where: object, orderBy: object[], budgetMs: number, step: (id: string) => Promise<unknown>) {
    const startedAt = Date.now()
    let rows: { id: string }[] = []
    try {
      rows = await prisma.feedback.findMany({ where, select: { id: true }, orderBy, take: limit })
    } catch {
      console.error("[Feedback] could not read a queue")
    }
    for (const row of rows) {
      if (Date.now() - startedAt > budgetMs) break
      touched.add(row.id)
      await isolated("scheduled step", row.id, () => step(row.id))
    }
  }

  await drain(
    { classifyStatus: "PENDING", ...due("nextClassifyAt") },
    [{ classifyTries: "asc" }, { createdAt: "asc" }],
    18_000,
    (id) => processFeedback(id, now),
  )

  // Unclassified for too long, or the model already failed: do not wait any longer.
  await isolated("fallback queue", "sweep", async () => {
    const stale: { id: string; text: string; rating: number | null }[] = await prisma.feedback.findMany({
      where: {
        classifyStatus: "PENDING",
        ticketId: null,
        AND: [
          { OR: [{ isComplaint: null }, { isComplaint: false }] },
          { OR: [{ classifyTries: { gt: 0 } }, { createdAt: { lt: new Date(now.getTime() - UNCLASSIFIED_GRACE_MS) } }] },
          // Not while another run is asking the model about it right now.
          { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
        ],
      },
      select: { id: true, text: true, rating: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    })
    for (const f of stale.filter((r) => !clearlyPositive(r.text, r.rating)).slice(0, limit)) {
      await isolated("fallback", f.id, () => raiseWithoutModel(f.id))
    }
  })

  await drain(
    { isComplaint: true, ticketId: null, ticketTries: { lt: MAX_TICKET_TRIES }, ...due("nextTicketAt") },
    [{ ticketTries: "asc" }, { createdAt: "asc" }],
    8_000,
    (id) => followUp(id, now),
  )
  await drain(
    { ticketId: { not: null }, bellNotifiedAt: null, bellTries: { lt: MAX_BELL_TRIES }, ...due("nextBellAt") },
    [{ bellTries: "asc" }, { createdAt: "asc" }],
    4_000,
    (id) => notifyBell(id, now),
  )
  if (feedbackConfig().teamEmail && resendConfigured()) {
    await drain(
      { ticketId: { not: null }, teamEmailedAt: null, teamEmailAttempts: { lt: MAX_EMAIL_ATTEMPTS }, ...due("nextEmailAt") },
      [{ teamEmailAttempts: "asc" }, { createdAt: "asc" }],
      8_000,
      (id) => emailTeam(id, now),
    )
  }
  return touched.size
}
