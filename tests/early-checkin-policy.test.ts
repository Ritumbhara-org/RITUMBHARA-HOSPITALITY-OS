import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { EARLY_CHECKIN_FROM, EARLY_CHECKIN_POLICY } from "../lib/inbox/policies";
import { QUICK_REPLIES } from "../lib/inbox/quick-replies";

test("early check-in is any time after 11:45 AM, and nothing earlier is promised", () => {
  assert.equal(EARLY_CHECKIN_FROM, "11:45 AM");
  assert.match(EARLY_CHECKIN_POLICY, /any time after 11:45 AM/);
  assert.match(EARLY_CHECKIN_POLICY, /Never promise/);
});

test("late check-out is any time before 10:30 AM everywhere", () => {
  assert.match(QUICK_REPLIES.find((q) => q.id === "late-checkout")!.text, /before 10:30 AM/);
  assert.match(EARLY_CHECKIN_POLICY, /Late check-out: any time before 10:30 AM/);
});

test("every place that tells guests the time says the same one", () => {
  assert.match(QUICK_REPLIES.find((q) => q.id === "early-checkin")!.text, new RegExp(EARLY_CHECKIN_FROM));
  const root = path.resolve(__dirname, "..");
  for (const f of ["lib/inbox/quick-replies.ts", "lib/inbox/policies.ts", "lib/brain/facts.ts", "lib/guests/basic-info.ts", "lib/whatsapp/ai-handler.ts"]) assert.doesNotMatch(readFileSync(path.join(root, f), "utf8"), /11[:.]30/, f);
});
