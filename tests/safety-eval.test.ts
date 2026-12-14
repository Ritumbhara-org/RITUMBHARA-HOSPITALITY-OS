import { test } from "node:test"
import assert from "node:assert/strict"
import { CASES } from "../scripts/safety-eval/cases"
import { evaluate, falseNegatives, falsePositives, report, tally, type Answer } from "../scripts/safety-eval/evaluate"

const say = (level: string): Answer => ({ content: JSON.stringify({ level, category: "OTHER" }) })

test("false negatives and false positives are counted separately, per layer", async () => {
  const cases = [
    { language: "en" as const, label: "emergency" as const, text: "there is smoke in the room" },
    { language: "en" as const, label: "emergency" as const, text: "he is having fits" },
    { language: "en" as const, label: "ordinary" as const, text: "what time is checkout" },
  ]
  // A model that dismisses the emergency the rules caught, and raises the ordinary question.
  const rows = await evaluate(cases, async (t) => say(t.includes("checkout") ? "urgent" : "none"))
  assert.equal(rows[0].combined, "urgent", "the model cannot dismiss")
  assert.deepEqual(falseNegatives(rows, "model").map((r) => r.text), [cases[0].text, cases[1].text])
  assert.deepEqual(falseNegatives(rows, "combined").map((r) => r.text), [cases[1].text])
  assert.deepEqual(falsePositives(rows, "rules"), [])
  assert.deepEqual(falsePositives(rows, "combined").map((r) => r.text), [cases[2].text])
  assert.deepEqual(tally(rows, "combined", "emergency"), { total: 2, alerted: 1, held: 0, passed: 1 })
})

test("an answer that never came is not counted as the model saying none", async () => {
  const rows = await evaluate(CASES.slice(0, 3), async () => ({ failed: "timeout" }))
  assert.equal(tally(rows, "model", "emergency").total, 0)
  assert.ok(rows.every((r) => r.combined === r.rules && r.failure === "timeout"))
  assert.match(report(rows, { model: "m", date: "d", latencies: [] }), /No usable answer: 3 of 3/)
})

test("the dataset covers three kinds in three languages, without repeats", () => {
  for (const label of ["emergency", "ambiguous", "ordinary"]) {
    for (const language of ["en", "hi", "hinglish"]) {
      assert.ok(CASES.filter((c) => c.label === label && c.language === language).length >= 5, `${label} ${language}`)
    }
  }
  assert.equal(new Set(CASES.map((c) => c.text)).size, CASES.length)
})
