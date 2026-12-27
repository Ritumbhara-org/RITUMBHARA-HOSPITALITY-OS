// Implementation Log numbers for the dashboard. SERVER-ONLY and READ-ONLY.
//
// The log is its own Google Sheet (IMPLEMENTATION_LOG_SHEET_ID), kept apart from the leads Sheet because that one holds
// guest phone numbers. The leads service account needs Viewer access to it, and only a read-only scope is asked for.

import { createWorkloadIdentityTokenSource, readWorkloadIdentityConfig, SHEETS_READONLY_SCOPE, type TokenSourceDeps } from "@/lib/leads/google-auth"
import { createGoogleSheetsApi, type Grid } from "@/lib/leads/google-sheets"
import { parseSheetId } from "@/lib/leads/service"

export const LOG_TAB = "Implementation Log"
export const LOG_STATUSES = ["Recommended", "Approved", "Implemented", "Measured"] as const
export type LogStatus = (typeof LOG_STATUSES)[number]
const NEEDED_COLUMNS = ["Date", "Change", "Status", "Entry type"]

export type ImplementationLog =
  | {
      ok: true
      counts: Record<LogStatus, number>
      unknownStatus: number
      retrospective: number // entries added later from records, not when the change was made
      latest: { date: string; change: string } | null // the newest change that is live
      sheetUrl: string
    }
  | { ok: false; reason: "not_configured" | "failed" }

/** Throws when a needed column is missing: the counts would be wrong, not zero. */
export function summariseLog(rows: Grid): Omit<Extract<ImplementationLog, { ok: true }>, "ok" | "sheetUrl"> {
  const headers = (rows[0] ?? []).map((h) => String(h).trim())
  const columns = NEEDED_COLUMNS.map((name) => headers.indexOf(name))
  if (columns.includes(-1)) throw new Error("missing column")

  const counts: Record<LogStatus, number> = { Recommended: 0, Approved: 0, Implemented: 0, Measured: 0 }
  let unknownStatus = 0
  let retrospective = 0
  let latest: { date: string; change: string } | null = null
  for (const row of rows.slice(1)) {
    const [date, change, statusText, type] = columns.map((c) => String(row[c] ?? "").trim())
    if (!change) continue
    const status = LOG_STATUSES.find((s) => s.toLowerCase() === statusText.toLowerCase())
    if (status) counts[status]++
    else unknownStatus++
    if (type.toLowerCase() === "retrospective") retrospective++
    const live = status === "Implemented" || status === "Measured"
    if (live && /^\d{4}-\d{2}-\d{2}$/.test(date) && (!latest || date > latest.date)) latest = { date, change }
  }
  return { counts, unknownStatus, retrospective, latest }
}

export interface LogDeps {
  env?: Record<string, string | undefined>
  // Tests only: stand-ins for Google sign-in and for the network.
  auth?: Pick<TokenSourceDeps, "getSubjectToken" | "createClient">
  fetchImpl?: typeof fetch
}

export async function getImplementationLog(deps: LogDeps = {}): Promise<ImplementationLog> {
  const env = deps.env ?? process.env
  const spreadsheetId = parseSheetId(env.IMPLEMENTATION_LOG_SHEET_ID)
  const wif = readWorkloadIdentityConfig(env)
  if (!spreadsheetId || !wif.ok) return { ok: false, reason: "not_configured" }

  try {
    const api = createGoogleSheetsApi({
      spreadsheetId,
      tokenSource: createWorkloadIdentityTokenSource(wif.config, {
        ...deps.auth,
        scope: SHEETS_READONLY_SCOPE,
        log: (event, detail) => console.error("[dashboard] implementation log " + event, detail),
      }),
      fetchImpl: deps.fetchImpl,
    })
    const [rows] = await api.batchGet(["'" + LOG_TAB + "'"], "FORMATTED_VALUE")
    return { ok: true, ...summariseLog(rows), sheetUrl: "https://docs.google.com/spreadsheets/d/" + spreadsheetId + "/edit" }
  } catch (error) {
    console.error("[dashboard] implementation log unavailable", { name: (error as Error)?.name, status: (error as { status?: number })?.status })
    return { ok: false, reason: "failed" }
  }
}
