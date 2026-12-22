// lib/feedback/test-override.ts: the reservation-scoped test override used for the Week 8 isolated-test path.
// Must be inert (always false) unless BOTH FEEDBACK_TEST_RESERVATION_ID and FEEDBACK_TEST_OVERRIDE_EXPIRES_AT are
// set, well-formed, and the expiry has not passed - a kill switch that fails closed, never open. Each test imports
// a fresh, independently-evaluated copy of the module (via a cache-busting query string) so that the env vars it
// reads once at import time can be varied per test without cross-contamination.

import { test } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const MODULE_URL = pathToFileURL(path.join(root, "lib/feedback/test-override.ts")).href

let cacheBust = 0
const ENV_KEYS = ["FEEDBACK_TEST_RESERVATION_ID", "FEEDBACK_TEST_OVERRIDE_EXPIRES_AT"]

async function freshIsTestReservationId(env: Record<string, string | undefined>) {
  const old: Record<string, string | undefined> = {}
  for (const k of ENV_KEYS) old[k] = process.env[k]
  for (const k of ENV_KEYS) delete process.env[k]
  Object.assign(process.env, env)
  try {
    const mod = await import(MODULE_URL + "?cb=" + ++cacheBust)
    return mod.isTestReservationId as (id: string | null | undefined, now?: Date) => boolean
  } finally {
    for (const k of ENV_KEYS) {
      if (old[k] === undefined) delete process.env[k]
      else process.env[k] = old[k]
    }
  }
}

const TEST_ID = "11111111-1111-1111-1111-111111111111"
const OTHER_ID = "22222222-2222-2222-2222-222222222222"

test("isTestReservationId: both env vars unset -> always false, for any id, at any time (Production default)", async () => {
  const isTestReservationId = await freshIsTestReservationId({})
  assert.equal(isTestReservationId(TEST_ID), false)
  assert.equal(isTestReservationId(OTHER_ID), false)
  assert.equal(isTestReservationId(null), false)
  assert.equal(isTestReservationId(undefined), false)
  assert.equal(isTestReservationId(""), false)
})

test("isTestReservationId: reservation id set but no expiry -> fails closed (false), even for the matching id", async () => {
  const isTestReservationId = await freshIsTestReservationId({ FEEDBACK_TEST_RESERVATION_ID: TEST_ID })
  assert.equal(isTestReservationId(TEST_ID), false)
})

test("isTestReservationId: expiry set but no reservation id -> false", async () => {
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  const isTestReservationId = await freshIsTestReservationId({ FEEDBACK_TEST_OVERRIDE_EXPIRES_AT: future })
  assert.equal(isTestReservationId(TEST_ID), false)
})

test("isTestReservationId: malformed expiry -> fails closed (false), matching id, future-looking input ignored", async () => {
  const isTestReservationId = await freshIsTestReservationId({
    FEEDBACK_TEST_RESERVATION_ID: TEST_ID,
    FEEDBACK_TEST_OVERRIDE_EXPIRES_AT: "not-a-date",
  })
  assert.equal(isTestReservationId(TEST_ID), false)
})

test("isTestReservationId: both set, expiry in the future -> true only for the exact matching id", async () => {
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  const isTestReservationId = await freshIsTestReservationId({
    FEEDBACK_TEST_RESERVATION_ID: TEST_ID,
    FEEDBACK_TEST_OVERRIDE_EXPIRES_AT: future,
  })
  assert.equal(isTestReservationId(TEST_ID), true)
  assert.equal(isTestReservationId(OTHER_ID), false)
  assert.equal(isTestReservationId(null), false)
  assert.equal(isTestReservationId(undefined), false)
})

test("isTestReservationId: expiry already passed -> false (the kill switch actually expires)", async () => {
  const past = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const isTestReservationId = await freshIsTestReservationId({
    FEEDBACK_TEST_RESERVATION_ID: TEST_ID,
    FEEDBACK_TEST_OVERRIDE_EXPIRES_AT: past,
  })
  assert.equal(isTestReservationId(TEST_ID), false)
})

test("isTestReservationId: respects the 'now' passed in, not just real wall-clock time", async () => {
  const expiresAt = new Date("2027-01-01T00:00:00Z")
  const isTestReservationId = await freshIsTestReservationId({
    FEEDBACK_TEST_RESERVATION_ID: TEST_ID,
    FEEDBACK_TEST_OVERRIDE_EXPIRES_AT: expiresAt.toISOString(),
  })
  assert.equal(isTestReservationId(TEST_ID, new Date("2026-12-31T23:59:59Z")), true)
  assert.equal(isTestReservationId(TEST_ID, new Date("2027-01-01T00:00:01Z")), false)
})

test("isTestReservationId: blank-string env vars behave as unset -> false", async () => {
  const isTestReservationId = await freshIsTestReservationId({
    FEEDBACK_TEST_RESERVATION_ID: "   ",
    FEEDBACK_TEST_OVERRIDE_EXPIRES_AT: "   ",
  })
  assert.equal(isTestReservationId(TEST_ID), false)
  assert.equal(isTestReservationId(""), false)
})
