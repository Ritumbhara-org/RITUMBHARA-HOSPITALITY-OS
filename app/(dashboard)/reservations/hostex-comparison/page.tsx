import type { Metadata } from "next"
import { ComparisonReport } from "@/components/reconcile/comparison-report"
import { requireAdminPage } from "@/lib/auth/guard"
import { missingSettings, runComparison, showsInventedData } from "@/lib/reconcile/run"

export const dynamic = "force-dynamic"
export const maxDuration = 60
export const metadata: Metadata = { title: "Compare with Hostex", robots: { index: false, follow: false } }

const PATH = "/reservations/hostex-comparison"

// Read-only. Opening the page reads nothing from Hostex; "Run comparison" does, and stores nothing.
export default async function HostexComparisonPage({ searchParams }: { searchParams: Promise<{ run?: string | string[] }> }) {
  await requireAdminPage(PATH)
  const run = (await searchParams).run === "1"
  const invented = showsInventedData()
  const missing = invented ? [] : missingSettings()
  const result = run && missing.length === 0 ? await runComparison() : null
  return <ComparisonReport invented={invented} action={PATH} missing={missing} result={result} />
}
