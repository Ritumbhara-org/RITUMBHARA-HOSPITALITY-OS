// app/api/admin/feedback-test-send fast path: unauthorized calls and an inactive/expired override are both
// refused before anything touches the database. isTestReservationId() itself is already covered end to end by
// tests/feedback-test-override.test.ts, so here it is mocked to control true/false deterministically; what this
// file proves is that the route (a) checks auth first, (b) reads no reservation id from the request itself, only
// from FEEDBACK_TEST_RESERVATION_ID, (c) passes that exact id (and the current time) to isTestReservationId()
// before doing anything else, and (d) refuses outright when that check is false. The successful, exact-reservation
// path (which needs a real Prisma connection) is covered separately in
// tests/admin-feedback-test-send-route-db.test.ts.
// Run with: node --import tsx --experimental-test-module-mocks --test "tests/**/*.test.ts"
import { test, mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href

// Any database access on a refused call is a failure: the fake Prisma records it and throws.
const prismaTouches: string[] = []
const prismaTrap: unknown = new Proxy({}, {
  get(_t, model) {
    if (model === "then") return undefined
    prismaTouches.push(String(model))
    throw new Error("database touched on a call that should have been refused: " + String(model))
  },
})
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: prismaTrap }, defaultExport: prismaTrap })

let guardDenied: boolean
const guardCalls: number[] = []
mock.module(mod("lib/auth/guard.ts"), {
  namedExports: {
    adminApiGuard: async () => {
      guardCalls.push(1)
      return guardDenied ? (new Response(JSON.stringify({ success: false, error: "unauthorized" }), { status: 401 }) as unknown as Response) : null
    },
  },
})

let overrideActive: boolean
const isTestReservationIdCalls: Array<{ id: unknown; now: Date }> = []
mock.module(mod("lib/feedback/test-override.ts"), {
  namedExports: {
    isTestReservationId: (id: unknown, now: Date) => {
      isTestReservationIdCalls.push({ id, now })
      return overrideActive
    },
  },
})

beforeEach(() => {
  guardDenied = false
  overrideActive = false
  guardCalls.length = 0
  isTestReservationIdCalls.length = 0
  prismaTouches.length = 0
  delete process.env.FEEDBACK_TEST_RESERVATION_ID
})

async function callRoute() {
  const { POST } = (await import(mod("app/api/admin/feedback-test-send/route.ts"))) as typeof import("../app/api/admin/feedback-test-send/route")
  return POST()
}

test("signed out: the route answers 401 via the existing adminApiGuard and never touches the database or the override", async () => {
  guardDenied = true
  const res = await callRoute()
  assert.equal(res.status, 401)
  assert.equal(guardCalls.length, 1)
  assert.deepEqual(prismaTouches, [])
  assert.deepEqual(isTestReservationIdCalls, []) // auth is checked first, before anything else
})

test("signed in, no FEEDBACK_TEST_RESERVATION_ID configured: refused with 409, the override check is never even reached", async () => {
  delete process.env.FEEDBACK_TEST_RESERVATION_ID
  overrideActive = true // even if it would say yes, there is no id to ask it about
  const res = await callRoute()
  assert.equal(res.status, 409)
  assert.deepEqual(await res.json(), { ok: false, error: "test_override_not_active" })
  assert.deepEqual(isTestReservationIdCalls, [])
  assert.deepEqual(prismaTouches, [])
})

test("signed in, reservation id set but the override says no (unconfigured/expired/wrong id): refused with 409, nothing touched", async () => {
  process.env.FEEDBACK_TEST_RESERVATION_ID = "wk8test_reservation_riyaan"
  overrideActive = false
  const res = await callRoute()
  assert.equal(res.status, 409)
  assert.equal(isTestReservationIdCalls.length, 1)
  assert.equal(isTestReservationIdCalls[0].id, "wk8test_reservation_riyaan")
  assert.ok(isTestReservationIdCalls[0].now instanceof Date)
  assert.deepEqual(prismaTouches, [])
})

test("the route never imports the checkout action, the global sweep, or the cron auth", () => {
  const fs = require("node:fs") as typeof import("node:fs")
  const src = fs.readFileSync(path.join(root, "app/api/admin/feedback-test-send/route.ts"), "utf8")
  const importLines = src.split("\n").filter((l) => l.trim().startsWith("import "))
  for (const line of importLines) {
    assert.doesNotMatch(line, /actions\/reservations/, line)
    assert.doesNotMatch(line, /lib\/auth\/cron/, line)
  }
  // createDueRequests/sendAllDue (the bulk sweep) and updateReservationStatus (the checkout action) are never
  // imported at all - only the single-reservation createRequestForReservation/sendDue are.
  const importedFromRequests = (src.match(/import \{([^}]*)\} from "@\/lib\/feedback\/requests"/) || [])[1] || ""
  assert.deepEqual(importedFromRequests.split(",").map((s) => s.trim()).sort(), ["createRequestForReservation", "sendDue"])
})

test("the route accepts no reservation id or phone from the request itself", () => {
  const fs = require("node:fs") as typeof import("node:fs")
  const src = fs.readFileSync(path.join(root, "app/api/admin/feedback-test-send/route.ts"), "utf8")
  assert.doesNotMatch(src, /req\.|request\.|searchParams|\.json\(\)|\.formData\(\)/)
  assert.match(src, /export async function POST\(\)/) // no Request/NextRequest parameter at all
})
