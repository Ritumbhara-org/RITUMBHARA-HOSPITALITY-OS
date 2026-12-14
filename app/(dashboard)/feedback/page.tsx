import { FeedbackClient } from "@/components/feedback/feedback-client"
import { SafetyQueue, type SafetyData } from "@/components/feedback/safety-queue"
import { requireAdminPage } from "@/lib/auth/guard"
import { feedbackOverview, parseFilters } from "@/lib/feedback/queries"
import { safetyBoard } from "@/lib/safety/incidents"
import { reviewQueue } from "@/lib/safety/review"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>

// On its own, so the rest of the page still works if these tables cannot be read.
async function safetyData(search: Search): Promise<SafetyData> {
  const one = (key: string) => (Array.isArray(search[key]) ? search[key]?.[0] : (search[key] as string | undefined))
  try {
    const [incidents, queue] = await Promise.all([
      safetyBoard({ view: one("safety") === "resolved" ? "resolved" : "open", page: Number(one("alerts")) || 1 }),
      reviewQueue({ page: Number(one("review")) || 1 }),
    ])
    return { available: true, incidents, queue }
  } catch (error) {
    console.error("[Feedback page] safety data unavailable:", (error as Error)?.name)
    return { available: false, incidents: { view: "open", page: 1, pages: 1, total: 0, unacknowledged: 0, items: [] }, queue: { total: 0, page: 1, pages: 1, messages: [] } }
  }
}

export default async function FeedbackPage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireAdminPage("/feedback")
  const search = await searchParams
  const filters = parseFilters(search)
  const [data, safety] = await Promise.all([feedbackOverview(filters), safetyData(search)])
  return (
    <div className="space-y-5">
      <SafetyQueue data={safety} />
      <FeedbackClient data={data} filters={filters} />
    </div>
  )
}
