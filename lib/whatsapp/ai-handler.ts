import { prisma } from "@/lib/prisma";
import { isInternalTicket } from "@/lib/tickets/guest-visibility";
import { FINISHED_STATUSES, checkReopen, isAlreadyReopened, isFinished, isSenderPhone } from "@/lib/tickets/ownership";
import { ai } from "@/lib/ai/groq";
import { normalizePhoneNumber } from "@/lib/utils/phone";
import { sendWhatsAppMessage } from "./client";
import { assignTicketRoundRobin } from "@/lib/operations/round-robin";
import { EARLY_CHECKIN_LATEST } from "@/lib/inbox/policies";

const REOPEN_REFUSED =
  "I couldn't reopen that request from here. Your message has reached our team. If it's urgent, please call 9503002629.";
const REOPEN_REFUSED_STAFF = "I couldn't reopen that ticket from chat. Please use the Operations board.";

export async function handleGuestAIChat(senderPhone: string, messageText: string): Promise<void> {
  // 1. Identify if it's a Guest or Team Member
  const cleanedPhone = normalizePhoneNumber(senderPhone);
  // Without a real number there is nobody to identify, and blank stored numbers must not match a blank sender.
  if (!isSenderPhone(cleanedPhone)) return;
  
  const guests = await prisma.guest.findMany();
  const guest = guests.find(g => g.phone && normalizePhoneNumber(g.phone) === cleanedPhone);

  const teamMembers = await prisma.teamMember.findMany({ include: { property: true } });
  const teamMember = teamMembers.find(t => t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === cleanedPhone);

  if (!guest && !teamMember) {
    console.log(`[AI Handler] Sender ${senderPhone} is not a registered guest or team member.`);
    return;
  }

  let contextStr = "";
  let reservation = null;

  if (guest) {
    // Find their active or upcoming reservation
    reservation = await prisma.reservation.findFirst({
      where: {
        guestId: guest.id,
        status: { in: ["CONFIRMED", "CHECKED_IN"] }
      },
      orderBy: { checkIn: 'asc' },
      include: {
        unit: {
          include: { property: true }
        }
      }
    });

    if (reservation) {
      const unit = reservation.unit;
      const property = unit.property;
      const wifiNetwork = unit.wifiNetwork || property.wifiNetwork || "Not available";
      const wifiPassword = unit.wifiPassword || property.wifiPassword || "Not available";
      const mapsUrl = unit.googleMapsUrl || property.googleMapsUrl || "";

      const contextParts: string[] = [
        `GUEST & BOOKING DETAILS:`,
        `- Guest Name: ${guest.name}`,
        `- Reservation Status: ${reservation.status}`,
        `- Dates: Check-in ${reservation.checkIn.toLocaleDateString()}, Check-out ${reservation.checkOut.toLocaleDateString()}`,
        `- Property: ${property.name} (${property.city})`,
        `- Assigned Unit: ${unit.name} (Floor: ${unit.floor || 'N/A'}, Type: ${unit.type})`
      ];

      if (mapsUrl) {
        contextParts.push(`- Google Maps Link: ${mapsUrl}`);
      }

      contextParts.push(`\nROOM ACCESS & CHECK-IN PROCEDURE:`);
      if (unit.gateAccessCode) {
        contextParts.push(`- Main Gate / Guard Code: ${unit.gateAccessCode}`);
      }
      if (unit.doorLockCode) {
        contextParts.push(`- Door Smart Lock PIN: ${unit.doorLockCode}`);
      } else {
        contextParts.push(`- Door Key Method: Physical keys / In-person handover (No keypad PIN needed).`);
      }
      if (unit.checkInGuide) {
        contextParts.push(`- Instructions: ${unit.checkInGuide}`);
      } else {
        contextParts.push(`- Instructions: Standard check-in at reception.`);
      }

      contextParts.push(`\nROOM CHECK-OUT PROCEDURE:`);
      if (unit.checkOutGuide) {
        contextParts.push(`- Departure Instructions: ${unit.checkOutGuide}`);
      } else {
        contextParts.push(`- Departure Instructions: Standard check-out. Return keys to reception.`);
      }

      contextParts.push(`\nWI-FI CREDENTIALS FOR THIS ROOM:`);
      contextParts.push(`- Network (SSID): ${wifiNetwork}`);
      contextParts.push(`- Password: ${wifiPassword}`);

      contextParts.push(`\nEMERGENCY & ON-DUTY CONTACTS FOR THIS ROOM:`);
      contextParts.push(unit.emergencyContacts || "Support / Front Desk: 9503002629");

      contextStr = contextParts.join("\n");
    } else {
      contextStr = `User Type: Guest. Guest Name: ${guest.name}. No active reservation found.`;
    }

    // Fetch recent resolved tickets
    // Complaint tickets are left out: their text is internal and must not reach the guest through the AI.
    const recentTickets = (await prisma.ticket.findMany({
      where: { guestId: guest.id, status: { in: ["RESOLVED", "CLOSED", "OPEN", "IN_PROGRESS", "ASSIGNED"] } },
      orderBy: { updatedAt: 'desc' },
      take: 10
    })).filter(t => !isInternalTicket(t)).slice(0, 3);
    
    if (recentTickets.length > 0) {
      contextStr += `\nRecent Tickets for this user:\n` + recentTickets.map(t => `- ID: ${t.id} | Status: ${t.status} | Issue: ${t.description}`).join('\n');
    }
  } else if (teamMember) {
    contextStr = `User Type: Staff/Team Member. Name: ${teamMember.name}. Role: ${teamMember.role}. Department: ${teamMember.department}. Property: ${teamMember.property.name}.`;
  }

  // Get current hour in IST
  const istDateStr = new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
  const istDate = new Date(istDateStr);
  const istHour = istDate.getHours();
  const isOutOfHours = istHour >= 22 || istHour < 10;
  
  let availabilityRules = "";
  if (isOutOfHours) {
    availabilityRules = `\nCRITICAL RULE: If your intent is ESCALATE_ISSUE or REOPEN_ISSUE, you MUST explicitly append this to your replyText: "As this is outside our working hours, all our staff are currently offline. However, we have notified them. If this is an emergency and needs to be resolved immediately, please contact 9503002629." Do NOT include this warning if your intent is ANSWER_QUESTION.`;
  } else {
    availabilityRules = `\nCRITICAL RULE: If your intent is ESCALATE_ISSUE, you MUST append this sentence to your replyText: "If no one responds to your request within 10 minutes, please contact 9503002629 for direct assistance."`;
  }

  const systemPrompt = `You are an AI assistant for Ritumbhara Hospitality. 
You are speaking to a user via WhatsApp.
Context about this user and their assigned room:
${contextStr}
${availabilityRules}

Your goal is to answer the user's question politely, concisely, and accurately.

CRITICAL ACCESS & ACCURACY RULES:
1. You MUST answer the guest's questions using ONLY the specific room details provided in the context above.
2. Only provide gate codes or door codes if they are explicitly present in the context. If a room has NO smart lock PIN (e.g. keys are given in-person by guard or caretaker), you MUST NEVER invent, guess, or assume any numerical PIN. Inform the guest to follow the exact handover instructions provided.
3. If the guest asks for EARLY CHECK-IN, LATE CHECK-OUT, ROOM UPGRADE, or CANCELLATION:
   You are NOT authorized to approve or decline time changes. You MUST respond with intent "ESCALATE_ISSUE" and escalationCategory "GUEST_REQUEST". Assure the guest that our team has been notified and will verify the schedule. For early check-in, tell the guest it is possible up to ${EARLY_CHECKIN_LATEST} at the latest, subject to availability, and never promise an earlier time.

OTHER OPERATIONAL RULES:
- If the user is reporting a CLEAR and ACTIONABLE new maintenance issue, a complaint, requesting an item, or making a request that requires human approval, you MUST respond with intent "ESCALATE_ISSUE".
- If the user's message is just a greeting, a brief statement, ambiguous, or sharing information without asking for help, DO NOT escalate. Respond with intent "ANSWER_QUESTION" and reply naturally.
- If the user is complaining that a previously resolved/closed issue is STILL NOT FIXED (refer to Recent Tickets context), you MUST respond with intent "REOPEN_ISSUE" and include the specific "ticketId".
- If it's a Team Member reporting an issue, extract the room/unit name if mentioned.
- Otherwise, respond with intent "ANSWER_QUESTION" containing your plain text answer to the user.

IMPORTANT: Always output valid JSON in the following schema:
{
  "intent": "ANSWER_QUESTION" | "ESCALATE_ISSUE" | "REOPEN_ISSUE",
  "replyText": "The message to send back to the user",
  "escalationCategory": "GUEST_REQUEST" | "HOUSEKEEPING" | "MAINTENANCE" | "GUEST_COMPLAINT" | null,
  "unitName": "Optional. The room or unit name extracted from the message, if any.",
  "ticketId": "Optional. The ID of the ticket to reopen if intent is REOPEN_ISSUE.",
  "ticketDescription": "Optional. If intent is ESCALATE_ISSUE, provide a clear, concise, generalized summary of the issue (e.g. 'Guest requested late check-out at 2 PM'). Do NOT just copy the user's raw message."
}

CRITICAL CATEGORIZATION RULES FOR ESCALATION_CATEGORY:
1. If the request is about check-in, check-out, late check-out, early check-in, payments, room upgrades, keys, or general reception inquiries -> You MUST use "GUEST_REQUEST" (This assigns it to Front Desk).
2. If the request is about cleaning, towels, bedsheets, room service, or missing inventory -> You MUST use "HOUSEKEEPING".
3. If the request is about broken items, AC not working, plumbing, TV issues -> You MUST use "MAINTENANCE".

If intent is ESCALATE_ISSUE or REOPEN_ISSUE, replyText should assure the user that the team has been notified and will check into it.
`;

  try {
    const chatCompletion = await ai.chat.completions.create({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: messageText }
      ],
      model: "openai/gpt-oss-120b",
      response_format: { type: "json_object" },
    });

    const responseText = chatCompletion.choices[0]?.message?.content;
    if (!responseText) return;

    const parsed = JSON.parse(responseText);

    if (parsed.intent === "ESCALATE_ISSUE" && (reservation || teamMember)) {
       // Calculate SLAs
       const slaDeadline = new Date();
       const responseSlaDeadline = new Date();
       // Default to MEDIUM for AI tickets
       slaDeadline.setHours(slaDeadline.getHours() + 24); 
       responseSlaDeadline.setMinutes(responseSlaDeadline.getMinutes() + 30);

       let propertyId = "";
       let unitId = null;

       if (guest && reservation) {
         propertyId = reservation.unit.propertyId;
         unitId = reservation.unitId;
       } else if (teamMember) {
         propertyId = teamMember.propertyId;
         if (parsed.unitName) {
           const unit = await prisma.unit.findFirst({
             where: { propertyId: propertyId, name: { contains: parsed.unitName, mode: 'insensitive' } }
           });
           if (unit) unitId = unit.id;
         }
       }

       // Create a ticket!
       const ticket = await prisma.ticket.create({
         data: {
           description: parsed.ticketDescription || messageText,
           priority: "MEDIUM",
           status: "OPEN",
           category: parsed.escalationCategory || "GUEST_REQUEST",
           reporterType: guest ? "GUEST" : "TEAM",
           reporterId: guest ? guest.id : (teamMember ? teamMember.id : "unknown"),
           guestId: guest ? guest.id : null,
           propertyId: propertyId,
           unitId: unitId,
           slaDeadline,
           responseSlaDeadline
         }
       });
       
       // Tell the admin a new request came in (bell notification).
       const { eventBus: bus } = await import("@/lib/events/bus");
       await bus.emit('TICKET_CREATED', {
         ticketId: ticket.id,
         propertyId: ticket.propertyId,
         category: ticket.category,
         priority: ticket.priority,
         description: ticket.description
       });

       // Automatically assign it to a team member in round-robin
       await assignTicketRoundRobin(ticket.id);
    } else if (parsed.intent === "REOPEN_ISSUE") {
       // The ticket ID comes from the model, which a sender can influence, so it is checked against who sent this.
       const check = await checkReopen(parsed.ticketId, {
         guests: guests.filter(g => g.phone && normalizePhoneNumber(g.phone) === cleanedPhone),
         staff: teamMembers.filter(t => t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === cleanedPhone),
       });

       if (!check.ok) {
         console.warn("[AI Handler] reopen refused:", check.reason);
         // One reply for every refusal, so it does not reveal whether a ticket exists.
         parsed.replyText = !guest && teamMember ? REOPEN_REFUSED_STAFF : REOPEN_REFUSED;
       } else if (isFinished(check.ticket.status)) {
         const existingTicket = check.ticket;
         try {
           // The status condition makes a repeated or parallel message a no-op.
           await prisma.ticket.update({
             where: { id: existingTicket.id, status: { in: [...FINISHED_STATUSES] } },
             data: { 
               status: "REOPENED", 
               resolvedAt: null,
               auditLogs: {
                 create: {
                   action: "STATUS_CHANGED_TO_REOPENED",
                   actorId: check.actorId,
                   actorType: check.as === "GUEST" ? "GUEST" : "TEAM",
                   toStatus: "REOPENED",
                   notes: `Reopened by user via AI chat: ${messageText}`
                 }
               }
             }
           });

           const { eventBus } = await import("@/lib/events/bus");
           await eventBus.emit('TICKET_UPDATED', {
             ticketId: existingTicket.id,
             assignedToId: existingTicket.assignedToId || undefined,
             propertyId: existingTicket.propertyId,
             unitId: existingTicket.unitId,
             priority: existingTicket.priority,
             status: "REOPENED"
           });
         } catch (error) {
           if (!isAlreadyReopened(error)) throw error;
         }
       }
    }

    if (parsed.replyText) {
      await sendWhatsAppMessage(
         senderPhone,
         'text',
         parsed.replyText
      );
    }
  } catch (error: any) {
    console.error("[AI Chat Handler Error]", error.message);
    
    // Fallback response for the demo if Gemini API is blocked or fails
    await sendWhatsAppMessage(
       senderPhone,
       'text',
       "Hello! I am your AI assistant. (Note: My AI brain is currently disconnected due to an API key restriction, but our human team is here for you!)"
    );
  }
}
