// Runs the existing SEO audit (lib/seo) and puts its result in the shape the audit log stores. SERVER-ONLY.

import { runSeoAudit } from "@/lib/seo/audit"
import type { SeoAuditResult } from "@/lib/seo/types"
import type { AuditOutcome } from "./log-writer"

export const WEBSITE_URL = "https://www.ritumbhara.com/"
const MAX_SUGGESTIONS = 8

export function seoOutcome(result: SeoAuditResult): AuditOutcome {
  const pagesOk = result.pagesCrawled.filter((p) => p.ok).length
  const suggestions = result.ai.data?.prioritizedRecommendations ?? []
  return {
    status: result.ai.status === "ok" && pagesOk === result.pagesCrawled.length ? "Complete" : "Partial",
    score: result.score,
    pagesChecked: pagesOk,
    findings: result.issues.map((issue) => ({
      key: "seo:" + issue.id,
      change: issue.fix,
      issue: `Check failed: ${issue.title}${issue.detail ? ` (${issue.detail})` : ""}.`,
      severity: issue.severity,
      urls: issue.affectedUrls,
    })),
    aiStatus: result.ai.message ? `${result.ai.status}: ${result.ai.message}` : result.ai.status,
    aiSuggestions: [...suggestions]
      .sort((a, b) => b.priorityScore - a.priorityScore)
      .slice(0, MAX_SUGGESTIONS)
      .map((s) => `${s.title}: ${s.description}`),
  }
}

export const runWebsiteSeoAudit = async (): Promise<AuditOutcome> => seoOutcome(await runSeoAudit(WEBSITE_URL))
