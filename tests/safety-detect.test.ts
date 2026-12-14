import { test } from "node:test"
import assert from "node:assert/strict"
import { assessByRules, problemSigns } from "../lib/safety/detect"
import { assessMessage, setSafetyModel } from "../lib/safety/assess"
import { safetyAlert } from "../lib/notifications/builders"
import { QUIET, REVIEW, URGENT } from "./fixtures/safety-phrases"

const misjudged = (texts: string[], level: string) => texts.filter((t) => assessByRules(t).level !== level).map((t) => `${t} -> ${assessByRules(t).level}`)

test(`rules: ${URGENT.length} urgent messages in English, Hindi and Hinglish`, () => assert.deepEqual(misjudged(URGENT, "urgent"), []))
test(`rules: ${REVIEW.length} ambiguous messages go to staff`, () => assert.deepEqual(misjudged(REVIEW, "review"), []))
test(`rules: ${QUIET.length} ordinary messages raise nothing`, () => assert.deepEqual(misjudged(QUIET, "none"), []))

test("the model can raise a concern and can never dismiss one", async () => {
  const says = (level: string, category = "OTHER") => async () => JSON.stringify({ level, category })
  try {
    setSafetyModel(says("none"))
    assert.equal((await assessMessage("Someone stole my laptop")).level, "urgent")
    assert.equal((await assessMessage("I am scared")).level, "review")
    setSafetyModel(says("urgent", "MEDICAL"))
    assert.deepEqual(await assessMessage("my friend took too many and looks odd"), { level: "urgent", category: "MEDICAL" })
    setSafetyModel(says("review"))
    assert.equal((await assessMessage("there is something weird going on")).level, "review")
  } finally {
    setSafetyModel()
  }
})

test("model off, failing, slow or talking nonsense: the rules stand", async () => {
  const broken = [
    async () => null,
    async () => { throw new Error("429 rate limited") },
    async () => "not json",
    async () => JSON.stringify({ level: "safe", ignore: true }),
    () => new Promise<string>(() => {}),
  ]
  try {
    for (const model of broken) {
      setSafetyModel(model)
      assert.equal((await assessMessage("fire in the kitchen", 30)).level, "urgent")
      assert.equal((await assessMessage("I am scared", 30)).level, "review")
      assert.equal((await assessMessage("what time is checkout", 30)).level, "none")
    }
  } finally {
    setSafetyModel()
  }
})

test("codes and numbers are not sent to the model", async () => {
  let calls = 0
  try {
    setSafetyModel(async () => { calls++; return null })
    for (const text of ["482913", "ok", "👍", "12 3456"]) await assessMessage(text)
    assert.equal(calls, 0)
  } finally {
    setSafetyModel()
  }
})

test("a complaint is noticed even when it is only hinted", () => {
  for (const text of ["no hot water", "AC still not working", "paani nahi aa raha", "kamra bahut ganda hai", "बिजली नहीं है"]) {
    assert.equal(problemSigns(text), true, text)
  }
  for (const text of ["what time is checkout", "Is there parking?", "can I get early check-in?", "hello"]) assert.equal(problemSigns(text), false, text)
})

test("a safety alert names the place and reference, nothing about the guest", () => {
  const draft = safetyAlert({ code: "ABC234", propertyName: "Villa 65", unitName: "Room 1", propertyId: "p1", stage: "first" })
  assert.match(draft.title, /^URGENT guest safety alert/)
  assert.ok(JSON.stringify(draft).includes("ABC234"))
  assert.match(draft.title, /Villa 65 · Room 1/)
})
