import { createHash } from "node:crypto";
import { NextResponse, after } from "next/server";
import { prisma } from "@/lib/prisma";
import { handleWhatsAppAction } from "@/lib/whatsapp/action-handler";
import { handleGuestAIChat } from "@/lib/whatsapp/ai-handler";
import { defaultLeadRouterDeps, routeToWebsiteLeadBot } from "@/lib/whatsapp/website-lead-router";
import { defaultGuestMessagesRouterDeps, routeToGuestMessages } from "@/lib/whatsapp/guest-messages-router";
import { notifyAdmin } from "@/lib/notifications/service";
import { whatsappMessage } from "@/lib/notifications/builders";
import { signatureMode, verifyTwilioSignature } from "@/lib/twilio/signature";
import { claimInbound, finishInbound } from "@/lib/twilio/inbound-events";
import { FeedbackSaveError, REPLIES, feedbackButton, handleFeedbackInbound, type FeedbackReply } from "@/lib/feedback/inbound";
import { keepForRetry } from "@/lib/feedback/retry";
import { processFeedback } from "@/lib/feedback/process";
import { splitOptOut } from "@/lib/feedback/optout";
import { problemSigns, type Assessment } from "@/lib/safety/detect";
import { assessMessage } from "@/lib/safety/assess";
import { assessTeamMessage } from "@/lib/safety/team-gate";
import { acceptHint, acknowledgeFromWhatsApp, escalate } from "@/lib/safety/incidents";
import { queueMessage } from "@/lib/safety/review";
import { LOCATION_SAVED, LOCATION_UNSAVED, MEDIA_SAVED, MEDIA_UNSAVED, STAFF_MEDIA, teamUrgentReply, urgentReply } from "@/lib/safety/replies";
import { normalizePhoneNumber } from "@/lib/utils/phone";

export const maxDuration = 60;

const EMPTY_TWIML = "<Response></Response>";
const NOT_PROCESSED = "Sorry, we could not process that just now. Please send it again in a few minutes.";

function xml(body: string, status = 200) {
  return new NextResponse(body, { status, headers: { "Content-Type": "text/xml" } });
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Messages that are recorded but must not be acted on still appear in the Unified Inbox, marked as such.
async function logInbound(from: string, content: string, status: "RECEIVED" | "UNVERIFIED" | "QUARANTINED") {
  await prisma.whatsAppMessage.create({
    data: {
      direction: 'INBOUND',
      from: from, // Keep original from
      to: process.env.TWILIO_WHATSAPP_NUMBER || 'SYSTEM',
      messageType: 'text',
      content,
      status
    }
  });
}

async function replyWithTwiml(to: string, message: string, about: string = 'FEEDBACK') {
  try {
    await prisma.whatsAppMessage.create({
      data: {
        direction: 'OUTBOUND',
        from: process.env.TWILIO_WHATSAPP_NUMBER || 'SYSTEM',
        to,
        messageType: 'text',
        content: message,
        status: 'DELIVERED',
        relatedEntityType: about,
      }
    });
  } catch (error) {
    // The guest still gets the reply if the log cannot be written.
    console.error("[Twilio Webhook] could not log a reply:", (error as Error)?.name);
  }
  return xml(`<Response><Message>${escapeXml(message)}</Message></Response>`);
}

// Who is writing. A team member can report an emergency too; only their task commands are treated differently.
async function isTeamNumber(phone: string): Promise<boolean> {
  try {
    const sender = normalizePhoneNumber(phone);
    const team = await prisma.teamMember.findMany({ where: { isActive: true }, select: { whatsappNumber: true } });
    return team.some((t: { whatsappNumber: string }) => !!t.whatsappNumber && normalizePhoneNumber(t.whatsappNumber) === sender);
  } catch {
    return false; // when unsure, treat as a guest
  }
}

interface Media {
  urls: string[];
  types: string[];
}

function mediaOf(params: URLSearchParams): Media {
  const count = Math.min(parseInt(params.get("NumMedia") || "0", 10) || 0, 10);
  const urls: string[] = [];
  const types: string[] = [];
  for (let i = 0; i < count; i++) {
    const url = params.get(`MediaUrl${i}`);
    if (!url) continue;
    urls.push(url);
    types.push(params.get(`MediaContentType${i}`) || "unknown");
  }
  return { urls, types };
}

// How a team member closes a task with a photo. It does not decide what is safe: every message is assessed first.
const STAFF_COMMAND = /^\s*(ack|accept|start|resolve|complete|done|noted|reject)\b/i;

function locationOf(params: URLSearchParams): string | null {
  const lat = Number(params.get("Latitude"));
  const lng = Number(params.get("Longitude"));
  if (!params.get("Latitude") || !params.get("Longitude") || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const place = [params.get("Label"), params.get("Address")].filter(Boolean).join(", ").slice(0, 200);
  return `[Location] ${place ? place + " " : ""}https://maps.google.com/?q=${lat},${lng}`;
}

// Work that should not delay Twilio's reply. Outside a request (tests) after() is not available.
function runAfterResponse(task: () => Promise<void>) {
  try {
    after(task);
  } catch {
    void task();
  }
}

export async function POST(req: Request) {
  let claimedSid: string | null = null;
  try {
    // Twilio sends data as application/x-www-form-urlencoded
    const text = await req.text();
    const params = new URLSearchParams(text);

    // Nothing is read, stored or acted on before the request is checked.
    const signature = verifyTwilioSignature({ signature: req.headers.get("x-twilio-signature"), params });
    if (signature !== "VALID") {
      console.warn(`[Twilio Webhook] signature ${signature} (mode ${signatureMode()})`);
      if (signatureMode() === "enforce") return new NextResponse("Forbidden", { status: 403 });
    }

    // Extract crucial Twilio webhook fields
    const from = params.get("From"); // e.g., "whatsapp:+918260057716"
    const body = params.get("Body"); // e.g., "ACCEPT"

    const media = mediaOf(params);

    const location = locationOf(params);

    // A voice note, a photo or a shared location has no text.
    if (!from || (!body && !media.urls.length && !location)) {
      return NextResponse.json({ error: "Invalid Twilio payload" }, { status: 400 });
    }

    // Clean the phone number (remove "whatsapp:" prefix)
    const senderPhone = from.replace("whatsapp:", "");
    const originalText = (body || "").trim();
    const logged = originalText || location || `[Media: ${media.types.join(", ")}]`;
    const commandText = originalText.toUpperCase();

    console.log(`[Twilio Webhook] Received message from ***${senderPhone.slice(-4)}`);

    // Only reachable with TWILIO_SIGNATURE_MODE="log": keep a record for diagnosis, act on nothing.
    if (signature !== "VALID") {
      await logInbound(from, logged, "UNVERIFIED");
      return xml(EMPTY_TWIML);
    }

    // One MessageSid is processed once. Only feedback buttons (safe to repeat) may re-run a failed delivery.
    const messageSid = params.get("MessageSid");
    const buttonPayload = params.get("ButtonPayload");
    const claim = await claimInbound(messageSid, signature, { reclaimFailed: !!feedbackButton(buttonPayload) });
    if (claim === "DUPLICATE") return xml(EMPTY_TWIML);

    // Theft, safety and injury reports are looked for first, before feedback, the lead bot or the chat AI, from
    // everyone, and whether or not feedback is switched on.
    const isStaff = await isTeamNumber(senderPhone);
    const button = !!feedbackButton(buttonPayload);
    let verdict: Assessment = { level: "none", category: "OTHER" };
    if (!button) verdict = isStaff ? await assessTeamMessage(originalText) : await assessMessage(originalText);
    const command = isStaff && STAFF_COMMAND.test(originalText) && verdict.level === "none";
    const urgent = verdict.level === "urgent";
    const report = (externalId: string) => ({ phone: senderPhone, externalId, text: originalText || location || "", media: media.urls, mediaTypes: media.types, category: verdict.category });
    // An urgent message must reach a person even when the message log is down.
    const logSafely = async (status: "RECEIVED" | "QUARANTINED") => {
      try {
        await logInbound(from, logged, status);
      } catch (error) {
        if (!urgent) throw error;
        console.error("[Twilio Webhook] could not log an urgent message:", (error as Error)?.name);
      }
    };

    if (claim !== "NEW" || !messageSid) {
      // A repeat of this message could not be recognised, so nothing runs: no command, no chat, no feedback.
      // An urgent one is still escalated: the incident itself recognises repeats.
      await logSafely("QUARANTINED");
      if (urgent) {
        const sid = messageSid || `unclaimed-${createHash("sha256").update(text).digest("hex").slice(0, 32)}`;
        const { notified } = await escalate(report(sid));
        return await replyWithTwiml(from, isStaff ? teamUrgentReply(notified) : urgentReply(notified), "SAFETY");
      }
      await notifyAdmin(whatsappMessage({ from: senderPhone, text: logged }));
      return xml(`<Response><Message>${escapeXml(NOT_PROCESSED)}</Message></Response>`);
    }
    claimedSid = messageSid;

    await logSafely("RECEIVED");

    // Escalate now. The message is still recorded as feedback below, if it is that too.
    const escalated = urgent ? await escalate(report(messageSid)) : null;

    // What a person must see whatever else happens to the message: a possible safety matter, and anything the OS
    // cannot read. An urgent message is already on the safety board with its files.
    let saved = true;
    if (!urgent) {
      if (verdict.level === "review") await queueMessage({ ...report(messageSid), reason: "SAFETY_CHECK" });
      if (location) saved = await queueMessage({ ...report(messageSid), reason: "LOCATION" });
      // A team member's "DONE" photo is how a task is closed: it is a command, not a message.
      if (media.urls.length && !command) saved = await queueMessage({ ...report(messageSid), reason: "MEDIA" });
    }

    if (!originalText) {
      await finishInbound(claimedSid, saved);
      if (media.urls.length) return await replyWithTwiml(from, isStaff ? STAFF_MEDIA : saved ? MEDIA_SAVED : MEDIA_UNSAVED, "GUEST_MESSAGE");
      return await replyWithTwiml(from, saved ? LOCATION_SAVED : LOCATION_UNSAVED, "GUEST_MESSAGE");
    }

    // A team member answering a safety alert.
    if (isStaff && !urgent) {
      const answer = await acknowledgeFromWhatsApp(normalizePhoneNumber(senderPhone), originalText).catch(() => null);
      if (answer) {
        await finishInbound(claimedSid, true);
        return await replyWithTwiml(from, answer, "SAFETY");
      }
    }

    const numMedia = parseInt(params.get("NumMedia") || "0", 10);
    const mediaUrl = numMedia > 0 ? params.get("MediaUrl0") : null;

    // Feedback buttons and replies.
    let feedback: FeedbackReply | null = null;
    const repliedToSid = params.get("OriginalRepliedMessageSid");
    try {
      feedback = await handleFeedbackInbound({ from: senderPhone, text: originalText, buttonPayload, repliedToSid, messageSid: claimedSid, escalated: urgent });
    } catch (error) {
      // A button must not be lost or handed to the chat AI. Twilio's redelivery runs it again.
      if (feedbackButton(buttonPayload)) throw error;
      console.error("[Twilio Webhook] feedback check failed:", (error as Error)?.name);
      const kept = await keepForRetry(claimedSid, { from: senderPhone, text: originalText, repliedToSid });
      // Known to be feedback or an opt-out: tell the guest, and keep it away from the chat AI.
      if (error instanceof FeedbackSaveError && !escalated) {
        await finishInbound(claimedSid, false);
        return await replyWithTwiml(from, kept ? REPLIES.saveLater : REPLIES.sendAgain);
      }
    }
    if (feedback?.feedbackId) {
      const feedbackId = feedback.feedbackId;
      runAfterResponse(() => processFeedback(feedbackId));
    }

    // Urgent: a fixed reply, never a model's. Nothing else answers this message.
    if (escalated) {
      await finishInbound(claimedSid, true);
      const optedOut = feedback && splitOptOut(originalText).optOut ? `${REPLIES.optedOut}\n` : "";
      return await replyWithTwiml(from, optedOut + (isStaff ? teamUrgentReply(escalated.notified) : urgentReply(escalated.notified)), "SAFETY");
    }

    if (feedback) {
      // Which stay it is about is for a person to say.
      if (feedback.unclear) await queueMessage({ ...report(messageSid), reason: "UNCLEAR_STAY" });
      await finishInbound(claimedSid, true);
      return await replyWithTwiml(from, feedback.reply);
    }

    // Process the action (ACCEPT, START, COMPLETE)
    let responseMessage = await handleWhatsAppAction(senderPhone, commandText, mediaUrl, {
      externalId: messageSid, text: originalText, media: media.urls, mediaTypes: media.types, verdict,
    });

    // ACCEPT works tickets as before and never acknowledges a safety alert: say what does.
    if (isStaff && /^\s*accept\b/i.test(originalText)) {
      const hint = await acceptHint(senderPhone).catch(() => null);
      if (hint) responseMessage = responseMessage ? `${responseMessage}\n${hint}` : hint;
    }

    // If no response is needed (e.g., standard guest chat), forward to AI!
    if (!responseMessage) {
      // Not a staff command: a guest or lead wrote in. Show it in the admin's bell (never throws).
      await notifyAdmin(whatsappMessage({ from: senderPhone, text: originalText }));

      // Week 7 Guest Messages: a sender the OS does not know, asking about an existing stay (extension, early check-in,
      // cancellation...), whose phone matches a current Intellistay booking on the website, gets the website's guest
      // assistant reply/escalation instead of the lead bot. OFF unless configured; otherwise, or on any failure, null.
      const guestReply = await routeToGuestMessages(
        { senderPhone, text: originalText, rawBody: text, signature: req.headers.get("x-twilio-signature") },
        defaultGuestMessagesRouterDeps()
      );
      // Might be a complaint, and no model gets to say otherwise: a person sees it. No ticket is raised here.
      const concern = !isStaff && problemSigns(originalText);
      const flag = (reason: "POSSIBLE_COMPLAINT" | "AI_UNAVAILABLE") => queueMessage({ ...report(messageSid), reason });

      if (guestReply !== null) {
        if (concern) await flag("POSSIBLE_COMPLAINT");
        await finishInbound(claimedSid, true);
        return new NextResponse(guestReply, {
          status: 200,
          headers: { "Content-Type": "text/xml" },
        });
      }

      // Website leads: senders who are neither staff nor known guests go to the website's qualification bot
      // (only when WEBSITE_LEAD_BOT_URL is set; otherwise, or on any failure, the flow below is unchanged).
      const leadBotReply = await routeToWebsiteLeadBot(
        { senderPhone, rawBody: text, signature: req.headers.get("x-twilio-signature") },
        defaultLeadRouterDeps()
      );
      if (leadBotReply !== null) {
        if (concern) await flag("POSSIBLE_COMPLAINT");
        await finishInbound(claimedSid, true);
        return new NextResponse(leadBotReply, {
          status: 200,
          headers: { "Content-Type": "text/xml" },
        });
      }

      const chat = await handleGuestAIChat(senderPhone, originalText);
      if (!chat?.ticketed && !isStaff && (chat?.failed || concern)) await flag(chat?.failed ? "AI_UNAVAILABLE" : "POSSIBLE_COMPLAINT");
      await finishInbound(claimedSid, true);
      return new NextResponse("<Response></Response>", {
        status: 200,
        headers: { "Content-Type": "text/xml" },
      });
    }

    // Twilio allows us to respond directly to the webhook using TwiML (XML)
    const twimlResponse = `
      <Response>
        <Message>${responseMessage}</Message>
      </Response>
    `;

    // Log the outbound response to the database so it appears in the Unified Inbox
    await prisma.whatsAppMessage.create({
      data: {
        direction: 'OUTBOUND',
        from: process.env.TWILIO_WHATSAPP_NUMBER || 'SYSTEM',
        to: from, // Use the original from (whatsapp:+91...)
        messageType: 'text',
        content: responseMessage,
        status: 'DELIVERED', // Since TwiML handles it instantly
      }
    });

    await finishInbound(claimedSid, true);
    return new NextResponse(twimlResponse, {
      status: 200,
      headers: {
        "Content-Type": "text/xml",
      },
    });
  } catch (error: any) {
    console.error("[Twilio Webhook Error]", error);
    await finishInbound(claimedSid, false);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
