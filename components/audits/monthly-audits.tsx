// The monthly SEO or UX audit: latest result, open recommendations and every past run. Server components, so nothing here
// needs JavaScript in the browser. The findings are shown in the language they were written in (English).

import { Suspense, type ReactNode } from "react"
import { AlertCircle, CalendarClock, ChevronDown, ExternalLink, Info, Lightbulb } from "lucide-react"
import { getAuditHistory, implementationLogUrl, type AuditHistory, type AuditIssue, type AuditRun, type Severity } from "@/lib/audits/history"
import type { AuditAgent } from "@/lib/audits/log-writer"
import { translate, type Lang, type Translator } from "@/lib/i18n/core"
import { getLang } from "@/lib/i18n/server"

const SEVERITY_STYLE: Record<Severity, string> = {
  critical: "bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30",
  high: "bg-orange-500/10 text-orange-700 dark:text-orange-400 border-orange-500/30",
  medium: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30",
  low: "bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/30",
}
const STATUS_STYLE: Record<AuditRun["status"], string> = {
  Complete: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  Partial: SEVERITY_STYLE.medium,
  Failed: SEVERITY_STYLE.critical,
}
const UNAVAILABLE: Record<Extract<AuditHistory, { ok: false }>["reason"], string> = {
  not_configured: "Implementation Log is not connected yet",
  no_access: "The OS cannot open the Implementation Log. Check that it is still shared with the OS service account.",
  changed: "A tab or column in the Implementation Log was renamed or removed, so the audits cannot be shown.",
  unreachable: "Could not reach the Implementation Log. Please try again in a few minutes.",
}

function Badge({ className, children }: { className: string; children: ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${className}`}>{children}</span>
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-sm">
      <h3 className="flex items-center gap-2 border-b border-border/40 bg-muted/20 p-4 text-sm font-semibold">
        <span className="h-1.5 w-1.5 rounded-full bg-violet-500" aria-hidden />
        {title}
        {count !== undefined && <span className="text-xs font-normal text-muted-foreground">({count})</span>}
      </h3>
      <div className="flex flex-col gap-3 p-4">{children}</div>
    </section>
  )
}

function Message({ tone, children }: { tone: "error" | "warn" | "info"; children: ReactNode }) {
  const style = { error: "border-destructive/30 bg-destructive/5 text-destructive", warn: "border-amber-500/30 bg-amber-500/5", info: "border-border/60 bg-card" }[tone]
  const Icon = tone === "error" ? AlertCircle : tone === "warn" ? Info : CalendarClock
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-start gap-2.5 rounded-2xl border p-4 text-sm ${style}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  )
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>

const locale = (lang: Lang) => (lang === "hi" ? "hi-IN" : "en-IN")
function monthName(month: string, lang: Lang) {
  return new Date(month + "-15T00:00:00Z").toLocaleDateString(locale(lang), { month: "long", year: "numeric", timeZone: "UTC" })
}
/** The Sheet holds India time as text. Anything unexpected is shown as it is. */
function dateTime(text: string, lang: Lang) {
  const at = new Date(text.replace(" ", "T") + "+05:30")
  if (Number.isNaN(at.getTime())) return text
  return at.toLocaleString(locale(lang), { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })
}

function pathOf(url: string) {
  try {
    const { hostname, pathname } = new URL(url)
    return pathname === "/" ? hostname : pathname
  } catch {
    return url
  }
}

function scoreTone(score: number) {
  if (score >= 80) return { color: "text-emerald-600 dark:text-emerald-400", label: "Good" }
  if (score >= 55) return { color: "text-amber-600 dark:text-amber-400", label: "Needs work" }
  return { color: "text-red-600 dark:text-red-400", label: "Poor" }
}

function Issues({ issues, tr }: { issues: AuditIssue[]; tr: Translator }) {
  return (
    <ul className="flex flex-col gap-2.5">
      {issues.map((issue, i) => (
        <li key={i} className="flex flex-col items-start gap-1.5 text-sm sm:flex-row sm:gap-2.5">
          {issue.severity && <Badge className={`${SEVERITY_STYLE[issue.severity]} sm:mt-0.5 sm:w-16 sm:justify-center`}>{tr(issue.severity)}</Badge>}
          <span className="min-w-0 break-words" lang="en">{issue.text}</span>
        </li>
      ))}
    </ul>
  )
}

function Suggestions({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-col gap-2.5">
      {items.map((text, i) => (
        <li key={i} className="flex items-start gap-2.5 text-sm">
          <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" aria-hidden />
          <span className="min-w-0 break-words" lang="en">{text}</span>
        </li>
      ))}
    </ul>
  )
}

function Latest({ run, agent, lang, tr }: { run: AuditRun; agent: AuditAgent; lang: Lang; tr: Translator }) {
  const tone = run.score === null ? null : scoreTone(run.score)
  const facts = [
    [tr("Pages checked"), run.pagesChecked],
    [tr("Issues found"), run.issuesFound],
    [tr("New recommendations"), run.newRecommendations],
  ] as const
  return (
    <section aria-label={tr("Latest result")} className="flex flex-col gap-4 rounded-2xl border border-border/60 bg-card p-5 shadow-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-5">
      <div className="flex items-center gap-4">
        <div className={`text-5xl font-bold tabular-nums ${tone?.color ?? "text-muted-foreground"}`}>
          {run.score ?? "–"}
          <span className="text-lg font-medium text-muted-foreground">/100</span>
        </div>
        <div>
          <div className="flex flex-wrap items-center gap-2 font-semibold">
            {tone && tr(tone.label)}
            <Badge className={STATUS_STYLE[run.status]}>{tr(run.status)}</Badge>
          </div>
          <div className="text-xs text-muted-foreground">{tr(agent === "UX" ? "UX score" : "SEO score")} · {monthName(run.month, lang)}</div>
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-3 text-sm sm:ml-auto sm:gap-6">
        {facts.map(([label, value]) => (
          <div key={label} className="flex flex-col justify-between gap-0.5">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value ?? "–"}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground sm:basis-full">{tr("Finished {date}", { date: dateTime(run.finished, lang) })}</p>
    </section>
  )
}

function PastRun({ run, lang, tr }: { run: AuditRun; lang: Lang; tr: Translator }) {
  return (
    <details className="group rounded-xl border border-border/50">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl p-3 text-sm hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span className="font-medium">{monthName(run.month, lang)}</span>
        <Badge className={STATUS_STYLE[run.status]}>{tr(run.status)}</Badge>
        <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 sm:order-last sm:ml-0" aria-hidden />
        <span className="basis-full text-xs text-muted-foreground sm:ml-auto sm:basis-auto">
          {run.status === "Failed"
            ? dateTime(run.finished, lang)
            : [run.score !== null && tr("Score {n}", { n: run.score }), run.issuesFound !== null && tr("{n} issues", { n: run.issuesFound }), dateTime(run.finished, lang)].filter(Boolean).join(" · ")}
        </span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-border/40 p-3">
        {run.error && <p className="break-words text-sm text-destructive" lang="en">{run.error}</p>}
        {run.status !== "Failed" && (
          <p className="text-xs text-muted-foreground">
            {[tr("Pages checked") + ": " + (run.pagesChecked ?? "–"), tr("New recommendations") + ": " + (run.newRecommendations ?? "–") + (run.newLogIds ? ` (${run.newLogIds})` : "")].join(" · ")}
          </p>
        )}
        {run.issues.length > 0 && <Issues issues={run.issues} tr={tr} />}
        {run.aiSuggestions.length > 0 && (
          <>
            <h4 className="text-xs font-semibold text-muted-foreground">{tr("AI suggestions")}</h4>
            <Suggestions items={run.aiSuggestions} />
          </>
        )}
      </div>
    </details>
  )
}

export function MonthlyAuditsView({ agent, history, lang }: { agent: AuditAgent; history: AuditHistory; lang: Lang }) {
  const tr: Translator = (text, vars) => translate(lang, text, vars)
  if (!history.ok) return <Message tone="error">{tr(UNAVAILABLE[history.reason])}</Message>

  const { runs, recommendations, done } = history
  const newest = runs.at(0)
  const latest = runs.find((r) => r.status !== "Failed") // the newest run with a result
  return (
    <div className="flex flex-col gap-4 sm:gap-5">
      {!newest && (
        <Message tone="info">
          <p className="font-medium">{tr("No monthly audit yet")}</p>
          <p className="text-muted-foreground">{tr("The audit runs by itself on the 1st of each month. Its result will show here.")}</p>
        </Message>
      )}
      {newest?.status === "Failed" && (
        <Message tone="error">
          <p className="font-medium">{tr("The latest audit failed ({date})", { date: dateTime(newest.finished, lang) })}</p>
          {newest.error && <p lang="en">{newest.error}</p>}
          {latest && <p>{tr("Below is the last audit that worked, from {month}.", { month: monthName(latest.month, lang) })}</p>}
        </Message>
      )}
      {latest && (
        <>
          <Latest run={latest} agent={agent} lang={lang} tr={tr} />
          {latest.status === "Partial" && (
            <Message tone="warn">
              <p className="font-medium">{tr("This audit is incomplete. The AI step or a page did not finish; the issues below are still valid.")}</p>
              {latest.aiStatus !== "ok" && <p className="text-muted-foreground" lang="en">AI {latest.aiStatus}</p>}
            </Message>
          )}
          <Section title={tr("Issues found")} count={latest.issues.length}>
            {latest.issues.length ? <Issues issues={latest.issues} tr={tr} /> : <Empty>{tr("No issues found.")}</Empty>}
          </Section>
        </>
      )}
      <Section title={tr("Recommendations to act on")} count={recommendations.length}>
        <p className="text-xs text-muted-foreground">
          {tr("From the Implementation Log. Change a status there.")} {done > 0 && tr("Already done: {n}", { n: done })}
        </p>
        {!recommendations.length && <Empty>{tr("Nothing is waiting.")}</Empty>}
        {recommendations.map((r) => (
          <article key={r.id} className="flex flex-col gap-1.5 rounded-xl border border-border/50 p-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="tabular-nums">{r.id}</span>
              <Badge className={r.status === "Approved" ? STATUS_STYLE.Complete : "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-400"}>{tr(r.status)}</Badge>
            </div>
            <p className="break-words text-sm font-medium" lang="en">{r.change}</p>
            {r.why && <p className="break-words text-sm text-muted-foreground" lang="en">{r.why}</p>}
            {r.urls.length > 0 && <p className="break-words text-xs text-muted-foreground">{tr("Affects")}: {r.urls.map(pathOf).join(", ")}</p>}
          </article>
        ))}
      </Section>
      {latest && (
        <Section title={tr("AI suggestions")} count={latest.aiSuggestions.length}>
          <p className="text-xs text-muted-foreground">{tr("Ideas from the AI. They are not added to the Implementation Log.")}</p>
          {latest.aiSuggestions.length ? <Suggestions items={latest.aiSuggestions} /> : <Empty>{tr("No suggestions from this audit.")}</Empty>}
        </Section>
      )}
      {newest && (
        <Section title={tr("Monthly history")} count={runs.length}>
          {runs.map((run) => <PastRun key={run.id} run={run} lang={lang} tr={tr} />)}
        </Section>
      )}
    </div>
  )
}

function Loading({ label }: { label: string }) {
  return (
    <div role="status" className="flex flex-col gap-4 sm:gap-5">
      <span className="sr-only">{label}</span>
      {["h-32", "h-48", "h-40"].map((height) => <div key={height} className={`${height} animate-pulse rounded-2xl border border-border bg-muted`} />)}
    </div>
  )
}

async function LoadedAudits({ agent, lang }: { agent: AuditAgent; lang: Lang }) {
  return <MonthlyAuditsView agent={agent} history={await getAuditHistory(agent)} lang={lang} />
}

/** Loads on its own, so a slow or unreachable Google Sheet never holds up the rest of the page. */
export async function MonthlyAudits({ agent }: { agent: AuditAgent }) {
  const lang = await getLang()
  return (
    <Suspense fallback={<Loading label={translate(lang, "Loading audits")} />}>
      <LoadedAudits agent={agent} lang={lang} />
    </Suspense>
  )
}

export function OutsideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 text-sm font-medium shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
      <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
    </a>
  )
}

/** Not shown while the Sheet is not connected. */
export async function ImplementationLogLink() {
  const href = implementationLogUrl()
  return href && <OutsideLink href={href}>{translate(await getLang(), "Open Implementation Log")}</OutsideLink>
}
