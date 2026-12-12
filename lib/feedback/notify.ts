// Tells the team about a complaint: the admin bell and one email to the team inbox. SERVER-ONLY.
// The email carries no guest name or contact details. Failures are retried by the cron run.

import { prisma } from "@/lib/prisma"
import { notifyAdmin, recordNotification } from "@/lib/notifications/service"
import { complaintFeedback, complaintEmailFailed } from "@/lib/notifications/builders"
import { resendConfigured, sendEmailReply } from "@/lib/inbox/email-send"
import { feedbackConfig } from "./config"

export const MAX_EMAIL_ATTEMPTS = 5

async function load(feedbackId: string) {
  return prisma.feedback.findUnique({
    where: { id: feedbackId },
    include: { ticket: true, property: true, reservation: { include: { unit: true } } },
  })
}

export async function notifyBell(feedbackId: string, now: Date = new Date()): Promise<void> {
  const claimed = await prisma.feedback.updateMany({ where: { id: feedbackId, ticketId: { not: null }, bellNotifiedAt: null }, data: { bellNotifiedAt: now } })
  if (claimed.count !== 1) return
  const f = await load(feedbackId)
  if (!f?.ticket) return
  const stored = await recordNotification(
    complaintFeedback({
      ticketId: f.ticket.id,
      priority: f.ticket.priority,
      summary: f.summary,
      propertyName: f.property.name,
      propertyId: f.propertyId,
    }),
  )
  if (!stored) await prisma.feedback.update({ where: { id: feedbackId }, data: { bellNotifiedAt: null } })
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
      subject: `[Complaint] ${f.property.name} · ${f.ticket.priority} · ticket ${f.ticket.id}`,
      text: [
        "A guest complaint was raised from post-stay feedback.",
        "",
        `Ticket: ${f.ticket.id}`,
        `Property: ${f.property.name}${unit ? ` (${unit})` : ""}`,
        `Issue: ${f.issueTypes.join(", ") || "OTHER"}`,
        `Priority: ${f.ticket.priority}`,
        `Sentiment: ${f.sentiment ?? "not classified"}`,
        `Summary: ${f.summary ?? "See the feedback record."}`,
        "",
        base ? `Open it: ${base}/operations?ticket=${f.ticket.id}` : "Open it in the OS under Operations.",
      ].join("\n"),
      idempotencyKey: `feedback-complaint-${f.id}`,
    },
    fetchImpl,
  )
  if (result.ok) {
    await prisma.feedback.update({ where: { id: feedbackId }, data: { teamEmailedAt: now, emailError: null, nextEmailAt: null } })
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
