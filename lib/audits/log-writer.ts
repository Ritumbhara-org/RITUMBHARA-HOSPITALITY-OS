// Writes monthly website audits to the Implementation Log Google Sheet. SERVER-ONLY.
//
//   "Implementation Log" tab - one "Recommended" row for each NEW rule-based finding. Existing rows are never edited.
//   "Audit Runs" tab         - one row for every run, with its score, counts and AI suggestions. Created when missing.
//
// Everything a run writes goes to Google in one request that is applied completely or not at all, so a crash cannot
// leave findings without their run. Cells are typed (text, number, date), so website text is never read as a formula.

import type { CellValue, Grid, SheetsApi } from "@/lib/leads/google-sheets"
import { LOG_TAB } from "@/lib/dashboard/implementation-log"

export type AuditAgent = "SEO" | "UX"

export interface AuditFinding {
  /** Stays the same from month to month, e.g. "seo:thin_content". This is what stops duplicates. */
  key: string
  change: string // what to do
  issue: string // what is wrong
  severity: string
  urls: string[]
}

export interface AuditOutcome {
  status: "Complete" | "Partial"
  score: number | null
  pagesChecked: number
  findings: AuditFinding[] // rule-based only
  aiStatus: string
  aiSuggestions: string[]
}

export const RUNS_TAB = "Audit Runs"
export const RUN_HEADERS = [
  "Run ID", "Agent", "Started (IST)", "Finished (IST)", "Status", "Score", "Pages checked", "Issues found",
  "New recommendations", "Already in log", "Issues", "New log IDs", "AI status", "AI suggestions", "Error",
] as const
const LOG_COLUMNS = ["Log ID", "Date", "Area", "Change", "Status", "System", "Evidence", "Entry type", "Logged on", "Notes"] as const

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000
const MAX_CELL_CHARS = 5000
const MAX_URLS = 5

/** The audit month in India, e.g. "2027-01". */
export function auditMonth(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 7)
}

/** A date and time as Sheets stores it: days since 1899-12-30, on the clock in India. */
function serial(at: Date): number {
  return (at.getTime() + IST_OFFSET_MS) / 86_400_000 + 25_569
}

// ---------- reading ----------

interface LogRow {
  id: string
  area: string
  change: string
  status: string
  key: string | null
}

export interface AuditLogState {
  logSheetId: number
  logHeaders: string[]
  log: LogRow[]
  runsSheetId: number | null // null: the tab does not exist yet
  runsEmpty: boolean
  runs: { id: string; status: string }[]
  usedSheetIds: number[]
}

/** A Sheet that is not laid out as expected. The message is safe to show to an admin. */
export class AuditLogError extends Error {}

const text = (value: CellValue | undefined) => String(value ?? "").trim()

export async function readAuditLog(api: SheetsApi): Promise<AuditLogState> {
  const { tabs } = await api.getMeta()
  const logTab = tabs.find((t) => t.title === LOG_TAB)
  const runsTab = tabs.find((t) => t.title === RUNS_TAB)
  if (!logTab) throw new AuditLogError(`The Sheet has no "${LOG_TAB}" tab.`)

  const ranges = [LOG_TAB, ...(runsTab ? [RUNS_TAB] : [])].map((title) => `'${title}'`)
  const [logRows, runRows = []] = await api.batchGet(ranges, "FORMATTED_VALUE")

  const logHeaders = (logRows[0] ?? []).map(text)
  const missing = LOG_COLUMNS.filter((name) => !logHeaders.includes(name))
  if (missing.length) throw new AuditLogError(`The "${LOG_TAB}" tab is missing: ${missing.join(", ")}.`)
  if (runRows.length && RUN_HEADERS.some((name, i) => text(runRows[0][i]) !== name)) {
    throw new AuditLogError(`The column names in the "${RUNS_TAB}" tab were changed.`)
  }

  const cell = (row: Grid[number], name: (typeof LOG_COLUMNS)[number]) => text(row[logHeaders.indexOf(name)])
  return {
    logSheetId: logTab.sheetId,
    logHeaders,
    log: logRows.slice(1).map((row) => ({
      id: cell(row, "Log ID"),
      area: cell(row, "Area"),
      change: cell(row, "Change"),
      status: cell(row, "Status").toLowerCase(),
      key: cell(row, "Notes").match(/\bKey: (\S+)/)?.[1] ?? null,
    })),
    runsSheetId: runsTab ? runsTab.sheetId : null,
    runsEmpty: runRows.length === 0,
    runs: runRows.slice(1).map((row) => ({ id: text(row[0]), status: text(row[RUN_HEADERS.indexOf("Status")]) })),
    usedSheetIds: tabs.map((t) => t.sheetId),
  }
}

const runPrefix = (agent: AuditAgent, month: string) => `${agent}-${month}-`

/** True once this month's audit has been recorded. A failed run does not count, so it is tried again. */
export function isMonthDone(state: AuditLogState, agent: AuditAgent, month: string): boolean {
  return state.runs.some((r) => r.id.startsWith(runPrefix(agent, month)) && r.status !== "Failed")
}

// ---------- deciding what is new ----------

export interface NewRecommendation {
  id: string
  finding: AuditFinding
  /** An earlier row for the same issue that was marked as done. */
  seenBefore: string | null
}

/**
 * A finding is new when the log has no row for it, or when every row for it is Implemented or Measured (the issue came
 * back). Any other status, including one the team made up such as "Rejected", means people already know about it.
 */
export function planRecommendations(state: AuditLogState, agent: AuditAgent, findings: AuditFinding[]) {
  let next = Math.max(0, ...state.log.map((r) => Number(r.id.match(/^IL-(\d+)$/i)?.[1] ?? 0)))
  const fresh: NewRecommendation[] = []
  const unique = Array.from(new Map(findings.map((f) => [f.key, f])).values())
  for (const finding of unique) {
    const same = state.log.filter((r) => r.key === finding.key || (!r.key && r.area === agent && r.change === finding.change))
    if (same.some((r) => r.status !== "implemented" && r.status !== "measured")) continue
    next++
    fresh.push({ id: "IL-" + String(next).padStart(3, "0"), finding, seenBefore: same.at(-1)?.id || null })
  }
  return { fresh, total: unique.length, alreadyInLog: unique.length - fresh.length }
}

// ---------- writing ----------

type Cell = { userEnteredValue?: { stringValue: string } | { numberValue: number }; userEnteredFormat?: { numberFormat: { type: string; pattern: string } } }

const str = (value: string): Cell => {
  // Control characters other than line breaks are refused or shown as boxes.
  const clean = value.replace(/[\u0000-\u0009\u000b-\u001f]/g, " ").trim().slice(0, MAX_CELL_CHARS)
  return clean ? { userEnteredValue: { stringValue: clean } } : {}
}
const num = (value: number | null): Cell => (value === null ? {} : { userEnteredValue: { numberValue: value } })
const day = (at: Date): Cell => ({
  userEnteredValue: { numberValue: Math.floor(serial(at)) },
  userEnteredFormat: { numberFormat: { type: "DATE", pattern: "yyyy-mm-dd" } },
})
const moment = (at: Date): Cell => ({
  userEnteredValue: { numberValue: serial(at) },
  userEnteredFormat: { numberFormat: { type: "DATE_TIME", pattern: "yyyy-mm-dd hh:mm:ss" } },
})
const append = (sheetId: number, rows: Cell[][]) => ({
  appendCells: { sheetId, rows: rows.map((values) => ({ values })), fields: "userEnteredValue,userEnteredFormat.numberFormat" },
})

export interface RunRecord {
  agent: AuditAgent
  month: string
  startedAt: Date
  finishedAt: Date
  result: { ok: true; outcome: AuditOutcome } | { ok: false; error: string }
}

/** The requests that record one run, and what they add. */
export function buildRunRequests(state: AuditLogState, run: RunRecord) {
  const prefix = runPrefix(run.agent, run.month)
  const runId = prefix + (state.runs.filter((r) => r.id.startsWith(prefix)).length + 1)
  const outcome = run.result.ok ? run.result.outcome : null
  const { fresh, total, alreadyInLog } = planRecommendations(state, run.agent, outcome?.findings ?? [])
  const requests: Record<string, unknown>[] = []

  if (fresh.length) {
    const rows = fresh.map(({ id, finding, seenBefore }) => {
      const more = finding.urls.length - MAX_URLS
      const cells: Record<(typeof LOG_COLUMNS)[number], Cell> = {
        "Log ID": str(id),
        Date: day(run.finishedAt),
        Area: str(run.agent),
        Change: str(finding.change),
        Status: str("Recommended"),
        System: str("Website"),
        Evidence: str([...finding.urls.slice(0, MAX_URLS), ...(more > 0 ? [`and ${more} more`] : [])].join("\n")),
        "Entry type": str("Live"),
        "Logged on": day(run.finishedAt),
        Notes: str(`${finding.issue} Severity: ${finding.severity}. ${seenBefore ? `Seen again after ${seenBefore}. ` : ""}Found by audit ${runId}. Key: ${finding.key}`),
      }
      return state.logHeaders.map((name) => cells[name as keyof typeof cells] ?? {})
    })
    requests.push(append(state.logSheetId, rows))
  }

  let runsSheetId = state.runsSheetId
  if (runsSheetId === null) {
    runsSheetId = Math.max(0, ...state.usedSheetIds) + 1
    // Sheet ids are 32-bit. After the largest one, take the smallest that is free.
    if (runsSheetId > 2_147_483_647) for (runsSheetId = 1; state.usedSheetIds.includes(runsSheetId); runsSheetId++);
    requests.push({ addSheet: { properties: { sheetId: runsSheetId, title: RUNS_TAB, gridProperties: { rowCount: 200, columnCount: RUN_HEADERS.length, frozenRowCount: 1 } } } })
  }
  const issues = outcome ? Array.from(new Map(outcome.findings.map((f) => [f.key, f])).values()) : []
  const cells: Record<(typeof RUN_HEADERS)[number], Cell> = {
    "Run ID": str(runId),
    Agent: str(run.agent),
    "Started (IST)": moment(run.startedAt),
    "Finished (IST)": moment(run.finishedAt),
    Status: str(outcome?.status ?? "Failed"),
    Score: num(outcome?.score ?? null),
    "Pages checked": num(outcome?.pagesChecked ?? null),
    "Issues found": num(outcome ? total : null),
    "New recommendations": num(outcome ? fresh.length : null),
    "Already in log": num(outcome ? alreadyInLog : null),
    Issues: str(issues.map((f) => `${f.severity}: ${f.issue}`).join("\n")),
    "New log IDs": str(fresh.map((f) => f.id).join(", ")),
    "AI status": str(outcome?.aiStatus ?? ""),
    "AI suggestions": str((outcome?.aiSuggestions ?? []).join("\n")),
    Error: str(run.result.ok ? "" : run.result.error),
  }
  const runRow = RUN_HEADERS.map((name) => cells[name])
  requests.push(append(runsSheetId, state.runsEmpty ? [RUN_HEADERS.map(str), runRow] : [runRow]))

  return { requests, runId, issues: total, added: fresh.map((f) => f.id), alreadyInLog }
}
