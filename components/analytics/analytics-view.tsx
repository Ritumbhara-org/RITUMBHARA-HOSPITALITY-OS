"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowDownRight, ArrowUpRight, CircleCheck, Download, Eye, Loader2, Zap } from "lucide-react"
import { backfillFactsAction } from "@/app/actions/analytics"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import type { Core } from "@/lib/analytics/metrics"
import type { Report } from "@/lib/analytics/report"
import { weekday } from "@/lib/hostex/calendar-plan"
import { Columns, ShareRows, type Bar } from "./charts"

const TABS = ["Overview", "Units", "Channels", "Booking patterns", "Looking ahead", "Operations", "How it works"] as const
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", ...o }).format(new Date(d + "T00:00:00Z"))
const day = (d: string) => fmt(d, { day: "numeric", month: "short" })
const span = (a: string, b: string) => (a === b ? day(a) : `${day(a)}–${day(b)}`)
const inr = (n: number | null) => (n === null ? "–" : "₹" + Math.round(n).toLocaleString("en-IN"))
const short = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(1)}Cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(1)}L` : n >= 1e4 ? `₹${Math.round(n / 1e3)}k` : inr(n))
const pct = (n: number | null, digits = 0) => (n === null ? "–" : `${(n * 100).toFixed(digits)}%`)
const dec = (n: number | null) => (n === null ? "–" : n.toFixed(1))

type Metric = "occupancy" | "adr" | "revpar" | "revenue"
const METRICS: { key: Metric; label: string }[] = [{ key: "occupancy", label: "Occupancy" }, { key: "adr", label: "ADR" }, { key: "revpar", label: "RevPAR" }, { key: "revenue", label: "Revenue" }]

function Section({ title, note, children, action }: { title: string; note?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0"><h2 className="font-semibold">{title}</h2>{note && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}</div>
        {action}
      </div>
      {children}
    </section>
  )
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="-mx-4 overflow-x-auto sm:-mx-5">
      <table className="w-full min-w-max text-sm">
        <thead><tr className="border-b border-border text-muted-foreground">{head.map((h, i) => <th key={h} scope="col" className={`px-3 py-2 font-medium first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5 ${i ? "text-right" : "sticky left-0 bg-card text-left"}`}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={String(r[0])} className="border-b border-border/60 last:border-0">{r.map((c, i) => i ? <td key={i} className="px-3 py-2.5 text-right tabular-nums last:pr-4 sm:last:pr-5">{c}</td> : <th key={i} scope="row" className="sticky left-0 max-w-40 truncate bg-card px-3 py-2.5 pl-4 text-left font-medium sm:max-w-none sm:pl-5" title={String(c)}>{c}</th>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

/** Percent change, or points for occupancy. */
function Change({ now, before, points }: { now: number | null; before: number | null | undefined; points?: boolean }) {
  const tr = useTr()
  if (now === null || before === null || before === undefined || (!points && !before)) return <span className="text-muted-foreground">{tr("Nothing to compare yet")}</span>
  const d = points ? (now - before) * 100 : (now / before - 1) * 100
  const flat = Math.abs(d) < 0.5
  const Icon = d > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={`inline-flex items-center gap-0.5 ${flat ? "text-muted-foreground" : d > 0 ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>
      {flat ? tr("No change") : <><Icon className="h-3.5 w-3.5" aria-hidden />{d > 0 ? "+" : "−"}{Math.abs(d).toFixed(0)}{points ? ` ${tr("points")}` : "%"}</>}
    </span>
  )
}

function Switch({ value, onChange }: { value: Metric; onChange: (m: Metric) => void }) {
  const tr = useTr()
  return <div className="flex flex-wrap gap-1">{METRICS.map((m) => <Button key={m.key} size="sm" variant={value === m.key ? "secondary" : "ghost"} aria-pressed={value === m.key} onClick={() => onChange(m.key)}>{tr(m.label)}</Button>)}</div>
}

export function AnalyticsView({ report: r }: { report: Report }) {
  const tr = useTr()
  const [tab, setTab] = useState<(typeof TABS)[number]>("Overview")
  const [metric, setMetric] = useState<Metric>("occupancy")
  const scale = (m: Metric) => (m === "occupancy" ? 1 : undefined)
  const line = (label: string, c: Core) => `${label}: ${pct(c.occupancy)} ${tr("occupied")}, ADR ${inr(c.adr)}, RevPAR ${inr(c.revpar)}, ${inr(c.revenue)}`
  const bars = (points: (Core & { key: string; start: string; end: string })[], label: (p: { start: string; end: string }) => string): Bar[] => points.map((p) => ({ key: p.key, label: label(p), value: p[metric], detail: line(span(p.start, p.end), p) }))
  const month = (p: { start: string }) => fmt(p.start, { month: "short" })
  const empty = r.range.end < r.range.start || r.current.available === 0

  const kpis = [
    { label: "Occupancy", value: pct(r.current.occupancy, 1), sub: tr("{a} of {b} nights sold", { a: r.current.sold, b: r.current.available }), change: <Change now={r.current.occupancy} before={r.before?.occupancy} points /> },
    { label: "ADR", value: inr(r.current.adr), sub: tr("average rate per night sold"), change: <Change now={r.current.adr} before={r.before?.adr} /> },
    { label: "RevPAR", value: inr(r.current.revpar), sub: tr("revenue per available night"), change: <Change now={r.current.revpar} before={r.before?.revpar} /> },
    { label: "Revenue", value: inr(r.current.revenue), sub: tr("booking value of nights stayed"), change: <Change now={r.current.revenue} before={r.before?.revenue} /> },
  ]

  return (
    <>
      <p className="-mt-2 text-sm text-muted-foreground">{empty ? tr("No finished nights in this period yet.") : tr(r.before ? "{range}, compared with {before}. Only finished nights are counted." : "{range}. Only finished nights are counted.", { range: span(r.range.start, r.range.end), before: span(r.previous.start, r.previous.end) })}</p>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="min-w-0 rounded-xl border border-border bg-card p-3.5 sm:p-4">
            <dt className="text-sm text-muted-foreground">{tr(k.label)}</dt>
            <dd className="mt-1 truncate text-2xl font-semibold sm:text-3xl">{k.value}</dd>
            <dd className="mt-1 text-xs text-muted-foreground">{k.sub}</dd>
            <dd className="mt-1.5 text-xs font-medium">{k.change}</dd>
          </div>
        ))}
      </dl>

      <div className="-mx-1 flex gap-1 overflow-x-auto border-b border-border px-1" role="tablist" aria-label={tr("Analytics")}>
        {TABS.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`min-h-11 shrink-0 border-b-2 px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${tab === t ? "border-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>{tr(t)}</button>)}
      </div>

      <div role="tabpanel" aria-label={tr(tab)} className="flex min-w-0 flex-col gap-4">
        {tab === "Overview" && (
          <>
            {r.insights.length > 0 && (
              <Section title={tr("What stands out")} note={tr("Fixed rules on your own numbers, not AI.")}>
                <ul className="flex flex-col gap-3">
                  {r.insights.map((i, n) => {
                    const Icon = i.tone === "act" ? Zap : i.tone === "good" ? CircleCheck : Eye
                    return <li key={n} className="flex gap-2.5 text-sm"><Icon className={`mt-0.5 h-4 w-4 shrink-0 ${i.tone === "act" ? "text-primary" : i.tone === "good" ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}`} aria-hidden /><p><strong className="font-medium">{tr(i.tone === "act" ? "Act" : i.tone === "good" ? "Going well" : "Watch")}.</strong> {tr(i.text, i.vars)}</p></li>
                  })}
                </ul>
              </Section>
            )}
            <Section title={tr("In this period")} action={<Switch value={metric} onChange={setMetric} />}>
              <Columns name={tr("Tap a bar for its numbers")} bars={bars(r.trend.points, r.trend.unit === "month" ? month : (p) => day(p.start))} format={(n) => (metric === "occupancy" ? pct(n) : short(n))} max={scale(metric)} />
            </Section>
            <Section title={tr("Month by month")} note={tr("Up to the last 12 months, whatever period is chosen above.")} action={<DownloadButton report={r} />}>
              <Columns name={tr("Tap a bar for its numbers")} bars={bars(r.months, month).map((b, i) => ({ ...b, muted: r.months[i].partial }))} format={(n) => (metric === "occupancy" ? pct(n) : short(n))} max={scale(metric)} />
              {r.months.some((m) => m.partial) && <p className="mt-2 text-xs text-muted-foreground">{tr("Lighter bars are part months.")}</p>}
              <div className="mt-4"><Table head={["Month", "Occupancy", "ADR", "RevPAR", "Revenue", "Nights sold"].map((h) => tr(h))} rows={[...r.months].reverse().map((m) => [fmt(m.start, { month: "long", year: "numeric" }), pct(m.occupancy, 1), inr(m.adr), inr(m.revpar), inr(m.revenue), `${m.sold} / ${m.available}`])} /></div>
            </Section>
          </>
        )}

        {tab === "Units" && (
          <Section title={tr("Every unit, best RevPAR first")} note={tr("Index 100 is the average of the units shown. Under 100 because of rate, or because of empty nights? Compare the ADR and occupancy columns.")} action={<DownloadButton report={r} />}>
            <Table head={["Unit", "RevPAR", "Index", "Occupancy", "ADR", "Revenue", "Stays", "Avg stay"].map((h) => tr(h))} rows={r.units.map((u) => [u.name, inr(u.revpar), u.index ?? "–", pct(u.occupancy), inr(u.adr), inr(u.revenue), u.stays, dec(u.alos)])} />
          </Section>
        )}

        {tab === "Channels" && (
          <>
            <Section title={tr("Where nights come from")}><ShareRows rows={r.channels.map((c) => ({ key: c.channel, label: tr(c.channel), share: c.share, value: `${pct(c.share)} · ${c.nights} ${tr("nights")}` }))} /></Section>
            <Section title={tr("What each channel is worth")} note={tr("Net ADR is what is left per night after the channel's commission.")}>
              <Table head={["Channel", "Revenue", "ADR", "Commission", "Net ADR", "Avg stay", "Cancelled"].map((h) => tr(h))} rows={r.channels.map((c) => [tr(c.channel), inr(c.revenue), inr(c.adr), pct(c.commissionRate, 1), inr(c.netAdr), dec(c.alos), pct(c.cancelRate)])} />
            </Section>
            <Section title={tr("After commission")} note={!r.quality.factsReady ? tr("Commission and booking dates are not set up yet.") : r.net.coverage < 0.995 ? tr("Commission is known for {p}% of nights in this period.", { p: Math.floor(r.net.coverage * 100) }) : undefined}>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {[["Commission paid", inr(r.net.commission)], ["Average commission", pct(r.net.commissionRate, 1)], ["Net ADR", inr(r.net.netAdr)], ["Net RevPAR", inr(r.net.netRevpar)]].map(([l, v]) => <div key={l}><dt className="text-sm text-muted-foreground">{tr(l)}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}
              </dl>
              {r.net.netRevpar === null && <p className="mt-3 text-sm text-muted-foreground">{tr("These appear once commission is known for enough nights: half for Net ADR, 95% for Net RevPAR.")}</p>}
              <Backfill report={r} />
            </Section>
          </>
        )}

        {tab === "Booking patterns" && (
          <>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                ["Average stay", `${dec(r.behaviour.alos)} ${tr("nights")}`, tr("{n} arrivals", { n: r.behaviour.arrivals })],
                ["Booked ahead", r.behaviour.leadMedian === null ? "–" : `${dec(r.behaviour.leadMedian).replace(".0", "")} ${tr(r.behaviour.leadMedian === 1 ? "day" : "days")}`, tr("typical (median), known for {n} stays", { n: r.behaviour.leadKnown })],
                ["Cancelled", pct(r.behaviour.cancelRate, 1), tr("{n} bookings due to arrive", { n: r.behaviour.cancelled })],
                ["Returning guests", pct(r.behaviour.repeatRate, 1), tr("{n} stays, matched by phone", { n: r.behaviour.repeatStays })],
              ].map(([l, v, s]) => <div key={l} className="rounded-xl border border-border bg-card p-3.5"><dt className="text-sm text-muted-foreground">{tr(l)}</dt><dd className="mt-1 text-2xl font-semibold">{v}</dd><dd className="mt-1 text-xs text-muted-foreground">{s}</dd></div>)}
            </dl>
            <Section title={tr("By day of the week")} action={<Switch value={metric} onChange={setMetric} />}>
              <Columns name={tr("Tap a bar for its numbers")} bars={r.weekdays.map((w) => ({ key: String(w.day), label: tr(DAYS[w.day]), value: w[metric], detail: line(tr(DAYS[w.day]), w) }))} format={(n) => (metric === "occupancy" ? pct(n) : short(n))} max={scale(metric)} />
            </Section>
            <div className="grid gap-4 lg:grid-cols-2">
              <Section title={tr("How long guests stay")}><ShareRows rows={r.behaviour.los.map((b) => ({ key: b.label, label: tr(b.label), share: b.share, value: `${pct(b.share)} · ${b.count}` }))} /></Section>
              <Section title={tr("How far ahead they book")} note={tr("Only stays whose booking date is known.")}><ShareRows rows={r.behaviour.lead.map((b) => ({ key: b.label, label: tr(b.label), share: b.share, value: `${pct(b.share)} · ${b.count}` }))} /></Section>
            </div>
          </>
        )}

        {tab === "Looking ahead" && (
          <>
            <Section title={tr("Already booked, from tonight")} note={tr("This is today's position, whatever period is chosen above. It grows as bookings come in.")}>
              <Table head={["Next", "Occupancy", "ADR", "Revenue", "Nights booked"].map((h) => tr(h))} rows={r.forward.windows.map((w) => [tr("{n} nights", { n: w.days }), pct(w.occupancy, 1), inr(w.adr), inr(w.revenue), `${w.sold} / ${w.available}`])} />
              {r.forward.usual && <p className="mt-4 text-sm">{tr("At this point, the next 7 nights are usually {p}% booked (average of the last {w} weeks).", { p: Math.round(r.forward.usual.occupancy * 100), w: r.forward.usual.weeks })}</p>}
              <p className="mt-2 text-sm">{tr("Last 7 days: {n} future nights booked, worth {v}. {l} future nights cancelled.", { n: r.forward.pickup.nights, v: inr(r.forward.pickup.revenue), l: r.forward.pickup.lostNights })}</p>
            </Section>
            <Section title={tr("Occupancy booked, week by week")}>
              <Columns name={tr("Tap a bar for its numbers")} bars={r.forward.weeks.map((w) => ({ key: w.key, label: day(w.start), value: w.occupancy, detail: line(span(w.start, w.end), w) }))} format={(n) => pct(n)} max={1} />
            </Section>
            <Section title={tr("Next 14 nights")} note={tr("Prices are the Airbnb price when a unit is on Airbnb.")}>
              <Table head={["Night", "Booked", "Open", "Closed", "Avg open price"].map((h) => tr(h))} rows={r.forward.soon.map((s) => [`${tr(DAYS[weekday(s.date)])} ${day(s.date)}`, s.booked, s.open, s.closed, inr(s.avgPrice)])} />
            </Section>
            <Section title={tr("Short gaps to fill")} note={tr("One or two open nights stuck between bookings in the next 30 days.")}>
              {r.forward.gaps.length ? <ul className="divide-y divide-border text-sm">{r.forward.gaps.map((g) => <li key={g.unit + g.start} className="flex justify-between gap-3 py-2.5"><span className="min-w-0 truncate font-medium">{g.unit}</span><span className="shrink-0 tabular-nums">{span(g.start, g.end)} · {inr(g.price)}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">{tr("No short gaps right now.")}</p>}
            </Section>
          </>
        )}

        {tab === "Operations" && (r.operations ? (
          <Section title={tr("Service during these stays")} note={tr("Open tickets are as of now. The rest is for the chosen period.")}>
            <Table head={["Measure", "Value"].map((h) => tr(h))} rows={[
              [tr("Open tickets"), r.operations.openTickets], [tr("Open past their deadline"), r.operations.overdueTickets], [tr("Tickets raised"), r.operations.raised],
              [tr("Guest complaints per 100 stays"), r.quality.arrivals ? ((r.operations.complaints / r.quality.arrivals) * 100).toFixed(1) : "–"],
              [tr("Cleaning tasks due"), r.operations.cleaningDue], [tr("Cleaning marked done on time"), r.operations.cleaningDue ? pct(r.operations.cleaningOnTime / r.operations.cleaningDue) : "–"],
              [tr("Cleaning still not marked done"), r.operations.cleaningOpen], [tr("Loyalty members"), r.operations.members],
            ]} />
            {r.operations.cleaningDue > 0 && r.operations.cleaningOpen / r.operations.cleaningDue > 0.5 && <p className="mt-3 text-sm text-muted-foreground">{tr("Most cleaning tasks were never marked done, so this shows how the app is used, not how clean the rooms were.")}</p>}
          </Section>
        ) : <p className="text-sm text-muted-foreground">{tr("Unavailable")}</p>)}

        {tab === "How it works" && (
          <>
            <Section title={tr("How each number is worked out")} note={tr("Standard hotel definitions (STR and USALI).")}>
              <dl className="flex flex-col gap-3 text-sm">
                {[
                  ["Occupancy", "Nights sold ÷ nights available. Closed or under-repair nights still count as available, as STR asks, so occupancy is not flattered."],
                  ["ADR", "Revenue ÷ nights sold."], ["RevPAR", "Revenue ÷ nights available. The best single number: it joins price and occupancy."],
                  ["Revenue", "The booking total saved in the OS, spread evenly over the nights of the stay. It can include cleaning fees, and is before commission as far as Hostex reports it."],
                  ["Net ADR and net RevPAR", "The same after the channel's commission."],
                  ["Index", "A unit's RevPAR ÷ the average RevPAR × 100. It compares your units with each other, not with other hotels: that needs paid market data."],
                  ["Cancelled", "Cancelled bookings ÷ all bookings that were due to arrive in the period."],
                  ["Nights available", "Each unit counts from its first stay until it left your portfolio."],
                ].map(([t, d]) => <div key={t}><dt className="font-medium">{tr(t)}</dt><dd className="text-muted-foreground">{tr(d)}</dd></div>)}
              </dl>
            </Section>
            <Section title={tr("How complete the data is")}>
              <ul className="flex list-disc flex-col gap-2 pl-4 text-sm">
                {r.quality.unnamedShare > 0 && <li>{tr("{p}% of nights in this period came from an OTA whose name was not saved by the old system.", { p: Math.round(r.quality.unnamedShare * 100) })}</li>}
                {r.quality.noAmount > 0 && <li>{tr("{n} stays in this period have no amount. They lower ADR and revenue.", { n: r.quality.noAmount })}</li>}
                {r.behaviour.sharedStays > 0 && <li>{tr("{n} stays are left out of returning guests: many different bookings share one guest record.", { n: r.behaviour.sharedStays })}</li>}
                <li>{r.quality.factsReady ? tr("Commission and booking dates are copied for {a} of {b} Hostex bookings.", { a: r.quality.facts, b: r.quality.hostexBookings }) : tr("Commission and booking dates are not set up yet.")}</li>
                {r.quality.leftPortfolio.length > 0 && <li>{tr("No longer in the portfolio, counted only while they were:")} {r.quality.leftPortfolio.join(", ")}</li>}
                <li>{tr("Profit (GOPPAR) is not shown: the OS has no cost data.")}</li>
              </ul>
              <Backfill report={r} />
            </Section>
          </>
        )}
      </div>
    </>
  )
}

function Backfill({ report: r }: { report: Report }) {
  const tr = useTr()
  const router = useRouter()
  const [state, setState] = useState<{ busy: boolean; saved: number; error: string | null } | null>(null)
  if (!r.quality.factsReady || (r.quality.facts >= r.quality.hostexBookings && !state)) return null
  async function run() {
    let saved = 0
    setState({ busy: true, saved, error: null })
    for (let offset: number | null = 0; offset !== null; ) {
      const step: Awaited<ReturnType<typeof backfillFactsAction>> = await backfillFactsAction(offset).catch(() => ({ ok: false as const, error: "Couldn't reach the OS. Check your connection." }))
      if (!step.ok) return setState({ busy: false, saved, error: step.error })
      saved += step.saved
      offset = step.next
      setState({ busy: true, saved, error: null })
    }
    setState({ busy: false, saved, error: null })
    router.refresh()
  }
  return (
    <div className="mt-4 border-t border-border pt-4 text-sm">
      <Button variant="outline" disabled={state?.busy} onClick={() => void run()}>{state?.busy && <Loader2 className="animate-spin" aria-hidden />}{tr("Copy commission and booking dates from Hostex")}</Button>
      <p className="mt-2 text-muted-foreground" aria-live="polite">{state ? (state.error ? <span className="text-destructive">{tr(state.error)}</span> : tr(state.busy ? "{n} bookings copied so far…" : "Done: {n} bookings copied.", { n: state.saved })) : tr("One-time, about a minute. It only reads from Hostex.")}</p>
    </div>
  )
}

function DownloadButton({ report: r }: { report: Report }) {
  const tr = useTr()
  function save() {
    const n = (x: number | null, d = 2) => (x === null ? "" : x.toFixed(d))
    const rows: (string | number)[][] = [
      ["Period", r.range.start, r.range.end], [],
      ["Unit", "Property", "Nights sold", "Nights available", "Occupancy", "ADR", "RevPAR", "Revenue", "Stays", "Average stay", "RevPAR index"],
      ...r.units.map((u) => [u.name, u.property, u.sold, u.available, n(u.occupancy, 4), n(u.adr), n(u.revpar), n(u.revenue), u.stays, n(u.alos), u.index ?? ""]), [],
      ["Channel", "Nights", "Share", "Revenue", "ADR", "Commission rate", "Net ADR", "Cancellation rate"],
      ...r.channels.map((c) => [c.channel, c.nights, n(c.share, 4), n(c.revenue), n(c.adr), n(c.commissionRate, 4), n(c.netAdr), n(c.cancelRate, 4)]), [],
      ["Month from", "To", "Nights sold", "Nights available", "Occupancy", "ADR", "RevPAR", "Revenue"],
      ...r.months.map((m) => [m.start, m.end, m.sold, m.available, n(m.occupancy, 4), n(m.adr), n(m.revpar), n(m.revenue)]),
    ]
    // A leading = + - @ would run as a formula in Excel.
    const cell = (c: string | number) => `"${String(typeof c === "string" && /^[=+\-@]/.test(c) ? "'" + c : c).replace(/"/g, '""')}"`
    const url = URL.createObjectURL(new Blob(["\uFEFF" + rows.map((x) => x.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }))
    const a = document.createElement("a")
    a.href = url
    a.download = `analytics_${r.range.start}_${r.range.end}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <Button size="sm" variant="outline" onClick={save}><Download aria-hidden />{tr("Excel (CSV)")}</Button>
}
