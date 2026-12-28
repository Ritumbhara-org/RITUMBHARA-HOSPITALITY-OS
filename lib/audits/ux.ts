// The monthly UX audit runs in GitHub Actions (repo website-ux-conversion-agent), because it needs a real browser. This is
// the result it sends to POST /api/audits/ux, and how it maps to the audit log.

import { z } from "zod"
import type { AuditOutcome } from "./log-writer"

const line = (max: number) => z.string().trim().min(1).max(max)

export const uxResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    startedAt: z.iso.datetime(),
    status: z.enum(["Complete", "Partial"]),
    score: z.number().min(0).max(100).nullable(),
    pagesChecked: z.number().int().min(1).max(100),
    findings: z
      .array(
        z.object({
          check: z.string().regex(/^[A-Z0-9_]{2,60}$/), // the agent's own ID for the rule, e.g. WA_MISSING
          problem: line(500),
          detail: z.string().trim().max(1000),
          recommendation: line(1000),
          priority: z.enum(["HIGH", "MEDIUM", "LOW"]),
          urls: z.array(line(2000)).max(20),
        }),
      )
      .max(60),
    aiStatus: line(1000),
    aiSuggestions: z.array(line(1000)).max(20),
  }),
  z.object({ ok: z.literal(false), startedAt: z.iso.datetime(), error: line(500) }),
])
export type UxResult = z.infer<typeof uxResultSchema>

export function uxOutcome(result: Extract<UxResult, { ok: true }>): AuditOutcome {
  return {
    status: result.status,
    score: result.score,
    pagesChecked: result.pagesChecked,
    findings: result.findings.map((f) => ({
      key: "ux:" + f.check,
      change: f.recommendation,
      issue: f.detail ? `${f.problem} ${f.detail}` : f.problem,
      severity: f.priority.toLowerCase(),
      urls: f.urls,
    })),
    aiStatus: result.aiStatus,
    aiSuggestions: result.aiSuggestions,
  }
}
