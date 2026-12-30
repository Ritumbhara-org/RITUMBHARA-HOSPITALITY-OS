"use client"

import { useEffect, useRef, useState } from "react"
import { CheckCircle2, CircleX, Clock, Loader2, TriangleAlert } from "lucide-react"
import { applyEditAction, channelPricesAction, checkBatchAction, previewEditAction } from "@/app/actions/calendar"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import type { BatchLine, ChannelPrice } from "@/lib/hostex/calendar-edit"
import { MAX_AHEAD_DAYS, PRICE_WRITABLE, addDays, toRanges, validateEdit, type EditInput, type GridUnit, type Plan, type PlanItem } from "@/lib/hostex/calendar-plan"

export interface EditTarget { unitIds: string[]; start: string; end: string }

const NAMES: Record<string, string> = { airbnb: "Airbnb", "booking.com": "Booking.com", agoda: "Agoda", expedia: "Expedia", vrbo: "Vrbo", "trip.com": "Trip.com", booking_site: "Booking site", hostex_direct: "Hostex Direct" }
const channelName = (t: string | null) => (t ? NAMES[t] ?? t.replace(/_/g, " ") : "")
const inr = (n: number | string) => "₹" + Number(n).toLocaleString("en-IN")
const day = (d: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(d + "T00:00:00Z"))
const ranges = (dates: string[]) => toRanges(dates).map((r) => (r.start === r.end ? day(r.start) : `${day(r.start)}–${day(r.end)}`)).join(", ")
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
// Hostex applies changes in the background; read back a few times before giving up.
const CHECK_AFTER_MS = [4_000, 8_000, 15_000, 30_000, 60_000]

interface Row { key: string; channelType: string; listingId?: string; label: string; min: number | null; max: number | null; writable: boolean }

/** One line per channel; for a single unit with several rates on a channel, one line per rate. */
function toRows(prices: ChannelPrice[], single: boolean): Row[] {
  const rows = new Map<string, Row>()
  for (const p of prices) {
    const many = single && prices.filter((x) => x.channelType === p.channelType).length > 1
    const key = many ? `${p.channelType}|${p.listingId}` : p.channelType
    const r = rows.get(key)
    if (r) {
      if (p.min !== null) r.min = r.min === null ? p.min : Math.min(r.min, p.min)
      if (p.max !== null) r.max = r.max === null ? p.max : Math.max(r.max, p.max)
    } else {
      rows.set(key, {
        key, channelType: p.channelType, listingId: many ? p.listingId : undefined, min: p.min, max: p.max,
        label: channelName(p.channelType) + (many ? ` (${p.listingId})` : ""), writable: PRICE_WRITABLE.includes(p.channelType),
      })
    }
  }
  return [...rows.values()]
}

/** One rate per channel for "Fill": the dearest, since a channel's cheaper rates are usually discounts worked out from it. */
function mainRates(rows: Row[]): Row[] {
  return rows.filter((r) => r.writable && !rows.some((o) => o !== r && o.channelType === r.channelType && ((o.max ?? 0) > (r.max ?? 0) || (o.max === r.max && rows.indexOf(o) < rows.indexOf(r)))))
}

const oldText = (it: PlanItem, notKnown: string) => {
  const v = [...new Set(it.old.map((o) => o.value))]
  if (it.kind === "AVAILABILITY") return v.map((x) => x ?? notKnown).join(" / ")
  const n = v.filter((x): x is string => x !== null).map(Number)
  if (!n.length) return notKnown
  const [a, b] = [Math.min(...n), Math.max(...n)]
  return a === b ? inr(a) : `${inr(a)}–${inr(b)}`
}

export function EditPanel({ target, units, today, onClose, onChanged }: { target: EditTarget; units: GridUnit[]; today: string; onClose: () => void; onChanged: () => void }) {
  const tr = useTr()
  const [unitIds, setUnitIds] = useState(target.unitIds)
  const [start, setStart] = useState(target.start)
  const [end, setEnd] = useState(target.end)
  const [weekdays, setWeekdays] = useState<number[]>([])
  const [availability, setAvailability] = useState<"open" | "closed" | null>(null)
  const [prices, setPrices] = useState<Record<string, string>>({})
  const [all, setAll] = useState("")
  const [live, setLive] = useState<{ key: string; rows: Row[]; error: string | null } | null>(null)
  const [review, setReview] = useState<{ plan: Plan; hash: string; edit: EditInput; batchId: string; moved: boolean } | null>(null)
  const [batch, setBatch] = useState<{ id: string; lines: BatchLine[]; checks: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const single = unitIds.length === 1
  const selectionProblem = unitIds.length ? validateEdit({ unitIds, start, end, availability: "open" }, today) : null
  const selection = unitIds.length && !selectionProblem ? `${[...unitIds].sort().join()}|${start}|${end}` : ""

  // Current price on every channel, read live. Waits a moment so ticking several units sends one request.
  useEffect(() => {
    if (!selection) return
    let current = true
    const t = setTimeout(async () => {
      const [ids, s, e] = selection.split("|")
      const list = ids.split(",")
      const r = await channelPricesAction(list, s, e).catch(() => ({ ok: false as const, error: "Couldn't reach the OS. Check your connection." }))
      if (current) setLive({ key: selection, rows: r.ok ? toRows(r.data, list.length === 1) : [], error: r.ok ? null : r.error })
    }, 500)
    return () => { current = false; clearTimeout(t) }
  }, [selection])

  // After sending: read back from Hostex until everything is settled or the checks run out.
  const settled = !batch || batch.checks >= CHECK_AFTER_MS.length || (batch.lines.length > 0 && batch.lines.every((l) => l.status === "CONFIRMED" || l.status === "FAILED"))
  useEffect(() => {
    if (!batch || settled) return
    const t = setTimeout(async () => {
      const r = await checkBatchAction(batch.id).catch(() => null)
      if (!alive.current) return
      setBatch({ id: batch.id, lines: r?.ok ? r.data : batch.lines, checks: batch.checks + 1 })
      if (r?.ok) onChanged()
    }, CHECK_AFTER_MS[batch.checks])
    return () => clearTimeout(t)
  }, [batch, settled, onChanged])

  const rows = live?.key === selection ? live.rows : []
  const loadingPrices = Boolean(selection) && live?.key !== selection

  async function toReview() {
    const edit: EditInput = {
      unitIds, start, end, weekdays, availability,
      prices: rows.filter((r) => r.writable && prices[r.key]?.trim()).map((r) => ({ channelType: r.channelType, listingId: r.listingId, price: Number(prices[r.key]) })),
    }
    const problem = validateEdit(edit, today)
    if (problem) return setError(problem)
    setBusy(true); setError(null)
    const r = await previewEditAction(edit).catch(() => null)
    if (!alive.current) return
    setBusy(false)
    if (!r) return setError("Couldn't reach the OS. Check your connection.")
    if (!r.ok) return setError(r.error)
    setReview({ ...r.data, edit, batchId: crypto.randomUUID(), moved: false })
  }

  async function send() {
    if (!review) return
    setBusy(true); setError(null)
    const r = await applyEditAction(review.edit, review.hash, review.batchId).catch(() => null)
    if (!alive.current) return
    setBusy(false)
    if (!r) return setError("The answer didn't arrive. Press Send again: it will not be sent twice.")
    if (!r.ok) return setError(r.error)
    if (r.data.status === "changed") return setReview({ ...review, plan: r.data.plan, hash: r.data.hash, moved: true })
    setBatch({ id: r.data.batchId, lines: [], checks: 0 })
  }

  const title = batch ? "Sent to Hostex" : review ? "Check and send" : "Update price and availability"
  return (
    <Sheet open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{tr(title)}</SheetTitle>
          <SheetDescription>
            {batch ? tr("Hostex applies changes in the background, then passes them to each channel.")
              : review ? tr("Nothing has been sent yet.") : tr("Changes go to Hostex, and from there to the booking sites.")}
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4">
          {batch ? (
            <>
              {!batch.lines.length && !settled && <p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{tr("Checking with Hostex…")}</p>}
              <ul className="flex flex-col divide-y divide-border" aria-live="polite">
                {batch.lines.map((l) => (
                  <li key={l.id} className="flex items-start gap-2 py-2.5">
                    {l.status === "CONFIRMED" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                      : l.status === "FAILED" ? <CircleX className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden /> : <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
                    <div className="min-w-0">
                      <p className="font-medium">{l.unitName}{l.channelType ? ` · ${channelName(l.channelType)}` : ""}</p>
                      <p className="text-muted-foreground">
                        {l.kind === "PRICE" ? inr(l.newValue) : tr(l.newValue === "open" ? "Open" : "Closed")}, {tr(l.nights === 1 ? "1 night" : "{n} nights", { n: l.nights })}: {tr(l.status === "CONFIRMED" ? "confirmed on Hostex" : l.status === "FAILED" ? "refused by Hostex" : "not confirmed yet")}
                      </p>
                      {l.status === "FAILED" && l.error && <p className="break-words text-destructive">{l.error}</p>}
                    </div>
                  </li>
                ))}
              </ul>
              {settled && !(batch.lines.length && batch.lines.every((l) => l.status === "CONFIRMED")) && (
                <p role="alert" className="text-destructive">{tr("Not everything was confirmed. Check these nights in Hostex.")}</p>
              )}
            </>
          ) : review ? (
            <>
              {review.moved && <p role="alert" className="text-destructive">{tr("Hostex changed while you were reviewing. Nothing was sent. Check the new list.")}</p>}
              <ul className="flex flex-col divide-y divide-border">
                {review.plan.items.map((it) => (
                  <li key={`${it.unitId}|${it.kind}|${it.listingId}`} className="py-2.5">
                    <p className="font-medium">{it.unitName}{it.channelType ? ` · ${channelName(it.channelType)}` : ` · ${tr("All channels")}`}</p>
                    <p className="tabular-nums">{it.kind === "PRICE" ? oldText(it, tr("Not known")) : oldText(it, "not known").split(" / ").map((x) => tr(x === "open" ? "Open" : x === "closed" ? "Closed" : "Not known")).join(" / ")} → <strong>{it.kind === "PRICE" ? inr(it.newValue) : tr(it.newValue === "open" ? "Open" : "Closed")}</strong></p>
                    <p className="text-muted-foreground">{ranges(it.dates)}</p>
                    {it.large && <p className="mt-1 flex items-center gap-1.5 text-destructive"><TriangleAlert className="h-4 w-4" aria-hidden />{tr("Big change: more than 40% from the current price.")}</p>}
                  </li>
                ))}
              </ul>
              {!review.plan.items.length && <p>{tr("Nothing to change.")}</p>}
              {review.plan.notes.length > 0 && <ul className="list-disc pl-4 text-muted-foreground">{review.plan.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            </>
          ) : (
            <>
              <fieldset>
                <legend className="mb-1.5 flex w-full items-center font-medium">{tr("Units")}</legend>
                <Button size="sm" variant="ghost" className="mb-1 -ml-2" onClick={() => setUnitIds(unitIds.length === units.length ? [] : units.map((u) => u.id))}>{tr(unitIds.length === units.length ? "Clear all" : "Select all")}</Button>
                <div className="grid grid-cols-2 gap-x-3">
                  {units.map((u) => (
                    <label key={u.id} className="flex min-h-9 min-w-0 items-center gap-2">
                      <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={unitIds.includes(u.id)} onChange={(e) => setUnitIds((x) => (e.target.checked ? [...x, u.id] : x.filter((i) => i !== u.id)))} />
                      <span className="truncate" title={u.name}>{u.name}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5"><Label htmlFor="cal-start">{tr("First night")}</Label><Input id="cal-start" type="date" min={today} max={addDays(today, MAX_AHEAD_DAYS)} value={start} onChange={(e) => { setStart(e.target.value); if (e.target.value > end) setEnd(e.target.value) }} /></div>
                <div className="grid gap-1.5"><Label htmlFor="cal-end">{tr("Last night")}</Label><Input id="cal-end" type="date" min={start || today} max={addDays(today, MAX_AHEAD_DAYS)} value={end} onChange={(e) => setEnd(e.target.value)} /></div>
              </div>

              <fieldset>
                <legend className="mb-1.5 font-medium">{tr("Only these days (optional)")}</legend>
                <div className="grid grid-cols-7 gap-1">
                  {WEEKDAYS.map((w, i) => (
                    <Button key={w} size="sm" className="px-0" variant={weekdays.includes(i) ? "default" : "outline"} aria-pressed={weekdays.includes(i)} onClick={() => setWeekdays((x) => (x.includes(i) ? x.filter((d) => d !== i) : [...x, i].sort()))}>{tr(w)}</Button>
                  ))}
                </div>
              </fieldset>

              <fieldset>
                <legend className="mb-1.5 font-medium">{tr("Availability (all channels)")}</legend>
                <div className="grid grid-cols-3 gap-1">
                  {([[null, "No change"], ["open", "Open"], ["closed", "Closed"]] as const).map(([v, label]) => (
                    <Button key={label} size="sm" variant={availability === v ? "default" : "outline"} aria-pressed={availability === v} onClick={() => setAvailability(v)}>{tr(label)}</Button>
                  ))}
                </div>
              </fieldset>

              <fieldset>
                <legend className="mb-1.5 font-medium">{tr("Price per night")}</legend>
                {selectionProblem && <p className="text-destructive">{tr(selectionProblem)}</p>}
                {!unitIds.length && <p className="text-muted-foreground">{tr("Pick units to see their prices.")}</p>}
                {loadingPrices && <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{tr("Reading current prices…")}</p>}
                {live?.key === selection && live.error && <p role="alert" className="text-destructive">{tr(live.error)}</p>}
                {rows.length > 0 && (
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-end gap-2">
                      <div className="grid flex-1 gap-1.5"><Label htmlFor="cal-all">{tr("Same price everywhere")}</Label><Input id="cal-all" inputMode="numeric" placeholder="₹" value={all} onChange={(e) => setAll(e.target.value.replace(/\D/g, ""))} /></div>
                      <Button variant="outline" disabled={!all} onClick={() => setPrices(Object.fromEntries(mainRates(rows).map((r) => [r.key, all])))}>{tr("Fill")}</Button>
                    </div>
                    {rows.map((r) => (
                      <div key={r.key} className="grid grid-cols-[1fr_7rem] items-center gap-3">
                        <Label htmlFor={`cal-${r.key}`} className="flex min-w-0 flex-col items-start gap-0.5">
                          <span className="max-w-full truncate">{r.label}</span>
                          <span className="font-normal tabular-nums text-muted-foreground">{r.min === null ? tr("Current price not known") : `${tr("Now")} ${r.min === r.max ? inr(r.min) : `${inr(r.min)}–${inr(r.max!)}`}`}</span>
                        </Label>
                        {r.writable ? <Input id={`cal-${r.key}`} inputMode="numeric" placeholder={tr("No change")} value={prices[r.key] ?? ""} onChange={(e) => setPrices((x) => ({ ...x, [r.key]: e.target.value.replace(/\D/g, "") }))} />
                          : <span className="text-xs text-muted-foreground">{tr("Change in Hostex")}</span>}
                      </div>
                    ))}
                    {single && rows.some((r) => r.listingId) && <p className="text-xs text-muted-foreground">{tr("Fill changes only the highest rate on a channel with several rates. The others are often discounts that the channel works out from it.")}</p>}
                    {!single && <p className="text-xs text-muted-foreground">{tr("Each price is set on every selected unit listed on that channel.")}</p>}
                  </div>
                )}
              </fieldset>
            </>
          )}
          {error && <p role="alert" className="text-destructive">{tr(error)}</p>}
        </div>

        <div className="flex gap-2 border-t border-border p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {batch ? <Button className="flex-1" onClick={onClose}>{tr("Done")}</Button>
            : review ? (
              <>
                <Button variant="outline" disabled={busy} onClick={() => { setReview(null); setError(null) }}>{tr("Back")}</Button>
                <Button className="flex-1" disabled={busy || !review.plan.items.length} onClick={() => void send()}>{busy && <Loader2 className="animate-spin" aria-hidden />}{tr("Send to Hostex")}</Button>
              </>
            ) : <Button className="flex-1" disabled={busy || !selection || loadingPrices} onClick={() => void toReview()}>{busy && <Loader2 className="animate-spin" aria-hidden />}{tr("Review changes")}</Button>}
        </div>
      </SheetContent>
    </Sheet>
  )
}
