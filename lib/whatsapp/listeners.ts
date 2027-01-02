import { eventBus, BookingEventPayload, TicketEventPayload } from "@/lib/events/bus";
import { sendWhatsAppMessage } from "./client";
import { sendOnce } from "./send-once";
import { holdsSecret, roomSecrets } from "@/lib/guests/redact";
import { prisma } from "@/lib/prisma";
import { isInternalTicket } from "@/lib/tickets/guest-visibility";
import { feedbackConfig } from "@/lib/feedback/config";
import { sendCheckoutInstructions, sendPreArrival } from "./stay-messages";

export function initWhatsAppListeners() {
  // 1. Booking Confirmation / Pre-arrival
  eventBus.on<BookingEventPayload>('BOOKING_CREATED', async (payload) => {
    try {
      const guest = await prisma.guest.findUnique({ where: { id: payload.guestId } });
      const unit = await prisma.reservation.findUnique({ 
        where: { id: payload.reservationId },
        include: { unit: { include: { property: true } }, property: true }
      });

      if (!guest?.phone) return;

      const messageContent = `Hi ${guest.name},\n\nThanks for booking ${unit?.unit.name || 'our property'}! We are thrilled to host you and aim to deliver a seamless 5-star experience.\n\nQuick Details:\nCheck-in: After 1PM ${payload.checkIn.toLocaleDateString()}\nCheck-out: Before 10AM ${payload.checkOut.toLocaleDateString()}\nDirections to the Studio : ${unit?.unit?.googleMapsUrl || unit?.property?.googleMapsUrl || 'https://maps.app.goo.gl'}\nAddress: ${unit?.property?.address || 'Ritumbhara Property'}\n\nAction Required: To ensure an uninterrupted check-in, please fill out our Guest Form here:\nhttps://forms.gle/NnCHqpCz1aj6c9T26\n\nManage Your Stay:\nAccess your directions, Wi-Fi password, AI support, and housekeeping requests at your personalized Guest Portal:\n${process.env.NEXT_PUBLIC_APP_URL || 'https://ritumbhara-hospitality-os-q6er.vercel.app'}/stay/${payload.reservationId}\n\nIf you have any questions or need recommendations, just send us a message. We're here to help!\n\nBest, Ritumbhara Hospitality`;

      await sendOnce(`booking_confirmation:${payload.reservationId}`, () =>
        sendWhatsAppMessage(
          guest.phone,
          'template',
          messageContent,
          'booking_confirmation',
          'Reservation',
          payload.reservationId,
          {
            '1': guest.name,
            '2': unit?.unit.name || 'our property',
            '3': payload.checkIn.toLocaleDateString(),
            '4': payload.checkOut.toLocaleDateString(),
            '5': unit?.unit?.googleMapsUrl || unit?.property?.googleMapsUrl || 'https://maps.app.goo.gl',
            '6': unit?.property?.address || 'Ritumbhara Property',
            '7': `${process.env.NEXT_PUBLIC_APP_URL || 'https://ritumbhara-hospitality-os-q6er.vercel.app'}/stay/${payload.reservationId}`
          }
        ),
      );
    } catch (error) {
      console.error("[WhatsApp Listener Error - BOOKING_CREATED]", error);
    }
  });

  // (Skipped GUEST_CHECKED_IN / check_in_welcome per CEO)
  // 3. Post-stay / Review
  eventBus.on<BookingEventPayload>('GUEST_CHECKED_OUT', async (payload) => {
    try {
      // With post-checkout feedback on, the feedback request replaces this thank-you (lib/feedback).
      if (feedbackConfig().enabled) return;

      // A repeated "checked out" click must not thank the guest twice.
      const alreadyThanked = await prisma.whatsAppMessage.findFirst({
        where: { templateName: 'post_stay_thank_you', relatedEntityId: payload.reservationId, status: { not: 'FAILED' } }
      });
      if (alreadyThanked) return;

      const guest = await prisma.guest.findUnique({ where: { id: payload.guestId } });
      if (!guest?.phone) return;

      const messageContent = `Thank you for staying with us, ${guest.name}! We hope you had a wonderful time. Please let us know how we did. Have a safe journey home!`;

      await sendOnce(`thank_you:${payload.reservationId}`, () =>
        sendWhatsAppMessage(
          guest.phone,
          'template',
          messageContent,
          'post_stay_thank_you',
          'Reservation',
          payload.reservationId,
          { '1': guest.name }
        ),
      );
    } catch (error) {
      console.error("[WhatsApp Listener Error - GUEST_CHECKED_OUT]", error);
    }
  });

  // 4. Pre-arrival instructions (the day before, or on the day for a late booking) and 5. checkout instructions.
  // The daily job calls the same functions (lib/events/cron.ts), so a guest gets each message once.
  for (const [event, send] of [
    ['UPCOMING_CHECK_IN', sendPreArrival],
    ['TODAY_CHECK_IN', sendPreArrival],
    ['UPCOMING_CHECK_OUT', sendCheckoutInstructions],
  ] as const) {
    eventBus.on<BookingEventPayload>(event, async (payload) => {
      try {
        await send(payload);
      } catch (error) {
        console.error(`[WhatsApp Listener Error - ${event}]`, (error as Error)?.name);
      }
    });
  }

  // 6. Ticket Assignments
  eventBus.on<any>('TICKET_ASSIGNED', async (payload) => {
    try {
      if (!payload.assignedToId) return;
      
      const teamMember = await prisma.teamMember.findUnique({ where: { id: payload.assignedToId } });
      const ticket = await prisma.ticket.findUnique({ 
        where: { id: payload.ticketId },
        include: { unit: { include: { property: true } } }
      });
      
      // Someone who has left must not keep receiving guest requests.
      if (!teamMember?.isActive || !teamMember.whatsappNumber || !ticket) return;

      // MUST EXACTLY MATCH TEMPLATE 4
      const locationName = ticket.unit ? `${ticket.unit.name} - ${ticket.unit.property?.name || ''}`.trim().replace(/ -$/, '') : 'Property';
      const messageContent = `NEW TICKET\nLocation: ${locationName}\nIssue: ${ticket.description}\nPriority: ${ticket.priority}\n\nReply ACCEPT to acknowledge.`;

      await sendWhatsAppMessage(
        teamMember.whatsappNumber,
        'template',
        messageContent,
        'ticket_assigned',
        'Ticket',
        payload.ticketId,
        {
          '1': String(locationName).replace(/[\n\r]/g, ' ').substring(0, 60),
          '2': String(ticket.description || '').replace(/[\n\r]/g, ' ').substring(0, 100),
          '3': String(ticket.priority || 'MEDIUM').replace(/[\n\r]/g, ' ').substring(0, 20)
        }
      );
    } catch (error) {
      console.error("[WhatsApp Listener Error - TICKET_ASSIGNED]", error);
    }
  });

  // 6.5 Ticket Updated (e.g. Reopened)
  eventBus.on<any>('TICKET_UPDATED', async (payload) => {
    try {
      if (payload.status === "REOPENED") {
        const ticket = await prisma.ticket.findUnique({ 
          where: { id: payload.ticketId },
          include: { unit: { include: { property: true } }, assignedTo: true }
        });
        
        if (!ticket || !ticket.assignedTo?.isActive || !ticket.assignedTo.whatsappNumber) return;

        // MUST EXACTLY MATCH TEMPLATE 4 (since we reuse ticket assignment/update template)
        // Or if we don't have a template, send a text message or reuse ticket_assigned
        const locationName = ticket.unit ? `${ticket.unit.name} - ${ticket.unit.property?.name || ''}`.trim().replace(/ -$/, '') : 'Property';
        const messageContent = `TICKET REOPENED\nLocation: ${locationName}\nIssue: ${ticket.description}\nPriority: ${ticket.priority}\n\nThe guest reported the issue is not fixed.`;

        await sendWhatsAppMessage(
          ticket.assignedTo.whatsappNumber,
          'template',
          messageContent,
          'ticket_assigned', // Re-using this Meta template since it matches the format
          'Ticket',
          payload.ticketId,
          {
            '1': String(locationName).replace(/[\n\r]/g, ' ').substring(0, 60),
            '2': "REOPENED: " + ticket.description,
            '3': ticket.priority
          }
        );
      }
    } catch (error) {
      console.error("[WhatsApp Listener Error - TICKET_UPDATED]", error);
    }
  });

  // 7. Ticket Resolution Guest Notification
  eventBus.on<TicketEventPayload>('TICKET_RESOLVED', async (payload) => {
    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: payload.ticketId },
        include: { guest: true, unit: { include: { property: true } } }
      });

      // Complaints hold internal notes: resolving one never messages the guest.
      if (ticket && isInternalTicket(ticket)) return;

      // Only notify if the ticket was raised by a GUEST and we have their phone
      if (ticket?.reporterType === 'GUEST' && ticket.guest?.phone) {
        
        // Prevent duplicate sending if already notified
        const existingMsg = await prisma.whatsAppMessage.findFirst({
          where: {
            relatedEntityId: ticket.id,
            status: { not: 'FAILED' },
            messageType: { in: ['text', 'template'] },
            content: { contains: 'has been resolved' } // weak duplicate check
          },
          orderBy: { createdAt: 'desc' }
        });

        if (existingMsg && (Date.now() - existingMsg.createdAt.getTime() < 60000)) return; // debounce 1 min

        // Changes if the ticket is worked on again, so a second resolution is announced; a repeated click is not.
        const statusChanges = await prisma.ticketAuditLog.count({ where: { ticketId: ticket.id, toStatus: { not: 'RESOLVED' } } });

        const secrets = roomSecrets(ticket.unit);
        const issue = holdsSecret(ticket.description, secrets) ? 'your request' : ticket.description;
        // Staff words are never passed on: the guest gets the fixed message only.
        const messageType = 'template' as const;
        const templateName = 'ticket_resolved';
        const templateVariables = {
            '1': ticket.guest.name,
            '2': issue
        };
        const messageContent = `Hi ${ticket.guest.name}, your request "${issue}" has been resolved by our team. Please let us know if you need anything else!`;

        await sendOnce(`ticket_resolved:${ticket.id}:${statusChanges}`, () =>
          sendWhatsAppMessage(
            ticket.guest!.phone,
            messageType,
            messageContent,
            templateName,
            'Ticket',
            ticket.id,
            templateVariables
          ),
        );
        console.log(`[WhatsApp Listener] Sent ticket resolution notification for ticket ${ticket.id}`);
      }
    } catch (error) {
      console.error("[WhatsApp Listener Error - TICKET_RESOLVED]", error);
    }
  });

  // 7. SLA Breaches (Escalations)
  eventBus.on<any>('SLA_BREACHED', async (payload) => {
    try {
      const managers = await prisma.teamMember.findMany({
        where: { role: { in: ["MANAGER", "ADMIN"] }, isActive: true }
      });

      let assigneeName = "Unassigned";
      if (payload.assignedToId) {
        const assignee = await prisma.teamMember.findUnique({ where: { id: payload.assignedToId } });
        if (assignee) assigneeName = assignee.name;
      }

      const unit = payload.unitId 
        ? await prisma.unit.findUnique({ where: { id: payload.unitId } }) 
        : null;
      
      const location = unit?.name || 'Property';

      for (const manager of managers) {
        if (!manager.whatsappNumber) continue;

        // MUST EXACTLY MATCH TEMPLATE 5
        const messageContent = `SLA BREACH ALERT\nTicket: ${payload.description}\nPriority: ${payload.priority}\nLocation: ${location}\nAssigned To: ${assigneeName}\n\nImmediate management intervention required.`;

        await sendWhatsAppMessage(
          manager.whatsappNumber,
          'template',
          messageContent,
          'sla_breach_alert',
          'Ticket',
          payload.ticketId,
          {
            '1': String(payload.description || '').replace(/[\n\r]/g, ' ').substring(0, 100),
            '2': String(payload.priority || 'HIGH').replace(/[\n\r]/g, ' ').substring(0, 20),
            '3': String(location || '').replace(/[\n\r]/g, ' ').substring(0, 60),
            '4': String(assigneeName || '').replace(/[\n\r]/g, ' ').substring(0, 60)
          }
        );
      }
    } catch (error) {
      console.error("[WhatsApp Listener Error - SLA_BREACHED]", error);
    }
  });

  // 8. Points Redemption Alert for Front Desk
  eventBus.on<import('@/lib/events/bus').PointsRedemptionPayload>('POINTS_REDEEMED', async (payload) => {
    try {
      const frontDeskStaff = await prisma.teamMember.findMany({
        where: { 
          OR: [
            { role: { in: ["ADMIN", "FRONT_DESK", "MANAGER"] } },
            { department: { in: ["FRONT_DESK", "ADMIN", "FRONT DESK"] } }
          ],
          propertyId: payload.propertyId, 
          isActive: true 
        }
      });

      console.log(`[Points Redemption] Found ${frontDeskStaff.length} front desk staff to notify for property ${payload.propertyId}`);

      const guest = await prisma.guest.findUnique({ where: { id: payload.guestId } });
      const reservation = await prisma.reservation.findUnique({ where: { id: payload.reservationId }, include: { unit: true } });

      if (!guest || !reservation) return;

      const messageContent = `POINTS REDEMPTION ALERT\nGuest: ${guest.name}\nRoom: ${reservation.unit.name}\nPoints Redeemed: ${payload.pointsRedeemed}\nValue: ₹${payload.rupeeDiscount}\n\nAction Required: Deduct ₹${payload.rupeeDiscount} from their walk-in bill.`;

      for (const staff of frontDeskStaff) {
        if (!staff.whatsappNumber) continue;

        await sendWhatsAppMessage(
          staff.whatsappNumber,
          'template',
          messageContent,
          'points_redemption_alert',
          'Ticket', // Treating this broadly as an internal ticket alert
          payload.reservationId,
          {
            '1': guest.name,
            '2': reservation.unit.name,
            '3': String(payload.pointsRedeemed),
            '4': String(payload.rupeeDiscount)
          }
        );
      }
    } catch (error) {
      console.error("[WhatsApp Listener Error - POINTS_REDEEMED]", error);
    }
  });

  console.log("[WhatsApp Listeners] Successfully initialized.");
}
