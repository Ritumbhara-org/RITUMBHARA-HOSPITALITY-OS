import { prisma } from "@/lib/prisma";
import { eventBus } from "@/lib/events/bus";
import { sendWhatsAppMessage } from "@/lib/whatsapp/client";
import { bookingProblem } from "@/lib/housekeeping/task-rules";
import type { Prisma } from "@prisma/client";

// Utility to map TicketCategory (enum) to typical Department names (string)
function mapCategoryToDepartment(category: string): string {
  // As per CEO request: all departments go to housekeeping except front desk (for membership redeemed tickets/guest requests)
  switch (category) {
    case "GUEST_REQUEST": return "Front Desk";
    default: return "Housekeeping";
  }
}

export async function assignTicketRoundRobin(ticketId: string, excludeMemberId?: string) {
  try {
    // 1. Fetch the ticket
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      include: { property: true, unit: true }
    });

    if (!ticket || ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') {
      return { success: false, error: "Ticket not found or already closed." };
    }

    const department = mapCategoryToDepartment(ticket.category);

    // 2. Fetch eligible active team members in that location and department
    let eligibleMembers = await prisma.teamMember.findMany({
      where: {
        propertyId: ticket.propertyId,
        isActive: true,
        department: { equals: department, mode: "insensitive" } // Postgres mode for case-insensitive
      },
      orderBy: { id: 'asc' }
    });

    // Fallback: If no one in that department, find ANY active member in that location
    if (eligibleMembers.length === 0) {
      eligibleMembers = await prisma.teamMember.findMany({
        where: {
          propertyId: ticket.propertyId,
          isActive: true
        },
        orderBy: { id: 'asc' }
      });
    }

    if (eligibleMembers.length === 0) {
      return { success: false, error: "No active team members available in this location." };
    }

    // Exclude member if escalating
    if (excludeMemberId && eligibleMembers.length > 1) {
      eligibleMembers = eligibleMembers.filter(m => m.id !== excludeMemberId);
    }

    // 3. Determine the "Next" member
    // Find the most recently assigned ticket for this property and category
    const lastAssignedTicket = await prisma.ticket.findFirst({
      where: {
        propertyId: ticket.propertyId,
        category: ticket.category,
        assignedToId: { not: null },
        id: { not: ticketId } // Don't match the current ticket if it already had an assignee
      },
      orderBy: { updatedAt: 'desc' } // using updatedAt since it changes on assignment
    });

    let nextAssignee = eligibleMembers[0]; // Default to first

    if (lastAssignedTicket && lastAssignedTicket.assignedToId) {
      const lastIndex = eligibleMembers.findIndex(m => m.id === lastAssignedTicket.assignedToId);
      if (lastIndex !== -1) {
        // Pick the next one in the array (wrap around to 0)
        const nextIndex = (lastIndex + 1) % eligibleMembers.length;
        nextAssignee = eligibleMembers[nextIndex];
      }
    }

    // 4. Update the ticket
    const actorId = "system-round-robin";
    const actionNote = excludeMemberId 
      ? `Ticket auto-escalated to ${nextAssignee.name} due to timeout.` 
      : `Ticket auto-assigned to ${nextAssignee.name} via round-robin.`;

    const updatedTicket = await prisma.ticket.update({
      where: { id: ticket.id },
      data: {
        assignedToId: nextAssignee.id,
        status: "ASSIGNED",
        auditLogs: {
          create: {
            action: excludeMemberId ? "TICKET_ESCALATED" : "TICKET_ASSIGNED",
            actorId: actorId,
            actorType: "MANAGEMENT",
            toStatus: "ASSIGNED",
            notes: actionNote
          }
        }
      }
    });

    // 5. Notify via WhatsApp (Handled by TICKET_ASSIGNED event listener)
    // Notify original assignee if it's an escalation
    if (excludeMemberId) {
      const oldAssignee = await prisma.teamMember.findUnique({ where: { id: excludeMemberId } });
      if (oldAssignee?.isActive) {
         await sendWhatsAppMessage(
            oldAssignee.whatsappNumber,
            'text',
            `⚠️ Ticket "${ticket.description}" was reassigned to another team member because it was not accepted in time.`,
            undefined,
            'ticket',
            ticket.id
         );
      }
    }

    await eventBus.emit('TICKET_ASSIGNED', {
      ticketId: updatedTicket.id,
      assignedToId: nextAssignee.id,
      propertyId: updatedTicket.propertyId,
      unitId: updatedTicket.unitId,
      priority: updatedTicket.priority,
      status: updatedTicket.status
    });

    return { success: true, assignee: nextAssignee };

  } catch (error: any) {
    console.error("[Round Robin Assignment Error]", error);
    return { success: false, error: error.message };
  }
}

/** Who may be given cleaning at a property: active, Housekeeping, and registered there. Nobody else, ever. */
export const activeHousekeepers = (propertyId: string) => ({
  propertyId,
  isActive: true,
  department: { equals: "Housekeeping", mode: "insensitive" as const },
});

/** Reads the booking and keeps it from being changed until the transaction ends. Waits for a change already under way. */
export async function lockBooking(tx: Prisma.TransactionClient, reservationId: string) {
  const [booking] = await tx.$queryRaw<{ status: string; unitId: string; propertyId: string; checkOut: Date }[]>`
    SELECT "status", "unitId", "propertyId", "checkOut" FROM "Reservation" WHERE "id" = ${reservationId} FOR SHARE`;
  return booking ?? null;
}

/**
 * Sets the assignee only if, at the moment of writing, the booking is still active and in the task's room and
 * property. The booking row is locked until then: a cancellation or room change that got there first is waited for
 * and seen, and one that comes later finds the task assigned and deals with it. False means nothing was written.
 */
export async function assignIfCurrent(
  task: { id: string; reservationId: string; unitId: string; propertyId: string },
  memberId: string,
  onlyIf: Prisma.HousekeepingTaskWhereInput,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const booking = await lockBooking(tx, task.reservationId);
    if (!booking || bookingProblem(task, booking)) return false;
    const { count } = await tx.housekeepingTask.updateMany({
      where: { AND: [onlyIf, { id: task.id, reservationId: task.reservationId, unitId: task.unitId, propertyId: task.propertyId }] },
      data: { assignedToId: memberId },
    });
    return count === 1;
  });
}

/**
 * Gives an unassigned cleaning task to the property's next housekeeper. Sends no message.
 * It only ever fills an empty assignee on a task nobody has started, so running it again changes nothing.
 * "booking_changed": the booking was cancelled or moved, so the task must be corrected before anyone gets it.
 */
export async function assignHousekeepingTaskRoundRobin(taskId: string): Promise<"assigned" | "no_housekeeper" | "not_open" | "booking_changed"> {
  // Tasks from before Week 9 have no booking and are left alone.
  const open = { id: taskId, reservationId: { not: null }, status: "PENDING" as const, startedAt: null, assignedToId: null };
  const task = await prisma.housekeepingTask.findFirst({ where: open, select: { id: true, reservationId: true, unitId: true, propertyId: true, reservation: { select: { status: true, unitId: true, propertyId: true } } } });
  if (!task?.reservationId) return "not_open";
  if (bookingProblem(task, task.reservation)) return "booking_changed";

  const members = await prisma.teamMember.findMany({ where: activeHousekeepers(task.propertyId), orderBy: { id: "asc" }, select: { id: true } });
  if (members.length === 0) return "no_housekeeper";

  // Whoever got the newest task goes last. By creation, not last edit: finishing or moving a task is not a turn.
  const last = await prisma.housekeepingTask.findFirst({
    where: { propertyId: task.propertyId, reservationId: { not: null }, assignedToId: { in: members.map((m) => m.id) }, id: { not: taskId } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { assignedToId: true },
  });
  const next = members[(members.findIndex((m) => m.id === last?.assignedToId) + 1) % members.length];

  // Checked again in the write: an admin may have assigned it, or its booking may have changed, since it was read.
  const assigned = await assignIfCurrent({ id: task.id, reservationId: task.reservationId, unitId: task.unitId, propertyId: task.propertyId }, next.id, open);
  return assigned ? "assigned" : "not_open";
}
