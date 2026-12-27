// Website traffic, guest feedback and the Implementation Log, under the Daily Management Summary. Server component.
// Each card loads on its own: a slow or failed source shows "Unavailable" and never holds up the rest of the page.

import { Suspense } from "react"
import { Globe, ListChecks, Star } from "lucide-react"
import { getFeedbackMetrics } from "@/lib/dashboard/feedback-metrics"
import { getImplementationLog } from "@/lib/dashboard/implementation-log"
import { getWebsiteTraffic } from "@/lib/dashboard/website-traffic"
import { getLang } from "@/lib/i18n/server"
import { translate, type Translator } from "@/lib/i18n/core"
import { Card } from "./daily-summary"

const ANALYTICS_URL = "https://analytics.google.com/"

async function TrafficCard({ tr }: { tr: Translator }) {
  const traffic = await getWebsiteTraffic()
  const card = { href: ANALYTICS_URL, title: tr("Website visitors"), icon: Globe, color: "emerald" } as const
  if (!traffic.ok) {
    return <Card {...card} value={tr("Unavailable")} lines={[tr(traffic.reason === "not_configured" ? "Google Analytics is not connected yet" : "Could not read Google Analytics")]} muted />
  }
  const { current, previous, sources } = traffic
  const n = (value: number) => value.toLocaleString("en-IN")
  const lines = [tr("Last 7 days, up to yesterday")]
  if (previous) lines.push(tr("Previous 7 days: {n}", { n: n(previous.visitors) }))
  if (!current) return <Card {...card} value={tr("No visits recorded")} lines={lines} muted />
  lines.push([tr("Sessions: {n}", { n: n(current.sessions) }), tr("Page views: {n}", { n: n(current.pageViews) })].join(" · "))
  if (sources.length) lines.push(tr("Top sources: {list}", { list: sources.map((s) => `${s.name} ${n(s.sessions)}`).join(", ") }))
  return <Card {...card} value={n(current.visitors)} lines={lines} />
}

async function FeedbackCard({ tr }: { tr: Translator }) {
  const feedback = await getFeedbackMetrics()
  const card = { href: "/feedback", title: tr("Guest feedback"), icon: Star, color: "amber" } as const
  if (!feedback) return <Card {...card} value={tr("Unavailable")} lines={[tr("Could not read guest feedback")]} muted />
  const lines = [
    tr("Total received"),
    [tr("Positive: {n}", { n: feedback.positive }), tr("Neutral: {n}", { n: feedback.neutral }), tr("Negative: {n}", { n: feedback.negative })].join(" · "),
  ]
  if (feedback.unsorted > 0) lines.push(tr("Not sorted yet: {n}", { n: feedback.unsorted }))
  lines.push(tr("To review: {n}", { n: feedback.toReview }))
  return <Card {...card} value={String(feedback.total)} lines={lines} />
}

async function LogCard({ tr }: { tr: Translator }) {
  const log = await getImplementationLog()
  const card = { title: tr("Changes implemented"), icon: ListChecks, color: "blue" } as const
  if (!log.ok) {
    return <Card {...card} href="/dashboard" value={tr("Unavailable")} lines={[tr(log.reason === "not_configured" ? "Implementation Log is not connected yet" : "Could not read the Implementation Log")]} muted />
  }
  const { counts, unknownStatus, retrospective, latest } = log
  const lines = [[tr("Recommended: {n}", { n: counts.Recommended }), tr("Approved: {n}", { n: counts.Approved }), tr("Measured: {n}", { n: counts.Measured })].join(" · ")]
  if (unknownStatus > 0) lines.push(tr("Status not recognised: {n}", { n: unknownStatus }))
  if (retrospective > 0) lines.push(tr("Added later from records: {n}", { n: retrospective }))
  if (latest) lines.push(tr("Latest: {change}", { change: latest.change }))
  // A measured change has been implemented too.
  return <Card {...card} href={log.sheetUrl} value={String(counts.Implemented + counts.Measured)} lines={lines} />
}

export async function GrowthSection() {
  const lang = await getLang()
  const tr: Translator = (text, vars) => translate(lang, text, vars)
  const loading = { value: "…", muted: true } as const
  return (
    <section aria-labelledby="growth-title" className="shrink-0">
      <h2 id="growth-title" className="mb-3 text-base font-semibold tracking-tight sm:text-lg">{tr("Website, feedback and implementation")}</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Suspense fallback={<Card {...loading} href={ANALYTICS_URL} title={tr("Website visitors")} lines={[tr("Loading website traffic")]} icon={Globe} color="emerald" />}>
          <TrafficCard tr={tr} />
        </Suspense>
        <Suspense fallback={<Card {...loading} href="/feedback" title={tr("Guest feedback")} lines={[tr("Loading feedback")]} icon={Star} color="amber" />}>
          <FeedbackCard tr={tr} />
        </Suspense>
        <Suspense fallback={<Card {...loading} href="/dashboard" title={tr("Changes implemented")} lines={[tr("Loading Implementation Log")]} icon={ListChecks} color="blue" />}>
          <LogCard tr={tr} />
        </Suspense>
      </div>
    </section>
  )
}
