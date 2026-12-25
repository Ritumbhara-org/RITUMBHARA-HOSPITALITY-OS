// Tells the team about a complaint: the admin bell and one email to the team inbox. SERVER-ONLY.
// The email carries no guest name or contact details. Failures are retried by the cron run.

import { prisma } from "@/lib/prisma"
import { notifyAdmin, recordNotification } from "@/lib/notifications/service"
import { complaintFeedback, complaintEmailFailed } from "@/lib/notifications/builders"
import { resendConfigured, sendEmailReply } from "@/lib/inbox/email-send"
import { feedbackConfig } from "./config"
import { SAFETY_SUBCATEGORY } from "@/lib/tickets/guest-visibility"
import { REVIEW_REASONS, type ReviewReason } from "./review-reasons"

export const MAX_EMAIL_ATTEMPTS = 5

async function load(feedbackId: string) {
  return prisma.feedback.findUnique({
    where: { id: feedbackId },
    include: { ticket: true, property: true, reservation: { include: { unit: true } }, _count: { select: { updates: true } } },
  })
}

export const MAX_BELL_TRIES = 8

export async function notifyBell(feedbackId: string, now: Date = new Date()): Promise<void> {
  const claimed = await prisma.feedback.updateMany({
    where: {
      id: feedbackId,
      ticketId: { not: null },
      bellNotifiedAt: null,
      bellTries: { lt: MAX_BELL_TRIES },
      OR: [{ nextBellAt: null }, { nextBellAt: { lte: now } }],
    },
    data: { bellNotifiedAt: now, bellTries: { increment: 1 } },
  })
  if (claimed.count !== 1) return
  let stored = false
  try {
    const f = await load(feedbackId)
    if (!f?.ticket) return
    stored = await recordNotification(
      complaintFeedback({
        ticketId: f.ticket.id,
        priority: f.ticket.priority,
        // A safety case is described only inside the OS.
        summary: f.ticket.subcategory === SAFETY_SUBCATEGORY ? null : f.summary,
        propertyName: f.property.name,
        propertyId: f.propertyId,
      }),
    )
  } finally {
    // Release the claim so the scheduler tries again, a little later each time.
    if (!stored) {
      const row = await prisma.feedback.findUnique({ where: { id: feedbackId }, select: { bellTries: true } })
      await prisma.feedback.updateMany({
        where: { id: feedbackId },
        data: { bellNotifiedAt: null, nextBellAt: new Date(now.getTime() + Math.min(row?.bellTries ?? 1, 12) * 5 * 60 * 1000) },
      })
    }
  }
}

/**
 * A low rating or an urgent word raises the bell before the model has answered, so it first carries the
 * "not classified yet" placeholder. Once classification is done, swap in the real summary. Only the text of an
 * unread bell changes: no new count, no new push, and a bell the team has already read is left alone.
 */
export async function refreshBell(feedbackId: string): Promise<void> {
  const f = await load(feedbackId)
  if (!f?.ticket || !f.bellNotifiedAt || f.classifyStatus !== "DONE") return
  const draft = complaintFeedback({
    ticketId: f.ticket.id,
    priority: f.ticket.priority,
    summary: f.ticket.subcategory === SAFETY_SUBCATEGORY ? null : f.summary,
    propertyName: f.property.name,
    propertyId: f.propertyId,
  })
  await prisma.adminNotification.updateMany({
    where: { groupKey: draft.groupKey, type: draft.type, readAt: null, NOT: { body: draft.body } },
    data: { body: draft.body },
  })
}

export type EmailResult = "sent" | "skipped" | "failed" | "not_configured"

export async function emailTeam(feedbackId: string, now: Date = new Date(), fetchImpl: typeof fetch = fetch): Promise<EmailResult> {
  const to = feedbackConfig().teamEmail
  if (!to || !resendConfigured()) {
    // Attempts are not used up: the email goes out once the settings exist.
    await prisma.feedback.updateMany({
      where: { id: feedbackId, teamEmailedAt: null },
      data: { emailError: "Email is not set up (FEEDBACK_TEAM_EMAIL, RESEND_API_KEY, INBOX_FROM_EMAIL)" },
    })
    return "not_configured"
  }
  // Claiming also pushes the next try into the future, so two runs cannot both send.
  const claimed = await prisma.feedback.updateMany({
    where: {
      id: feedbackId,
      ticketId: { not: null },
      teamEmailedAt: null,
      teamEmailAttempts: { lt: MAX_EMAIL_ATTEMPTS },
      OR: [{ nextEmailAt: null }, { nextEmailAt: { lte: now } }],
    },
    data: { teamEmailAttempts: { increment: 1 }, nextEmailAt: new Date(now.getTime() + 10 * 60 * 1000) },
  })
  if (claimed.count !== 1) return "skipped"
  const f = await load(feedbackId)
  if (!f?.ticket) return "skipped"

  const base = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "")
  const unit = f.reservation?.unit?.name
  const result = await sendEmailReply(
    {
      to,
      subject: `[Complaint${f.alertCount ? " · raised again" : ""}] ${f.property.name} · ${f.ticket.priority} · ticket ${f.ticket.id}`,
      text: [
        "A guest complaint was raised from post-stay feedback.",
        "",
        `Ticket: ${f.ticket.id}`,
        `Property: ${f.property.name}${unit ? ` (${unit})` : ""}`,
        `Issue: ${f.issueTypes.join(", ") || "OTHER"}`,
        `Priority: ${f.ticket.priority}`,
        `Sentiment: ${f.sentiment ?? "not classified"}`,
        `Summary: ${f.ticket.subcategory !== SAFETY_SUBCATEGORY && f.summary ? f.summary : "See the feedback record."}`,
        ...(f._count.updates ? [`Later messages: ${f._count.updates}. Read them on the Feedback page.`] : []),
        ...(f.reviewReasons.length && !f.reviewedAt
          ? [`Check before acting: ${(f.reviewReasons as ReviewReason[]).map((r) => REVIEW_REASONS[r] ?? r).join("; ")}.`]
          : []),
        ...(f.senderVerified === false ? ["Sent from the booking link without a code."] : []),
        "",
        base ? `Open it: ${base}/operations?ticket=${f.ticket.id}` : "Open it in the OS under Operations.",
      ].join("\n"),
      timeoutMs: 10_000, // a hung provider must not use up a scheduler run
      // A raised complaint is a new email, not a repeat of the first.
      idempotencyKey: `feedback-complaint-${f.id}` + (f.alertCount ? `-${f.alertCount}` : ""),
    },
    fetchImpl,
  )
  if (result.ok) {
    // Not marked as sent if the complaint was raised again while this one was going out.
    await prisma.feedback.updateMany({ where: { id: feedbackId, alertCount: f.alertCount }, data: { teamEmailedAt: now, emailError: null, nextEmailAt: null } })
    return "sent"
  }
  const attempts = f.teamEmailAttempts
  await prisma.feedback.update({
    where: { id: feedbackId },
    data: { emailError: result.error.slice(0, 200), nextEmailAt: new Date(now.getTime() + attempts * 15 * 60 * 1000) },
  })
  if (attempts >= MAX_EMAIL_ATTEMPTS) await notifyAdmin(complaintEmailFailed({ ticketId: f.ticket.id, propertyId: f.propertyId }))
  return "failed"
}

/** An urgent message that could not be tied to one stay. No guest details; the Inbox has the message. */
export async function emailUnclearUrgent(messageSid: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const to = feedbackConfig().teamEmail
  if (!to || !resendConfigured()) return
  const base = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "")
  const result = await sendEmailReply(
    {
      to,
      subject: "[Urgent guest message] Which stay is it about?",
      text: [
        "A guest reported a possible safety or theft problem on WhatsApp.",
        "Their number has more than one recent stay, so it was not added to any of them.",
        "",
        base ? `Read it now: ${base}/inbox` : "Read it now in the OS Inbox.",
      ].join("\n"),
      timeoutMs: 10_000,
      idempotencyKey: `feedback-unclear-${messageSid}`,
    },
    fetchImpl,
  )
  if (!result.ok) console.error("[Feedback] could not email about an unclear urgent message")
}
