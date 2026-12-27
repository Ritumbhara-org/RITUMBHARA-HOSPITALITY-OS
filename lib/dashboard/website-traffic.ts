// Website traffic for the dashboard, from the ritumbhara.com Google Analytics 4 property. SERVER-ONLY and READ-ONLY.
//
// Uses the leads service account (lib/leads/google-auth.ts: no key anywhere) with a read-only Analytics scope. It needs
// GA4_PROPERTY_ID (the numeric property ID, not the "G-" tag ID), the Google Analytics Data API switched on in the
// Google Cloud project, and Viewer access to the property for the service account.
// Google error bodies are never logged, only the HTTP status.

import { ANALYTICS_READONLY_SCOPE, createWorkloadIdentityTokenSource, readWorkloadIdentityConfig } from "@/lib/leads/google-auth"
import type { AccessTokenSource } from "@/lib/leads/google-sheets"

const API = "https://analyticsdata.googleapis.com/v1beta/properties/"
const TIMEOUT_MS = 10_000
const METRICS = ["activeUsers", "sessions", "screenPageViews"]

export interface TrafficTotals {
  visitors: number
  sessions: number
  pageViews: number
}

export type WebsiteTraffic =
  // null totals: Google answered and has no visits for those days.
  | { ok: true; current: TrafficTotals | null; previous: TrafficTotals | null; sources: { name: string; sessions: number }[] }
  | { ok: false; reason: "not_configured" | "failed" }

interface Row { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }
interface Report { dimensionHeaders?: { name?: string }[]; metricHeaders?: { name?: string }[]; rows?: Row[] }

// Seven full days up to yesterday, and the seven before. Google counts the days in the property's own time zone.
// With more than one range Google adds a "dateRange" column holding each range's name. (Only ranges without a name are
// called "date_range_0", "date_range_1".) A range where every number is 0 gets no row.
export const TRAFFIC_REQUEST = {
  requests: [
    {
      dateRanges: [
        { name: "current", startDate: "7daysAgo", endDate: "yesterday" },
        { name: "previous", startDate: "14daysAgo", endDate: "8daysAgo" },
      ],
      metrics: METRICS.map((name) => ({ name })),
    },
    {
      dateRanges: [{ startDate: "7daysAgo", endDate: "yesterday" }],
      dimensions: [{ name: "sessionDefaultChannelGroup" }],
      metrics: [{ name: "sessions" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: "3",
    },
  ],
}

function numbers(row: Row, expected: number): number[] {
  const values = (row.metricValues ?? []).map((v) => (v.value?.trim() ? Number(v.value) : NaN))
  if (values.length !== expected || !values.every((n) => Number.isFinite(n) && n >= 0)) throw new Error("unexpected answer")
  return values
}

/** Throws when the answer is not the two reports asked for, so a strange answer never reads as "no visits". */
export function parseTraffic(body: unknown): Extract<WebsiteTraffic, { ok: true }> {
  const reports = (body as { reports?: Report[] } | null)?.reports
  const headers = (r?: Report) => (r?.metricHeaders ?? []).map((h) => h.name).join()
  if (!Array.isArray(reports) || headers(reports[0]) !== METRICS.join() || headers(reports[1]) !== "sessions") throw new Error("unexpected answer")
  const [totals, bySource] = reports

  const rangeColumn = (totals.dimensionHeaders ?? []).findIndex((h) => h.name === "dateRange")
  const rangeOf = (r: Row) => r.dimensionValues?.[rangeColumn]?.value ?? ""
  const range = (name: string): TrafficTotals | null => {
    const row = totals.rows?.find((r) => rangeOf(r) === name)
    if (!row) return null
    const [visitors, sessions, pageViews] = numbers(row, METRICS.length)
    return { visitors, sessions, pageViews }
  }
  if ((totals.rows ?? []).some((r) => !["current", "previous"].includes(rangeOf(r)))) throw new Error("unexpected answer")

  return {
    ok: true,
    current: range("current"),
    previous: range("previous"),
    sources: (bySource.rows ?? []).map((r) => ({ name: r.dimensionValues?.[0]?.value || "Unassigned", sessions: numbers(r, 1)[0] })),
  }
}

export interface TrafficDeps {
  env?: Record<string, string | undefined>
  tokenSource?: AccessTokenSource
  fetchImpl?: typeof fetch
}

export async function getWebsiteTraffic(deps: TrafficDeps = {}): Promise<WebsiteTraffic> {
  const env = deps.env ?? process.env
  const propertyId = (env.GA4_PROPERTY_ID ?? "").trim()
  const wif = readWorkloadIdentityConfig(env)
  if (!/^\d{5,15}$/.test(propertyId) || !wif.ok) return { ok: false, reason: "not_configured" }

  try {
    const tokens = deps.tokenSource ?? createWorkloadIdentityTokenSource(wif.config, {
      scope: ANALYTICS_READONLY_SCOPE,
      log: (event, detail) => console.error("[dashboard] analytics " + event, detail),
    })
    const token = await tokens.getAccessToken()
    const res = await (deps.fetchImpl ?? fetch)(API + propertyId + ":batchRunReports", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(TRAFFIC_REQUEST),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      if (res.status === 401) tokens.reset?.()
      console.error("[dashboard] analytics unavailable", { status: res.status })
      return { ok: false, reason: "failed" }
    }
    return parseTraffic(await res.json())
  } catch (error) {
    console.error("[dashboard] analytics unavailable", (error as Error)?.name)
    return { ok: false, reason: "failed" }
  }
}
