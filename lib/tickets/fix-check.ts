// "Is it fixed?" After a guest's request is marked done, the guest is asked, and their own YES or NO settles it.
// YES closes the ticket, NO reopens it and tells the assignee. SERVER-ONLY.
//
// The question goes out as ordinary text, so only inside WhatsApp's 24-hour window (the guest wrote to us in the
// last day). Outside it, the approved ticket_resolved template is sent as before and nothing is asked.

import { prisma } from "@/lib/prisma"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { parseFixAnswer } from "./fix-answer"
import { checkReopen } from "./ownership"

/** WhatsAppMessage.relatedEntityType of the question. An answer counts only while this is the last thing we sent. */
export const FIX_CHECK = "TICKET_FIX_CHECK"
// A little under 24 hours, so a slow send cannot fall outside the window.
const WINDOW_MS = 23.5 * 60 * 60 * 1000

export const fixQuestion = (name: string, issue: string) =>
  `Hi ${name}, our team has marked your request "${issue}" as done. Is it fixed? Reply YES or NO.`

export const FIX_REPLIES = {
  yes: "Thank you for confirming. We have closed your request. Message us any time if you need anything else.",
  no: "Sorry about that. We have reopened your request and told the team. If it is urgent, please call 9503002629.",
}

const sameNumber = (phone: string) => ({ contains: phone.replace(/\D/g, "").slice(-10) })

/** The guest wrote to us recently enough for an ordinary text to be delivered. */
export async function canAskByText(phone: string, now: Date = new Date()): Promise<boolean> {
  const number = normalizePhoneNumber(phone)
  const recent = await prisma.whatsAppMessage.findMany({
    where: { direction: "INBOUND", status: "RECEIVED", from: sameNumber(number), createdAt: { gte: new Date(now.getTime() - WINDOW_MS) } },
    select: { from: true },
  })
  return recent.some((m) => normalizePhoneNumber(m.from) === number)
}

/** Settles the ticket when this message answers our question. Null: not an answer, so the normal chat handles it. */
export async function answerFixCheck(phone: string, text: string): Promise<string | null> {
  const answer = parseFixAnswer(text)
  if (!answer) return null

  const number = normalizePhoneNumber(phone)
  const recent = await prisma.whatsAppMessage.findMany({
    where: { direction: "OUTBOUND", to: sameNumber(number), status: { notIn: ["FAILED", "BLOCKED_PREVIEW"] } },
    orderBy: { createdAt: "desc" },
    take: 20,
  })
  const last = recent.find((m) => normalizePhoneNumber(m.to) === number)
  if (last?.relatedEntityType !== FIX_CHECK || !last.relatedEntityId) return null

  const guests = (await prisma.guest.findMany({ select: { id: true, name: true, phone: true } }))
    .filter((g) => g.phone && normalizePhoneNumber(g.phone) === number)
  const check = await checkReopen(last.relatedEntityId, { guests, staff: [] })
  if (!check.ok || check.ticket.status !== "RESOLVED") return null

  const { ticket } = check
  const status = answer === "YES" ? ("CLOSED" as const) : ("REOPENED" as const)
  const settled = await prisma.$transaction(async (tx) => {
    // The status condition makes a repeated or parallel answer a no-op.
    const { count } = await tx.ticket.updateMany({
      where: { id: ticket.id, status: "RESOLVED" },
      data: answer === "YES" ? { status, closedAt: new Date() } : { status, resolvedAt: null },
    })
    if (count !== 1) return false
    await tx.ticketAuditLog.create({
      data: {
        ticketId: ticket.id,
        action: answer === "YES" ? "GUEST_CONFIRMED_FIXED" : "GUEST_SAID_NOT_FIXED",
        actorId: check.actorId,
        actorType: "GUEST",
        fromStatus: "RESOLVED",
        toStatus: status,
        notes: answer === "YES" ? "The guest replied YES on WhatsApp." : "The guest replied NO on WhatsApp.",
      },
    })
    return true
  })
  if (!settled) return null

  if (answer === "NO") {
    const { eventBus } = await import("@/lib/events/bus")
    await eventBus.emit("TICKET_UPDATED", {
      ticketId: ticket.id, assignedToId: ticket.assignedToId || undefined, propertyId: ticket.propertyId, unitId: ticket.unitId, priority: ticket.priority, status,
    })
  }
  return answer === "YES" ? FIX_REPLIES.yes : FIX_REPLIES.no
}
