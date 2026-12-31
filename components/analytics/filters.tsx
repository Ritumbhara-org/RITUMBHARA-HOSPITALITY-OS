"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Period, Range } from "@/lib/analytics/metrics"
import { addDays } from "@/lib/hostex/calendar-plan"

const LABELS: Record<Period, string> = { last30: "Last 30 nights", month: "This month so far", lastMonth: "Last month", last90: "Last 90 nights", fy: "This financial year", custom: "Choose dates" }
const select = "h-10 min-w-0 rounded-lg border border-input bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 sm:text-sm"

export function AnalyticsFilters({ period, property, properties, range, today }: { period: Period; property: string; properties: { id: string; name: string; live: boolean }[]; range: Range; today: string }) {
  const tr = useTr()
  const router = useRouter()
  const [busy, start] = useTransition()
  const [picking, setPicking] = useState(false)
  const [from, setFrom] = useState(range.start)
  const [to, setTo] = useState(range.end)
  const go = (next: Record<string, string>) => {
    const q = new URLSearchParams(Object.entries({ period, property, ...(period === "custom" ? { from: range.start, to: range.end } : {}), ...next }).filter(([, v]) => v))
    start(() => router.push(`/analytics?${q}`, { scroll: false }))
  }
  const custom = picking || period === "custom"
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label={tr("Period")} className={`${select} flex-1 sm:flex-none`} value={custom ? "custom" : period} onChange={(e) => { const p = e.target.value as Period; if (p === "custom") return setPicking(true); setPicking(false); go({ period: p, from: "", to: "" }) }}>
        {(Object.keys(LABELS) as Period[]).map((p) => <option key={p} value={p}>{tr(LABELS[p])}</option>)}
      </select>
      <select aria-label={tr("Property")} className={`${select} flex-1 sm:flex-none`} value={property} onChange={(e) => go({ property: e.target.value })}>
        <option value="">{tr("All properties")}</option>
        {properties.map((p) => <option key={p.id} value={p.id}>{p.name}{p.live ? "" : ` (${tr("past")})`}</option>)}
      </select>
      {custom && (
        <form className="flex w-full items-center gap-2 sm:w-auto" onSubmit={(e) => { e.preventDefault(); if (from && to && from <= to) go({ period: "custom", from, to }) }}>
          <Input type="date" aria-label={tr("First night")} required value={from} max={addDays(today, -1)} onChange={(e) => setFrom(e.target.value)} />
          <Input type="date" aria-label={tr("Last night")} required value={to} min={from} max={addDays(today, -1)} onChange={(e) => setTo(e.target.value)} />
          <Button type="submit" variant="outline">{tr("Show")}</Button>
        </form>
      )}
      {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label={tr("Loading")} />}
    </div>
  )
}
