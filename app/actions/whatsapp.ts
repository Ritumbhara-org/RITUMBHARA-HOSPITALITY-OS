"use server";
import { requireAdmin } from "@/lib/auth/guard";

import { prisma } from "@/lib/prisma";
import { normalizePhoneNumber } from "@/lib/utils/phone";
import { resolveGuestIdentity } from "@/lib/guests/identity";
import { arrivalWifiPlaceholder } from "@/lib/guests/arrival-wifi";
import { holdsCredential, roomSecrets, withoutCredentials } from "@/lib/guests/redact";

export async function getWhatsAppConversations() {
  await requireAdmin()
  const messages = await prisma.whatsAppMessage.findMany({
    orderBy: { createdAt: 'desc' },
    take: 500 // Limit for performance
  });

  // Group by phone number (ignoring our own Twilio number)
  // We don't know the exact Twilio number from process.env here easily, so we just group by whichever is NOT the system.
  // Assuming our system always sends TO guests/team, or receives FROM them.
  const threads = new Map<string, any>();

  for (const msg of messages) {
    const isOutbound = msg.direction === 'OUTBOUND';
    const otherParty = isOutbound ? msg.to : msg.from;
    const cleanPhone = normalizePhoneNumber(otherParty);

    if (!threads.has(cleanPhone)) {
      threads.set(cleanPhone, {
        phone: cleanPhone,
        originalPhone: otherParty,
        messages: [],
        lastMessageAt: msg.createdAt,
        guest: null,
        teamMember: null
      });
    }

    const thread = threads.get(cleanPhone);
    thread.messages.push(msg);
  }

  const allGuests = await prisma.guest.findMany({
    include: { reservations: { orderBy: { checkIn: 'desc' }, take: 1, include: { unit: { include: { property: true } } } } }
  });
  const allTeam = await prisma.teamMember.findMany();

  const results = Array.from(threads.values()).map(thread => {
    // Reverse messages so they are chronological
    thread.messages.reverse();

    let propertyId = null;

    // Match guest or team member
    const guestMatch = allGuests.find(g => g.phone && normalizePhoneNumber(g.phone) === thread.phone);
    if (guestMatch) {
      thread.guest = guestMatch;
      if (guestMatch.reservations.length > 0) {
        propertyId = guestMatch.reservations[0].propertyId;
      }
    }

    const teamMatches = allTeam.filter(t => t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === thread.phone);
    if (teamMatches.length > 0) {
      // Use the first match as the base team member, but aggregate all property IDs
      thread.teamMember = teamMatches[0];
      // Attach all property names/IDs to a custom field for the UI
      thread.allProperties = teamMatches.map(t => t.propertyId);
      propertyId = teamMatches[0].propertyId; // Primary filter property
    }

    thread.propertyId = propertyId;

    return thread;
  });

  return results.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
}

export async function sendBroadcast(campaignName: string, audience: string, messageContent: string, propertyId: string) {
  await requireAdmin()
  const { sendWhatsAppMessage } = await import("@/lib/whatsapp/client");
  
  let targetPhones: string[] = [];

  if (audience === "ALL_ACTIVE_GUESTS") {
    const activeReservations = await prisma.reservation.findMany({
      where: propertyId === "ALL" 
        ? { status: { in: ['CHECKED_IN', 'CONFIRMED'] } }
        : { propertyId, status: { in: ['CHECKED_IN', 'CONFIRMED'] } },
      include: { guest: true }
    });
    targetPhones = activeReservations.map(r => r.guest.phone).filter(Boolean) as string[];
  } else if (audience === "ALL_PAST_GUESTS") {
    const pastReservations = await prisma.reservation.findMany({
      where: propertyId === "ALL"
        ? { status: 'CHECKED_OUT' }
        : { propertyId, status: 'CHECKED_OUT' },
      include: { guest: true }
    });
    targetPhones = Array.from(new Set(pastReservations.map(r => r.guest.phone).filter(Boolean))) as string[];
  } else if (audience === "ALL_TEAM") {
    const team = await prisma.teamMember.findMany({
      where: propertyId === "ALL"
        ? { isActive: true }
        : { propertyId, isActive: true }
    });
    targetPhones = team.map(t => t.whatsappNumber).filter(Boolean) as string[];
  }

  // Deduplicate
  targetPhones = Array.from(new Set(targetPhones));

  if (audience !== "ALL_TEAM") {
    const units = await prisma.unit.findMany({ include: { property: true } });
    if (holdsCredential(messageContent, roomSecrets(...units))) {
      return { success: false, error: "This message has a password or entry code in it, so it was not sent. Remove it and try again." };
    }
  }

  if (targetPhones.length === 0) {
    return { success: false, error: "No audience found for this selection." };
  }

  let sentCount = 0;
  for (const phone of targetPhones) {
    // We prefix campaign name with property ID to keep them isolated if needed, or just use campaignName
    const finalCampaignName = `${propertyId}_${campaignName}`;
    const result = await sendWhatsAppMessage(phone, 'text', messageContent, undefined, 'BROADCAST', finalCampaignName);
    if (result.success) sentCount++;
  }

  return { success: true, count: sentCount };
}

export async function getBroadcastCampaigns(propertyId: string) {
  await requireAdmin()
  const broadcasts = await prisma.whatsAppMessage.findMany({
    where: { relatedEntityType: 'BROADCAST' },
    orderBy: { createdAt: 'desc' }
  });

  const campaignsMap = new Map<string, any>();
  for (const b of broadcasts) {
    let campaignName = "";
    if (propertyId === "ALL") {
      if (!b.relatedEntityId) continue;
      // Just extract the campaign name assuming format PROPERTY_CAMPAIGN or ALL_CAMPAIGN
      const parts = b.relatedEntityId.split("_");
      campaignName = parts.slice(1).join("_");
    } else {
      if (!b.relatedEntityId || !b.relatedEntityId.startsWith(propertyId + "_")) continue;
      campaignName = b.relatedEntityId.substring(propertyId.length + 1);
    }
    
    if (!campaignsMap.has(campaignName)) {
      campaignsMap.set(campaignName, {
        name: campaignName,
        sentCount: 0,
        deliveredCount: 0,
        failedCount: 0,
        createdAt: b.createdAt
      });
    }
    const c = campaignsMap.get(campaignName);
    c.sentCount++;
    if (b.status === 'DELIVERED' || b.status === 'READ' || b.status === 'SANDBOX_DELIVERED') c.deliveredCount++;
    if (b.status === 'FAILED') c.failedCount++;
  }
  
  return Array.from(campaignsMap.values()).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

export async function sendManualMessage(phone: string, content: string) {
  await requireAdmin()
  const { sendWhatsAppMessage } = await import("@/lib/whatsapp/client");
  // Check 24 hour window
  const lastInbound = await prisma.whatsAppMessage.findFirst({
    where: { from: phone, direction: 'INBOUND' },
    orderBy: { createdAt: 'desc' }
  });
  
  if (lastInbound) {
    const hoursSince = (new Date().getTime() - lastInbound.createdAt.getTime()) / (1000 * 60 * 60);
    if (hoursSince > 24) {
      return { success: false, error: "Cannot send free-form message: 24-hour window has expired. Please use a template." };
    }
  }

  const result = await sendWhatsAppMessage(phone, 'text', content, undefined, 'MANUAL_REPLY', 'INBOX');
  return result;
}

export async function sendTemplateMessage(phone: string, templateName: string, variables: Record<string, string>) {
  await requireAdmin()
  const { sendWhatsAppMessage } = await import("@/lib/whatsapp/client");
  let contentText = "Automated Template Sent";
  const { normalizePhoneNumber } = await import("@/lib/utils/phone");
  
  const cleanedPhone = normalizePhoneNumber(phone);
  // These templates carry booking or Wi-Fi details, so the number must point to one guest name and one room.
  const identity = await resolveGuestIdentity(cleanedPhone);

  if (identity.kind !== "UNKNOWN") {
    const booking = identity.filing;
    const needsBooking = ['booking_confirmation', 'booking_confirmation_v2', 'pre_arrival_instructions'].includes(templateName);
    if (needsBooking && !booking) {
      return { success: false, error: "Not sent: this number has no single upcoming booking. Check the guest and reservation first." };
    }
    const guest = { name: booking?.guest.name ?? (identity.kind === "UNVERIFIED" ? identity.guestName : null) ?? "Guest" };
    const reservation = booking && { ...booking, property: booking.unit.property };

    if ((templateName === 'booking_confirmation' || templateName === 'booking_confirmation_v2') && reservation) {
      variables = {
        '1': guest.name,
        '2': reservation.unit.name,
        '3': reservation.checkIn.toLocaleDateString(),
        '4': reservation.checkOut.toLocaleDateString(),
        '5': reservation.unit?.googleMapsUrl || reservation.property?.googleMapsUrl || 'https://maps.app.goo.gl',
        '6': reservation.property?.address || 'Ritumbhara Property',
        '7': `${process.env.NEXT_PUBLIC_APP_URL || 'https://ritumbhara-hospitality-os-q6er.vercel.app'}/stay/${reservation.id}`
      };
      contentText = `Hi ${variables['1']},\n\nThanks for booking ${variables['2']}! We are thrilled to host you and aim to deliver a seamless 5-star experience.\n\nQuick Details:\nCheck-in: After 1PM ${variables['3']}\nCheck-out: Before 10AM ${variables['4']}\nDirections to the Studio : ${variables['5']}\nAddress: ${variables['6']}\n\nAction Required: To ensure an uninterrupted check-in, please fill out our Guest Form here:\nhttps://forms.gle/NnCHqpCz1aj6c9T26\n\nManage Your Stay:\nAccess your directions, Wi-Fi password, AI support, and housekeeping requests at your personalized Guest Portal:\n${variables['7']}\n\nIf you have any questions or need recommendations, just send us a message. We're here to help!\n\nBest, Ritumbhara Hospitality`;
    } else if (templateName === 'pre_arrival_instructions' && reservation) {
      const wifi = arrivalWifiPlaceholder();
      variables = {
        '1': guest.name,
        '2': reservation.unit.name,
        '3': reservation.checkIn.toLocaleDateString(),
        '4': wifi.network,
        '5': wifi.password,
        '6': reservation.property?.address || 'Ritumbhara Property',
        '7': reservation.unit?.googleMapsUrl || reservation.property?.googleMapsUrl || 'https://maps.app.goo.gl',
        '8': `${process.env.NEXT_PUBLIC_APP_URL || 'https://ritumbhara-hospitality-os-q6er.vercel.app'}/stay/${reservation.id}`
      };
      contentText = `Hi ${variables['1']},\n\nYour stay at ${variables['2']} is coming up!\nCheck-in: anytime after 1PM on ${variables['3']}.\n\nWifi:\nNetwork: ${variables['4']}\nPassword: ${variables['5']}\n\nAction Required: Please share photos of IDs for all guests in this chat. This is required by local regulations to complete your registration.\n\nGood to know:\nHousekeeping: Complimentary, available in designated time slot on request.\n\nFriendly House Rules:\nQuiet Hours: 10PM - 8AM\nSmoking: Strictly NO smoking indoors\nEnergy: Please turn off AC/lights when leaving\nVisitors: Only registered guests allowed overnight\nDelivery: For safety, delivery persons are not allowed inside. Please self-pick up orders from the Gate.\n\nSupport: If you need anything, message us or use the call button!\n\nBest, Ritumbhara Hospitality`;
    } else if ((templateName === 'checkout_instructions' || templateName === 'checkout_instructions_v2') && reservation) {
      variables = { '1': guest.name };
      contentText = `Hi ${variables['1']}\n\nWe hope you enjoyed your stay with us! Just a friendly reminder that checkout is today at 10AM.\nTo help our cleaning team prepare for the next guest, we would truly appreciate it if you could follow these quick steps before heading out:\n\nLights & AC: Please turn off all lights and the air conditioning.\nTrash: Place any bagged trash in the bin\nDishes: Please leave any used dishes in the sink\nFinal Check: Double-check for any chargers or personal items!\n\nPlease send us a quick message once you have officially checked out so we can give our housekeeping team a head start.\n\nSafe travels, and we hope to see you again soon!\n\nBest, Ritumbhara Hospitality`;
    } else if (templateName === 'post_stay_thank_you') {
      variables = { '1': guest.name };
      contentText = `Thank you for staying with us, ${variables['1']}! We hope you had a wonderful time. Please let us know how we did. Have a safe journey home!`;
    }
  }

  const result = await sendWhatsAppMessage(phone, 'template', contentText, templateName, 'MANUAL_TEMPLATE', 'INBOX', variables);
  return result;
}

export async function generateDraftResponse(phone: string) {
  await requireAdmin()
  const messages = await prisma.whatsAppMessage.findMany({
    where: {
      OR: [
        { from: phone, direction: 'INBOUND' },
        { to: phone, direction: 'OUTBOUND' }
      ]
    },
    orderBy: { createdAt: 'desc' },
    take: 10
  });
  
  if (messages.length === 0) return { success: false, error: "No messages to base draft on." };

  // Reverse to chronological order
  messages.reverse();
  // Older logs and staff replies can hold codes. They stay out of the AI prompt.
  const secrets = roomSecrets(...(await prisma.unit.findMany({ include: { property: true } })));
  
  const conversationContext = messages.map((m: any) => `${m.direction === 'INBOUND' ? 'Guest' : 'Agent'}: ${withoutCredentials(m.content, secrets) || m.templateName || '(removed)'}`).join('\n');
  
  const { ai } = await import("@/lib/ai/groq");

  try {
    const completion = await ai.chat.completions.create({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: `You are an expert, polite front-desk agent for a luxury hotel. Draft a concise, professional reply to the guest based on the conversation history. DO NOT INCLUDE ANY PLACEHOLDERS like [Name], if you don't know the name, omit it. Do not include quotes around the response. Keep it under 2 sentences.` },
        { role: 'user', content: `Conversation history:\n${conversationContext}\n\nDraft the next Agent reply:` }
      ]
    });
    
    return { success: true, draft: completion.choices[0]?.message?.content || "" };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}
