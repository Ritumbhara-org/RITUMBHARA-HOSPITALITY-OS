import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { assignTicketRoundRobin } from '@/lib/operations/round-robin';
import { cronGuard } from '@/lib/auth/cron';
import { runSafetyJobs } from '@/lib/safety/incidents';

// Note: To prevent cron-job.org from disabling this endpoint on error,
// we will return 200 OK on failures with a JSON payload explaining the error,
// as done in other cron jobs.
// Alert providers can be slow; a run that is cut off leaves attempts to be recovered by the next one.
export const maxDuration = 60

// A ticket nobody accepts is passed on a few times on its first day and then left for the team. Without a limit the
// same old tickets went round every ten minutes, with a WhatsApp message to staff each time.
const MAX_REASSIGNMENTS = 3
const REASSIGN_WITHIN_MS = 24 * 60 * 60 * 1000

export async function GET(req: Request) {
  // Cron service only: requires "Authorization: Bearer <CRON_SECRET>"; refused if CRON_SECRET is not configured.
  const denied = cronGuard(req);
  if (denied) return denied;
  // Urgent guest messages nobody has acknowledged. On its own, so a failure does not stop ticket reassignment.
  const safety = await runSafetyJobs().catch((error: unknown) => {
    console.error('[Safety Cron Error]', (error as Error)?.name);
    return null;
  });
  try {
    // 10 minutes ago
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);

    // Find all tickets that are ASSIGNED and haven't been updated (accepted) in 10 minutes
    const overdueTickets = await prisma.ticket.findMany({
      where: {
        status: 'ASSIGNED',
        updatedAt: {
          lt: tenMinutesAgo
        },
        createdAt: {
          gt: new Date(Date.now() - REASSIGN_WITHIN_MS)
        },
        assignedToId: {
          not: null
        }
      }
    });

    if (overdueTickets.length === 0) {
      return NextResponse.json({ status: "success", escalatedCount: 0, safety });
    }

    let escalatedCount = 0;
    const errors = [];

    for (const ticket of overdueTickets) {
      if (ticket.assignedToId) {
        const passedOn = await prisma.ticketAuditLog.count({ where: { ticketId: ticket.id, action: 'TICKET_ESCALATED', actorId: 'system-round-robin' } });
        if (passedOn >= MAX_REASSIGNMENTS) continue;
        // Restarts the ten minutes; a run that started at the same time finds the row already taken.
        const claimed = await prisma.ticket.updateMany({
          where: { id: ticket.id, status: 'ASSIGNED', updatedAt: ticket.updatedAt },
          data: { updatedAt: new Date() }
        });
        if (claimed.count !== 1) continue;
        const result = await assignTicketRoundRobin(ticket.id, ticket.assignedToId);
        if (result.success) {
          escalatedCount++;
        } else {
          errors.push(`Ticket ${ticket.id}: ${result.error}`);
        }
      }
    }

    return NextResponse.json({ 
      status: "success", 
      escalatedCount,
      safety,
      errors: errors.length > 0 ? errors : undefined
    });

  } catch (error: any) {
    console.error('[Ticket Escalation Cron Error]', error);
    // Return 200 OK to keep cron active, but indicate error in payload
    return NextResponse.json({ status: "skipped", reason: error.message }, { status: 200 });
  }
}
