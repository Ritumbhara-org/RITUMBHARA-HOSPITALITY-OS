import { Suspense } from "react"
import { AnalyticsFilters } from "@/components/analytics/filters"
import { AnalyticsView } from "@/components/analytics/analytics-view"
import { requireAdminPage } from "@/lib/auth/guard"
import { PERIODS, type Period } from "@/lib/analytics/metrics"
import { buildReport } from "@/lib/analytics/report"
import { isDate } from "@/lib/hostex/calendar-plan"
import { translate } from "@/lib/i18n/core"
import { getLang } from "@/lib/i18n/server"

export const metadata = {
  title: "Analytics | Ritumbhara Hospitality OS",
  description: "Occupancy, ADR, RevPAR, channels, booking patterns and nights on the books.",
}
export const maxDuration = 60

type Params = Record<string, string | string[] | undefined>

async function Report({ params }: { params: Params }) {
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "")
  const [from, to] = [one("from"), one("to")]
  const custom = isDate(from) && isDate(to) && from <= to ? { start: from, end: to } : undefined
  const asked = one("period") as Period
  const period: Period = PERIODS.includes(asked) && (asked !== "custom" || custom) ? asked : "last30"
  const report = await buildReport({ period, custom, propertyId: one("property") || null }).catch((e) => {
    console.error("[analytics]", e instanceof Error ? e.message.slice(0, 300) : e)
    return null
  })
  if (!report) {
    const lang = await getLang()
    return <p role="alert" className="rounded-xl border border-destructive/40 p-4 text-sm text-destructive">{translate(lang, "Analytics are unavailable right now. Reload the page to try again.")}</p>
  }
  return (
    <>
      <AnalyticsFilters period={period} property={one("property")} properties={report.properties} range={report.range} today={report.today} />
      <AnalyticsView report={report} />
    </>
  )
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage("/analytics")
  const [params, lang] = await Promise.all([searchParams, getLang()])
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-5 pb-6">
      <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{translate(lang, "Analytics")}</h1>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-muted" aria-busy="true" />}>
        <Report params={params} />
      </Suspense>
    </div>
  )
}
