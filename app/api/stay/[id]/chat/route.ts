import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ai } from "@/lib/ai/groq";
import { guestFactLines } from "@/lib/brain/facts";
import { liveModel } from "@/lib/brain/model";
import { eventBus } from "@/lib/events/bus";
import { createGuestRequest } from "@/lib/guests/requests";
import { CALL_NOW } from "@/lib/guests/emergency-types";
import { sameOrigin } from "@/lib/loyalty/member-api";
import { screenPortalMessage } from "@/lib/safety/portal";
import { isInternalTicket } from "@/lib/tickets/guest-visibility";
import { wifiReply } from "@/lib/guests/access";
import { roomSecrets, withoutSecrets } from "@/lib/guests/redact";
import { getPortalStay } from "@/lib/guests/portal";
import { isPortalOpen, stayViewer } from "@/lib/guests/portal-auth";
import { FINISHED_STATUSES, belongsToStay, isAlreadyReopened, isCurrentStay } from "@/lib/tickets/ownership";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    const { id } = await params;
    const { messages } = await request.json();
    
    if (!messages || !Array.isArray(messages) || messages.length > 40) {
      return NextResponse.json({ error: "Invalid messages array" }, { status: 400 });
    }

    const reservation = await prisma.reservation.findUnique({
      where: { id },
      include: { 
        unit: { include: { property: true } },
        guest: true
      }
    });

    if (!reservation || !isPortalOpen(reservation)) {
      return NextResponse.json({ error: "Reservation not found" }, { status: 404 });
    }

    const property = reservation.unit.property;
    // Null when the link holder has not proved the booking's phone: then nothing about the guest or booking is used.
    const viewer = await stayViewer(reservation.id).catch(() => null);

    // Safety is looked at before any model answers.
    const last = [...messages].reverse().find((m) => m?.role === "user" && typeof m.content === "string");
    const fixed = last ? await screenPortalMessage(reservation, last.content.slice(0, 2000), viewer) : null;
    if (fixed) return NextResponse.json({ reply: fixed, ticketCreated: false });

    // Only for someone who proved the booking is theirs.
    const known = viewer ? await guestFactLines(reservation.unit) : "";

    const systemPrompt = `You are an AI Guest Assistant for Ritumbhara Hospitality. 
${viewer
  ? `You are speaking with ${reservation.guest.name.trim().split(/\s+/)[0]}, who is staying at ${reservation.unit.name} in ${property.name}.
Check-in: ${new Date(reservation.checkIn).toLocaleString()}
Check-out: ${new Date(reservation.checkOut).toLocaleString()}
Address: ${withoutSecrets(property.address, roomSecrets(reservation.unit)) || 'N/A'}`
  : `You are speaking with a visitor to a booking page at ${property.name} whose identity is not verified. You do not know their name, room or dates, and must not guess them. For those, ask them to verify their number on the page.`}
House Rules: Quiet hours 10PM-8AM, No smoking, No outside visitors overnight.${known}
You do not have the Wi-Fi password or any access code. Never guess one. If the guest asks for Wi-Fi details, use the share_wifi tool.

Your job is to answer questions politely and concisely. If the answer is not written above, say you will check with the team. Never guess a time, price, rule or amenity.
${viewer
  ? `If the guest requests housekeeping (cleaning, new towels, restocking), or reports a maintenance issue (AC broken, plumbing, wifi down), you MUST use the provided tool to create a ticket.
Do NOT just say you will do it—you must actually call the tool.`
  : `You cannot raise or reopen requests for this person. For any request, ask them to verify their number on the page first. Never say a request was raised.`}
For any danger to safety, security or health: ${CALL_NOW} They can also use "Report an emergency" on this page, which needs no code.`;

    const groqMessages: any[] = [
      { role: "system", content: systemPrompt },
      // Only the two sides of the conversation: a caller must not be able to add instructions of its own.
      ...messages
        .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
        .map((m: any) => ({ role: m.role, content: m.content.slice(0, 2000) }))
    ];

    const allTools = [
      {
        type: "function",
        function: {
          name: "share_wifi",
          description: "Shows the guest the Wi-Fi network and password. Only when they ask for them.",
          parameters: { type: "object", properties: {} }
        }
      },
      {
        type: "function",
        function: {
          name: "create_ticket",
          description: "Creates a request or issue ticket for the hospitality team to resolve.",
          parameters: {
            type: "object",
            properties: {
              category: {
                type: "string",
                description: "Category of the ticket: HOUSEKEEPING, MAINTENANCE, or OTHER.",
                enum: ["HOUSEKEEPING", "MAINTENANCE", "OTHER"]
              },
              priority: {
                type: "string",
                description: "Priority: HIGH (urgent issues like AC/water broken), MEDIUM (standard requests like towels), LOW.",
                enum: ["HIGH", "MEDIUM", "LOW"]
              },
              description: {
                type: "string",
                description: "Detailed description of what the guest needs or what the issue is."
              }
            },
            required: ["category", "priority", "description"]
          }
        }
      },
      {
        type: "function",
        function: {
          name: "reopen_ticket",
          description: "Reopens the most recently closed or resolved ticket for the guest if they say the issue is not fixed.",
          parameters: {
            type: "object",
            properties: {
              reason: {
                type: "string",
                description: "Reason the guest wants to reopen the issue."
              }
            },
            required: ["reason"]
          }
        }
      }
    ];

    // Raising or reopening a request needs a verified session.
    const tools = viewer ? allTools : allTools.filter((t) => t.function.name === "share_wifi");

    const response = await ai.chat.completions.create({
      model: liveModel(process.env.GROQ_MODEL),
      messages: groqMessages as any,
      tools: tools as any,
      tool_choice: "auto",
    });

    const responseMessage = response.choices[0]?.message;

    // Handle tool calls
    if (responseMessage?.tool_calls) {
      for (const toolCall of responseMessage.tool_calls) {
        if (toolCall.function.name === "share_wifi") {
          // Answered here, so the password never goes to the model.
          // The same checks as the Wi-Fi button: proof of the booking's phone, the window, no ambiguity.
          const view = viewer ? await getPortalStay(reservation.id, viewer) : null;
          return NextResponse.json({
            reply: view?.wifi
              ? wifiReply(reservation.unit)
              : !viewer
                ? "To see Wi-Fi details, please verify your number on this page first."
                : "Wi-Fi details are available from the day before check-in until check-out. If you are staying now, please call 9503002629.",
            ticketCreated: false
          });
        }
        // The model was not offered these without a session; refuse them all the same.
        if (!viewer) {
          return NextResponse.json({
            reply: `Please verify your number on this page first, then ask me again. ${CALL_NOW}`,
            ticketCreated: false
          });
        }
        if (toolCall.function.name === "create_ticket") {
          const args = JSON.parse(toolCall.function.arguments);
          
          const category = ["HOUSEKEEPING", "MAINTENANCE", "OTHER"].includes(args.category) ? args.category : "OTHER";
          const priority = ["HIGH", "MEDIUM", "LOW"].includes(args.priority) ? args.priority : "MEDIUM";
          const result = await createGuestRequest(reservation, {
            category,
            priority,
            description: String(args.description ?? "").slice(0, 1000) || "Guest request from chat.",
            slaHours: priority === "HIGH" ? 2 : priority === "MEDIUM" ? 4 : 24,
            via: "CREATED_BY_AI"
          });
          if (!result.ok) return NextResponse.json({ reply: result.error, ticketCreated: false });
          if (result.duplicate) return NextResponse.json({ reply: "That request is already with our team.", ticketCreated: false });

          // Append tool response and get final answer
          groqMessages.push(responseMessage as any);
          groqMessages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            name: toolCall.function.name,
            content: "Ticket successfully created and team notified."
          });

          const secondResponse = await ai.chat.completions.create({
            model: liveModel(process.env.GROQ_MODEL),
            messages: groqMessages as any,
          });

          return NextResponse.json({ 
            reply: secondResponse.choices[0]?.message?.content || "I have notified the team.",
            ticketCreated: true 
          });
        } else if (toolCall.function.name === "reopen_ticket") {
          const args = JSON.parse(toolCall.function.arguments);
          
          // Find the most recent closed/resolved ticket for this guest
          // Only a ticket from this booking, and only while the stay is current. Never an internal complaint ticket.
          const closedTickets = isCurrentStay(reservation, new Date())
            ? await prisma.ticket.findMany({
                where: {
                  guestId: reservation.guestId,
                  unitId: reservation.unitId,
                  status: { in: [...FINISHED_STATUSES] }
                },
                orderBy: { updatedAt: 'desc' },
                take: 50
              })
            : [];
          let recentTicket = closedTickets.find((t) => !isInternalTicket(t) && belongsToStay(t, reservation));

          if (recentTicket) {
            try {
              await prisma.ticket.update({
                where: { id: recentTicket.id, status: { in: [...FINISHED_STATUSES] } },
                data: {
                  status: "REOPENED",
                  resolutionNotes: `Reopened by guest: ${args.reason}`
                }
              });
            } catch (error) {
              // A repeat of this message got there first.
              if (!isAlreadyReopened(error)) throw error;
              recentTicket = undefined;
            }
          }

          if (recentTicket) {

            await prisma.ticketAuditLog.create({
              data: {
                ticketId: recentTicket.id,
                action: "REOPENED_BY_AI",
                actorId: reservation.guestId,
                actorType: "GUEST",
                toStatus: "REOPENED",
                notes: args.reason
              }
            });

            // Re-assign or just notify team via event bus
            eventBus.emit('TICKET_UPDATED', {
              ticketId: recentTicket.id,
              propertyId: recentTicket.propertyId,
              status: "REOPENED"
            });

            groqMessages.push(responseMessage as any);
            groqMessages.push({
              role: "tool",
              tool_call_id: toolCall.id,
              name: toolCall.function.name,
              content: "Ticket successfully reopened."
            });
          } else {
            groqMessages.push(responseMessage as any);
            groqMessages.push({
              role: "tool",
              tool_call_id: toolCall.id,
              name: toolCall.function.name,
              content: "No recently closed or resolved tickets found to reopen."
            });
          }

          const secondResponse = await ai.chat.completions.create({
            model: liveModel(process.env.GROQ_MODEL),
            messages: groqMessages as any,
          });

          return NextResponse.json({ 
            reply: secondResponse.choices[0]?.message?.content || "I've updated the request.",
            ticketCreated: false 
          });
        }
      }
    }

    return NextResponse.json({ 
      reply: responseMessage?.content || "I'm sorry, I couldn't process that.",
      ticketCreated: false
    });

  } catch (error: any) {
    console.error("[AI Chat Error]", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
