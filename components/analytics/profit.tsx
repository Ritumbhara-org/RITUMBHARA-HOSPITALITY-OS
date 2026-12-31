"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Copy, Download, Loader2, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { addCostAction, copyStandingAction, refreshHostexCostsAction, removeCostAction, setHeadAction } from "@/app/actions/analytics"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { CATEGORIES, HOSTEX_COSTS_FROM, NOT_COUNTED, STANDING, headsMissing, type Cost, type ProfitPeriod } from "@/lib/analytics/money"
import { enteredTwice } from "@/lib/analytics/fixed"
import type { Report } from "@/lib/analytics/report"
import { ShareRows } from "./charts"
import { FixedCosts } from "./fixed"
import { inr, pct, saveCsv, Section } from "./parts"

export const OFFLINE = { ok: false as const, error: "Couldn't reach the OS. Check your connection." }
export const select = "h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 sm:text-sm"
export const monthName = (m: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(m + "-01T00:00:00Z"))
const share = (a: number | null, b: number) => (a === null || !b ? null : a / b)

export function ProfitTab({ profit, today }: { profit: Report["profit"]; today: string }) {
  const tr = useTr()
  const router = useRouter()
  const { periods, costs, units } = profit
  const months = periods.filter((p) => p.key !== "all")
  // Opens on the newest month with costs, and moves there when this month's first arrive from Hostex.
  const newest = () => (months.filter((m) => m.total.expenses > 0).pop() ?? months[months.length - 1])?.key ?? ""
  const [picked, setKey] = useState<string | null>(null)
  const key = picked ?? newest()
  const [unit, setUnit] = useState("")
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hostex, setHostex] = useState<{ busy: boolean; error: string | null }>({ busy: profit.ready, error: null })
  const asked = useRef(false)
  useEffect(() => {
    if (!profit.ready || asked.current) return
    asked.current = true
    void refreshHostexCostsAction().catch(() => OFFLINE).then((r) => { setHostex({ busy: false, error: r.ok ? null : r.error }); if (r.ok) router.refresh() })
  }, [profit.ready, router])
  const p = periods.find((x) => x.key === key) ?? periods[periods.length - 1]
  if (!p) return <p className="text-sm text-muted-foreground">{tr("No finished nights in this period yet.")}</p>

  const name = (x: ProfitPeriod) => (x.key === "all" ? tr("All months with costs") : monthName(x.key) + (x.partial ? ` (${tr("so far")})` : ""))
  const t = p.total
  const line = p.lines.find((l) => l.id === unit)
  const shown = line ?? p.total
  const heads = Object.entries(shown.costs).sort((a, b) => b[1] - a[1])
  const missing = p.lines.filter((l) => !l.expenses).map((l) => l.name)
  const noCosts = missing.length === p.lines.length
  const fromHostex = p.key !== "all" && p.key >= HOSTEX_COSTS_FROM
  // Heads the last month with costs had and this one lacks: until they are in, profit looks better than it is.
  const absent = p.key === "all" ? [] : headsMissing(months, p.key)
  const twice = p.key === "all" ? [] : enteredTwice(costs, p.key)
  const canCopy = profit.ready && p.key !== "all" && !fromHostex && months.some((m) => m.key < p.key && m.total.expenses > 0) && !STANDING.some((c) => t.costs[c])
  const list = costs.filter((c) => c.month === p.key && (!line || c.unitIds.includes(line.id)))
  const cards = [
    ["Gross revenue", inr(t.gross), tr("before commission, without GST")],
    ["Net revenue", inr(t.net), tr("after {c} commission", { c: inr(t.commission) })],
    ["Costs", noCosts ? "–" : inr(t.expenses), noCosts ? tr("not entered yet") : tr("{p}% of net revenue", { p: Math.round((share(t.expenses, t.net) ?? 0) * 100) })],
    ["Profit", inr(t.profit), t.profit === null ? tr("needs costs for every unit") : tr("{p}% of gross revenue", { p: Math.round((share(t.profit, t.gross) ?? 0) * 100) })],
  ]

  async function act(work: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) {
    setBusy(true)
    const r = await work().catch(() => OFFLINE)
    setBusy(false)
    if (!r.ok) return void toast.error(tr(r.error))
    toast.success(tr(done))
    router.refresh()
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={tr("Month")} className={`${select} flex-1 sm:w-56 sm:flex-none`} value={p.key} onChange={(e) => setKey(e.target.value)}>
          {[...periods].reverse().map((x) => <option key={x.key} value={x.key}>{name(x)}</option>)}
        </select>
        {fromHostex && <p className="order-last w-full text-sm text-muted-foreground" aria-live="polite">{hostex.busy ? tr("Getting costs from Hostex…") : hostex.error ? <span className="text-destructive">{tr(hostex.error)}</span> : tr("Costs from Hostex, up to date.")}</p>}
        {profit.ready && <Button onClick={() => setAdding(true)}><Plus aria-hidden />{tr("Add a cost")}</Button>}
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([l, v, s]) => <div key={l} className="min-w-0 rounded-xl border border-border bg-card p-3.5"><dt className="text-sm text-muted-foreground">{tr(l)}</dt><dd className={`mt-1 truncate text-2xl font-semibold ${l === "Profit" && (t.profit ?? 0) < 0 ? "text-destructive" : ""}`}>{v}</dd><dd className="mt-1 text-xs text-muted-foreground">{s}</dd></div>)}
      </dl>

      {!profit.ready ? <p className="text-sm text-muted-foreground">{tr("Costs are not set up yet.")}</p> : (noCosts || absent.length > 0 || missing.length > 0 || twice.length > 0) && (
        <div className="flex flex-col items-start gap-2 rounded-xl border border-border p-4 text-sm">
          {noCosts ? <p>{tr("No costs entered for this month yet, so there is no profit figure.")}</p> : (
            <>
              {absent.length > 0 && <p><strong className="font-medium">{tr("Profit looks higher than it is.")}</strong> {tr("The month before had these costs and this one does not:")} {absent.map((h) => tr(h)).join(", ")}</p>}
              {twice.map((x) => <p key={x.category}><strong className="font-medium">{tr("Counted twice?")}</strong> {tr("{c} is a fixed cost and was also entered for:", { c: tr(x.category) })} {x.unitIds.map((id) => units.find((u) => u.id === id)?.name ?? "?").join(", ")}</p>)}
              {missing.length > 0 && <p>{tr("No costs entered for:")} {missing.join(", ")}</p>}
            </>
          )}
          {canCopy && <Button variant="outline" className="h-auto min-h-10 whitespace-normal text-left" disabled={busy} onClick={() => void act(() => copyStandingAction(p.key), "Copied. Now add the bills for this month.")}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <Copy aria-hidden />}{tr("Copy rent, staff and software from the month before")}</Button>}
        </div>
      )}

      <Section title={tr("Unit by unit")} note={tr("Tap a unit to see its costs.")} action={<Button size="sm" variant="outline" onClick={() => download(p)}><Download aria-hidden />{tr("Excel (CSV)")}</Button>}>
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="w-full min-w-max text-sm">
            <thead><tr className="border-b border-border text-muted-foreground">{["Unit", "Profit", "Gross revenue", "Commission", "Net revenue", "Costs", "Margin", "GOPPAR"].map((h, i) => <th key={h} scope="col" className={`px-3 py-2 font-medium last:pr-4 sm:last:pr-5 ${i ? "text-right" : "sticky left-0 bg-card pl-4 text-left sm:pl-5"}`}>{tr(h)}</th>)}</tr></thead>
            <tbody>
              {[...p.lines, { ...t, id: "", name: tr("Total") }].map((l) => (
                <tr key={l.id || "total"} className={`border-b border-border/60 last:border-0 ${l.id ? "" : "font-semibold"} ${unit && l.id === unit ? "bg-muted" : ""}`}>
                  <th scope="row" className={`sticky left-0 max-w-40 p-0 text-left sm:max-w-none ${unit && l.id === unit ? "bg-muted" : "bg-card"}`}>
                    {l.id ? <button type="button" aria-pressed={unit === l.id} title={l.name} onClick={() => setUnit(unit === l.id ? "" : l.id)} className="block min-h-11 w-full truncate px-3 pl-4 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:pl-5">{l.name}</button> : <span className="block px-3 py-2.5 pl-4 sm:pl-5">{l.name}</span>}
                  </th>
                  {[inr(l.profit), inr(l.gross), inr(l.commission) + (l.uncertain > 0 ? "*" : ""), inr(l.net), l.costed ? inr(l.expenses) : l.expenses ? inr(l.expenses) : "–", pct(share(l.profit, l.gross)), inr(share(l.profit, l.available))].map((c, i) => <td key={i} className={`px-3 py-2.5 text-right tabular-nums last:pr-4 sm:last:pr-5 ${i === 0 ? "font-semibold" : ""} ${i === 0 && (l.profit ?? 0) < 0 ? "text-destructive" : ""}`}>{c}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {t.uncertain > 0 && <p className="mt-3 text-xs text-muted-foreground">{tr("* Commission is not known yet for bookings worth {v} (Agoda, Booking.com and others). Their net revenue and profit are shown too high until it is.", { v: inr(t.uncertain) })}</p>}
      </Section>

      {heads.length > 0 && (
        <Section title={line ? `${tr("Costs")}: ${line.name}` : tr("Where the money goes")} note={name(p)} action={line && <Button size="sm" variant="ghost" onClick={() => setUnit("")}>{tr("Show all units")}</Button>}>
          <ShareRows rows={heads.map(([c, v]) => ({ key: c, label: tr(c), share: v / shown.expenses, value: `${inr(v)} · ${pct(v / shown.expenses)}` }))} />
        </Section>
      )}

      {p.key !== "all" && list.length > 0 && (
        <Section title={tr("Costs entered")} note={fromHostex ? tr("From Hostex: change or delete them there. An entry naming only a property is split between its units, and one naming neither between all units. \"Not counted\" is left out of the totals.") : tr("The amount is for all the units named, split equally. A bill counts in the month it was entered for.")}>
          <CostList costs={list} units={units} busy={busy} onRemove={(id) => act(() => removeCostAction(id), "Cost removed.")} onHead={(id, head) => act(() => setHeadAction(id, head), "Moved.")} />
        </Section>
      )}

      {profit.fixed && <FixedCosts fixed={profit.fixed} units={units} today={today} />}

      {adding && <AddCost month={p.key === "all" ? months[months.length - 1].key : p.key} months={months.map((m) => m.key)} units={units} onClose={() => setAdding(false)} onSaved={(m) => { setAdding(false); setKey(m); setUnit(""); router.refresh() }} />}
    </>
  )
}

function CostList({ costs, units, busy, onRemove, onHead }: { costs: Cost[]; units: { id: string; name: string }[]; busy: boolean; onRemove: (id: string) => Promise<void>; onHead: (id: string, head: string) => Promise<void> }) {
  const tr = useTr()
  const [asking, setAsking] = useState("")
  const [moving, setMoving] = useState("")
  const names = (ids: string[]) => ids.length > 12 ? tr("{n} units", { n: ids.length }) : ids.map((id) => units.find((u) => u.id === id)?.name ?? "?").join(", ")
  return (
    <ul className="divide-y divide-border text-sm">
      {costs.map((c) => (
        <li key={c.id} className="flex items-start justify-between gap-3 py-2.5">
          <div className="min-w-0"><p className="font-medium">{tr(c.category)}{c.note ? <span className="font-normal text-muted-foreground"> · {c.note}</span> : null}</p><p className="text-xs text-muted-foreground">{names(c.unitIds)}</p>
            {c.source === "hostex" && c.unitIds.length > 0 && (moving === c.id
              ? <select autoFocus aria-label={`${tr("What for")}: ${c.note ?? c.category}`} className={`${select} mt-1.5`} disabled={busy} value={c.category} onChange={(e) => void onHead(c.id, e.target.value).then(() => setMoving(""))} onBlur={() => { if (!busy) setMoving("") }}>{[...CATEGORIES, NOT_COUNTED].map((h) => <option key={h} value={h}>{tr(h)}</option>)}</select>
              : <button type="button" className="min-h-8 text-xs underline underline-offset-2" onClick={() => setMoving(c.id)}>{tr("Move to another head")}</button>)}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <span className={`tabular-nums ${c.category === NOT_COUNTED ? "text-muted-foreground line-through" : ""}`}>{inr(c.amount)}</span>
            {c.source === "hostex" ? null : c.source === "fixed" ? <span className="text-xs text-muted-foreground">{tr("fixed")}</span> : asking === c.id
              ? <><Button size="sm" variant="destructive" disabled={busy} onClick={() => void onRemove(c.id).then(() => setAsking(""))}>{tr("Remove")}</Button><Button size="sm" variant="ghost" onClick={() => setAsking("")}>{tr("Keep")}</Button></>
              : <Button size="icon" variant="ghost" aria-label={`${tr("Remove")}: ${c.category}`} onClick={() => setAsking(c.id)}><Trash2 aria-hidden /></Button>}
          </div>
        </li>
      ))}
    </ul>
  )
}

export function UnitPicker({ units, picked, setPicked }: { units: { id: string; name: string; property: string }[]; picked: string[]; setPicked: (ids: string[]) => void }) {
  const tr = useTr()
  const groups = [...new Set(units.map((u) => u.property))].sort().map((g) => ({ name: g, ids: units.filter((u) => u.property === g).map((u) => u.id) }))
  const toggle = (ids: string[]) => setPicked(ids.every((i) => picked.includes(i)) ? picked.filter((i) => !ids.includes(i)) : [...new Set([...picked, ...ids])])
  return (
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-medium">{tr("Which units")}</legend>
        {groups.map((g) => (
          <div key={g.name}>
            <button type="button" className="mb-1 min-h-8 text-left text-xs text-muted-foreground underline underline-offset-2" onClick={() => toggle(g.ids)}>{g.name}: {tr(g.ids.every((i) => picked.includes(i)) ? "clear" : "choose all")}</button>
            <div className="flex flex-wrap gap-1.5">{units.filter((u) => u.property === g.name).map((u) => <Button key={u.id} type="button" size="sm" className="max-w-full" variant={picked.includes(u.id) ? "default" : "outline"} aria-pressed={picked.includes(u.id)} onClick={() => toggle([u.id])}><span className="truncate">{u.name}</span></Button>)}</div>
          </div>
        ))}
      </fieldset>
  )
}

function AddCost({ month: first, months, units, onClose, onSaved }: { month: string; months: string[]; units: { id: string; name: string; property: string }[]; onClose: () => void; onSaved: (month: string) => void }) {
  const tr = useTr()
  const [month, setMonth] = useState(first)
  const [category, setCategory] = useState("")
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [picked, setPicked] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const r = await addCostAction({ month, category, amount: Number(amount), unitIds: picked, note }).catch(() => OFFLINE)
    setSaving(false)
    if (!r.ok) return setError(r.error)
    toast.success(tr("Cost saved."))
    onSaved(month)
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{tr("Add a cost")}</DialogTitle><DialogDescription>{tr("A cost for several units is split equally between them. Leave out channel commission (already taken off) and anything already entered in Hostex.")}</DialogDescription></DialogHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex min-w-0 flex-col gap-1.5"><Label htmlFor="cost-month">{tr("Month")}</Label><select id="cost-month" className={select} value={month} onChange={(e) => setMonth(e.target.value)}>{[...months].reverse().map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select></div>
            <div className="flex min-w-0 flex-col gap-1.5"><Label htmlFor="cost-amount">{tr("Amount (₹)")}</Label><Input id="cost-amount" type="number" inputMode="decimal" min="0.01" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          </div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="cost-category">{tr("What for")}</Label><select id="cost-category" className={select} required value={category} onChange={(e) => setCategory(e.target.value)}><option value="">{tr("Choose")}</option>{CATEGORIES.map((c) => <option key={c} value={c}>{tr(c)}</option>)}</select></div>
          <UnitPicker units={units} picked={picked} setPicked={setPicked} />
          <div className="flex flex-col gap-1.5"><Label htmlFor="cost-note">{tr("Note (optional)")}</Label><Input id="cost-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></div>
          {error && <p role="alert" className="text-sm text-destructive">{tr(error)}</p>}
          <Button type="submit" disabled={saving}>{saving && <Loader2 className="animate-spin" aria-hidden />}{tr("Save cost")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function download(p: ProfitPeriod) {
  const heads = Object.keys(p.total.costs).sort()
  const n = (x: number | null) => (x === null ? "" : x.toFixed(2))
  const row = (l: ProfitPeriod["total"], name: string, property: string) => [name, property, n(l.gross), n(l.commission), n(l.uncertain), n(l.net), ...heads.map((h) => n(l.costs[h] ?? 0)), n(l.expenses), n(l.profit), l.available]
  saveCsv(`profit_${p.key}.csv`, [
    ["Period", p.start, p.end], [],
    ["Unit", "Property", "Gross revenue", "Commission", "Revenue with commission not known", "Net revenue", ...heads, "Total costs", "Profit", "Nights available"],
    ...p.lines.map((l) => row(l, l.name, l.property)), row(p.total, "Total", ""),
  ])
}
