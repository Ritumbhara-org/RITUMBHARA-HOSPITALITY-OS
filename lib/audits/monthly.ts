// Runs a website audit once a month and records it. SERVER-ONLY.
//
// The cron job calls this on the 1st, 2nd and 3rd. The Audit Runs tab decides whether the month is done, so the 2nd and
// 3rd are retries that normally do nothing. A MessageClaim row is the lock that stops two runs at the same time. Every
// attempt is written to SyncLog, and a failed one alerts the admin.

import { prisma } from "@/lib/prisma"
import { createWorkloadIdentityTokenSource, readWorkloadIdentityConfig } from "@/lib/leads/google-auth"
import { createGoogleSheetsApi, SheetsRequestError, type SheetsApi } from "@/lib/leads/google-sheets"
import { parseSheetId } from "@/lib/leads/service"
import { auditFailed } from "@/lib/notifications/builders"
import { notifyAdmin } from "@/lib/notifications/service"
import { isSeoAuditError } from "@/lib/seo/errors"
import { AuditLogError, auditMonth, buildRunRequests, isMonthDone, readAuditLog, type AuditAgent, type AuditOutcome } from "./log-writer"

const LOCK_EXPIRES_MS = 15 * 60 * 1000 // longer than any run can last; only a crashed run leaves its lock behind

export type MonthlyAuditResult =
  | { status: "done"; month: string; runId: string; outcome: AuditOutcome["status"]; score: number | null; issues: number; added: string[]; alreadyInLog: number }
  | { status: "already_done" | "busy"; month: string }
  | { status: "failed"; month: string; error: string }

export interface MonthlyAuditDeps {
  env?: Record<string, string | undefined>
  now?: () => Date
  /** Tests only: a stand-in for the Google Sheet. */
  api?: SheetsApi
}

function sheetFromEnv(env: Record<string, string | undefined>): SheetsApi {
  const spreadsheetId = parseSheetId(env.IMPLEMENTATION_LOG_SHEET_ID)
  const wif = readWorkloadIdentityConfig(env)
  if (!spreadsheetId || !wif.ok) throw new AuditLogError("The Implementation Log Sheet is not connected to the OS.")
  return createGoogleSheetsApi({
    spreadsheetId,
    tokenSource: createWorkloadIdentityTokenSource(wif.config, { log: (event, detail) => console.error("[monthly-audit] " + event, detail) }),
  })
}

/** What the admin may see. Anything unexpected stays in the server log. */
function safeMessage(error: unknown): string {
  if (error instanceof SheetsRequestError && error.status === 403) {
    return "Google refused access to the Implementation Log Sheet. The OS service account needs Editor access to it."
  }
  if (error instanceof SheetsRequestError || error instanceof AuditLogError || isSeoAuditError(error)) return error.message
  return "The audit stopped because of an unexpected error. The server log has the details."
}

async function takeLock(key: string, now: Date): Promise<boolean> {
  await prisma.messageClaim.deleteMany({ where: { key, createdAt: { lt: new Date(now.getTime() - LOCK_EXPIRES_MS) } } })
  try {
    await prisma.messageClaim.create({ data: { key, createdAt: now } })
    return true
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return false
    throw error
  }
}

export async function runMonthlyAudit(agent: AuditAgent, audit: () => Promise<AuditOutcome>, deps: MonthlyAuditDeps = {}): Promise<MonthlyAuditResult> {
  const clock = deps.now ?? (() => new Date())
  const startedAt = clock()
  const month = auditMonth(startedAt)
  const lock = `monthly_audit:${agent}`
  if (!(await takeLock(lock, startedAt))) return { status: "busy", month }

  let syncLogId: string | null = null
  try {
    let api: SheetsApi | null = null
    let sheetWorks = false
    try {
      api = deps.api ?? sheetFromEnv(deps.env ?? process.env)
      if (isMonthDone(await readAuditLog(api), agent, month)) return { status: "already_done", month }
      sheetWorks = true

      syncLogId = (await prisma.syncLog.create({ data: { status: "PARTIAL", source: `${agent}_AUDIT`, startedAt } })).id
      const outcome = await audit()

      // Read again: someone may have edited the log while the audit ran.
      sheetWorks = false
      const plan = buildRunRequests(await readAuditLog(api), { agent, month, startedAt, finishedAt: clock(), result: { ok: true, outcome } })
      await api.applyRequests(plan.requests)

      await prisma.syncLog
        .update({
          where: { id: syncLogId },
          data: {
            completedAt: clock(),
            status: outcome.status === "Complete" ? "SUCCESS" : "PARTIAL",
            recordsProcessed: plan.issues,
            recordsCreated: plan.added.length,
            error: outcome.status === "Partial" ? `AI ${outcome.aiStatus}. Pages checked: ${outcome.pagesChecked}.`.slice(0, 2000) : null,
          },
        })
        // The results are saved in the Sheet, so this must not turn the run into a failure.
        .catch((error) => console.error("[monthly-audit] could not finish the SyncLog row", (error as Error)?.name))
      return { status: "done", month, runId: plan.runId, outcome: outcome.status, score: outcome.score, issues: plan.issues, added: plan.added, alreadyInLog: plan.alreadyInLog }
    } catch (error) {
      const message = safeMessage(error)
      console.error(`[monthly-audit] ${agent} ${month} failed:`, error instanceof SheetsRequestError ? error.message : error)

      // Record the failure in the Sheet too, unless the Sheet is what failed.
      if (api && sheetWorks) {
        try {
          const plan = buildRunRequests(await readAuditLog(api), { agent, month, startedAt, finishedAt: clock(), result: { ok: false, error: message } })
          await api.applyRequests(plan.requests)
        } catch {
          console.error("[monthly-audit] the failed run could not be written to the Sheet")
        }
      }
      const failed = { completedAt: clock(), status: "FAILED" as const, error: message }
      await (syncLogId
        ? prisma.syncLog.update({ where: { id: syncLogId }, data: failed })
        : prisma.syncLog.create({ data: { ...failed, source: `${agent}_AUDIT`, startedAt } })
      ).catch(() => {})
      await notifyAdmin(auditFailed({ agent, month, error: message }))
      return { status: "failed", month, error: message }
    }
  } finally {
    await prisma.messageClaim.deleteMany({ where: { key: lock, createdAt: startedAt } }).catch(() => {})
  }
}
