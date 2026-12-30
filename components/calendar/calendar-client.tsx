"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { ChevronLeft, ChevronRight, Loader2, Lock, Pencil, RefreshCw, TriangleAlert } from "lucide-react"
import { getCalendarAction } from "@/app/actions/calendar"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import type { CalendarView } from "@/lib/hostex/calendar-live"
import { addDays, nightsBetween, weekday, type GridBooking, type GridUnit } from "@/lib/hostex/calendar-plan"
import { EditPanel, type EditTarget } from "./edit-panel"

const POLL_MS = 30_000
const SPANS = [7, 14, 30]

const fmt = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", ...opts }).format(new Date(date + "T00:00:00Z"))
const dayMonth = (d: string) => fmt(d, { day: "numeric", month: "short" })
const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN")

export function CalendarClient({ initial, canEdit }: { initial: CalendarView; canEdit: boolean }) {
  const tr = useTr()
  const [view, setView] = useState(initial)
  const [start, setStart] = useState(initial.start)
  const [span, setSpan] = useState(14)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [edit, setEdit] = useState<EditTarget | null>(null)
  const [booking, setBooking] = useState<{ unit: GridUnit; b: GridBooking } | null>(null)
  const request = useRef(0)
  const end = addDays(start, span - 1)

  const load = useCallback(async (from: string, to: string, refresh: boolean) => {
    const id = ++request.current
    if (refresh) setLoading(true)
    try {
      const r = await getCalendarAction(from, to, refresh)
      if (id !== request.current) return // a newer request replaced this one
      if (r.ok) setView(r.data)
      setError(r.ok ? null : r.error)
    } catch {
      if (id === request.current) setError("Couldn't reach the OS. Check your connection.")
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [])

  // Opening the page or moving the dates copies those nights from Hostex; after that, live updates reach the OS by
  // themselves and the page only re-reads the OS.
  useEffect(() => {
    const first = setTimeout(() => void load(start, end, true), 0)
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void load(start, end, false)
    }, POLL_MS)
    return () => { clearTimeout(first); clearInterval(poll) }
  }, [start, end, load])

  const dates = useMemo(() => nightsBetween(view.start, view.end), [view.start, view.end])
  const openCount = dates.map((_, i) => view.units.filter((u) => u.nights[i]?.state === "open").length)
  const conflicts = view.units.flatMap((u) => u.nights.filter((n) => n.conflict).map((n) => `${u.name}, ${dayMonth(n.date)}`))
  const move = (n: number) => setStart((s) => { const d = addDays(s, n); return d < view.today ? view.today : d })
  const columns = { gridTemplateColumns: `var(--unit-col) repeat(${dates.length}, minmax(3.75rem, 1fr))` }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 pb-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{tr("Calendar")}</h1>
          <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
            {loading ? tr("Getting the latest from Hostex…") : view.copiedAt
              ? tr("Full copy from Hostex at {time}", { time: new Date(view.copiedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) })
              : tr("Some nights have not been copied from Hostex yet.")}
          </p>
        </div>
        {canEdit ? (
          <Button onClick={() => setEdit({ unitIds: [], start: view.start, end: view.end })}><Pencil aria-hidden />{tr("Bulk update")}</Button>
        ) : (
          <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><Lock className="h-4 w-4" aria-hidden />{tr("View only")}</span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" aria-label={tr("Earlier")} disabled={start <= view.today} onClick={() => move(-span)}><ChevronLeft /></Button>
        <Button variant="outline" size="icon" aria-label={tr("Later")} onClick={() => move(span)}><ChevronRight /></Button>
        <input
          type="date" aria-label={tr("Start date")} value={start} min={view.today} max={addDays(view.today, 335)}
          onChange={(e) => { if (e.target.value >= view.today && e.target.value <= addDays(view.today, 335)) setStart(e.target.value) }}
          className="h-8 rounded-lg border border-input bg-background px-2 text-base sm:text-sm"
        />
        <div className="flex gap-1">
          {SPANS.map((n) => (
            <Button key={n} size="sm" variant={span === n ? "secondary" : "ghost"} aria-pressed={span === n} onClick={() => setSpan(n)}>{tr("{n} days", { n })}</Button>
          ))}
        </div>
        <Button variant="ghost" size="icon" aria-label={tr("Refresh")} disabled={loading} onClick={() => void load(start, end, true)}>
          {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        </Button>
      </div>

      {error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{tr(error)}</p>}
      {conflicts.length > 0 && (
        <div role="alert" className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>{tr("Booked in the OS but still open on Hostex:")} {conflicts.slice(0, 6).join("; ")}{conflicts.length > 6 ? ` +${conflicts.length - 6}` : ""}</p>
        </div>
      )}

      <div className="overflow-auto rounded-xl border border-border bg-background [--unit-col:7rem] max-h-[72dvh] sm:[--unit-col:12rem]">
        <div className="min-w-max">
          <div className="sticky top-0 z-20 grid border-b border-border bg-background" style={columns}>
            <div className="sticky left-0 z-10 flex flex-col justify-end border-r border-border bg-background p-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{tr("{n} units", { n: view.units.length })}</span>{tr("Open units")}
            </div>
            {dates.map((d, i) => (
              <div key={d} className={`p-1.5 text-center text-xs ${[0, 5, 6].includes(weekday(d)) ? "bg-muted" : ""}`}>
                <div className="text-muted-foreground">{fmt(d, { weekday: "short" })}</div>
                <div className={`font-semibold ${d === view.today ? "text-primary" : ""}`}>{dayMonth(d)}</div>
                <div className="tabular-nums text-muted-foreground">{openCount[i]}</div>
              </div>
            ))}
          </div>
          {view.units.map((u) => (
            <div key={u.id} className="grid border-b border-border/60 last:border-b-0" style={columns}>
              <div className="sticky left-0 z-10 flex h-12 flex-col justify-center border-r border-border bg-background px-2" style={{ gridColumn: 1, gridRow: 1 }}>
                <span className="truncate text-sm font-medium" title={u.name}>{u.name}</span>
                <span className="truncate text-[11px] text-muted-foreground">{u.property}</span>
              </div>
              {u.nights.map((n, i) => {
                if (n.state === "booked") return null
                const label = `${u.name}, ${dayMonth(n.date)}: ${tr(n.state === "open" ? "Open" : n.state === "closed" ? "Closed" : "Not known")}${n.price !== null ? ", " + inr(n.price) : ""}${n.remarks ? ", " + n.remarks : ""}`
                return (
                  <button
                    key={n.date} type="button" disabled={!canEdit} aria-label={label} title={label}
                    onClick={() => setEdit({ unitIds: [u.id], start: n.date, end: n.date })}
                    style={{ gridColumn: i + 2, gridRow: 1 }}
                    className={`flex h-12 flex-col items-center justify-center border-l border-border/40 text-xs tabular-nums outline-none enabled:hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                      n.state === "open" ? "" : "bg-muted text-muted-foreground"
                    }`}
                  >
                    <span className={n.state === "closed" ? "line-through" : "font-medium"}>{n.price === null ? "–" : inr(n.price)}</span>
                    {n.state !== "open" ? <span className="text-[10px]">{tr(n.state === "closed" ? "Closed" : "Not known")}</span>
                      : (n.minStay ?? 1) > 1 ? <span className="text-[10px] text-muted-foreground">{tr("min {n}", { n: n.minStay! })}</span> : null}
                  </button>
                )
              })}
              {u.bookings.map((b) => {
                const from = Math.max(0, dates.indexOf(b.first))
                const to = b.last > view.end ? dates.length - 1 : dates.indexOf(b.last)
                const risky = u.nights.slice(from, to + 1).some((n) => n.conflict)
                return (
                  <button
                    key={b.id} type="button" onClick={() => setBooking({ unit: u, b })} title={`${b.guest} (${b.source})`}
                    style={{ gridColumn: `${from + 2} / ${to + 3}`, gridRow: 1 }}
                    className={`m-1 flex min-w-0 flex-col justify-center rounded-md px-1.5 text-left text-xs text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring ${risky ? "bg-destructive" : "bg-primary"}`}
                  >
                    <span className="truncate font-medium">{b.guest}</span>
                    <span className="truncate text-[10px]">{b.source}</span>
                  </button>
                )
              })}
            </div>
          ))}
          {!view.units.length && <p className="p-6 text-sm text-muted-foreground">{tr("No units are linked to Hostex yet.")}</p>}
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {tr("Prices shown are the Airbnb price when a unit is on Airbnb. Tap a night to see and change each channel.")}
        {view.notOnHostex.length > 0 && <> {tr("Not on Hostex, so not shown:")} {view.notOnHostex.join(", ")}.</>}
      </p>

      <Sheet open={booking !== null} onOpenChange={(o) => { if (!o) setBooking(null) }}>
        <SheetContent side="bottom" className="mx-auto max-w-lg rounded-t-xl pb-[env(safe-area-inset-bottom)]">
          {booking && (
            <>
              <SheetHeader>
                <SheetTitle>{booking.b.guest}</SheetTitle>
                <SheetDescription>{booking.unit.name} · {booking.b.source}</SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-6 text-sm">
                <p>{dayMonth(booking.b.first)} → {dayMonth(addDays(booking.b.last, 1))} · {tr(booking.b.first === booking.b.last ? "1 night" : "{n} nights", { n: nightsBetween(booking.b.first, booking.b.last).length })}</p>
                <Link className="mt-3 inline-block text-primary underline underline-offset-4" href={booking.b.source === "Long stay" ? `/long-stay/${booking.b.id}` : "/reservations"}>{tr("Open bookings")}</Link>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      {edit && (
        <EditPanel
          key={`${edit.unitIds.join()}|${edit.start}|${edit.end}`} target={edit} units={view.units} today={view.today}
          onClose={() => setEdit(null)} onChanged={() => void load(start, end, false)}
        />
      )}
    </div>
  )
}
