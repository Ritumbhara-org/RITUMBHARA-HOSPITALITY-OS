// The daily loyalty job: time limit, step order, and one failing step never stopping the others. No database needed;
// the same job against a real database is in tests/loyalty-db.test.ts.
import { test, mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const SECRET = "test-cron-secret-0123456789"

const STEPS = ["enrol", "bookings", "occasions", "expiry", "reminders", "retries", "tiers"]
let ran: string[] = []
let failing: string | null = null

// Each step starts with one read. Record it, fail it when asked, and otherwise find nothing to do.
async function read(step: string) {
  ran.push(step)
  if (step === failing) throw new Error(step + " is down")
  return []
}
function stepOf(sql: string) {
  if (sql.includes("DISTINCT ON")) return "enrol"
  if (sql.includes('FROM "Reservation"')) return "bookings"
  if (sql.includes('"birthday"')) return "occasions"
  if (sql.includes("AS remaining")) return "reminders"
  if (sql.includes('"PointTransaction"')) return "expiry"
  throw new Error("unexpected query: " + sql)
}
const prisma = {
  $queryRaw: (sql: TemplateStringsArray) => read(stepOf(sql.join("?"))),
  loyaltyNotification: { findMany: () => read("retries") },
  membership: { findMany: () => read("tiers") },
}
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma }, defaultExport: prisma })

beforeEach(() => {
  ran = []
  failing = null
  process.env.CRON_SECRET = SECRET
})

const loadRoute = () => import(mod("app/api/cron/loyalty/route.ts")) as Promise<typeof import("../app/api/cron/loyalty/route")>
const loadJobs = () => import(mod("lib/loyalty/jobs.ts")) as Promise<typeof import("../lib/loyalty/jobs")>
const request = (secret?: string) => new Request("https://os.test/api/cron/loyalty", { headers: secret ? { authorization: "Bearer " + secret } : {} })

test("the job may run for 300 seconds", async () => {
  assert.equal((await loadRoute()).maxDuration, 300)
})

test("steps run in order, with message retries before the slow tier step", async () => {
  const res = await (await loadRoute()).GET(request(SECRET))
  assert.equal(res.status, 200)
  assert.deepEqual(ran, STEPS)
  assert.deepEqual(await res.json(), {
    success: true,
    data: { enrolled: 0, bookings: { earned: 0, adjusted: 0, reversed: 0 }, occasionBonuses: 0, expiredPoints: 0, expiryReminders: 0, notificationRetries: 0, tierChanges: 0 },
  })
})

test("without the cron secret nothing runs", async () => {
  const { GET } = await loadRoute()
  assert.equal((await GET(request())).status, 401)
  assert.equal((await GET(request("wrong-secret-0123456789"))).status, 401)
  assert.deepEqual(ran, [])
})

const RESULT_KEY = { enrol: "enrolled", bookings: "bookings", occasions: "occasionBonuses", expiry: "expiredPoints", reminders: "expiryReminders", retries: "notificationRetries", tiers: "tierChanges" } as const

for (const step of STEPS as (keyof typeof RESULT_KEY)[]) {
  test(`"${step}" failing is reported and every other step still runs`, async (t) => {
    t.mock.method(console, "error", () => {})
    failing = step
    const result = await (await loadJobs()).runLoyaltyJobs(new Date("2026-12-20T04:02:00Z"))
    assert.deepEqual(ran, STEPS)
    assert.equal(result[RESULT_KEY[step]], `error: ${step} is down`)
    assert.equal(Object.values(result).filter((v) => typeof v === "string").length, 1)
  })
}
