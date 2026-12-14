import { FeedbackClient } from "@/components/feedback/feedback-client"
import { SafetyQueue, type SafetyData } from "@/components/feedback/safety-queue"
import { requireAdminPage } from "@/lib/auth/guard"
import { feedbackOverview, parseFilters } from "@/lib/feedback/queries"
import { safetyBoard } from "@/lib/safety/incidents"
import { reviewQueue } from "@/lib/safety/review"

export const dynamic = "force-dynamic"

// On its own, so the rest of the page still works if these tables cannot be read.
async function safetyData(): Promise<SafetyData> {
  try {
    const [incidents, queue] = await Promise.all([safetyBoard(), reviewQueue()])
    return { available: true, incidents, queue }
  } catch (error) {
    console.error("[Feedback page] safety data unavailable:", (error as Error)?.name)
    return { available: false, incidents: [], queue: { total: 0, messages: [] } }
  }
}

export default async function FeedbackPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage("/feedback")
  const filters = parseFilters(await searchParams)
  const [data, safety] = await Promise.all([feedbackOverview(filters), safetyData()])
  return (
    <div className="space-y-5">
      <SafetyQueue data={safety} />
      <FeedbackClient data={data} filters={filters} />
    </div>
  )
}
