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

async function replyWithTwiml(to: string, message: string) {
  await prisma.whatsAppMessage.create({
    data: {
      direction: 'OUTBOUND',
      from: process.env.TWILIO_WHATSAPP_NUMBER || 'SYSTEM',
      to,
      messageType: 'text',
      content: message,
      status: 'DELIVERED',
      relatedEntityType: 'FEEDBACK',
    }
  });
  return xml(`<Response><Message>${escapeXml(message)}</Message></Response>`);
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

    if (!from || !body) {
      return NextResponse.json({ error: "Invalid Twilio payload" }, { status: 400 });
    }

    // Clean the phone number (remove "whatsapp:" prefix)
    const senderPhone = from.replace("whatsapp:", "");
    const originalText = body.trim();
    const commandText = originalText.toUpperCase();

    console.log(`[Twilio Webhook] Received message from ***${senderPhone.slice(-4)}`);

    // Only reachable with TWILIO_SIGNATURE_MODE="log": keep a record for diagnosis, act on nothing.
    if (signature !== "VALID") {
      await logInbound(from, originalText, "UNVERIFIED");
      return xml(EMPTY_TWIML);
    }

    // One MessageSid is processed once. Only feedback buttons (safe to repeat) may re-run a failed delivery.
    const messageSid = params.get("MessageSid");
    const buttonPayload = params.get("ButtonPayload");
    const claim = await claimInbound(messageSid, signature, { reclaimFailed: !!feedbackButton(buttonPayload) });
    if (claim === "DUPLICATE") return xml(EMPTY_TWIML);
    if (claim !== "NEW" || !messageSid) {
      // A repeat of this message could not be recognised, so nothing runs: no command, no chat, no feedback.
      await logInbound(from, originalText, "QUARANTINED");
      await notifyAdmin(whatsappMessage({ from: senderPhone, text: originalText }));
      return xml(`<Response><Message>${escapeXml(NOT_PROCESSED)}</Message></Response>`);
    }
    claimedSid = messageSid;

    await logInbound(from, originalText, "RECEIVED");

    const numMedia = parseInt(params.get("NumMedia") || "0", 10);
    const mediaUrl = numMedia > 0 ? params.get("MediaUrl0") : null;

    // Feedback buttons and replies.
    let feedback: FeedbackReply | null = null;
    const repliedToSid = params.get("OriginalRepliedMessageSid");
    try {
      feedback = await handleFeedbackInbound({ from: senderPhone, text: originalText, buttonPayload, repliedToSid, messageSid: claimedSid });
    } catch (error) {
      // A button must not be lost or handed to the chat AI. Twilio's redelivery runs it again.
      if (feedbackButton(buttonPayload)) throw error;
      console.error("[Twilio Webhook] feedback check failed:", (error as Error)?.name);
      const kept = await keepForRetry(claimedSid, { from: senderPhone, text: originalText, repliedToSid });
      // Known to be feedback or an opt-out: tell the guest, and keep it away from the chat AI.
      if (error instanceof FeedbackSaveError) {
        await finishInbound(claimedSid, false);
        return await replyWithTwiml(from, kept ? REPLIES.saveLater : REPLIES.sendAgain);
      }
    }
    if (feedback) {
      if (feedback.feedbackId) {
        const feedbackId = feedback.feedbackId;
        runAfterResponse(() => processFeedback(feedbackId));
      }
      await finishInbound(claimedSid, true);
      return await replyWithTwiml(from, feedback.reply);
    }

    // Process the action (ACCEPT, START, COMPLETE)
    const responseMessage = await handleWhatsAppAction(senderPhone, commandText, mediaUrl);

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
      if (guestReply !== null) {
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
        await finishInbound(claimedSid, true);
        return new NextResponse(leadBotReply, {
          status: 200,
          headers: { "Content-Type": "text/xml" },
        });
      }

      await handleGuestAIChat(senderPhone, originalText);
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
