// Guest feedback numbers for the dashboard. SERVER-ONLY and READ-ONLY.
// The same counts as the top of the /feedback page, so the two always agree.

import type { PrismaClient } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { NEEDS_REVIEW } from "@/lib/feedback/queries"

export interface FeedbackMetrics {
  total: number
  positive: number
  neutral: number
  negative: number
  unsorted: number // received, but its sentiment is not known yet
  toReview: number
}

/** null when the feedback cannot be read, so a problem never shows as zero. */
export async function getFeedbackMetrics(db: Pick<PrismaClient, "feedback"> = prisma): Promise<FeedbackMetrics | null> {
  try {
    const [bySentiment, toReview] = await Promise.all([
      db.feedback.groupBy({ by: ["sentiment"], _count: { _all: true } }),
      db.feedback.count({ where: NEEDS_REVIEW }),
    ])
    const count = (sentiment: string | null) => bySentiment.find((r) => r.sentiment === sentiment)?._count._all ?? 0
    return {
      total: bySentiment.reduce((sum, r) => sum + r._count._all, 0),
      positive: count("POSITIVE"),
      neutral: count("NEUTRAL"),
      negative: count("NEGATIVE"),
      unsorted: count(null),
      toReview,
    }
  } catch (error) {
    console.error("[dashboard] feedback unavailable", (error as Error)?.name)
    return null
  }
}
