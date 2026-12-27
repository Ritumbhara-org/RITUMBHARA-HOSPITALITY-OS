// The Daily Management Summary cards. Server component: nothing here is sent anywhere, it is only shown on the dashboard.

import { Suspense } from "react"
import Link from "next/link"
import { BedDouble, CalendarCheck, ClipboardList, LogOut, MessageSquareWarning, Target, type LucideIcon } from "lucide-react"
import { getNewLeads, type DailySummary } from "@/lib/dashboard/daily-summary"
import { getLang } from "@/lib/i18n/server"
import { translate, type Translator } from "@/lib/i18n/core"
import { RefreshOnReturn } from "./refresh-on-return"

const COLORS = {
  rose: "bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-400",
  emerald: "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400",
  amber: "bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400",
  blue: "bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400",
  red: "bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400",
  orange: "bg-orange-50 text-orange-600 dark:bg-orange-500/10 dark:text-orange-400",
}

export function Card({ href, title, value, lines, icon: Icon, color, muted }: {
  href: string
  title: string
  value: string
  lines: string[]
  icon: LucideIcon
  color: keyof typeof COLORS
  muted?: boolean
}) {
  return (
    <Link
      href={href}
      {...(href.startsWith("https://") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className="min-w-0 rounded-2xl border bg-card p-3.5 shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:p-4"
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <h3 className="text-xs font-medium leading-snug text-muted-foreground sm:text-sm">{title}</h3>
        <span className={`shrink-0 rounded-xl p-1.5 ${COLORS[color]}`}>
          <Icon className="h-4 w-4" aria-hidden />
        </span>
      </div>
      <p className={muted ? "text-base font-semibold text-muted-foreground" : "text-2xl font-bold tracking-tight sm:text-3xl"}>{value}</p>
      {lines.map((line) => (
        <p key={line} className="mt-1 text-xs text-muted-foreground">{line}</p>
      ))}
    </Link>
  )
}

// On its own, because the leads live in a Google Sheet: a slow or failed read must not hold up the other cards.
async function LeadsCard({ tr, now }: { tr: Translator; now: Date }) {
  const leads = await getNewLeads(now)
  const card = { href: "/leads", title: tr("New leads"), icon: Target, color: "blue" } as const
  if (!leads) return <Card {...card} value={tr("Unavailable")} lines={[tr("Could not read the leads Sheet")]} muted />
  return <Card {...card} value={String(leads.total)} lines={[tr("{n} in the last 24 hours", { n: leads.last24Hours })]} />
}

export async function DailySummarySection({ summary }: { summary: DailySummary }) {
  const lang = await getLang()
  const tr: Translator = (text, vars) => translate(lang, text, vars)
  const { generatedAt, arrivals, departures, occupancy, openComplaints, pendingTasks } = summary

  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(lang === "hi" ? "hi-IN" : "en-IN", { timeZone: "Asia/Kolkata", ...options }).format(generatedAt)

  const occupancyLines = [
    tr("{n} of {total} units booked tonight", { n: occupancy.bookedTonight, total: occupancy.units }),
    tr("In house now: {n}", { n: occupancy.inHouseNow }),
  ]
  if (occupancy.blockedUnits > 0) occupancyLines.push(tr("Blocked units not counted: {n}", { n: occupancy.blockedUnits }))

  return (
    <section aria-labelledby="daily-summary-title" className="shrink-0">
      <RefreshOnReturn />
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <h2 id="daily-summary-title" className="text-base font-semibold tracking-tight sm:text-lg">{tr("Daily Management Summary")}</h2>
        <p className="text-xs text-muted-foreground">
          {format({ weekday: "long", day: "numeric", month: "long" })} &middot; {tr("As of {time}", { time: format({ hour: "numeric", minute: "2-digit" }) })}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <Card href="/reservations" title={tr("Arrivals")} value={String(arrivals)} lines={[tr("Expected check-ins today")]} icon={CalendarCheck} color="rose" />
        <Card
          href="/reservations"
          title={tr("Departures")}
          value={String(departures.total)}
          lines={[tr("Expected check-outs today"), tr("Marked checked out: {n}", { n: departures.checkedOut })]}
          icon={LogOut}
          color="emerald"
        />
        <Card href="/units" title={tr("Occupancy")} value={occupancy.percent === null ? "—" : `${occupancy.percent}%`} lines={occupancyLines} icon={BedDouble} color="amber" />
        <Suspense fallback={<Card href="/leads" title={tr("New leads")} value="…" lines={[tr("Loading leads")]} icon={Target} color="blue" muted />}>
          <LeadsCard tr={tr} now={generatedAt} />
        </Suspense>
        <Card href="/operations" title={tr("Open complaints")} value={String(openComplaints)} lines={[tr("Not resolved yet")]} icon={MessageSquareWarning} color="red" />
        <Card
          href="/operations"
          title={tr("Pending tasks")}
          value={String(pendingTasks.total)}
          lines={[
            tr("Tickets: {n} ({overdue} overdue)", { n: pendingTasks.tickets.total, overdue: pendingTasks.tickets.overdue }),
            tr("Cleaning: {n} ({overdue} overdue)", { n: pendingTasks.cleaning.total, overdue: pendingTasks.cleaning.overdue }),
          ]}
          icon={ClipboardList}
          color="orange"
        />
      </div>
    </section>
  )
}
