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
import { feedbackButton, handleFeedbackInbound, type FeedbackReply } from "@/lib/feedback/inbound";
import { processFeedback } from "@/lib/feedback/process";

export const maxDuration = 60;

const EMPTY_TWIML = "<Response></Response>";

function xml(body: string, status = 200) {
  return new NextResponse(body, { status, headers: { "Content-Type": "text/xml" } });
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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

    // One MessageSid is processed once. Only feedback buttons (safe to repeat) may re-run a failed delivery.
    const messageSid = params.get("MessageSid");
    const buttonPayload = params.get("ButtonPayload");
    const claim = await claimInbound(messageSid, signature, { reclaimFailed: signature === "VALID" && !!feedbackButton(buttonPayload) });
    if (claim === "DUPLICATE") return xml(EMPTY_TWIML);
    if (claim === "NEW") claimedSid = messageSid;

    // Log the inbound message
    await prisma.whatsAppMessage.create({
      data: {
        direction: 'INBOUND',
        from: from, // Keep original from
        to: process.env.TWILIO_WHATSAPP_NUMBER || 'SYSTEM',
        messageType: 'text',
        content: originalText,
        status: 'RECEIVED'
      }
    });

    const numMedia = parseInt(params.get("NumMedia") || "0", 10);
    const mediaUrl = numMedia > 0 ? params.get("MediaUrl0") : null;

    // Feedback buttons and replies. Needs a verified signature and a claimed message, in every mode.
    if (signature === "VALID" && claimedSid) {
      let feedback: FeedbackReply | null = null;
      try {
        feedback = await handleFeedbackInbound({
          from: senderPhone,
          text: originalText,
          buttonPayload,
          repliedToSid: params.get("OriginalRepliedMessageSid"),
          messageSid: claimedSid,
        });
      } catch (error) {
        // A button must not be lost or handed to the chat AI; plain text carries on to the normal flow.
        if (feedbackButton(buttonPayload)) throw error;
        console.error("[Twilio Webhook] feedback check failed:", (error as Error)?.name);
      }
      if (feedback) {
        if (feedback.feedbackId) {
          const feedbackId = feedback.feedbackId;
          runAfterResponse(() => processFeedback(feedbackId));
        }
        await prisma.whatsAppMessage.create({
          data: {
            direction: 'OUTBOUND',
            from: process.env.TWILIO_WHATSAPP_NUMBER || 'SYSTEM',
            to: from,
            messageType: 'text',
            content: feedback.reply,
            status: 'DELIVERED',
            relatedEntityType: 'FEEDBACK',
          }
        });
        await finishInbound(claimedSid, true);
        return xml(`<Response><Message>${escapeXml(feedback.reply)}</Message></Response>`);
      }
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
