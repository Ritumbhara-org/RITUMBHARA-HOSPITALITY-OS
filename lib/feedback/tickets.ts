// One complaint ticket per feedback, using the existing Ticket model. SERVER-ONLY.
//
// Tickets are not auto-assigned and no staff WhatsApp is sent: staff pick them up on the Operations board.

import { prisma } from "@/lib/prisma"
import { FEEDBACK_SUBCATEGORY, SAFETY_SUBCATEGORY } from "@/lib/tickets/guest-visibility"
import { HOUR } from "./rules"
import { lockKey, type Tx } from "./store"
import { lockStayTickets, openStayTickets } from "@/lib/tickets/stay-ticket"
import { REVIEW_REASONS, type ReviewReason } from "./review-reasons"

export type TicketPriorityName = "CRITICAL" | "HIGH" | "MEDIUM"

const URGENT =
  /\b(unsafe|theft|stolen|robbed|robbery|harass\w*|assault\w*|fire(?!\s+(extinguisher|exit|stick|tv))|electric shock|short circuit|injur\w*|bleeding|gas leak|police(?!\s+verification))\b|\bstole\b(?!\s+(my|our|the|their|his|her)\s+hearts?\b)/i

export function isUrgent(text: string): boolean {
  return URGENT.test(text)
}

export function complaintPriority(input: { text: string; rating: number | null; sentiment: string | null }): TicketPriorityName {
  if (isUrgent(input.text)) return "CRITICAL"
  if (input.sentiment === "NEGATIVE" || (input.rating !== null && input.rating <= 2)) return "HIGH"
  return "MEDIUM"
}

const SLA_HOURS: Record<TicketPriorityName, number> = { CRITICAL: 2, HIGH: 24, MEDIUM: 48 }
const RANK: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 }
const CLOSED = ["RESOLVED", "VERIFIED", "CLOSED"]

function subcategory(issueTypes: string[]): string {
  return [FEEDBACK_SUBCATEGORY, issueTypes.join(", ")].filter(Boolean).join(": ")
}

/** The first summary, then any later messages that report a problem. */
export async function ticketDescription(tx: Tx, feedback: { id: string; summary: string | null }): Promise<string> {
  const later: { sequence: number; summary: string | null }[] = await tx.feedbackUpdate.findMany({
    where: { feedbackId: feedback.id, isComplaint: true },
    select: { sequence: true, summary: true },
    orderBy: { sequence: "desc" },
    take: 5,
  })
  return [
    `Guest feedback: ${feedback.summary || "See the feedback record for details."}`,
    ...later.reverse().map((u) => `Message ${u.sequence}: ${u.summary || "see the feedback record."}`),
  ].join("\n")
}

/** Makes the bell and email go out again for a complaint the team has already been told about. */
const REARM = {
  alertCount: { increment: 1 },
  bellNotifiedAt: null,
  bellTries: 0,
  nextBellAt: null,
  teamEmailedAt: null,
  teamEmailAttempts: 0,
  nextEmailAt: null,
  emailError: null,
}

export async function ensureComplaintTicket(feedbackId: string, now: Date = new Date()): Promise<{ ticketId: string; created: boolean } | null> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-ticket:" + feedbackId)
    const feedback = await tx.feedback.findUnique({ where: { id: feedbackId }, include: { reservation: true } })
    if (!feedback || !feedback.isComplaint) return null
    if (feedback.ticketId) return { ticketId: feedback.ticketId, created: false }

    const priority = complaintPriority(feedback)
    // An urgent message already has its safety ticket: the complaint is that same case.
    const safety = priority === "CRITICAL" ? await openSafetyTicket(tx, feedback.reservationId) : null
    if (safety) {
      await tx.feedback.update({ where: { id: feedbackId }, data: { ticketId: safety } })
      await tx.ticketAuditLog.create({ data: { ticketId: safety, action: "LINKED_TO_FEEDBACK", actorId: "system", actorType: "MANAGEMENT", notes: `Feedback ${feedback.id}.` } })
      return { ticketId: safety, created: false }
    }
    // A complaint already raised for this stay, from a message staff or the assistant filed, is the same case.
    const existing = await stayComplaintTicket(tx, feedback)
    if (existing) {
      const raised = RANK[priority] > RANK[existing.priority]
      await tx.ticket.update({
        where: { id: existing.id },
        data: {
          priority: raised ? priority : existing.priority,
          description: `${existing.description}\n${await ticketDescription(tx, feedback)}`,
          auditLogs: { create: { action: "LINKED_TO_FEEDBACK", actorId: "system", actorType: "MANAGEMENT", notes: `Feedback ${feedback.id}.` } },
        },
      })
      await tx.feedback.update({ where: { id: feedbackId }, data: { ticketId: existing.id } })
      return { ticketId: existing.id, created: false }
    }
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
        subcategory: subcategory(feedback.issueTypes),
        description: await ticketDescription(tx, feedback),
        priority,
        status: "OPEN",
        slaDeadline: new Date(now.getTime() + SLA_HOURS[priority] * HOUR),
        auditLogs: {
          create: {
            action: "CREATED_FROM_FEEDBACK",
            actorId: "system",
            actorType: "MANAGEMENT",
            toStatus: "OPEN",
            notes: [
              `Created from feedback ${feedback.id}.`,
              openTickets ? `Guest has ${openTickets} other open ticket(s).` : "",
              feedback.senderVerified === false ? "Sent from the booking link without a code." : "",
              feedback.reviewReasons.length ? `Check before acting: ${(feedback.reviewReasons as ReviewReason[]).map((r) => REVIEW_REASONS[r] ?? r).join("; ")}.` : "",
            ].filter(Boolean).join(" "),
          },
        },
      },
    })
    await tx.feedback.update({ where: { id: feedbackId }, data: { ticketId: ticket.id } })
    return { ticketId: ticket.id, created: true }
  })
}

async function stayComplaintTicket(tx: Tx, feedback: { reservationId: string; guestId: string | null; reservation: { unitId: string } | null }) {
  await lockStayTickets(tx, feedback.reservationId)
  const open = await openStayTickets(tx, { reservationId: feedback.reservationId, guestId: feedback.guestId, unitId: feedback.reservation?.unitId ?? null })
  const complaints = open.filter((t) => t.category === "GUEST_COMPLAINT")
  if (!complaints.length) return null
  // A ticket carries one feedback record.
  const taken = await tx.feedback.findMany({ where: { ticketId: { in: complaints.map((t) => t.id) } }, select: { ticketId: true } })
  return complaints.find((t) => !taken.some((f: { ticketId: string | null }) => f.ticketId === t.id)) ?? null
}

async function openSafetyTicket(tx: Tx, reservationId: string): Promise<string | null> {
  // Tables added after the feedback ones: without them, complaints are ticketed as before.
  const [{ present }] = await tx.$queryRaw`SELECT to_regclass('"SafetyIncident"') IS NOT NULL AS present`
  if (!present) return null
  const incident = await tx.safetyIncident.findFirst({
    where: { reservationId, ticket: { status: { notIn: CLOSED as never }, feedback: null } },
    orderBy: { createdAt: "desc" },
    select: { ticketId: true },
  })
  return incident?.ticketId ?? null
}

/**
 * Raises an existing complaint ticket and tells the team again. Call inside a transaction that holds the
 * "feedback-ticket:<id>" lock. A finished ticket is reopened only for a new urgent message.
 */
export async function escalateTicket(
  tx: Tx,
  feedback: { id: string; ticketId: string | null },
  input: { priority: TicketPriorityName; reason: string; reopen: boolean },
  now: Date,
): Promise<boolean> {
  if (!feedback.ticketId) return false
  const ticket = await tx.ticket.findUnique({ where: { id: feedback.ticketId } })
  if (!ticket) return false
  const finished = CLOSED.includes(ticket.status)
  if (finished && !input.reopen) return false
  const raised = RANK[input.priority] > RANK[ticket.priority]
  // A repeat of an urgent report on a ticket that is already critical still alerts the team.
  const priority = raised ? input.priority : ticket.priority
  const status = finished ? "REOPENED" : ticket.status
  const deadline = new Date(now.getTime() + SLA_HOURS[input.priority] * HOUR)
  await tx.ticket.update({
    where: { id: ticket.id },
    data: {
      priority,
      status,
      // The deadline only ever moves earlier for an open ticket.
      slaDeadline: finished || !ticket.slaDeadline || deadline < ticket.slaDeadline ? deadline : ticket.slaDeadline,
      auditLogs: {
        create: {
          action: "ESCALATED_FROM_FEEDBACK",
          actorId: "system",
          actorType: "MANAGEMENT",
          fromStatus: ticket.status,
          toStatus: status,
          notes: input.reason,
        },
      },
    },
  })
  await tx.feedback.update({ where: { id: feedback.id }, data: REARM })
  return true
}

/** After classification succeeds: give a ticket raised without it the real summary, and raise it if warranted. */
export async function refreshTicket(feedbackId: string, now: Date = new Date()): Promise<void> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-ticket:" + feedbackId)
    const feedback = await tx.feedback.findUnique({ where: { id: feedbackId } })
    if (!feedback?.ticketId || feedback.classifyStatus !== "DONE") return
    const ticket = await tx.ticket.findUnique({ where: { id: feedback.ticketId } })
    if (!ticket || CLOSED.includes(ticket.status)) return
    // A safety ticket keeps its own fixed wording, which is what staff alerts may repeat.
    if (ticket.subcategory !== SAFETY_SUBCATEGORY) {
      await tx.ticket.update({
        where: { id: ticket.id },
        data: { subcategory: subcategory(feedback.issueTypes), description: await ticketDescription(tx, feedback) },
      })
    }
    const priority = complaintPriority(feedback)
    if (RANK[priority] > RANK[ticket.priority]) {
      await escalateTicket(tx, feedback, { priority, reason: "Priority raised after classification.", reopen: false }, now)
    }
  })
}
