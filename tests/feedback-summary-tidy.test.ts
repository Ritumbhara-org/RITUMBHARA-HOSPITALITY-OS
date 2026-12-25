// Model summaries go into tickets, bells and email after the guest's name is swapped for "the guest".
// "The Asha was unhappy" must not become "The the guest was unhappy". Pure functions: no database.
// Run with: node --import tsx --experimental-test-module-mocks --test "tests/**/*.test.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { redact, tidySummary } from "../lib/feedback/classify"

const after = (summary: string) => tidySummary(redact(summary, "Asha Rao"))

test("a guest name swapped for 'the guest' never leaves a doubled word", () => {
  assert.equal(after("The Asha was unhappy with the bathroom."), "The guest was unhappy with the bathroom.")
  assert.equal(after("The room was dirty, so the Asha complained."), "The room was dirty, so the guest complained.")
  assert.equal(after("A guest told the Asha Rao about it."), "A guest told the guest about it.")
})

test("redact alone still produces the doubled wording, so the tidy step is what fixes it", () => {
  assert.match(redact("The Asha was unhappy.", "Asha Rao"), /The the guest/)
})

test("doubled joining words from the model itself are collapsed, keeping the first word's case", () => {
  assert.equal(tidySummary("The the room was not clean."), "The room was not clean.")
  assert.equal(tidySummary("It was was noisy and the the AC rattled."), "It was noisy and the AC rattled.")
})

test("ordinary text and real repeats are left alone", () => {
  assert.equal(tidySummary("The room was very very dirty and the guest had had enough."), "The room was very very dirty and the guest had had enough.")
  assert.equal(tidySummary("The bathroom was not clean."), "The bathroom was not clean.")
  assert.equal(tidySummary("Thereafter the theatre was loud."), "Thereafter the theatre was loud.")
})
