import { sendWhatsAppMessage } from "./client";

async function runTest() {
  console.log("Initiating Twilio WhatsApp Test...");

  const testPhone = process.env.TEST_WHATSAPP_PHONE;
  if (!testPhone) throw new Error("Set TEST_WHATSAPP_PHONE to your own number first.");
  
  const result = await sendWhatsAppMessage(
    testPhone,
    "text",
    "Your appointment is coming up on July 21 at 3PM",
    undefined,
    "Test",
    "test_twilio_123"
  );

  console.log("Twilio Test Result:", result);
}

runTest().catch(console.error);
