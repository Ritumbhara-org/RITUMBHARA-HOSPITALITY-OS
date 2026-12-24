import { eventBus, BookingEventPayload } from "@/lib/events/bus";
import { prisma } from "@/lib/prisma";
import { ensureCheckoutTask } from "./checkout-tasks";

export function initHousekeepingListeners() {
  eventBus.on<BookingEventPayload>('GUEST_CHECKED_OUT', async (payload) => {
    try {
      console.log(`[Housekeeping Listener] Guest checked out of Reservation ${payload.reservationId}. Initiating Housekeeping flow...`);

      // 1. First, fetch the exact Unit ID associated with this reservation
      const reservation = await prisma.reservation.findUnique({
        where: { id: payload.reservationId },
        select: { unitId: true }
      });

      if (!reservation) {
        throw new Error(`Reservation ${payload.reservationId} not found.`);
      }

      // 2. Update the Unit status to DIRTY
      await prisma.unit.update({
        where: { id: reservation.unitId },
        data: { status: 'DIRTY' }
      });
      console.log(`[Housekeeping Listener] Unit ${reservation.unitId} updated to DIRTY.`);

      // 3. One cleaning task for this booking. Nobody is messaged here.
      const result = await ensureCheckoutTask(payload.reservationId);
      console.log(`[Housekeeping Listener] Cleaning task for Reservation ${payload.reservationId}: ${result.outcome}.`);

    } catch (error) {
      console.error("[Housekeeping Listener Error - GUEST_CHECKED_OUT]", error);
    }
  });

  // A cancelled booking must not leave cleaning work behind.
  eventBus.on<BookingEventPayload>('BOOKING_CANCELLED', async (payload) => {
    try {
      await ensureCheckoutTask(payload.reservationId);
    } catch (error) {
      console.error("[Housekeeping Listener Error - BOOKING_CANCELLED]", (error as Error)?.name);
    }
  });

  // Takes the property's per-clean stock, once per task. The claim and the deduction are saved together, so a repeated
  // event finds the claim and does nothing, and a failed deduction leaves no claim and can be repeated.
  eventBus.on<{taskId: string, propertyId: string, unitId: string}>('HOUSEKEEPING_TASK_COMPLETED', async (payload) => {
    try {
      const low = await prisma.$transaction(async (tx) => {
        await tx.messageClaim.create({ data: { key: `housekeeping_stock:${payload.taskId}` } });
        // Worked out by the database, so two rooms finished at once both count.
        const items = await tx.$queryRaw<{ name: string; quantity: number; minThreshold: number; defaultDeduction: number }[]>`
          UPDATE "InventoryItem" SET "quantity" = GREATEST(0, "quantity" - "defaultDeduction"), "updatedAt" = now() AT TIME ZONE 'UTC'
          WHERE "propertyId" = ${payload.propertyId} AND "defaultDeduction" > 0
          RETURNING "name", "quantity", "minThreshold", "defaultDeduction"`;
        return items.filter((item) => item.quantity < item.minThreshold);
      });
      for (const item of low) console.log(`[Inventory Alert] ${item.name} is below its minimum (${item.quantity} < ${item.minThreshold}).`);
    } catch (error) {
      if ((error as { code?: string })?.code === "P2002") return; // already taken for this task
      console.error("[Housekeeping Listener Error - HOUSEKEEPING_TASK_COMPLETED]", (error as Error)?.name);
    }
  });

  console.log("[Housekeeping Listeners] Successfully initialized.");
}
