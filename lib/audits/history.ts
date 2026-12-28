// The monthly website audits as shown in the OS: past runs and open recommendations. SERVER-ONLY and READ-ONLY.
//
// Both come from the Implementation Log Google Sheet, written by lib/audits/log-writer.ts. Only a read-only scope is asked
// for, so Viewer access is enough to show them.

import { createWorkloadIdentityTokenSource, readWorkloadIdentityConfig, SHEETS_READONLY_SCOPE } from "@/lib/leads/google-auth"
import { createGoogleSheetsApi, SheetsRequestError, type Grid, type SheetsApi } from "@/lib/leads/google-sheets"
import { parseSheetId } from "@/lib/leads/service"
import { LOG_TAB } from "@/lib/dashboard/implementation-log"
import { RUN_HEADERS, RUNS_TAB, type AuditAgent } from "./log-writer"

export const SEVERITIES = ["critical", "high", "medium", "low"] as const
export type Severity = (typeof SEVERITIES)[number]

export interface AuditIssue {
  severity: Severity | null
  text: string
}

export interface AuditRun {
  id: string // "UX-2027-01-1": agent, month, attempt
  month: string // "2027-01"
  status: "Complete" | "Partial" | "Failed"
  finished: string // in India, "2027-01-01 12:31:07"
  score: number | null
  pagesChecked: number | null
  issuesFound: number | null
  newRecommendations: number | null
  issues: AuditIssue[]
  newLogIds: string
  aiStatus: string
  aiSuggestions: string[]
  error: string
}

export interface AuditRecommendation {
  id: string
  change: string
  status: "Recommended" | "Approved"
  why: string
  urls: string[]
}

export type AuditHistory =
  | { ok: true; runs: AuditRun[]; recommendations: AuditRecommendation[]; done: number }
  | { ok: false; reason: "not_configured" | "no_access" | "changed" | "unreachable" }

const LOG_COLUMNS = ["Log ID", "Area", "Change", "Status", "Evidence", "Notes"] as const

class ColumnsChangedError extends Error {}

/** Rows as objects, by column name, so the order of the columns does not matter. */
function records<T extends string>(rows: Grid, names: readonly T[]): Record<T, string>[] {
  const headers = (rows[0] ?? []).map((h) => String(h).trim())
  const columns = names.map((name) => headers.indexOf(name))
  if (columns.includes(-1)) throw new ColumnsChangedError()
  return rows.slice(1).map((row) => Object.fromEntries(names.map((name, i) => [name, String(row[columns[i]] ?? "").trim()])) as Record<T, string>)
}

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean)
const count = (text: string) => (text !== "" && Number.isFinite(Number(text)) ? Number(text) : null)

/** "high: Problem" per line. A line without a severity continues the issue before it. */
function parseIssues(text: string): AuditIssue[] {
  const issues: AuditIssue[] = []
  for (const line of lines(text)) {
    const match = line.match(/^(critical|high|medium|low): (.+)$/)
    if (match) issues.push({ severity: match[1] as Severity, text: match[2] })
    else if (issues.length) issues[issues.length - 1].text += " " + line
    else issues.push({ severity: null, text: line })
  }
  return issues
}

export function parseRuns(rows: Grid, agent: AuditAgent): AuditRun[] {
  if (!rows.length) return []
  const runs = records(rows, RUN_HEADERS).flatMap((r): AuditRun[] => {
    const id = r["Run ID"].match(/^(SEO|UX)-(\d{4}-\d{2})-\d+$/)
    if (id?.[1] !== agent) return []
    return [{
      id: r["Run ID"],
      month: id[2],
      status: r.Status === "Complete" || r.Status === "Partial" ? r.Status : "Failed",
      finished: r["Finished (IST)"],
      score: count(r.Score),
      pagesChecked: count(r["Pages checked"]),
      issuesFound: count(r["Issues found"]),
      newRecommendations: count(r["New recommendations"]),
      issues: parseIssues(r.Issues),
      newLogIds: r["New log IDs"],
      aiStatus: r["AI status"],
      aiSuggestions: lines(r["AI suggestions"]),
      error: r.Error,
    }]
  })
  // Newest first, even if someone sorted the Sheet: by month, then by attempt.
  const order = (run: AuditRun) => run.month + run.id.split("-").at(-1)!.padStart(4, "0")
  return runs.sort((a, b) => order(b).localeCompare(order(a)))
}

/** What is still to be done, and how many changes in this area are live. */
export function parseRecommendations(rows: Grid, agent: AuditAgent): { recommendations: AuditRecommendation[]; done: number } {
  const recommendations: AuditRecommendation[] = []
  let done = 0
  for (const r of records(rows, LOG_COLUMNS)) {
    if (r.Area.toUpperCase() !== agent || !r.Change) continue
    const status = (["Recommended", "Approved"] as const).find((s) => s.toLowerCase() === r.Status.toLowerCase())
    if (/^(implemented|measured)$/i.test(r.Status)) done++
    if (!status) continue
    recommendations.push({
      id: r["Log ID"],
      change: r.Change,
      status,
      why: r.Notes.replace(/\s*Found by audit \S+\s+Key: \S+\s*$/, ""), // the bookkeeping is for the monthly job
      urls: lines(r.Evidence),
    })
  }
  return { recommendations: recommendations.reverse(), done } // newest first
}

/** The Sheet itself, or null when it is not connected. */
export function implementationLogUrl(env: Record<string, string | undefined> = process.env): string | null {
  const id = parseSheetId(env.IMPLEMENTATION_LOG_SHEET_ID)
  return id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : null
}

export interface HistoryDeps {
  env?: Record<string, string | undefined>
  api?: SheetsApi // tests only
}

export async function getAuditHistory(agent: AuditAgent, deps: HistoryDeps = {}): Promise<AuditHistory> {
  const env = deps.env ?? process.env
  const spreadsheetId = parseSheetId(env.IMPLEMENTATION_LOG_SHEET_ID)
  const wif = readWorkloadIdentityConfig(env)
  if (!deps.api && (!spreadsheetId || !wif.ok)) return { ok: false, reason: "not_configured" }
  try {
    const api = deps.api ?? createGoogleSheetsApi({
      spreadsheetId: spreadsheetId!,
      tokenSource: createWorkloadIdentityTokenSource((wif as Extract<typeof wif, { ok: true }>).config, {
        scope: SHEETS_READONLY_SCOPE,
        log: (event, detail) => console.error("[audit history] " + event, detail),
      }),
    })
    const { tabs } = await api.getMeta()
    if (!tabs.some((t) => t.title === LOG_TAB)) return { ok: false, reason: "changed" }
    // The first monthly run creates this tab. Until then there is simply no history.
    const hasRuns = tabs.some((t) => t.title === RUNS_TAB)
    const [log, runs = []] = await api.batchGet([LOG_TAB, ...(hasRuns ? [RUNS_TAB] : [])].map((t) => `'${t}'`), "FORMATTED_VALUE")
    return { ok: true, runs: parseRuns(runs, agent), ...parseRecommendations(log, agent) }
  } catch (error) {
    const status = error instanceof SheetsRequestError ? error.status : undefined
    console.error("[audit history] unavailable", { name: (error as Error)?.name, status })
    if (error instanceof ColumnsChangedError) return { ok: false, reason: "changed" }
    return { ok: false, reason: status === 403 || status === 404 ? "no_access" : "unreachable" }
  }
}
