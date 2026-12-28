// /api/audits/ux: only the UX Agent's monthly job gets in, and its results land in the Implementation Log Sheet like the
// SEO audit's. The route, the log writer and the Sheets client are real; Google and the database are stand-ins.
import { beforeEach, mock, test } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { NextRequest } from "next/server"
import { FakeGoogleSheets } from "./helpers/fake-google-sheets"
import { setAuthEnv, validSessionToken } from "./helpers/auth-env"
import { SESSION_COOKIE } from "../lib/auth/session"
import type { AuditOutcome } from "../lib/audits/log-writer"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
const SECRET = "ux-audit-test-secret-0123456789"
const CRON = "cron-test-secret-0123456789"
const SHEET_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd"

// ---------- stand-ins ----------

let claims = new Map<string, Date>()
let syncLog: Record<string, unknown>[] = []
let alerts: { title: string; body?: string }[] = []
const prisma = {
  messageClaim: {
    create: async ({ data }: { data: { key: string; createdAt: Date } }) => {
      if (claims.has(data.key)) throw Object.assign(new Error("unique"), { code: "P2002" })
      claims.set(data.key, data.createdAt)
    },
    deleteMany: async ({ where }: { where: { key: string; createdAt: Date | { lt: Date } } }) => {
      const at = claims.get(where.key)
      if (at && (where.createdAt instanceof Date ? +at === +where.createdAt : at < where.createdAt.lt)) claims.delete(where.key)
    },
  },
  syncLog: {
    create: async ({ data }: { data: object }) => { const row = { id: "s" + syncLog.length, ...data }; syncLog.push(row); return row },
    findFirst: async ({ where }: { where: { source: string; startedAt: Date; status: string } }) =>
      syncLog.find((r) => r.source === where.source && +(r.startedAt as Date) === +where.startedAt && r.status === where.status) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(syncLog.find((r) => r.id === where.id)!, data),
  },
}
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
mock.module(mod("lib/notifications/service.ts"), { namedExports: { notifyAdmin: async (d: (typeof alerts)[number]) => { alerts.push(d) } } })

let sheet: FakeGoogleSheets
mock.module(mod("lib/leads/google-auth.ts"), {
  namedExports: { readWorkloadIdentityConfig: () => ({ ok: true, config: {} }), createWorkloadIdentityTokenSource: () => sheet.tokenSource(), SHEETS_READONLY_SCOPE: "", SHEETS_SCOPE: "" },
})
globalThis.fetch = ((...args: Parameters<typeof fetch>) => sheet.fetch(...args)) as typeof fetch

const HEADERS = ["Log ID", "Date", "Area", "Change", "Status", "System", "Evidence", "Result", "Entry type", "Logged on", "Notes"]
const rows = (tab: string) => {
  const [head = [], ...rest] = (sheet.tabs.get(tab)?.rows ?? []).map((r) => r.map((c) => c.formatted))
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])))
}

beforeEach(() => {
  claims = new Map()
  syncLog = []
  alerts = []
  sheet = new FakeGoogleSheets(SHEET_ID).addTab("Implementation Log", [HEADERS, ["IL-043", "2026-12-27", "SEO", "Old change", "Implemented", "Website", "", "", "Retrospective", "2026-12-27", ""]])
  Object.assign(process.env, { UX_AUDIT_SECRET: SECRET, CRON_SECRET: CRON, IMPLEMENTATION_LOG_SHEET_ID: SHEET_ID })
})

// ---------- requests ----------

const finding = (check: string, over = {}) => ({ check, problem: `Problem ${check}.`, detail: "2 pages affected.", recommendation: `Fix ${check}`, priority: "HIGH", urls: ["https://www.ritumbhara.com/"], ...over })
const good = (checks: string[], over = {}) => ({
  ok: true, startedAt: new Date(Date.now() - 180_000).toISOString(), status: "Complete", score: 58, pagesChecked: 6, findings: checks.map((c) => finding(c)), aiStatus: "ok", aiSuggestions: ["Show policies near the price."], ...over,
})
const failure = (over = {}) => ({ ok: false, startedAt: new Date().toISOString(), error: "The website returned HTTP 503 for the homepage.", ...over })

async function call(method: "GET" | "POST", body?: unknown, headers: Record<string, string> = { authorization: "Bearer " + SECRET }) {
  const route = (await import(mod("app/api/audits/ux/route.ts"))) as Record<string, (r: Request) => Promise<Response>>
  const res = await route[method](new Request("https://os.example.com/api/audits/ux", { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }))
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

// ---------- access ----------

test("only the UX secret opens it: not the cron secret, an admin session, a URL parameter or nothing", async () => {
  await setAuthEnv()
  Object.assign(process.env, { UX_AUDIT_SECRET: SECRET, CRON_SECRET: CRON })
  const attempts: Record<string, string>[] = [{}, { authorization: "Bearer wrong-secret-0123456789" }, { authorization: SECRET }, { authorization: "Bearer " + CRON }, { cookie: SESSION_COOKIE + "=" + validSessionToken() }]
  for (const headers of attempts) for (const method of ["GET", "POST"] as const) {
    assert.deepEqual(await call(method, method === "POST" ? good(["WA_MISSING"]) : undefined, headers), { status: 401, body: { success: false, error: "unauthorized" } })
  }
  assert.deepEqual([sheet.calls.length, syncLog.length], [0, 0])
})

test("it stays closed when the secret is missing or too short", async (t) => {
  t.mock.method(console, "error", () => {})
  for (const secret of ["", "short"]) {
    process.env.UX_AUDIT_SECRET = secret
    assert.deepEqual(await call("POST", good([]), { authorization: "Bearer " + secret }), { status: 503, body: { success: false, error: "not_configured" } })
  }
})

test("the proxy lets the route check its own secret, and the UX secret opens nothing else", async () => {
  const { proxy } = await import("../proxy")
  const through = (p: string) => proxy(new NextRequest("https://os.example.com" + p, { headers: { authorization: "Bearer " + SECRET } }))
  assert.equal(through("/api/audits/ux").headers.get("x-middleware-next"), "1")
  assert.equal(through("/api/cron/seo-audit").status, 401)
  for (const p of ["/api/audits", "/api/audits/ux/other", "/api/seo/audit"]) assert.equal(through(p).status, 401, p)
})

// ---------- recording ----------

test("a result is recorded: findings in the log, the run and AI suggestions in Audit Runs", async () => {
  assert.deepEqual((await call("GET")).body.done, false)
  const { status, body } = await call("POST", good(["WA_FOOTER_ONLY", "PRICING_MISSING"]))
  assert.equal(status, 200)
  assert.deepEqual([body.success, body.status, body.score, body.issues, body.added], [true, "done", 58, 2, ["IL-044", "IL-045"]])

  const [old, first] = rows("Implementation Log")
  assert.equal(old.Change, "Old change")
  assert.deepEqual([first.Area, first.Change, first.Status, first.System, first["Entry type"]], ["UX", "Fix WA_FOOTER_ONLY", "Recommended", "Website", "Live"])
  assert.match(first.Notes, /^Problem WA_FOOTER_ONLY\. 2 pages affected\. Severity: high\. Found by audit UX-\d{4}-\d{2}-1\. Key: ux:WA_FOOTER_ONLY$/)
  const [run] = rows("Audit Runs")
  assert.deepEqual([run.Agent, run.Status, run.Score, run["Pages checked"], run["AI suggestions"]], ["UX", "Complete", "58", "6", "Show policies near the price."])
  assert.notEqual(run["Started (IST)"], run["Finished (IST)"], "the start is when the audit began, not when it arrived")
  assert.deepEqual([syncLog.length, syncLog[0].source, syncLog[0].status, alerts.length], [1, "UX_AUDIT", "SUCCESS", 0])
  assert.deepEqual((await call("GET")).body.done, true)
})

test("the same delivery twice, and a second audit in the month, add nothing", async () => {
  const sent = good(["WA_MISSING"])
  await call("POST", sent)
  const before = [rows("Implementation Log"), rows("Audit Runs")]
  for (const body of [sent, good(["WA_MISSING", "NO_CTA"]), failure()]) {
    const again = await call("POST", body)
    assert.deepEqual([again.status, again.body.status], [200, "already_done"])
  }
  assert.deepEqual([rows("Implementation Log"), rows("Audit Runs")], before)
  assert.equal(syncLog.length, 1)
})

test("a reported failure is recorded and alerted, adds no findings, and the next day's result is accepted", async (t) => {
  t.mock.method(console, "error", () => {})
  const failed = await call("POST", failure())
  assert.deepEqual([failed.status, failed.body.success, failed.body.status], [200, true, "failed"])
  assert.equal(rows("Implementation Log").length, 1)
  assert.deepEqual(rows("Audit Runs").map((r) => [r.Status, r.Error]), [["Failed", "The website returned HTTP 503 for the homepage."]])
  assert.match(alerts[0].title, /^Monthly UX audit failed/)
  assert.equal((await call("GET")).body.done, false)

  assert.equal((await call("POST", good(["WA_MISSING"]))).body.status, "done")
  assert.deepEqual(rows("Audit Runs").map((r) => r.Status), ["Failed", "Complete"])
})

test("the same failure reported twice, because the first answer was lost, is recorded and alerted once", async (t) => {
  t.mock.method(console, "error", () => {})
  const report = failure()
  await call("POST", report)
  assert.deepEqual(await call("POST", report), { status: 200, body: { success: true, status: "already_recorded" } })
  assert.deepEqual([rows("Audit Runs").length, syncLog.length, alerts.length], [1, 1, 1])
  // A new run that fails for the same reason is a new failure.
  await call("POST", failure({ startedAt: new Date(Date.now() - 5000).toISOString() }))
  assert.deepEqual([rows("Audit Runs").length, alerts.length], [2, 2])
})

test("a Sheet the OS cannot write to is an error the job can see", async (t) => {
  t.mock.method(console, "error", () => {})
  sheet.failAlways = { match: "apply", status: 403 }
  const { status, body } = await call("POST", good(["WA_MISSING"]))
  assert.deepEqual([status, body.success, body.status], [500, false, "failed"])
  assert.match(String(body.error), /needs Editor access/)
  sheet.failAlways = { match: "get", status: 500 }
  assert.deepEqual(await call("GET"), { status: 500, body: { success: false, error: "log_unavailable" } })
})

test("a second delivery while one is being saved gets 409", async () => {
  claims.set("monthly_audit:UX", new Date())
  const { status, body } = await call("POST", good([]))
  assert.deepEqual([status, body.status, rows("Audit Runs").length], [409, "busy", 0])
})

test("malformed results are refused before anything is touched, without echoing their values", async () => {
  const bad: [unknown, number][] = [
    ["{", 400], [{}, 400], [good([], { score: 900 }), 400], [good([], { status: "Failed" }), 400], [good([], { findings: [finding("bad key")] }), 400],
    [good([], { findings: [finding("X1", { recommendation: "" })] }), 400], [good([], { startedAt: "yesterday" }), 400], [failure({ error: "" }), 400], ["x".repeat(200_001), 413],
  ]
  for (const [body, status] of bad) {
    const res = await call("POST", body)
    assert.equal(res.status, status, JSON.stringify(body).slice(0, 80))
    assert.doesNotMatch(JSON.stringify(res.body), /900|yesterday|bad key/)
  }
  assert.deepEqual([sheet.calls.length, syncLog.length], [0, 0])
})

test("a start time that makes no sense is replaced by the time it arrived", async () => {
  for (const startedAt of ["2020-01-01T00:00:00Z", new Date(Date.now() + 86_400_000).toISOString()]) {
    sheet.tabs.delete("Audit Runs")
    await call("POST", good([], { startedAt }))
    assert.ok(Math.abs(+(syncLog.at(-1)!.startedAt as Date) - Date.now()) < 5000)
  }
})

// ---------- both agents ----------

const seo = (ids: string[]): AuditOutcome => ({ status: "Complete", score: 93, pagesChecked: 5, findings: ids.map((id) => ({ key: "seo:" + id, change: "Fix " + id, issue: "i", severity: "low", urls: [] })), aiStatus: "ok", aiSuggestions: [] })

test("SEO and UX finishing together: every row is kept, with its own Log ID, in one Audit Runs tab", async () => {
  const { runMonthlyAudit } = await import("../lib/audits/monthly")
  const [a, b] = await Promise.all([runMonthlyAudit("SEO", async () => seo(["thin_content", "schema"]), { waitMs: 5 }), call("POST", good(["WA_MISSING", "NO_CTA"]))])
  assert.deepEqual([a.status, b.body.status], ["done", "done"])
  assert.deepEqual(rows("Implementation Log").map((r) => r["Log ID"]), ["IL-043", "IL-044", "IL-045", "IL-046", "IL-047"])
  assert.deepEqual(rows("Audit Runs").map((r) => r.Agent).sort(), ["SEO", "UX"])
  assert.equal(claims.size, 0)
})

test("one agent being done does not stop the other", async () => {
  const { runMonthlyAudit } = await import("../lib/audits/monthly")
  await call("POST", good(["WA_MISSING"]))
  assert.equal((await runMonthlyAudit("SEO", async () => seo(["schema"]))).status, "done")
  assert.equal((await runMonthlyAudit("SEO", async () => seo(["schema"]))).status, "already_done")
})

test("a Sheet lock that is never released makes the run fail, to be tried again", async (t) => {
  t.mock.method(console, "error", () => {})
  const { runMonthlyAudit } = await import("../lib/audits/monthly")
  claims.set("monthly_audit:sheet", new Date())
  const result = await runMonthlyAudit("SEO", async () => seo(["schema"]), { waitMs: 0 })
  assert.deepEqual([result.status, rows("Implementation Log").length, alerts.length], ["failed", 1, 1])
})
