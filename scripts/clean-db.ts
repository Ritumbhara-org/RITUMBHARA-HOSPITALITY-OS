// Empties the working tables of a test database. Local databases only, dry run by default: see scripts/lib/guard.ts.
import { runGuarded } from "./lib/guard"

void runGuarded(
  { name: "clean-db", effect: "deletes all messages, tickets, cleaning tasks, points, memberships, bookings, guests and sync logs, and sets every unit to AVAILABLE" },
  {
    preview: async (prisma) => ({
      messages: await prisma.whatsAppMessage.count(),
      tickets: await prisma.ticket.count(),
      cleaningTasks: await prisma.housekeepingTask.count(),
      pointTransactions: await prisma.pointTransaction.count(),
      memberships: await prisma.membership.count(),
      reservations: await prisma.reservation.count(),
      guests: await prisma.guest.count(),
      syncLogs: await prisma.syncLog.count(),
    }),
    // One transaction: it either empties everything or nothing.
    apply: (prisma) =>
      prisma.$transaction([
        prisma.whatsAppMessage.deleteMany(),
        prisma.ticketAuditLog.deleteMany(),
        prisma.ticket.deleteMany(),
        prisma.housekeepingTask.deleteMany(),
        prisma.pointTransaction.deleteMany(),
        prisma.membership.deleteMany(),
        prisma.reservation.deleteMany(),
        prisma.guest.deleteMany(),
        prisma.syncLog.deleteMany(),
        prisma.unit.updateMany({ data: { status: "AVAILABLE" } }),
      ]),
  },
)
