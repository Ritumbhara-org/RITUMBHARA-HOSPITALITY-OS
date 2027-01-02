// Monthly website audits: what is written to the Implementation Log Sheet, no duplicates, retries and failures.
// The Google Sheet and the database are in-memory stand-ins; the real Sheets client, SEO adapter and dashboard reader run.
import { beforeEach, mock, test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { FakeGoogleSheets } from "./helpers/fake-google-sheets"
import { createGoogleSheetsApi } from "../lib/leads/google-sheets"
import type { AuditOutcome } from "../lib/audits/log-writer"
import type { SeoAuditResult } from "../lib/seo/types"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href

// ---------- database and alerts ----------

interface SyncRow { id: string; status: string; source: string; error?: string | null; completedAt?: Date; recordsProcessed?: number; recordsCreated?: number }
let claims = new Map<string, Date>()
let syncLog: SyncRow[] = []
let alerts: { type: string; title: string; body?: string; groupKey?: string }[] = []
const prisma = {
  messageClaim: {
    create: async ({ data }: { data: { key: string; createdAt: Date } }) => {
      if (claims.has(data.key)) throw Object.assign(new Error("unique"), { code: "P2002" })
      claims.set(data.key, data.createdAt)
    },
    deleteMany: async ({ where }: { where: { key: string; createdAt: Date | { lt: Date } } }) => {
      const at = claims.get(where.key)
      const match = at && (where.createdAt instanceof Date ? +at === +where.createdAt : at < where.createdAt.lt)
      if (match) claims.delete(where.key)
      return { count: match ? 1 : 0 }
    },
  },
  syncLog: {
    create: async ({ data }: { data: Omit<SyncRow, "id"> }) => { const row = { id: "s" + (syncLog.length + 1), ...data }; syncLog.push(row); return row },
    update: async ({ where, data }: { where: { id: string }; data: Partial<SyncRow> }) => Object.assign(syncLog.find((r) => r.id === where.id)!, data),
  },
}
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
mock.module(mod("lib/notifications/service.ts"), { namedExports: { notifyAdmin: async (d: (typeof alerts)[number]) => { alerts.push(d) } } })

const load = async () => ({ ...(await import("../lib/audits/monthly")), ...(await import("../lib/audits/seo")), ...(await import("../lib/dashboard/implementation-log")) })

// ---------- the Sheet ----------

const HEADERS = ["Log ID", "Date", "Area", "Change", "Status", "System", "Evidence", "Result", "Entry type", "Logged on", "Notes"]
const LOG = "Implementation Log"
const RUNS = "Audit Runs"
const row = (id: string, status: string, over: Partial<Record<string, string>> = {}) =>
  HEADERS.map((h) => over[h] ?? ({ "Log ID": id, Date: "2026-12-27", Area: "SEO", Change: "Change " + id, Status: status, System: "Website", "Entry type": "Retrospective", "Logged on": "2026-12-27" } as Record<string, string>)[h] ?? "")

let sheet: FakeGoogleSheets
const values = (tab: string) => (sheet.tabs.get(tab)?.rows ?? []).map((r) => r.map((c) => c.formatted))
const records = (tab: string) => {
  const [head = [], ...rows] = values(tab)
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])))
}
const newSheet = (rows: string[][]) => { sheet = new FakeGoogleSheets().addTab(LOG, rows).addTab("How to use", [["Purpose", "x"]]) }
const writes = () => sheet.calls.filter((c) => c.method !== "GET")

const finding = (id: string, over: Partial<AuditOutcome["findings"][number]> = {}) => ({
  key: "seo:" + id, change: "Fix " + id, issue: `Check failed: ${id}.`, severity: "medium", urls: ["https://www.ritumbhara.com/" + id], ...over,
})
const outcome = (ids: string[], over: Partial<AuditOutcome> = {}): AuditOutcome => ({
  status: "Complete", score: 93, pagesChecked: 5, findings: ids.map((id) => finding(id)), aiStatus: "ok", aiSuggestions: ["Add a Sariska guide: Guests ask about safaris."], ...over,
})

const JAN_1 = new Date("2027-01-01T04:30:00Z") // 10:00 in India
const at = (iso: string) => new Date(iso)
async function run(result: AuditOutcome | Error | (() => Promise<AuditOutcome>), now = JAN_1) {
  const { runMonthlyAudit } = await load()
  const api = createGoogleSheetsApi({ spreadsheetId: sheet.spreadsheetId, tokenSource: sheet.tokenSource(), fetchImpl: sheet.fetch })
  let audits = 0
  const audit = async () => {
    audits++
    if (result instanceof Error) throw result
    return typeof result === "function" ? result() : result
  }
  return { result: await runMonthlyAudit("SEO", audit, { api, now: () => now }), audits }
}

beforeEach(() => {
  claims = new Map()
  syncLog = []
  alerts = []
  newSheet([HEADERS, row("IL-001", "Implemented"), row("IL-043", "Implemented")])
})

// ---------- recording ----------

test("first run: new findings become Recommended rows, the run is recorded, existing rows are untouched", async () => {
  const before = values(LOG)
  const { result } = await run(outcome(["thin_content", "title_length"]))
  assert.deepEqual(result, { status: "done", month: "2027-01", runId: "SEO-2027-01-1", outcome: "Complete", score: 93, issues: 2, added: ["IL-044", "IL-045"], alreadyInLog: 0 })

  assert.deepEqual(values(LOG).slice(0, before.length), before)
  assert.deepEqual(records(LOG)[2], {
    "Log ID": "IL-044", Date: "2027-01-01", Area: "SEO", Change: "Fix thin_content", Status: "Recommended", System: "Website",
    Evidence: "https://www.ritumbhara.com/thin_content", Result: "", "Entry type": "Live", "Logged on": "2027-01-01",
    Notes: "Check failed: thin_content. Severity: medium. Found by audit SEO-2027-01-1. Key: seo:thin_content",
  })
  assert.deepEqual(records(RUNS), [{
    "Run ID": "SEO-2027-01-1", Agent: "SEO", "Started (IST)": "2027-01-01 10:00:00", "Finished (IST)": "2027-01-01 10:00:00", Status: "Complete",
    Score: "93", "Pages checked": "5", "Issues found": "2", "New recommendations": "2", "Already in log": "0",
    Issues: "medium: Check failed: thin_content.\nmedium: Check failed: title_length.", "New log IDs": "IL-044, IL-045",
    "AI status": "ok", "AI suggestions": "Add a Sariska guide: Guests ask about safaris.", Error: "",
  }])
  assert.equal(writes().length, 1, "everything is written in one all-or-nothing request")
  assert.deepEqual([syncLog.length, syncLog[0].source, syncLog[0].status, syncLog[0].recordsProcessed, syncLog[0].recordsCreated], [1, "SEO_AUDIT", "SUCCESS", 2, 2])
  assert.deepEqual([alerts, claims.size], [[], 0])
})

test("AI suggestions are kept in Audit Runs only", async () => {
  await run(outcome([], { aiSuggestions: ["Idea one: x", "Idea two: y"] }))
  assert.equal(records(RUNS)[0]["AI suggestions"], "Idea one: x\nIdea two: y")
  assert.equal(records(LOG).length, 2)
})

test("the dashboard still reads the log: Recommended goes up, the changes made do not", async () => {
  const { summariseLog } = await load()
  const before = summariseLog(values(LOG))
  await run(outcome(["thin_content"]))
  assert.deepEqual(summariseLog(values(LOG)), { ...before, counts: { ...before.counts, Recommended: 1 } })
})

test("website text that looks like a formula is stored as text", async () => {
  await run(outcome([], { findings: [finding("x", { change: '=IMPORTXML("http://evil","//a")', urls: ["+1", "=1+1"] })], aiSuggestions: ["=HYPERLINK(1)\u0007"] }))
  const cells = JSON.parse(writes()[0].body!).requests.flatMap((r: { appendCells?: { rows: { values: { userEnteredValue?: object }[] }[] } }) => r.appendCells?.rows ?? []).flatMap((r: { values: { userEnteredValue?: object }[] }) => r.values)
  assert.ok(cells.every((c: { userEnteredValue?: object }) => !c.userEnteredValue || !("formulaValue" in c.userEnteredValue)))
  assert.equal(records(LOG)[2].Change, '=IMPORTXML("http://evil","//a")')
  assert.equal(records(RUNS)[0]["AI suggestions"], "=HYPERLINK(1)")
})

test("columns in another order, extra columns and gaps in the IDs are handled", async () => {
  const order = [...HEADERS].reverse()
  newSheet([[...order, "Owner"], [...order.map((h) => row("IL-1007", "Implemented")[HEADERS.indexOf(h)]), "Asha"]])
  await run(outcome(["thin_content"]))
  const added = records(LOG)[1]
  assert.deepEqual([added["Log ID"], added.Status, added.Owner], ["IL-1008", "Recommended", ""])
})

// ---------- no duplicates ----------

test("the retries on the 2nd and 3rd do nothing once the month is recorded", async () => {
  await run(outcome(["thin_content"]))
  const after = [values(LOG), values(RUNS)]
  for (const day of ["2027-01-02T04:30:00Z", "2027-01-03T04:30:00Z"]) {
    const { result, audits } = await run(outcome(["thin_content", "schema"]), at(day))
    assert.deepEqual([result, audits], [{ status: "already_done", month: "2027-01" }, 0])
  }
  assert.deepEqual([values(LOG), values(RUNS)], after)
  assert.deepEqual([syncLog.length, writes().length, claims.size], [1, 1, 0])
})

test("next month: an issue that is still open is counted, not added again", async () => {
  await run(outcome(["thin_content"]))
  const { result } = await run(outcome(["thin_content", "schema"]), at("2027-02-01T04:30:00Z"))
  assert.deepEqual(result.status === "done" && [result.runId, result.added, result.alreadyInLog], ["SEO-2027-02-1", ["IL-045"], 1])
  assert.equal(records(LOG).filter((r) => r.Notes.includes("Key: seo:thin_content")).length, 1)
  assert.equal(records(RUNS).length, 2)
})

test("which earlier rows stop a new one", async () => {
  const noted = (status: string) => row("IL-050", status, { Notes: "Edited by hand. Key: seo:thin_content" })
  for (const status of ["Recommended", "Approved", " approved ", "Rejected", ""]) {
    newSheet([HEADERS, noted(status)])
    const { result } = await run(outcome(["thin_content"]))
    assert.deepEqual(result.status === "done" && result.added, [], `"${status}"`)
  }
  for (const status of ["Implemented", "Measured"]) {
    newSheet([HEADERS, noted(status)])
    await run(outcome(["thin_content"]))
    assert.equal(records(LOG).length, 2, status + ": the issue came back")
    assert.match(records(LOG)[1].Notes, /Seen again after IL-050\. /)
  }
  // Reopened once already: the newer open row counts.
  newSheet([HEADERS, noted("Implemented"), row("IL-051", "Recommended", { Notes: "Key: seo:thin_content" })])
  await run(outcome(["thin_content"]))
  assert.equal(records(LOG).length, 2)
  // Someone deleted the note, but the row is still there.
  newSheet([HEADERS, row("IL-052", "Recommended", { Change: "Fix thin_content" })])
  await run(outcome(["thin_content"]))
  assert.equal(records(LOG).length, 1)
  // A key that only starts the same is a different issue.
  newSheet([HEADERS, row("IL-053", "Recommended", { Notes: "Key: seo:thin_content_extra" })])
  await run(outcome(["thin_content", "thin_content"]))
  assert.equal(records(LOG).length, 2, "and one audit never adds an issue twice")
})

test("two runs at the same time: one works, the other steps aside", async () => {
  let release = () => {}
  const waiting = new Promise<void>((resolve) => { release = resolve })
  const first = run(async () => { await waiting; return outcome(["thin_content"]) })
  while (!syncLog.length) await new Promise((r) => setImmediate(r))
  const second = await run(outcome(["thin_content"]), at("2027-01-01T04:30:05Z"))
  assert.deepEqual([second.result.status, second.audits], ["busy", 0])
  release()
  assert.equal((await first).result.status, "done")
  assert.deepEqual([records(LOG).length, records(RUNS).length, claims.size], [3, 1, 0])
})

test("a crashed run's lock expires; a recent one is respected", async () => {
  claims.set("monthly_audit:SEO", at("2027-01-01T04:20:00Z"))
  assert.equal((await run(outcome([]))).result.status, "busy")
  claims.set("monthly_audit:SEO", at("2027-01-01T04:14:59Z"))
  assert.equal((await run(outcome([]))).result.status, "done")
})

test("the month follows the clock in India", async () => {
  const { result } = await run(outcome([]), at("2026-12-31T20:00:00Z"))
  assert.equal(result.month, "2027-01")
})

// ---------- failures ----------

test("a failed audit writes no findings, is recorded, alerts the admin, and is tried again", async (t) => {
  t.mock.method(console, "error", () => {})
  const { SeoAuditError } = await import("../lib/seo/errors")
  const first = await run(new SeoAuditError("unreachable", "We couldn't reach that website."))
  assert.deepEqual(first.result, { status: "failed", month: "2027-01", error: "We couldn't reach that website." })
  assert.equal(records(LOG).length, 2)
  assert.deepEqual([records(RUNS)[0].Status, records(RUNS)[0].Error, records(RUNS)[0]["Issues found"]], ["Failed", "We couldn't reach that website.", ""])
  assert.deepEqual([syncLog[0].status, alerts[0].type, alerts[0].groupKey, claims.size], ["FAILED", "AUDIT_FAILED", "audit-failed:SEO:2027-01", 0])

  const second = await run(outcome(["thin_content"]), at("2027-01-02T04:30:00Z"))
  assert.equal(second.result.status === "done" && second.result.runId, "SEO-2027-01-2")
  assert.deepEqual(records(RUNS).map((r) => r.Status), ["Failed", "Complete"])
})

test("an unexpected error never reaches the Sheet, the alert or the reply", async (t) => {
  t.mock.method(console, "error", () => {})
  const { result } = await run(new Error("postgres://user:SECRET@host"))
  assert.doesNotMatch(JSON.stringify([result, values(RUNS), alerts, syncLog]), /SECRET/)
})

test("Viewer access only: nothing is half-written, and the alert says which access is missing", async (t) => {
  t.mock.method(console, "error", () => {})
  sheet.failAlways = { match: "apply", status: 403 }
  const before = values(LOG)
  const { result } = await run(outcome(["thin_content"]))
  assert.match(result.status === "failed" ? result.error : "", /service account needs Editor access/)
  assert.deepEqual([values(LOG), sheet.tabs.has(RUNS)], [before, false])
  assert.deepEqual([syncLog.length, syncLog[0].status, alerts.length], [1, "FAILED", 1])
  // Access is granted, and the next day's retry records the month.
  sheet.failAlways = null
  assert.equal((await run(outcome(["thin_content"]), at("2027-01-02T04:30:00Z"))).result.status, "done")
  assert.equal(records(LOG).length, 3)
})

test("a Sheet that is missing, renamed or rearranged stops the run before the audit", async (t) => {
  t.mock.method(console, "error", () => {})
  const broken: (() => void)[] = [
    () => { sheet = new FakeGoogleSheets().addTab("Sheet1", [HEADERS]) },
    () => newSheet([HEADERS.map((h) => (h === "Notes" ? "Comments" : h))]),
    () => sheet.addTab(RUNS, [["Something else"]]),
    () => { sheet.failAlways = { match: "get", status: 500 } },
    () => { sheet.failAuth = true },
  ]
  for (const [i, breakIt] of broken.entries()) {
    newSheet([HEADERS])
    breakIt()
    const { result, audits } = await run(outcome(["thin_content"]))
    assert.deepEqual([result.status, audits, writes().length], ["failed", 0, 0], "case " + i)
  }
  assert.equal(alerts.length, broken.length)

  const { runMonthlyAudit } = await load()
  const unset = await runMonthlyAudit("SEO", async () => outcome([]), { env: {} })
  assert.match(unset.status === "failed" ? unset.error : "", /not connected/)
})

test("an empty Audit Runs tab made by hand gets its column names", async () => {
  sheet.addTab(RUNS, [])
  await run(outcome([]))
  assert.equal(records(RUNS)[0]["Run ID"], "SEO-2027-01-1")
})

// ---------- the SEO audit's result ----------

const seoResult = (over: Partial<SeoAuditResult> = {}) => ({
  url: "https://www.ritumbhara.com/", crawledAt: "", durationMs: 1, score: 85, scoreBreakdown: [], pageFacts: [], siteChecks: {},
  pagesCrawled: [{ url: "a", isHomepage: true, ok: true }, { url: "b", isHomepage: false, ok: true }],
  issues: [{ id: "thin_content", title: "No thin-content pages (under 300 words)", severity: "medium", detail: "2/5 pages under threshold", affectedUrls: ["a"], fix: "Expand thin pages." }],
  ai: { status: "ok", data: { prioritizedRecommendations: [{ id: "1", title: "Low", description: "l", priorityScore: 10 }, { id: "2", title: "High", description: "h", priorityScore: 90 }] } },
  ...over,
}) as unknown as SeoAuditResult

test("SEO: only rule-based issues are findings; AI recommendations are suggestions, most important first", async () => {
  const { seoOutcome } = await load()
  assert.deepEqual(seoOutcome(seoResult()), {
    status: "Complete", score: 85, pagesChecked: 2, aiStatus: "ok", aiSuggestions: ["High: h", "Low: l"],
    findings: [{ key: "seo:thin_content", change: "Expand thin pages.", issue: "Check failed: No thin-content pages (under 300 words) (2/5 pages under threshold).", severity: "medium", urls: ["a"] }],
  })
})

test("SEO: no AI answer, or a page that did not load, makes the run Partial and keeps the findings", async () => {
  const { seoOutcome } = await load()
  const noAi = seoOutcome(seoResult({ ai: { status: "unavailable", message: "Busy." } }))
  assert.deepEqual([noAi.status, noAi.aiStatus, noAi.aiSuggestions, noAi.findings.length], ["Partial", "unavailable: Busy.", [], 1])
  assert.equal(seoOutcome(seoResult({ pagesCrawled: [{ url: "a", isHomepage: true, ok: true }, { url: "b", isHomepage: false, ok: false }] })).status, "Partial")
  await run(noAi)
  assert.deepEqual([records(RUNS)[0].Status, syncLog[0].status, alerts.length], ["Partial", "PARTIAL", 0])
})

// ---------- schedule ----------

test("schedule: one SEO job, never more than once a day, and the other jobs are as expected", () => {
  const { crons } = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"))
  assert.deepEqual(crons, [
    { path: "/api/cron/automations", schedule: "0 2 * * *" },
    { path: "/api/cron/automations", schedule: "30 8 * * *" },
    { path: "/api/cron/loyalty", schedule: "35 3 * * *" },
    { path: "/api/cron/hostex-sync?conversations=100", schedule: "45 6 * * *" },
    { path: "/api/cron/hostex-calendar?days=90", schedule: "15 6 * * *" },
    { path: "/api/cron/seo-audit", schedule: "20 4 1-3 * *" },
    { path: "/api/cron/brain-learn", schedule: "35 15 * * *" },
  ])
})
