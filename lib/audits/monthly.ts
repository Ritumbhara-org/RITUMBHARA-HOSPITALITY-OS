// Runs a website audit once a month and records it. SERVER-ONLY.
//
// Both agents are called on the 1st, 2nd and 3rd: SEO by Vercel Cron, UX by GitHub Actions (app/api/audits/ux). The Audit
// Runs tab decides whether the month is done, so the 2nd and 3rd are retries that normally do nothing. MessageClaim rows
// are the locks: one per agent, and one so that two agents never add rows at the same time. Every attempt is written to
// SyncLog, and a failed one alerts the admin.

import { prisma } from "@/lib/prisma"
import { createWorkloadIdentityTokenSource, readWorkloadIdentityConfig } from "@/lib/leads/google-auth"
import { createGoogleSheetsApi, SheetsRequestError, type SheetsApi } from "@/lib/leads/google-sheets"
import { parseSheetId } from "@/lib/leads/service"
import { auditFailed } from "@/lib/notifications/builders"
import { notifyAdmin } from "@/lib/notifications/service"
import { isSeoAuditError } from "@/lib/seo/errors"
import { AuditError, auditMonth, buildRunRequests, isMonthDone, readAuditLog, type AuditAgent, type AuditOutcome, type RunRecord } from "./log-writer"

const LOCK_EXPIRES_MS = 15 * 60 * 1000 // longer than any run can last; only a crashed run leaves its lock behind
const SHEET_LOCK = "monthly_audit:sheet"
const SHEET_LOCK_TRIES = 20

export type MonthlyAuditResult =
  | { status: "done"; month: string; runId: string; outcome: AuditOutcome["status"]; score: number | null; issues: number; added: string[]; alreadyInLog: number }
  | { status: "already_done" | "busy"; month: string }
  | { status: "failed"; month: string; error: string }

export interface MonthlyAuditDeps {
  env?: Record<string, string | undefined>
  now?: () => Date
  /** When the audit itself began, if that was before this call. */
  startedAt?: Date
  /** Tests only: a stand-in for the Google Sheet, and the pause between tries for the Sheet lock. */
  api?: SheetsApi
  waitMs?: number
}

function sheetFromEnv(env: Record<string, string | undefined>): SheetsApi {
  const spreadsheetId = parseSheetId(env.IMPLEMENTATION_LOG_SHEET_ID)
  const wif = readWorkloadIdentityConfig(env)
  if (!spreadsheetId || !wif.ok) throw new AuditError("The Implementation Log Sheet is not connected to the OS.")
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
  if (error instanceof SheetsRequestError || error instanceof AuditError || isSeoAuditError(error)) return error.message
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

const releaseLock = (key: string, takenAt: Date) => prisma.messageClaim.deleteMany({ where: { key, createdAt: takenAt } }).catch(() => {})

/** Whether this month's audit is already recorded. */
export async function monthlyAuditStatus(agent: AuditAgent, deps: MonthlyAuditDeps = {}): Promise<{ month: string; done: boolean }> {
  const month = auditMonth((deps.now ?? (() => new Date()))())
  return { month, done: isMonthDone(await readAuditLog(deps.api ?? sheetFromEnv(deps.env ?? process.env)), agent, month) }
}

/** Whether this very run was already recorded as failed: the job sends its report again when our answer got lost. */
export async function isFailureRecorded(agent: AuditAgent, startedAt: Date): Promise<boolean> {
  return (await prisma.syncLog.findFirst({ where: { source: `${agent}_AUDIT`, startedAt, status: "FAILED" }, select: { id: true } })) !== null
}

export async function runMonthlyAudit(agent: AuditAgent, audit: () => Promise<AuditOutcome>, deps: MonthlyAuditDeps = {}): Promise<MonthlyAuditResult> {
  const clock = deps.now ?? (() => new Date())
  const startedAt = clock()
  const month = auditMonth(startedAt)
  const auditStartedAt = deps.startedAt ?? startedAt
  const lock = `monthly_audit:${agent}`
  if (!(await takeLock(lock, startedAt))) return { status: "busy", month }

  // The log is read again right before writing: someone may have edited it while the audit ran, and the new Log IDs
  // must follow the last one.
  const save = async (api: SheetsApi, result: RunRecord["result"]) => {
    for (let tries = 1; ; tries++) {
      const takenAt = clock()
      if (await takeLock(SHEET_LOCK, takenAt)) {
        try {
          const plan = buildRunRequests(await readAuditLog(api), { agent, month, startedAt: auditStartedAt, finishedAt: takenAt, result })
          await api.applyRequests(plan.requests)
          return plan
        } finally {
          await releaseLock(SHEET_LOCK, takenAt)
        }
      }
      if (tries === SHEET_LOCK_TRIES) throw new AuditError("Another audit was still saving its results.")
      await new Promise((resolve) => setTimeout(resolve, deps.waitMs ?? 1000))
    }
  }

  let syncLogId: string | null = null
  try {
    let api: SheetsApi | null = null
    let sheetWorks = false
    try {
      api = deps.api ?? sheetFromEnv(deps.env ?? process.env)
      if (isMonthDone(await readAuditLog(api), agent, month)) return { status: "already_done", month }
      sheetWorks = true

      syncLogId = (await prisma.syncLog.create({ data: { status: "PARTIAL", source: `${agent}_AUDIT`, startedAt: auditStartedAt } })).id
      const outcome = await audit()

      sheetWorks = false
      const plan = await save(api, { ok: true, outcome })

      await prisma.syncLog
        .update({
          where: { id: syncLogId },
          data: {
            completedAt: clock(),
            status: outcome.status === "Complete" ? "SUCCESS" : "PARTIAL",
            recordsProcessed: plan.issues,
            recordsCreated: plan.added.length,
            error: outcome.status === "Partial" ? `Pages checked: ${outcome.pagesChecked}. AI ${outcome.aiStatus}`.slice(0, 2000) : null,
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
          await save(api, { ok: false, error: message })
        } catch {
          console.error("[monthly-audit] the failed run could not be written to the Sheet")
        }
      }
      const failed = { completedAt: clock(), status: "FAILED" as const, error: message }
      await (syncLogId
        ? prisma.syncLog.update({ where: { id: syncLogId }, data: failed })
        : prisma.syncLog.create({ data: { ...failed, source: `${agent}_AUDIT`, startedAt: auditStartedAt } })
      ).catch(() => {})
      await notifyAdmin(auditFailed({ agent, month, error: message }))
      return { status: "failed", month, error: message }
    }
  } finally {
    await releaseLock(lock, startedAt)
  }
}
