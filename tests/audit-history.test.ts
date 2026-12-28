// The UX Audit and SEO Audit pages: what they read from the Implementation Log Sheet, every state, access and Hindi.
// The Sheet is an in-memory stand-in, filled by the real log writer; the Sheets client, the pages and the proxy are real.
import { beforeEach, mock, test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NextRequest } from "next/server"
import { FakeGoogleSheets } from "./helpers/fake-google-sheets"
import { clearAuthEnv, fakeCookies, nextHeadersMock, setAuthEnv, validSessionToken } from "./helpers/auth-env"
import { createGoogleSheetsApi } from "../lib/leads/google-sheets"
import { buildRunRequests, readAuditLog, type AuditAgent, type AuditOutcome } from "../lib/audits/log-writer"
import { SESSION_COOKIE } from "../lib/auth/session"
import { auditFailed } from "../lib/notifications/builders"
import { hi } from "../lib/i18n/hi"

mock.module("next/headers", nextHeadersMock)
const root = path.resolve(__dirname, "..")
const load = async <T>(p: string) => (await import(pathToFileURL(path.join(root, p)).href)) as T
const history = () => load<typeof import("../lib/audits/history")>("lib/audits/history.ts")

const HEADERS = ["Log ID", "Date", "Area", "Change", "Status", "System", "Evidence", "Result", "Entry type", "Logged on", "Notes"]
let sheet: FakeGoogleSheets
const api = () => createGoogleSheetsApi({ spreadsheetId: sheet.spreadsheetId, tokenSource: sheet.tokenSource(), fetchImpl: sheet.fetch })
beforeEach(() => {
  sheet = new FakeGoogleSheets().addTab("Implementation Log", [HEADERS, ["IL-001", "2026-10-02", "UX", "Old change", "Implemented"], ["IL-002", "2026-10-04", "Leads", "Not a website audit", "Recommended"]])
  fakeCookies.clear()
})

const outcome = (over: Partial<AuditOutcome> = {}): AuditOutcome => ({
  status: "Complete", score: 63, pagesChecked: 6, aiStatus: "ok", aiSuggestions: ["Show the host's name.", "Add <b>photos</b>."],
  findings: [
    { key: "ux:WA_MISSING", change: "Add a WhatsApp button.", issue: "WhatsApp is hard to find.\nSeen on 2 pages.", severity: "high", urls: ["https://www.ritumbhara.com/", "https://www.ritumbhara.com/book"] },
    { key: "ux:FAQ_MISSING", change: "Add an FAQ.", issue: "No FAQ.", severity: "low", urls: ["https://www.ritumbhara.com/book"] },
  ], ...over,
})
async function record(agent: AuditAgent, month: string, result: AuditOutcome | string, day = "01") {
  const at = new Date(`${month}-${day}T07:01:00Z`)
  const run = { agent, month, startedAt: at, finishedAt: at, result: typeof result === "string" ? { ok: false as const, error: result } : { ok: true as const, outcome: result } }
  await api().applyRequests(buildRunRequests(await readAuditLog(api()), run).requests)
}
async function show(agent: AuditAgent = "UX", lang: "en" | "hi" = "en") {
  const { getAuditHistory } = await history()
  const { MonthlyAuditsView } = await load<typeof import("../components/audits/monthly-audits")>("components/audits/monthly-audits.tsx")
  return renderToStaticMarkup(createElement(MonthlyAuditsView, { agent, history: await getAuditHistory(agent, { api: api() }), lang }))
}

// ---------- states ----------

test("a normal result: score, status, pages, issues, recommendations, AI suggestions and history", async () => {
  await record("UX", "2027-01", outcome())
  const { getAuditHistory } = await history()
  const h = await getAuditHistory("UX", { api: api() })
  assert.ok(h.ok)
  assert.deepEqual([h.runs.length, h.done], [1, 1])
  assert.deepEqual(
    [h.runs[0].status, h.runs[0].score, h.runs[0].pagesChecked, h.runs[0].issuesFound, h.runs[0].newRecommendations, h.runs[0].newLogIds],
    ["Complete", 63, 6, 2, 2, "IL-003, IL-004"],
  )
  assert.deepEqual(h.runs[0].issues, [{ severity: "high", text: "WhatsApp is hard to find. Seen on 2 pages." }, { severity: "low", text: "No FAQ." }])
  assert.deepEqual(h.recommendations.map((r) => [r.id, r.status, r.change]), [["IL-004", "Recommended", "Add an FAQ."], ["IL-003", "Recommended", "Add a WhatsApp button."]])
  const html = await show()
  for (const text of ["63", "Needs work", "Complete", "January 2027", "WhatsApp is hard to find.", "Add a WhatsApp button.", "Show the host&#x27;s name.", "Monthly history", "Already done: 1", "/book"]) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /Key: |Found by audit|Not a website audit/)
  assert.ok(html.includes("Add &lt;b&gt;photos&lt;/b&gt;."), "text from the Sheet is never read as HTML")
})

test("no history: a clear message, with or without the Audit Runs tab", async () => {
  assert.match(await show(), /No monthly audit yet/)
  sheet.addTab("Audit Runs", [])
  assert.match(await show(), /No monthly audit yet/)
})

test("a failed run is shown with its reason, and the last good result stays visible", async () => {
  await record("UX", "2027-01", outcome())
  await record("UX", "2027-02", "The website returned HTTP 503 for the homepage.")
  await record("UX", "2027-02", "The GitHub job stopped while installing the browser.", "02")
  const html = await show()
  assert.match(html, /role="alert".*The latest audit failed \(2 Feb 2027.*The GitHub job stopped while installing the browser\..*from January 2027/)
  assert.ok(html.includes("63"))
  assert.equal(html.match(/<details/g)?.length, 3)
  assert.ok(html.indexOf("The website returned HTTP 503") > html.indexOf("Monthly history"))
})

test("only failed runs: no score is shown", async () => {
  await record("UX", "2027-01", "The website returned HTTP 503 for the homepage.")
  const html = await show()
  assert.match(html, /The latest audit failed/)
  assert.doesNotMatch(html, /\/100|Below is the last audit/)
})

test("an incomplete run says so and still shows its issues", async () => {
  await record("UX", "2027-01", outcome({ status: "Partial", aiStatus: "failed: rate limit", aiSuggestions: [] }))
  const html = await show()
  for (const text of ["Partial", "This audit is incomplete", "failed: rate limit", "No FAQ.", "No suggestions from this audit."]) assert.ok(html.includes(text), text)
})

test("an audit without issues, and recommendations that are approved, done or refused", async () => {
  await record("UX", "2027-01", outcome({ findings: [], score: 100 }))
  for (const [id, status] of [["IL-010", "Approved"], ["IL-011", "Measured"], ["IL-012", "Rejected"]]) {
    sheet.tabs.get("Implementation Log")!.rows.push([id, "2027-01-01", "UX", "Change " + id, status].map((v) => ({ formatted: v, raw: v })))
  }
  const html = await show()
  for (const text of ["No issues found.", "Change IL-010", "Approved", "Already done: 2"]) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /Change IL-011|Change IL-012/)
})

test("SEO and UX never mix, and the newest run comes first even in a sorted Sheet", async () => {
  await record("UX", "2027-02", outcome({ score: 70 }))
  await record("UX", "2027-01", outcome({ score: 50 }))
  await record("SEO", "2027-01", outcome({ score: 93, findings: [{ key: "seo:x", change: "Fix title.", issue: "Title.", severity: "medium", urls: [] }] }))
  const { getAuditHistory } = await history()
  const [ux, seo] = [await getAuditHistory("UX", { api: api() }), await getAuditHistory("SEO", { api: api() })]
  assert.ok(ux.ok && seo.ok)
  assert.deepEqual(ux.runs.map((r) => r.score), [70, 50])
  assert.deepEqual([seo.runs.map((r) => r.score), seo.recommendations.map((r) => r.change)], [[93], ["Fix title."]])
})

// ---------- the Sheet is missing or unreachable ----------

test("each problem with the Sheet has its own message, and nothing from Google leaks", async (t) => {
  const log = t.mock.method(console, "error", () => {})
  const { getAuditHistory } = await history()
  assert.deepEqual(await getAuditHistory("UX", { env: {} }), { ok: false, reason: "not_configured" })
  for (const [status, message] of [[403, "cannot open"], [404, "cannot open"], [500, "Could not reach"]] as const) {
    sheet.failAlways = { match: "get", status }
    const html = await show()
    assert.match(html, new RegExp(`role="alert".*${message}`))
    assert.doesNotMatch(html, /secret-detail|\/100/)
  }
  sheet.failAlways = null
  sheet.failAuth = true
  assert.match(await show(), /Could not reach/)
  sheet.failAuth = false
  sheet.addTab("Audit Runs", [["Run ID", "Something else"], ["UX-2027-01-1", "x"]])
  assert.match(await show(), /renamed or removed/)
  sheet.tabs.delete("Implementation Log")
  assert.match(await show(), /renamed or removed/)
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((c) => c.arguments)), /secret-detail/)
})

test("showing the audits only reads the Sheet", async () => {
  await record("UX", "2027-01", outcome())
  sheet.calls = []
  await show()
  assert.deepEqual(sheet.calls.map((c) => c.method), ["GET", "GET"])
})

// ---------- access and navigation ----------

test("signed out: the proxy and the pages themselves send people to the login page", async () => {
  await setAuthEnv()
  const { proxy } = await load<typeof import("../proxy")>("proxy.ts")
  for (const [url, file] of [["/ux-audit", "app/(dashboard)/ux-audit/page.tsx"], ["/seo-audit", "app/(dashboard)/seo-audit/page.tsx"]]) {
    const next = `/login?next=${encodeURIComponent(url)}`
    const res = proxy(new NextRequest("https://os.example.com" + url)) as Response
    assert.equal(res.status, 307)
    assert.ok(res.headers.get("location")!.endsWith(next))
    const page = (await load<{ default: () => Promise<ReactElement> }>(file)).default
    await assert.rejects(page(), (e: { digest?: string }) => !!e.digest?.includes(next))
    fakeCookies.values.set(SESSION_COOKIE, "forged.token")
    await assert.rejects(page(), (e: { digest?: string }) => !!e.digest?.includes(next))
    fakeCookies.values.set(SESSION_COOKIE, validSessionToken())
    assert.ok(await page())
    fakeCookies.clear()
  }
  clearAuthEnv()
})

test("the menu has SEO Audit and UX Audit, and a failure alert opens the right page", async () => {
  const { navigation, currentNavItem } = await load<typeof import("../components/layout/nav-items")>("components/layout/nav-items.ts")
  assert.deepEqual(navigation.filter((n) => n.href.endsWith("-audit")).map((n) => [n.name, n.href]), [["SEO Audit", "/seo-audit"], ["UX Audit", "/ux-audit"]])
  assert.equal(currentNavItem("/ux-audit")?.name, "UX Audit")
  assert.deepEqual(["SEO", "UX"].map((agent) => auditFailed({ agent, month: "2027-01", error: "x" }).href), ["/seo-audit", "/ux-audit"])
})

// ---------- Hindi ----------

test("every label on the two pages has Hindi text, and the page is shown in Hindi", async () => {
  const view = fs.readFileSync(path.join(root, "components/audits/monthly-audits.tsx"), "utf8")
  const pages = ["ux-audit", "seo-audit"].map((p) => fs.readFileSync(path.join(root, `app/(dashboard)/${p}/page.tsx`), "utf8")).join("\n")
  const used = [...(view + pages).matchAll(/\btr\("([^"]+)"/g), ...view.matchAll(/translate\([^"\n]*"([^"]+)"/g), ...view.matchAll(/(?:label|not_configured|no_access|changed|unreachable): "([^"]+)"/g)].map((m) => m[1])
  const labels = [...used, "UX score", "SEO score", "SEO Audit", "UX Audit", "critical", "high", "medium", "low", "Complete", "Partial", "Failed", "Recommended", "Approved"]
  assert.ok(used.length > 30, String(used.length))
  assert.deepEqual(labels.filter((l) => !hi[l]), [])
  await record("UX", "2027-01", outcome())
  const html = await show("UX", "hi")
  for (const text of ["जनवरी 2027", "मिली समस्याएँ", "AI के सुझाव", "सुधार चाहिए", "हर महीने का रिकॉर्ड"]) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /Issues found|Monthly history|\{n\}|\{date\}/)
})
