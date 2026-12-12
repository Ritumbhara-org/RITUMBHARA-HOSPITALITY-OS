// One complaint ticket per feedback, using the existing Ticket model. SERVER-ONLY.
//
// Tickets are not auto-assigned and no staff WhatsApp is sent: staff pick them up on the Operations board.

import { prisma } from "@/lib/prisma"
import { FEEDBACK_SUBCATEGORY } from "@/lib/tickets/guest-visibility"
import { HOUR } from "./rules"
import { lockKey, type Tx } from "./store"

export type TicketPriorityName = "CRITICAL" | "HIGH" | "MEDIUM"

const URGENT = /\b(unsafe|theft|stolen|harass\w*|assault\w*|fire|electric shock|short circuit|injur\w*|bleeding|gas leak|police)\b/i

export function complaintPriority(input: { text: string; rating: number | null; sentiment: string | null }): TicketPriorityName {
  if (URGENT.test(input.text)) return "CRITICAL"
  if (input.sentiment === "NEGATIVE" || (input.rating !== null && input.rating <= 2)) return "HIGH"
  return "MEDIUM"
}

const SLA_HOURS: Record<TicketPriorityName, number> = { CRITICAL: 2, HIGH: 24, MEDIUM: 48 }

export async function ensureComplaintTicket(feedbackId: string, now: Date = new Date()): Promise<{ ticketId: string; created: boolean } | null> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-ticket:" + feedbackId)
    const feedback = await tx.feedback.findUnique({ where: { id: feedbackId }, include: { reservation: true } })
    if (!feedback || !feedback.isComplaint) return null
    if (feedback.ticketId) return { ticketId: feedback.ticketId, created: false }

    const priority = complaintPriority(feedback)
    const openTickets = feedback.guestId
      ? await tx.ticket.count({ where: { guestId: feedback.guestId, status: { notIn: ["RESOLVED", "VERIFIED", "CLOSED"] } } })
      : 0
    const ticket = await tx.ticket.create({
      data: {
        propertyId: feedback.propertyId,
        unitId: feedback.reservation?.unitId ?? null,
        guestId: feedback.guestId,
        reporterId: feedback.guestId ?? "system",
        reporterType: "GUEST",
        category: "GUEST_COMPLAINT",
        subcategory: [FEEDBACK_SUBCATEGORY, feedback.issueTypes.join(", ")].filter(Boolean).join(": "),
        description: `Guest feedback: ${feedback.summary || "See the feedback record for details."}`,
        priority,
        status: "OPEN",
        slaDeadline: new Date(now.getTime() + SLA_HOURS[priority] * HOUR),
        auditLogs: {
          create: {
            action: "CREATED_FROM_FEEDBACK",
            actorId: "system",
            actorType: "MANAGEMENT",
            toStatus: "OPEN",
            notes: `Created from feedback ${feedback.id}.` + (openTickets ? ` Guest has ${openTickets} other open ticket(s).` : ""),
          },
        },
      },
    })
    await tx.feedback.update({ where: { id: feedbackId }, data: { ticketId: ticket.id } })
    return { ticketId: ticket.id, created: true }
  })
}
