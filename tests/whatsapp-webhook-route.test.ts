// Route-level tests for app/api/whatsapp/webhook/route.ts with the database and existing handlers mocked.
// Proves the website lead branch sits after staff handling and before the guest AI, and changes nothing else.
// Run with: node --import tsx --experimental-test-module-mocks --test "tests/**/*.test.ts"
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import twilio from "twilio";

const WEBHOOK_URL = "https://os.example.com/api/whatsapp/webhook";
const AUTH_TOKEN = "test-auth-token";
process.env.TWILIO_AUTH_TOKEN = AUTH_TOKEN;
process.env.TWILIO_WEBHOOK_URL = WEBHOOK_URL;
delete process.env.TWILIO_SIGNATURE_MODE; // unset is the default under test
delete process.env.FEEDBACK_ENABLED;

const root = path.resolve(__dirname, "..");
const mod = (p: string) => pathToFileURL(path.join(root, p)).href;

const state = {
  staffReply: null as string | null,
  aiCalls: [] as string[],
  inbound: 0,
  outbound: 0,
  routerCalls: [] as { senderPhone: string; rawBody: string; signature: string | null }[],
  routerResult: null as string | null,
  guestCalls: [] as { senderPhone: string; text: string; rawBody: string; signature: string | null }[],
  guestResult: null as string | null,
  notified: [] as { type: string; title: string; groupKey?: string }[],
  staffCalls: [] as string[],
  seenSids: new Set<string>(),
  eventsBroken: false,
  statuses: [] as string[],
};

mock.module(mod("lib/prisma.ts"), {
  namedExports: {
    prisma: {
      whatsAppMessage: { create: async (args: { data: { direction: string; status: string } }) => { if (args.data.direction === "OUTBOUND") state.outbound++; else { state.inbound++; state.statuses.push(args.data.status); } return {}; } },
      twilioInboundEvent: {
        create: async ({ data }: { data: { messageSid: string } }) => {
          if (state.eventsBroken) throw new Error("table unavailable");
          if (state.seenSids.has(data.messageSid)) throw Object.assign(new Error("duplicate"), { code: "P2002" });
          state.seenSids.add(data.messageSid);
          return {};
        },
        updateMany: async () => ({ count: 0 }),
      },
    },
  },
});
mock.module(mod("lib/whatsapp/action-handler.ts"), {
  namedExports: { handleWhatsAppAction: async (_phone: string, command: string) => { state.staffCalls.push(command); return state.staffReply; } },
});
mock.module(mod("lib/whatsapp/ai-handler.ts"), {
  namedExports: { handleGuestAIChat: async (phone: string) => { state.aiCalls.push(phone); } },
});
mock.module(mod("lib/whatsapp/website-lead-router.ts"), {
  namedExports: {
    defaultLeadRouterDeps: () => ({}),
    routeToWebsiteLeadBot: async (input: { senderPhone: string; rawBody: string; signature: string | null }) => {
      state.routerCalls.push(input);
      return state.routerResult;
    },
  },
});

mock.module(mod("lib/whatsapp/guest-messages-router.ts"), {
  namedExports: {
    defaultGuestMessagesRouterDeps: () => ({}),
    routeToGuestMessages: async (input: { senderPhone: string; text: string; rawBody: string; signature: string | null }) => {
      state.guestCalls.push(input);
      return state.guestResult;
    },
  },
});

mock.module(mod("lib/notifications/service.ts"), {
  namedExports: { notifyAdmin: async (draft: { type: string; title: string; groupKey?: string }) => { state.notified.push(draft); } },
});

function reset() {
  state.notified = [];
  state.staffReply = null;
  state.aiCalls = [];
  state.inbound = 0;
  state.outbound = 0;
  state.routerCalls = [];
  state.routerResult = null;
  state.guestCalls = [];
  state.guestResult = null;
  state.staffCalls = [];
  state.seenSids = new Set();
  state.eventsBroken = false;
  state.statuses = [];
}

const BODY = "Body=Hi%0ARef%3A+W-FLOATING&From=whatsapp%3A%2B919000000001&To=whatsapp%3A%2B918306312778";

let sids = 0;
/** A request as Twilio sends it: with a MessageSid and, unless told otherwise, a correct signature. */
function twilioRequest(body = BODY, signature?: string | null, options: { sid?: string | null } = {}) {
  const sid = options.sid === undefined ? `SMtest${String(++sids).padStart(6, "0")}` : options.sid;
  const full = sid ? `${body}&MessageSid=${sid}` : body;
  const sig = signature === undefined ? twilio.getExpectedTwilioSignature(AUTH_TOKEN, WEBHOOK_URL, Object.fromEntries(new URLSearchParams(full))) : signature;
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (sig) headers["X-Twilio-Signature"] = sig;
  return new Request(WEBHOOK_URL, { method: "POST", headers, body: full });
}

async function loadRoute() {
  return (await import(mod("app/api/whatsapp/webhook/route.ts"))) as { POST: (req: Request) => Promise<Response> };
}

test("staff command: unchanged TwiML reply, website router and guest AI never called", async () => {
  reset();
  state.staffReply = "✅ Ticket Acknowledged!";
  const { POST } = await loadRoute();
  const res = await POST(twilioRequest("Body=ACCEPT&From=whatsapp%3A%2B919111111111"));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<Message>✅ Ticket Acknowledged!<\/Message>/);
  assert.equal(state.routerCalls.length, 0);
  assert.equal(state.aiCalls.length, 0);
  assert.equal(state.inbound, 1); // inbound still logged
  assert.equal(state.outbound, 1); // upstream logs the staff TwiML reply too (unchanged by this branch)
});

test("guest or staff chat (router returns null): guest AI runs exactly as before, empty TwiML", async () => {
  reset();
  const { POST } = await loadRoute();
  const res = await POST(twilioRequest());
  assert.equal(res.status, 200);
  assert.equal((await res.text()).trim(), "<Response></Response>");
  assert.deepEqual(state.aiCalls, ["+919000000001"]);
  assert.equal(state.routerCalls.length, 1);
});

test("unknown sender handled by website bot: its TwiML is returned, guest AI not called", async () => {
  reset();
  state.routerResult = "<Response><Message>When would you like to check in?</Message></Response>";
  const { POST } = await loadRoute();
  const res = await POST(twilioRequest());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/xml");
  assert.equal(await res.text(), state.routerResult);
  assert.equal(state.aiCalls.length, 0);
  assert.equal(state.inbound, 1);
});

test("router receives the exact raw body, sender and X-Twilio-Signature", async () => {
  reset();
  const { POST } = await loadRoute();
  const request = twilioRequest(BODY, undefined, { sid: "SMraw00001" });
  const signature = request.headers.get("x-twilio-signature");
  const rawBody = await request.clone().text();
  await POST(request);
  assert.deepEqual(state.routerCalls, [{ senderPhone: "+919000000001", rawBody, signature }]);
});

test("invalid payload (no Body) still returns 400 before any routing", async () => {
  reset();
  const { POST } = await loadRoute();
  const res = await POST(twilioRequest("From=whatsapp%3A%2B919000000001&NumMedia=1"));
  assert.equal(res.status, 400);
  assert.equal(state.routerCalls.length, 0);
});

// ---------- Week 7 Guest Messages routing ----------

test("staff command: the guest-messages router is never consulted", async () => {
  reset();
  state.staffReply = "✅ Ticket Acknowledged!";
  const { POST } = await loadRoute();
  await POST(twilioRequest("Body=ACCEPT&From=whatsapp%3A%2B919111111111"));
  assert.equal(state.guestCalls.length, 0);
});

test("verified guest stay question: the guest-messages reply is returned; lead bot and OS AI are not called", async () => {
  reset();
  state.guestResult = "<Response><Message>Thanks for your message. I've passed it to our team.</Message></Response>";
  const body = "Body=Can+I+extend+my+stay%3F&From=whatsapp%3A%2B919000000001&To=whatsapp%3A%2B918306312778";
  const { POST } = await loadRoute();
  const request = twilioRequest(body, undefined, { sid: "SMguest0001" });
  const expected = { senderPhone: "+919000000001", text: "Can I extend my stay?", rawBody: await request.clone().text(), signature: request.headers.get("x-twilio-signature") };
  const res = await POST(request);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/xml");
  assert.equal(await res.text(), state.guestResult);
  assert.deepEqual(state.guestCalls, [expected]);
  assert.equal(state.routerCalls.length, 0, "the website lead bot is not asked");
  assert.equal(state.aiCalls.length, 0);
  assert.equal(state.inbound, 1, "inbound still logged");
});

test("guest-messages router returns null: the lead bot and then the OS AI run exactly as before", async () => {
  reset();
  const { POST } = await loadRoute();
  const res = await POST(twilioRequest());
  assert.equal((await res.text()).trim(), "<Response></Response>");
  assert.equal(state.guestCalls.length, 1, "consulted first");
  assert.equal(state.routerCalls.length, 1, "then the website lead bot, unchanged");
  assert.deepEqual(state.aiCalls, ["+919000000001"]);

  reset();
  state.routerResult = "<Response><Message>When would you like to check in?</Message></Response>";
  const lead = await (await loadRoute()).POST(twilioRequest());
  assert.equal(await lead.text(), state.routerResult, "website leads still get the lead bot");
});

test("guest-messages router times out (empty TwiML): the lead bot and the OS AI are NOT called", async () => {
  reset();
  state.guestResult = "<Response></Response>"; // what routeToGuestMessages returns on an /ask timeout
  state.routerResult = "<Response><Message>What are your check-in and check-out dates? For example: 12 Dec to 15 Dec.</Message></Response>";
  const body = "Body=Hi%2C+I+have+a+booking+for+Villa+65+Sariska.+Can+I+extend+my+stay+by+one+night%3F&From=whatsapp%3A%2B919000000001&To=whatsapp%3A%2B918306312778";
  const { POST } = await loadRoute();
  const res = await POST(twilioRequest(body));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/xml");
  assert.equal(await res.text(), "<Response></Response>", "no WhatsApp message is sent");
  assert.equal(state.guestCalls.length, 1);
  assert.equal(state.routerCalls.length, 0, "the website lead bot is not asked");
  assert.equal(state.aiCalls.length, 0, "the OS AI is not called");
  assert.equal(state.outbound, 0, "nothing logged as sent");
});

// ---------- Admin notifications (the bell) ----------

test("guest message: the admin is notified once, with the sender's number", async () => {
  reset();
  const { POST } = await loadRoute();
  await POST(twilioRequest());
  assert.equal(state.notified.length, 1);
  assert.equal(state.notified[0].type, "WHATSAPP_MESSAGE");
  assert.match(state.notified[0].title, /\+919000000001/);
  assert.equal(state.notified[0].groupKey, "wa:919000000001");
});

test("staff command: no admin notification (staff replies are not guest messages)", async () => {
  reset();
  state.staffReply = "✅ Ticket Acknowledged!";
  const { POST } = await loadRoute();
  await POST(twilioRequest("Body=ACCEPT&From=whatsapp%3A%2B919111111111"));
  assert.equal(state.notified.length, 0);
});

test("invalid payload: no admin notification", async () => {
  reset();
  const { POST } = await loadRoute();
  await POST(twilioRequest("From=whatsapp%3A%2B919000000001&NumMedia=1"));
  assert.equal(state.notified.length, 0);
});

// ---------- Week 8: signature enforcement ----------

test("enforce mode: an unsigned or forged request is refused before anything is logged or routed", async () => {
  reset();
  process.env.TWILIO_SIGNATURE_MODE = "enforce";
  try {
    const { POST } = await loadRoute();
    for (const signature of [null, "forged"]) {
      const res = await POST(twilioRequest(BODY, signature));
      assert.equal(res.status, 403);
    }
    assert.equal(state.inbound, 0);
    assert.equal(state.guestCalls.length + state.routerCalls.length + state.aiCalls.length + state.notified.length, 0);
  } finally {
    delete process.env.TWILIO_SIGNATURE_MODE;
  }
});

const RESOLVE = "Body=RESOLVE&From=whatsapp%3A%2B919111111111";

test("the default is fail closed: with no mode set, unsigned and forged commands never run", async () => {
  reset();
  state.staffReply = "✅ Ticket Resolved!";
  const { POST } = await loadRoute();
  for (const signature of [null, "forged"]) {
    assert.equal((await POST(twilioRequest(RESOLVE, signature))).status, 403);
  }
  assert.deepEqual(state.staffCalls, []);
  assert.equal(state.inbound, 0);
});

test("a signature for a different URL (trailing slash) is refused", async () => {
  reset();
  const body = `${RESOLVE}&MessageSid=SMurl000001`;
  const signature = twilio.getExpectedTwilioSignature(AUTH_TOKEN, WEBHOOK_URL + "/", Object.fromEntries(new URLSearchParams(body)));
  const { POST } = await loadRoute();
  assert.equal((await POST(twilioRequest(RESOLVE, signature, { sid: "SMurl000001" }))).status, 403);
  assert.deepEqual(state.staffCalls, []);
});

test("log mode records an unverified message and does nothing else with it", async () => {
  reset();
  state.staffReply = "✅ Ticket Resolved!";
  process.env.TWILIO_SIGNATURE_MODE = "log";
  try {
    const { POST } = await loadRoute();
    const res = await POST(twilioRequest(RESOLVE, "forged", { sid: "SMlog000001" }));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "<Response></Response>");
    assert.deepEqual(state.statuses, ["UNVERIFIED"]);
    assert.equal(state.staffCalls.length + state.aiCalls.length + state.routerCalls.length + state.guestCalls.length, 0);
    assert.equal(state.seenSids.size, 0, "a forged request cannot use up a real message id");
  } finally {
    delete process.env.TWILIO_SIGNATURE_MODE;
  }
});

test("a staff command delivered twice runs once, also when both arrive together", async () => {
  reset();
  state.staffReply = "✅ Ticket Resolved!";
  const { POST } = await loadRoute();
  await Promise.all([POST(twilioRequest(RESOLVE, undefined, { sid: "SMdup000001" })), POST(twilioRequest(RESOLVE, undefined, { sid: "SMdup000001" }))]);
  await POST(twilioRequest(RESOLVE, undefined, { sid: "SMdup000001" }));
  assert.deepEqual(state.staffCalls, ["RESOLVE"]);
});

for (const [name, sid, broken] of [["no MessageSid", null, false], ["a malformed MessageSid", "x", false], ["the dedupe table failing", "SMbroke0001", true]] as const) {
  test(`with ${name}, a command is quarantined, not run`, async () => {
    reset();
    state.staffReply = "✅ Ticket Resolved!";
    state.eventsBroken = broken;
    const { POST } = await loadRoute();
    for (let i = 0; i < 2; i++) {
      const res = await POST(twilioRequest(RESOLVE, undefined, { sid }));
      assert.equal(res.status, 200);
      assert.match(await res.text(), /could not process/);
    }
    assert.deepEqual(state.staffCalls, []);
    assert.equal(state.aiCalls.length + state.routerCalls.length + state.guestCalls.length, 0);
    assert.deepEqual(state.statuses, ["QUARANTINED", "QUARANTINED"]);
    assert.equal(state.notified.length, 2, "a person is told, so the message is not lost");
  });
}
