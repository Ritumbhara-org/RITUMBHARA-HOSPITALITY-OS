import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { lockStayTickets } from "@/lib/tickets/stay-ticket";
import { isInternalTicket } from "@/lib/tickets/guest-visibility";
import { FINISHED_STATUSES, checkReopen, isAlreadyReopened, isFinished, isSenderPhone } from "@/lib/tickets/ownership";
import { ai } from "@/lib/ai/groq";
import { guestFactLines, staffFactLines } from "@/lib/brain/facts";
import { noteUnknown } from "@/lib/brain/answer";
import { normalizePhoneNumber } from "@/lib/utils/phone";
import { sendWhatsAppMessage } from "./client";
import { assignTicketRoundRobin } from "@/lib/operations/round-robin";
import { EARLY_CHECKIN_FROM, LATE_CHECKOUT_UNTIL } from "@/lib/inbox/policies";
import { VOICE } from "@/lib/inbox/voice";
import { belongsToStay } from "@/lib/tickets/ownership";
import { resolveGuestIdentity, isEntryOpen } from "@/lib/guests/identity";
import { accessReply, parseAccessItems } from "@/lib/guests/access";
import { answerReference, expectReference, referenceConfirmed } from "@/lib/guests/access-check";
import { basicStayInfo, notYetReply } from "@/lib/guests/basic-info";
import { roomSecrets, withoutCredentials } from "@/lib/guests/redact";
import { raiseIdentityCheck } from "@/lib/guests/staff-check";
import { AI_UNAVAILABLE } from "@/lib/safety/replies";

const REOPEN_REFUSED =
  "I couldn't reopen that request from here. Your message has reached our team. If it's urgent, please call 9503002629.";
// What the message log keeps in place of a reply that carries passwords or codes.
const HIDDEN = "[Access details sent to guest. Hidden from the log.]";
const REOPEN_REFUSED_STAFF = "I couldn't reopen that ticket from chat. Please use the Operations board.";

/** What became of a chat message, so the webhook can put unanswered problems in front of a person. */
type NewTicket = Prisma.TicketUncheckedCreateInput

const REPEAT_WINDOW_MS = 10 * 60 * 1000

/**
 * Creates the assistant's ticket unless the same matter is already open: any open complaint for the stay when this
 * is a complaint, otherwise the same category and wording within a few minutes. Messages for one stay take turns.
 */
async function fileTicket(data: NewTicket, reservationId: string | null, message: string) {
  return prisma.$transaction(async (tx) => {
    await lockStayTickets(tx, reservationId ?? `team:${data.reporterId}`)
    const open = await tx.ticket.findMany({
      where: { propertyId: data.propertyId, unitId: data.unitId ?? null, guestId: data.guestId ?? null, reporterId: data.reporterId, status: { notIn: [...FINISHED_STATUSES] } },
      orderBy: { createdAt: "desc" },
    })
    const since = Date.now() - REPEAT_WINDOW_MS
    const same = open.find((t) =>
      t.category === data.category &&
      (data.category === "GUEST_COMPLAINT" || (t.createdAt.getTime() >= since && t.description.trim().toLowerCase() === String(data.description).trim().toLowerCase())),
    )
    if (same) {
      await tx.ticketAuditLog.create({
        data: { ticketId: same.id, action: "GUEST_MESSAGE_ADDED", actorId: data.reporterId, actorType: data.reporterType === "GUEST" ? "GUEST" : "TEAM", notes: message.slice(0, 500) },
      })
      return { ticket: same, created: false }
    }
    return { ticket: await tx.ticket.create({ data }), created: true }
  })
}

export interface ChatOutcome {
  /** A ticket was raised, reopened or asked for: the team has it. */
  ticketed?: boolean
  /** The assistant could not answer. */
  failed?: boolean
}

export async function handleGuestAIChat(senderPhone: string, messageText: string): Promise<ChatOutcome> {
  const outcome: ChatOutcome = {}
  // 1. Identify if it's a Guest or Team Member
  const cleanedPhone = normalizePhoneNumber(senderPhone);
  // Without a real number there is nobody to identify, and blank stored numbers must not match a blank sender.
  if (!isSenderPhone(cleanedPhone)) return outcome;
  
  // Never one record picked from several: see lib/guests/identity.ts.
  const identity = await resolveGuestIdentity(cleanedPhone);
  const isGuest = identity.kind !== "UNKNOWN";
  const verified = identity.kind === "VERIFIED" ? identity : null;
  // A future booking that the number points to without doubt.
  const upcoming = identity.kind === "UNVERIFIED" && identity.reason === "NO_ACTIVE_STAY" ? identity.filing : null;

  // Only active team members count as staff.
  const teamMembers = await prisma.teamMember.findMany({ where: { isActive: true }, include: { property: true } });
  const staffRecords = teamMembers.filter(t => t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === cleanedPhone);
  const teamMember = staffRecords[0];

  if (!isGuest && !teamMember) {
    console.log(`[AI Handler] Sender ***${cleanedPhone.slice(-4)} is not a registered guest or active team member.`);
    return outcome;
  }

  // A booking reference is checked here and never reaches the model.
  if (verified) {
    const answer = await answerReference(verified.stay, cleanedPhone, messageText);
    if (answer) {
      await reply(senderPhone, answer.reply, answer.secret);
      return outcome;
    }
  }

  // Nothing secret goes in here: Wi-Fi passwords, gate and door codes and check-in notes stay out of the prompt.
  let contextStr = "";
  // Facts the team approved for this unit (lib/brain). None approved: this assistant works as it did before.
  const brainUnit = verified?.stay.unit ?? upcoming?.unit ?? null;
  const known = brainUnit ? await guestFactLines(brainUnit) : "";

  if (verified) {
    const { stay } = verified;
    contextStr = [
      basicStayInfo(stay, verified.guestName),
      `\nEMERGENCY & ON-DUTY CONTACTS:`,
      withoutCredentials(stay.unit.emergencyContacts, roomSecrets(stay.unit)) || "Support / Front Desk: 9503002629"
    ].join("\n");

    // Recent tickets for this booking only. Complaint tickets are left out: their text is internal.
    const recentTickets = (await prisma.ticket.findMany({
      where: {
        guestId: stay.guestId, unitId: stay.unitId, propertyId: stay.propertyId,
        status: { in: ["RESOLVED", "CLOSED", "OPEN", "IN_PROGRESS", "ASSIGNED"] }
      },
      orderBy: { updatedAt: 'desc' },
      take: 10
    })).filter(t => !isInternalTicket(t) && belongsToStay(t, stay)).slice(0, 3);

    if (recentTickets.length > 0) {
      contextStr += `\nRecent Tickets for this booking:\n` + recentTickets.map(t => `- ID: ${t.id} | Status: ${t.status} | Issue: ${withoutCredentials(t.description, roomSecrets(stay.unit)) || "(details with our team)"}`).join('\n');
    }
  } else if (upcoming) {
    // One booking, not yet in its access window: basic facts only, no contacts, tickets or guides.
    contextStr = `${basicStayInfo(upcoming, upcoming.guest.name)}\nSupport: 9503002629\nWi-Fi and access details are not available yet.`;
  } else if (isGuest) {
    contextStr = `User Type: Guest, not matched to one current booking. You have no booking, property or room details. Do not state or guess any. If they ask about their booking or the property, use intent "ESCALATE_ISSUE" with escalationCategory "GUEST_REQUEST".`;
  } else if (teamMember) {
    contextStr = `User Type: Staff/Team Member. Name: ${teamMember.name}. Role: ${teamMember.role}. Department: ${teamMember.department}. Property: ${teamMember.property.name}.${(await staffFactLines(teamMember.propertyId, messageText)) ?? ""}`;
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

Your goal is to answer the user's question accurately and briefly. The rules below always win over the writing style.

${VOICE}

${known}

CRITICAL ACCESS & ACCURACY RULES:
1. You MUST answer the guest's questions using ONLY the specific room details provided in the context above.
2. You do NOT have Wi-Fi passwords, gate codes, door codes or check-in instructions, and you MUST NEVER invent or guess one. When a guest asks for any of these, respond with intent "SHARE_ACCESS" and list ONLY what they asked for in "accessItems": "WIFI" (network or password), "ENTRY" (gate code, door PIN, keys, how to get in, check-in instructions), "CHECKOUT" (check-out instructions). The system sends the details itself. If something is broken or not working, that is a problem: use "ESCALATE_ISSUE".
3. If the guest asks for EARLY CHECK-IN, LATE CHECK-OUT, ROOM UPGRADE, or CANCELLATION:
   You are NOT authorized to approve or decline time changes. You MUST respond with intent "ESCALATE_ISSUE" and escalationCategory "GUEST_REQUEST". Assure the guest that our team has been notified and will verify the schedule. For early check-in, tell the guest they can check in any time after ${EARLY_CHECKIN_FROM}, and never promise an earlier time. For late check-out, tell the guest they can check out any time before ${LATE_CHECKOUT_UNTIL}, and never promise a later time.

${known ? `4. If the question about the unit, its rules or the area is not answered by the details above, do NOT guess. Set "unknown" to true, use intent "ESCALATE_ISSUE" with escalationCategory "GUEST_REQUEST", and say our team will confirm.
` : ""}
OTHER OPERATIONAL RULES:
- If the user is reporting a CLEAR and ACTIONABLE new maintenance issue, a complaint, requesting an item, or making a request that requires human approval, you MUST respond with intent "ESCALATE_ISSUE".
- If the user's message is just a greeting, a brief statement, ambiguous, or sharing information without asking for help, DO NOT escalate. Respond with intent "ANSWER_QUESTION" and reply naturally.
- If the user is complaining that a previously resolved/closed issue is STILL NOT FIXED (refer to Recent Tickets context), you MUST respond with intent "REOPEN_ISSUE" and include the specific "ticketId".
- If it's a Team Member reporting an issue, extract the room/unit name if mentioned.
- Otherwise, respond with intent "ANSWER_QUESTION" containing your plain text answer to the user.

IMPORTANT: Always output valid JSON in the following schema:
{
  "intent": "ANSWER_QUESTION" | "ESCALATE_ISSUE" | "REOPEN_ISSUE" | "SHARE_ACCESS",
  "accessItems": ["WIFI" | "ENTRY" | "CHECKOUT"],
  "replyText": "The message to send back to the user",
  "escalationCategory": "GUEST_REQUEST" | "HOUSEKEEPING" | "MAINTENANCE" | "GUEST_COMPLAINT" | null,
  "unknown": "Optional. true only when rule 4 applies.",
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

  let secretReply = false;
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
    if (!responseText) throw new Error("empty answer");

    const parsed = JSON.parse(responseText);

    // Where a new request can be logged. For an unverified guest this is never used to answer them.
    const filing = identity.kind === "UNKNOWN" ? null : identity.filing;

    if (parsed.intent === "SHARE_ACCESS" && isGuest) {
      const items = parseAccessItems(parsed.accessItems);
      if (verified && items.length) {
        const open = isEntryOpen(verified.stay, new Date());
        const wantsEntry = items.includes("ENTRY") && open;
        const confirmed = wantsEntry && (await referenceConfirmed(verified.stay.id, cleanedPhone));
        if (wantsEntry && !confirmed) await expectReference(verified.stay.id, cleanedPhone);
        parsed.replyText = accessReply(verified.stay.unit, items, open, confirmed);
        secretReply = items.includes("WIFI") || confirmed;
      } else if (verified) {
        parsed.replyText = "Which do you need: Wi-Fi, entry details or check-out instructions?";
      } else if (upcoming) {
        parsed.replyText = notYetReply(upcoming, items);
      } else {
        const told = await raiseIdentityCheck(cleanedPhone, identity.kind === "UNVERIFIED" ? identity.candidates : [], "Asked for room or Wi-Fi access details.", true);
        outcome.ticketed = told;
        parsed.replyText = `For your security I can't share room or Wi-Fi details here, because I couldn't match this number to one current booking.${told ? " Our team has been asked to check." : ""} If it's urgent, please call 9503002629.`;
      }
    } else if (parsed.intent === "SHARE_ACCESS") {
      parsed.replyText = "I can't send access details from this chat. Please check the unit in Ritumbhara OS.";
    } else if (parsed.intent === "ESCALATE_ISSUE" && isGuest && !filing) {
      const candidates = identity.kind === "UNVERIFIED" ? identity.candidates : [];
      const told = await raiseIdentityCheck(cleanedPhone, candidates, `Guest said: ${String(parsed.ticketDescription || messageText).slice(0, 500)}`, false);
      outcome.ticketed = told;
      if (!told) parsed.replyText = "I couldn't match this number to a booking. Please call 9503002629 so our team can help.";
    } else if (parsed.intent === "ESCALATE_ISSUE" && (filing || teamMember)) {
       // Calculate SLAs
       const slaDeadline = new Date();
       const responseSlaDeadline = new Date();
       // Default to MEDIUM for AI tickets
       slaDeadline.setHours(slaDeadline.getHours() + 24); 
       responseSlaDeadline.setMinutes(responseSlaDeadline.getMinutes() + 30);

       let propertyId = "";
       let unitId = null;

       if (filing) {
         propertyId = filing.unit.propertyId;
         unitId = filing.unitId;
       } else if (teamMember) {
         propertyId = teamMember.propertyId;
         if (parsed.unitName) {
           const unit = await prisma.unit.findFirst({
             where: { propertyId: propertyId, name: { contains: parsed.unitName, mode: 'insensitive' } }
           });
           if (unit) unitId = unit.id;
         }
       }

       // One ticket for one matter: a repeat joins the open one.
       const filed = await fileTicket({
           description: parsed.ticketDescription || messageText,
           priority: "MEDIUM",
           status: "OPEN",
           category: parsed.escalationCategory || "GUEST_REQUEST",
           reporterType: filing ? "GUEST" : "TEAM",
           reporterId: filing ? filing.guestId : (teamMember ? teamMember.id : "unknown"),
           guestId: filing ? filing.guestId : null,
           propertyId: propertyId,
           unitId: unitId,
           slaDeadline,
           responseSlaDeadline
       }, filing?.id ?? null, messageText);
       const ticket = filed.ticket;
       
       outcome.ticketed = true;

       if (filed.created) {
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
       }
    } else if (parsed.intent === "REOPEN_ISSUE") {
       // The ticket ID comes from the model, which a sender can influence, so it is checked against who sent this.
       const records = (await prisma.guest.findMany({ select: { id: true, name: true, phone: true } }))
         .filter(g => g.phone && normalizePhoneNumber(g.phone) === cleanedPhone);
       const check = await checkReopen(parsed.ticketId, { guests: records, staff: staffRecords });

       if (!check.ok) {
         console.warn("[AI Handler] reopen refused:", check.reason);
         // One reply for every refusal, so it does not reveal whether a ticket exists.
         parsed.replyText = !isGuest && teamMember ? REOPEN_REFUSED_STAFF : REOPEN_REFUSED;
       } else if (isFinished(check.ticket.status)) {
         outcome.ticketed = true;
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

    if (known && brainUnit && parsed.unknown === true) await noteUnknown(brainUnit, messageText, verified ? [verified.guestName] : upcoming ? [upcoming.guest.name] : []);
    if (parsed.replyText) await reply(senderPhone, parsed.replyText, secretReply);
  } catch (error) {
    // Only the error's name is logged. The guest is never told what went wrong inside.
    console.error("[AI Chat Handler Error]", (error as Error)?.name);
    outcome.failed = true;
    await sendWhatsAppMessage(senderPhone, 'text', AI_UNAVAILABLE);
  }
  return outcome;
}

async function reply(to: string, text: string, secret: boolean): Promise<void> {
  await sendWhatsAppMessage(to, "text", text, undefined, undefined, undefined, undefined, secret ? { logContent: HIDDEN } : undefined);
}
