// Week 11 dashboard cards: website traffic, guest feedback and the Implementation Log. Google is always faked here.
//
// One test runs the real feedback query. It needs a scratch PostgreSQL database with the OS schema in
// LOYALTY_TEST_DATABASE_URL (see tests/helpers/loyalty-db.ts) and is skipped without one. It TRUNCATES tables.
import { mock, test } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { createElement, type ReactElement } from "react"
import { renderToReadableStream } from "react-dom/server"
import { FakeGoogleSheets } from "./helpers/fake-google-sheets"
import {
  ANALYTICS_READONLY_SCOPE, clearGoogleAuthCache, createWorkloadIdentityTokenSource, SHEETS_READONLY_SCOPE, SHEETS_SCOPE,
} from "../lib/leads/google-auth"
import type { FeedbackMetrics } from "../lib/dashboard/feedback-metrics"
import type { ImplementationLog } from "../lib/dashboard/implementation-log"
import type { WebsiteTraffic } from "../lib/dashboard/website-traffic"
import { makeTestPrisma, resetDb, TEST_DB_URL } from "./helpers/loyalty-db"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
let language = "en"
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: {} } })
mock.module(mod("lib/i18n/server.ts"), { namedExports: { getLang: async () => language } })
mock.module("next/navigation", { namedExports: { useRouter: () => ({ refresh: () => {} }) } })

const SHEET_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd"
const WIF = {
  GCP_PROJECT_ID: "ritumbhara-test-project",
  GCP_PROJECT_NUMBER: "123456789012",
  GCP_SERVICE_ACCOUNT_EMAIL: "leads@ritumbhara-test-project.iam.gserviceaccount.com",
  GCP_WORKLOAD_IDENTITY_POOL_ID: "vercel",
  GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID: "vercel",
}
const ENV = { ...WIF, GA4_PROPERTY_ID: "123456789", IMPLEMENTATION_LOG_SHEET_ID: SHEET_ID }

// ---------- traffic ----------

const loadTraffic = () => import("../lib/dashboard/website-traffic")
const row = (dimension: string, ...values: (string | number)[]) => ({ dimensionValues: [{ value: dimension }], metricValues: values.map((v) => ({ value: String(v) })) })
// Google's shape for batchRunReports: the "dateRange" column it adds is named in dimensionHeaders, and an empty report
// keeps its headers but has no "rows" or "rowCount".
const report = (dimension: string, metrics: string[], rows?: unknown[]) => ({
  dimensionHeaders: [{ name: dimension }],
  metricHeaders: metrics.map((name) => ({ name, type: "TYPE_INTEGER" })),
  ...(rows?.length ? { rows, rowCount: rows.length } : {}),
  metadata: { currencyCode: "INR", timeZone: "Asia/Calcutta" },
  kind: "analyticsData#runReport",
})
const answer = (totals?: unknown[], sources?: unknown[]) => ({
  reports: [report("dateRange", ["activeUsers", "sessions", "screenPageViews"], totals), report("sessionDefaultChannelGroup", ["sessions"], sources)],
  kind: "analyticsData#batchRunReports",
})

async function askGoogle(reply: () => Response | Promise<Response>, env: Record<string, string | undefined> = ENV) {
  const { getWebsiteTraffic } = await loadTraffic()
  const calls: { url: string; body: string; auth: string | null }[] = []
  let resets = 0
  const result = await getWebsiteTraffic({
    env,
    tokenSource: { getAccessToken: async () => "tok", reset: () => { resets++ } },
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body), auth: new Headers(init.headers).get("Authorization") })
      return reply()
    }) as never,
  })
  return { result, calls, resets }
}

test("traffic: visitors, sessions, page views and top sources for two full weeks", async () => {
  const { result, calls } = await askGoogle(() => Response.json(answer(
    [row("previous", 80, 100, 250), row("current", 120, 150, 400)], [row("Organic Search", 90), row("Direct", 40)],
  )))
  assert.deepEqual(result, {
    ok: true,
    current: { visitors: 120, sessions: 150, pageViews: 400 },
    previous: { visitors: 80, sessions: 100, pageViews: 250 },
    sources: [{ name: "Organic Search", sessions: 90 }, { name: "Direct", sessions: 40 }],
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "https://analyticsdata.googleapis.com/v1beta/properties/123456789:batchRunReports")
  assert.equal(calls[0].auth, "Bearer tok")
  const [totals] = JSON.parse(calls[0].body).requests
  assert.deepEqual(totals.dateRanges.map((r: { startDate: string; endDate: string }) => [r.startDate, r.endDate]), [["7daysAgo", "yesterday"], ["14daysAgo", "8daysAgo"]])
})

// Written out in full, as Google documents it, so the parser is not only checked against the helper above.
const FULL_ANSWER = `{
  "reports": [
    {
      "dimensionHeaders": [{ "name": "dateRange" }],
      "metricHeaders": [
        { "name": "activeUsers", "type": "TYPE_INTEGER" },
        { "name": "sessions", "type": "TYPE_INTEGER" },
        { "name": "screenPageViews", "type": "TYPE_INTEGER" }
      ],
      "rows": [
        { "dimensionValues": [{ "value": "current" }], "metricValues": [{ "value": "214" }, { "value": "268" }, { "value": "731" }] },
        { "dimensionValues": [{ "value": "previous" }], "metricValues": [{ "value": "187" }, { "value": "0" }, { "value": "640" }] }
      ],
      "rowCount": 2,
      "metadata": { "currencyCode": "INR", "timeZone": "Asia/Calcutta" },
      "kind": "analyticsData#runReport"
    },
    {
      "dimensionHeaders": [{ "name": "sessionDefaultChannelGroup" }],
      "metricHeaders": [{ "name": "sessions", "type": "TYPE_INTEGER" }],
      "rows": [
        { "dimensionValues": [{ "value": "Organic Search" }], "metricValues": [{ "value": "141" }] },
        { "dimensionValues": [{ "value": "Direct" }], "metricValues": [{ "value": "96" }] },
        { "dimensionValues": [{ "value": "Organic Social" }], "metricValues": [{ "value": "31" }] }
      ],
      "rowCount": 5,
      "metadata": { "currencyCode": "INR", "timeZone": "Asia/Calcutta" },
      "kind": "analyticsData#runReport"
    }
  ],
  "kind": "analyticsData#batchRunReports"
}`

test("traffic: a full Google answer, with the ranges under the names we asked for", async () => {
  const { result, calls } = await askGoogle(() => new Response(FULL_ANSWER, { headers: { "Content-Type": "application/json; charset=UTF-8" } }))
  assert.deepEqual(result, {
    ok: true,
    current: { visitors: 214, sessions: 268, pageViews: 731 },
    previous: { visitors: 187, sessions: 0, pageViews: 640 },
    sources: [{ name: "Organic Search", sessions: 141 }, { name: "Direct", sessions: 96 }, { name: "Organic Social", sessions: 31 }],
  })
  // Google's rule: every range is named, and no name starts with "date_range_" or "RESERVED_".
  const names = JSON.parse(calls[0].body).requests[0].dateRanges.map((r: { name?: string }) => r.name)
  assert.deepEqual(names, ["current", "previous"])
})

test("traffic: the week is read from the dateRange column, wherever it is", async () => {
  const { parseTraffic } = await loadTraffic()
  const two = (range: string, ...n: number[]) => ({ dimensionValues: [{ value: "(other)" }, { value: range }], metricValues: n.map((v) => ({ value: String(v) })) })
  const body = answer([two("previous", 1, 2, 3), two("current", 4, 5, 6)])
  body.reports[0].dimensionHeaders.unshift({ name: "platform" })
  assert.deepEqual(parseTraffic(body).current, { visitors: 4, sessions: 5, pageViews: 6 })
  // Without that column the weeks could be mixed up, so it is unavailable.
  const noColumn = answer([row("current", 1, 1, 1)])
  noColumn.reports[0].dimensionHeaders = []
  assert.throws(() => parseTraffic(noColumn))
  // Google uses these names only when a range was sent without one, which this request never does.
  assert.throws(() => parseTraffic(answer([row("date_range_0", 1, 1, 1), row("date_range_1", 1, 1, 1)])))
})

test("traffic: a week Google has nothing for is empty, not zero", async () => {
  const { result } = await askGoogle(() => Response.json(answer([row("current", 5, 6, 7)])))
  assert.ok(result.ok)
  assert.equal(result.previous, null)
  const none = await askGoogle(() => Response.json(answer()))
  assert.deepEqual(none.result, { ok: true, current: null, previous: null, sources: [] })
})

test("traffic: any failure is unavailable, and Google's error text is never logged", async (t) => {
  const log = t.mock.method(console, "error", () => {})
  const failed = { ok: false, reason: "failed" }
  for (const status of [400, 401, 403, 404, 429, 500]) {
    const { result, resets } = await askGoogle(() => new Response("SECRET detail", { status }))
    assert.deepEqual(result, failed, String(status))
    assert.equal(resets, status === 401 ? 1 : 0)
  }
  const strange: unknown[] = [{}, null, { reports: [] }, { reports: [{}, {}] }, answer([row("current", "abc", 1, 1)]), answer([row("current", "", 1, 1)]), answer([row("current", 1)]), answer([row("date_range_0", 1, 1, 1)])]
  for (const body of strange) assert.deepEqual((await askGoogle(() => Response.json(body))).result, failed, JSON.stringify(body))
  assert.deepEqual((await askGoogle(() => new Response("<html>"))).result, failed)
  assert.deepEqual((await askGoogle(() => { throw new Error("SECRET network") })).result, failed)
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((c) => c.arguments)), /SECRET/)
})

test("traffic: without a numeric property ID or Google settings it is not connected, and Google is not called", async () => {
  for (const env of [{ ...ENV, GA4_PROPERTY_ID: undefined }, { ...ENV, GA4_PROPERTY_ID: "G-ABC1234567" }, { GA4_PROPERTY_ID: "123456789" }]) {
    const { result, calls } = await askGoogle(() => Response.json({}), env)
    assert.deepEqual(result, { ok: false, reason: "not_configured" })
    assert.equal(calls.length, 0)
  }
})

test("each Google scope gets its own client, and leads keep the scope they had", async () => {
  clearGoogleAuthCache()
  const config = { projectId: WIF.GCP_PROJECT_ID, projectNumber: WIF.GCP_PROJECT_NUMBER, serviceAccountEmail: WIF.GCP_SERVICE_ACCOUNT_EMAIL, poolId: "vercel", providerId: "vercel" }
  const createClient = (options: { scopes?: string[] | string }) => ({ getAccessToken: async () => ({ token: "for " + options.scopes }) })
  const token = (scope?: string) => createWorkloadIdentityTokenSource(config, { createClient: createClient as never, scope }).getAccessToken()
  assert.equal(await token(), "for " + SHEETS_SCOPE)
  assert.equal(await token(ANALYTICS_READONLY_SCOPE), "for " + ANALYTICS_READONLY_SCOPE)
  assert.equal(await token(SHEETS_READONLY_SCOPE), "for " + SHEETS_READONLY_SCOPE)
  assert.equal(await token(), "for " + SHEETS_SCOPE)
  clearGoogleAuthCache()
})

// ---------- feedback ----------

const feedbackDb = (rows: [string | null, number][], toReview = 0) => ({
  feedback: { groupBy: async () => rows.map(([sentiment, n]) => ({ sentiment, _count: { _all: n } })), count: async () => toReview },
}) as never

test("feedback: total, sentiment, unsorted and to review", async () => {
  const { getFeedbackMetrics } = await import("../lib/dashboard/feedback-metrics")
  assert.deepEqual(await getFeedbackMetrics(feedbackDb([["POSITIVE", 5], ["NEGATIVE", 2], [null, 1]], 3)),
    { total: 8, positive: 5, neutral: 0, negative: 2, unsorted: 1, toReview: 3 })
  assert.deepEqual(await getFeedbackMetrics(feedbackDb([])), { total: 0, positive: 0, neutral: 0, negative: 0, unsorted: 0, toReview: 0 })
})

test("feedback: unreadable is null, never zero", async (t) => {
  t.mock.method(console, "error", () => {})
  const { getFeedbackMetrics } = await import("../lib/dashboard/feedback-metrics")
  const down = async () => { throw new Error("no table") }
  assert.equal(await getFeedbackMetrics({ feedback: { groupBy: down, count: async () => 0 } } as never), null)
  assert.equal(await getFeedbackMetrics({ feedback: { groupBy: async () => [], count: down } } as never), null)
})

// ---------- real database ----------

test("the real feedback query", { skip: !TEST_DB_URL && "LOYALTY_TEST_DATABASE_URL is not set" }, async () => {
  const { getFeedbackMetrics } = await import("../lib/dashboard/feedback-metrics")
  const db = await makeTestPrisma()
  try {
    await resetDb(db)
    await db.$executeRawUnsafe('TRUNCATE "Feedback" CASCADE')
    const property = await db.property.create({ data: { name: "P", slug: "p", address: "", city: "", state: "", country: "", phone: "", email: "", timezone: "Asia/Kolkata" } })
    const add = (externalId: string, sentiment: string | null, review: object = {}) => db.feedback.create({ data: { source: "PORTAL", externalId, propertyId: property.id, text: "x", sentiment, ...review } })
    await add("a", "POSITIVE")
    await add("b", "POSITIVE", { reviewReasons: ["X"] })
    await add("c", "NEGATIVE", { reviewReasons: ["X"], reviewedAt: new Date() })
    await add("d", null)
    assert.deepEqual(await getFeedbackMetrics(db), { total: 4, positive: 2, neutral: 0, negative: 1, unsorted: 1, toReview: 1 })
  } finally {
    await db.$disconnect()
  }
})

// ---------- Implementation Log ----------

const HEADERS = ["Log ID", "Date", "Area", "Change", "Status", "System", "Evidence", "Result", "Entry type", "Logged on", "Notes"]
const entry = (id: string, date: string, change: string, status: string, type = "Live") => [id, date, "SEO", change, status, "Website", "", "", type, "2026-12-27", ""]

async function readLog(rows: string[][], over: { tab?: string; status?: number; failAuth?: boolean } = {}) {
  const { getImplementationLog } = await import("../lib/dashboard/implementation-log")
  const sheet = new FakeGoogleSheets(SHEET_ID).addTab(over.tab ?? "Implementation Log", rows)
  if (over.status) sheet.failAlways = { match: "get", status: over.status }
  // The real sign-in and Sheets code run. Only Google itself is replaced.
  clearGoogleAuthCache()
  const scopes: unknown[] = []
  const createClient = (options: { scopes?: unknown }) => {
    scopes.push(options.scopes)
    return { getAccessToken: async () => { if (over.failAuth) throw new Error("denied"); return { token: "fake-token-1" } } }
  }
  const result = await getImplementationLog({ env: ENV, auth: { createClient: createClient as never }, fetchImpl: sheet.fetch })
  clearGoogleAuthCache()
  assert.deepEqual(scopes, [["https://www.googleapis.com/auth/spreadsheets.readonly"]], "Viewer access is enough")
  assert.ok(sheet.calls.length <= 1 && sheet.calls.every((c) => c.method === "GET" && c.url.includes("/values:batchGet?")), "one read, no writes")
  return result
}

test("log: counts by status, later additions and the newest live change", async () => {
  const result = await readLog([
    HEADERS,
    entry("IL-001", "2026-11-29", "Old change", "Implemented", "Retrospective"),
    entry("IL-002", "2026-12-16", "Newest live change", " measured "),
    entry("IL-003", "2026-12-20", "Only approved", "Approved"),
    entry("IL-004", "", "An idea", "Recommended"),
    entry("IL-005", "2026-12-21", "Odd status", "Done"),
    entry("", "", "", ""),
  ])
  assert.deepEqual(result, {
    ok: true,
    counts: { Recommended: 1, Approved: 1, Implemented: 1, Measured: 1 },
    unknownStatus: 1,
    retrospective: 1,
    latest: { date: "2026-12-16", change: "Newest live change" },
    sheetUrl: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`,
  })
})

test("log: a failed read, a missing tab or a renamed column is unavailable, never zero", async (t) => {
  t.mock.method(console, "error", () => {})
  const failed = { ok: false, reason: "failed" }
  for (const status of [403, 404, 500]) assert.deepEqual(await readLog([HEADERS], { status }), failed)
  assert.deepEqual(await readLog([HEADERS], { failAuth: true }), failed)
  assert.deepEqual(await readLog([HEADERS], { tab: "Sheet1" }), failed)
  assert.deepEqual(await readLog([]), failed)
  for (const column of ["Date", "Change", "Status", "Entry type"]) assert.deepEqual(await readLog([HEADERS.map((h) => (h === column ? h + " old" : h))]), failed, column)
  const { getImplementationLog } = await import("../lib/dashboard/implementation-log")
  assert.deepEqual(await getImplementationLog({ env: { ...ENV, IMPLEMENTATION_LOG_SHEET_ID: "" } }), { ok: false, reason: "not_configured" })
})

// ---------- cards ----------

let traffic: WebsiteTraffic
let feedback: FeedbackMetrics | null
let log: ImplementationLog
async function render(): Promise<string> {
  const { GrowthSection } = await import("../components/dashboard/growth-section")
  const stream = await renderToReadableStream(createElement(GrowthSection as unknown as () => ReactElement))
  await stream.allReady
  return (await new Response(stream).text()).replace(/<!-- -->/g, "")
}
const visible = (html: string) => html.replace(/<template[\s\S]*?<\/template>|<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ")

// Only now, so the tests above use the real modules.
test("cards", async (t) => {
  mock.module(mod("lib/dashboard/website-traffic.ts"), { namedExports: { getWebsiteTraffic: async () => traffic } })
  mock.module(mod("lib/dashboard/feedback-metrics.ts"), { namedExports: { getFeedbackMetrics: async () => feedback } })
  mock.module(mod("lib/dashboard/implementation-log.ts"), { namedExports: { getImplementationLog: async () => log } })
  const allGood = () => {
    traffic = { ok: true, current: { visitors: 1234, sessions: 1500, pageViews: 4000 }, previous: { visitors: 900, sessions: 1, pageViews: 1 }, sources: [] }
    feedback = { total: 8, positive: 5, neutral: 0, negative: 2, unsorted: 1, toReview: 3 }
    log = { ok: true, counts: { Recommended: 4, Approved: 2, Implemented: 20, Measured: 1 }, unknownStatus: 1, retrospective: 21, latest: { date: "2026-12-16", change: "बदलाव" }, sheetUrl: "https://docs.google.com/spreadsheets/d/x/edit" }
  }

  await t.test("show the numbers", async () => {
    allGood()
    const text = visible(await render())
    for (const s of ["1,234", "Previous 7 days: 900", "Sessions: 1,500 · Page views: 4,000", "Positive: 5 · Neutral: 0 · Negative: 2", "Not sorted yet: 1", "To review: 3", " 21 ", "Recommended: 4 · Approved: 2 · Measured: 1", "Added later from records: 21"]) assert.ok(text.includes(s), s)
  })

  await t.test("one failed source says Unavailable and leaves the others alone", async () => {
    allGood()
    feedback = null
    let text = visible(await render())
    assert.equal(text.split("Unavailable").length - 1, 1)
    assert.ok(text.includes("Could not read guest feedback") && text.includes("1,234"))
    traffic = { ok: false, reason: "not_configured" }
    log = { ok: false, reason: "failed" }
    text = visible(await render())
    assert.equal(text.split("Unavailable").length - 1, 3)
    assert.ok(text.includes("Google Analytics is not connected yet") && text.includes("Could not read the Implementation Log"))
    assert.doesNotMatch(text, /\d/) // no number at all, so no made-up zero
  })

  await t.test("every label has a Hindi translation", async () => {
    language = "hi"
    try {
      allGood()
      assert.doesNotMatch(visible(await render()), /[A-Za-z]{3,}/)
      for (const reason of ["failed", "not_configured"] as const) {
        traffic = { ok: false, reason }
        log = { ok: false, reason }
        feedback = null
        assert.doesNotMatch(visible(await render()), /[A-Za-z]{3,}/)
      }
      traffic = { ok: true, current: null, previous: null, sources: [] }
      assert.doesNotMatch(visible(await render()), /[A-Za-z]{3,}/)
    } finally {
      language = "en"
    }
  })
})
