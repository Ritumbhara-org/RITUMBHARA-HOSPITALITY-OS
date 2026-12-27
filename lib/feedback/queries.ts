// Reads for the Feedback page. SERVER-ONLY.

import { prisma } from "@/lib/prisma"
import { ANSWER_SELECT, isVerifiedAnswer } from "./answered"
import { ISSUE_TYPES, SENTIMENTS } from "./classify"
import { feedbackConfig } from "./config"
import { requestDisplayStatus } from "./delivery"
import { resendConfigured } from "@/lib/inbox/email-send"

export interface FeedbackFilters {
  sentiment?: string
  issue?: string
  complaint?: string
  review?: string
  property?: string
  id?: string
}

export const PAGE_SIZE = 100

/** Only known values reach the query. */
export function parseFilters(params: Record<string, string | string[] | undefined>): FeedbackFilters {
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "")
  return {
    sentiment: (SENTIMENTS as readonly string[]).includes(one("sentiment")) ? one("sentiment") : undefined,
    issue: (ISSUE_TYPES as readonly string[]).includes(one("issue")) ? one("issue") : undefined,
    complaint: ["yes", "no"].includes(one("complaint")) ? one("complaint") : undefined,
    review: one("review") === "needed" ? "needed" : undefined,
    property: one("property") || undefined,
    id: one("id") || undefined,
  }
}

const include = {
  guest: { select: { name: true, phone: true } },
  property: { select: { name: true } },
  reservation: { select: { id: true, checkIn: true, checkOut: true, unit: { select: { name: true } } } },
  ticket: { select: { id: true, status: true, priority: true } },
  updates: { orderBy: { sequence: "asc" } },
} as const

export const NEEDS_REVIEW = { reviewReasons: { isEmpty: false }, reviewedAt: null }

export async function feedbackOverview(f: FeedbackFilters) {
  const scope = f.property ? { propertyId: f.property } : {}
  const where = {
    ...scope,
    ...(f.sentiment ? { sentiment: f.sentiment as never } : {}),
    ...(f.issue ? { issueTypes: { has: f.issue } } : {}),
    ...(f.complaint ? { isComplaint: f.complaint === "yes" } : {}),
    ...(f.review ? NEEDS_REVIEW : {}),
  }
  const [total, bySentiment, complaints, waiting, toReview, items, selected, requests, requestCounts, optOuts, properties] = await Promise.all([
    prisma.feedback.count({ where: scope }),
    prisma.feedback.groupBy({ by: ["sentiment"], where: scope, _count: { _all: true } }),
    prisma.feedback.count({ where: { ...scope, isComplaint: true } }),
    prisma.feedback.count({ where: { ...scope, classifyStatus: { not: "DONE" } } }),
    prisma.feedback.count({ where: { ...scope, ...NEEDS_REVIEW } }),
    prisma.feedback.findMany({ where, include, orderBy: { createdAt: "desc" }, take: PAGE_SIZE }),
    f.id ? prisma.feedback.findUnique({ where: { id: f.id }, include }) : Promise.resolve(null),
    prisma.feedbackRequest.findMany({
      where: scope,
      include: {
        guest: { select: { name: true } },
        property: { select: { name: true } },
        sends: { select: { sequence: true, deliveryStatus: true } },
        reservation: { select: { feedback: { select: ANSWER_SELECT } } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    prisma.feedbackRequest.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
    prisma.guestMessagingPreference.findMany({ where: { feedbackOptOut: true }, orderBy: { optedOutAt: "desc" }, take: 100 }),
    prisma.property.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ])

  const sentiment = { POSITIVE: 0, NEUTRAL: 0, NEGATIVE: 0 }
  for (const row of bySentiment) if (row.sentiment) sentiment[row.sentiment as keyof typeof sentiment] = row._count._all

  // "Waiting" is split by whether the message is known to have arrived.
  const counts = Object.fromEntries(requestCounts.map((r: { status: string; _count: { _all: number } }) => [r.status, r._count._all])) as Record<string, number>
  if (counts.AWAITING) {
    const awaiting = await prisma.feedbackRequest.findMany({
      where: { ...scope, status: "AWAITING" },
      select: { status: true, shareRequestedAt: true, sends: { select: { sequence: true, deliveryStatus: true } } },
    })
    const unconfirmed = awaiting.filter((r) => requestDisplayStatus(r) === "UNCONFIRMED").length
    counts.AWAITING -= unconfirmed
    if (!counts.AWAITING) delete counts.AWAITING
    if (unconfirmed) counts.UNCONFIRMED = unconfirmed
  }

  const config = feedbackConfig()
  const setup: string[] = []
  if (!config.switchedOn) setup.push("FEEDBACK_ENABLED")
  setup.push(...config.problems)
  if (!config.teamEmail) setup.push("FEEDBACK_TEAM_EMAIL")
  if (!resendConfigured()) setup.push("RESEND_API_KEY, INBOX_FROM_EMAIL")

  return {
    totals: { total, ...sentiment, complaints, waiting, toReview },
    items,
    selected,
    requests: requests.map(({ reservation, ...r }) => ({
      ...r,
      displayStatus: requestDisplayStatus(r),
      unverifiedWeb: !!reservation?.feedback && !isVerifiedAnswer(reservation.feedback),
    })),
    requestCounts: counts,
    optOuts,
    properties,
    setup,
  }
}

export type FeedbackOverview = Awaited<ReturnType<typeof feedbackOverview>>
