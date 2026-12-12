import { FeedbackClient } from "@/components/feedback/feedback-client"
import { requireAdminPage } from "@/lib/auth/guard"
import { feedbackOverview, parseFilters } from "@/lib/feedback/queries"

export const dynamic = "force-dynamic"

export default async function FeedbackPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage("/feedback")
  const filters = parseFilters(await searchParams)
  const data = await feedbackOverview(filters)
  return <FeedbackClient data={data} filters={filters} />
}
