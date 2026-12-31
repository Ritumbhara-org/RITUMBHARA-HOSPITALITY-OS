"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Download, Loader2, Pencil, Plus } from "lucide-react"
import { toast } from "sonner"
import { recordPaymentAction, refreshHostexCostsAction, saveOwnerAction, undoPaymentAction } from "@/app/actions/analytics"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { Owner, OwnerMonth } from "@/lib/analytics/owners"
import type { Report } from "@/lib/analytics/report"
import { inr, saveCsv, Section } from "./parts"
import { OFFLINE, monthName, select } from "./profit"

type Data = NonNullable<Report["owners"]>
const LABEL = { PROFIT: "of profit", REVENUE: "of revenue", COMPANY: "" }

export function OwnersTab({ data, units }: { data: Report["owners"]; units: Report["profit"]["units"] }) {
  const tr = useTr()
  if (!data) return <p className="text-sm text-muted-foreground">{tr("Owner accounts are not set up yet.")}</p>
  return <Owners data={data} units={units} />
}

function Owners({ data, units }: { data: Data; units: Report["profit"]["units"] }) {
  const tr = useTr()
  const router = useRouter()
  const months = Object.keys(data.absent).sort().reverse()
  const [month, setMonth] = useState(months[0] ?? "")
  const [picked, setPicked] = useState("")
  const [editing, setEditing] = useState<Owner | "new" | null>(null)
  const [paying, setPaying] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hostex, setHostex] = useState<{ busy: boolean; error: string | null }>({ busy: true, error: null })
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current) return
    asked.current = true
    void refreshHostexCostsAction().catch(() => OFFLINE).then((r) => { setHostex({ busy: false, error: r.ok ? null : r.error }); if (r.ok) router.refresh() })
  }, [router])

  const rows = data.owners.flatMap((o) => { const s = data.months.find((m) => m.ownerId === o.id && m.month === month); return s ? [{ o, s }] : [] })
  const paidOut = rows.filter((r) => r.o.feeBase !== "COMPANY")
  const partial = rows.some((r) => r.s.partial)
  const absent = data.absent[month] ?? []
  const open = rows.find((r) => r.o.id === picked)
  const total = (f: (s: OwnerMonth) => number, of = rows) => of.reduce((a, r) => a + f(r.s), 0)
  const cards = [
    ["Due to owners", inr(total((s) => s.due - (s.payment?.amount ?? 0), paidOut)), partial ? tr("so far this month") : tr("after your share and TDS")],
    ["Your share from owners", inr(total((s) => s.fee, paidOut)), tr("company's percentage")],
    ["Profit from your own units", inr(total((s) => s.profit, rows.filter((r) => r.o.feeBase === "COMPANY"))), tr("no payout")],
    ["TDS to deposit", inr(total((s) => s.tds, paidOut)), tr("taken from owner payouts")],
  ]
  async function undo() {
    if (!open) return
    setBusy(true)
    const r = await undoPaymentAction(open.o.id, month).catch(() => OFFLINE)
    setBusy(false)
    setUndoing(false)
    if (!r.ok) return void toast.error(tr(r.error))
    toast.success(tr("Payment removed."))
    router.refresh()
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={tr("Month")} className={`${select} flex-1 sm:w-56 sm:flex-none`} value={month} onChange={(e) => setMonth(e.target.value)}>
          {months.map((m) => <option key={m} value={m}>{monthName(m)}{data.months.some((x) => x.month === m && x.partial) ? ` (${tr("so far")})` : ""}</option>)}
        </select>
        <Button variant="outline" onClick={() => setEditing("new")}><Plus aria-hidden />{tr("Add an owner")}</Button>
        <p className="w-full text-sm text-muted-foreground" aria-live="polite">{hostex.busy ? tr("Getting costs from Hostex…") : hostex.error ? <span className="text-destructive">{tr(hostex.error)}</span> : tr("Costs from Hostex, up to date.")}</p>
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([l, v, s]) => <div key={l} className="min-w-0 rounded-xl border border-border bg-card p-3.5"><dt className="text-sm text-muted-foreground">{tr(l)}</dt><dd className="mt-1 truncate text-2xl font-semibold">{v}</dd><dd className="mt-1 text-xs text-muted-foreground">{s}</dd></div>)}
      </dl>

      {(partial || absent.length > 0 || data.noOwner.length > 0) && (
        <div className="flex flex-col gap-2 rounded-xl border border-border p-4 text-sm">
          {partial && <p>{tr("This month is not over. Figures cover finished nights only, and it can be marked as paid once it ends.")}</p>}
          {absent.length > 0 && <p><strong className="font-medium">{tr("Payouts look higher than they are.")}</strong> {tr("The month before had these costs and this one does not:")} {absent.map((h) => tr(h)).join(", ")}</p>}
          {data.noOwner.length > 0 && <p>{tr("No owner set for:")} {data.noOwner.join(", ")}</p>}
        </div>
      )}

      <Section title={tr("Owner by owner")} note={tr("Tap an owner for the full statement.")}>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">{tr("Nothing for this month yet.")}</p> : (
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="w-full min-w-max text-sm">
              <thead><tr className="border-b border-border text-muted-foreground">{["Owner", "Due", "Revenue", "Costs", "Profit", "Your share", "TDS"].map((h, i) => <th key={h} scope="col" className={`px-3 py-2 font-medium last:pr-4 sm:last:pr-5 ${i ? "text-right" : "sticky left-0 bg-card pl-4 text-left sm:pl-5"}`}>{tr(h)}</th>)}</tr></thead>
              <tbody>
                {rows.map(({ o, s }) => (
                  <tr key={o.id} className={`border-b border-border/60 last:border-0 ${picked === o.id ? "bg-muted" : ""}`}>
                    <th scope="row" className={`sticky left-0 max-w-40 p-0 text-left sm:max-w-none ${picked === o.id ? "bg-muted" : "bg-card"}`}><button type="button" aria-pressed={picked === o.id} title={o.name} onClick={() => setPicked(picked === o.id ? "" : o.id)} className="block min-h-11 w-full truncate px-3 pl-4 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:pl-5">{o.name}</button></th>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{o.feeBase === "COMPANY" ? "–" : s.payment ? tr("Paid") : inr(s.due)}</td>
                    {[s.revenue, s.expenses, s.profit, s.fee, s.tds].map((n, i) => <td key={i} className={`px-3 py-2.5 text-right tabular-nums last:pr-4 sm:last:pr-5 ${n < 0 ? "text-destructive" : ""}`}>{inr(n)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {open && (
        <Section title={open.o.name} note={`${monthName(month)}${open.s.partial ? ` (${tr("so far")})` : ""} · ${terms(open.o, tr)}`} action={<Button size="sm" variant="ghost" onClick={() => setEditing(open.o)}><Pencil aria-hidden />{tr("Edit terms")}</Button>}>
          <dl className="flex flex-col text-sm">
            {linesOf(open.o, open.s, tr).map((l, i) => <div key={i} className={`flex justify-between gap-4 py-1.5 ${l.strong ? "border-t border-border font-semibold" : ""} ${l.sub ? "pl-4 text-muted-foreground" : ""}`}><dt className="min-w-0">{l.label}</dt><dd className={`shrink-0 tabular-nums ${l.strong && l.value < 0 ? "text-destructive" : ""}`}>{inr(l.value)}</dd></div>)}
          </dl>
          {open.s.uncertain > 0 && <p className="mt-3 text-xs text-muted-foreground">{tr("Commission is not known yet for bookings worth {v}. Wait for it before paying.", { v: inr(open.s.uncertain) })}</p>}
          {open.s.carryNext < 0 && <p className="mt-3 text-sm">{tr("Nothing to pay. The loss of {v} is carried into next month.", { v: inr(-open.s.carryNext) })}</p>}
          <h3 className="mt-5 mb-1 text-sm font-medium">{tr("Unit by unit")}</h3>
          <ul className="divide-y divide-border text-sm">{open.s.units.map((u) => <li key={u.id} className="py-2"><div className="flex justify-between gap-3"><span className="min-w-0 truncate font-medium">{u.name}</span><span className="shrink-0 tabular-nums">{inr(u.profit)}</span></div><p className="text-xs text-muted-foreground">{tr("Revenue {r}, commission {c}, costs {e}", { r: inr(u.gross), c: inr(u.commission), e: inr(u.expenses + u.refunds) })}</p></li>)}</ul>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => download(open.o, open.s, tr)}><Download aria-hidden />{tr("Statement (Excel)")}</Button>
            {open.o.feeBase !== "COMPANY" && !open.s.payment && !open.s.partial && open.s.due > 0 && <Button onClick={() => setPaying(true)}>{tr("Mark as paid")}</Button>}
            {open.s.payment && (undoing
              ? <><Button variant="destructive" disabled={busy} onClick={() => void undo()}>{tr("Yes, remove the payment")}</Button><Button variant="ghost" onClick={() => setUndoing(false)}>{tr("Keep")}</Button></>
              : <Button variant="ghost" onClick={() => setUndoing(true)}>{tr("Undo payment")}</Button>)}
          </div>
          {open.s.payment && <p className="mt-3 text-sm">{tr("Paid {v} on {d}.", { v: inr(open.s.payment.amount), d: open.s.payment.paidOn })}{open.s.due - open.s.payment.amount > 0.5 ? ` ${tr("{v} is still to be paid and moves to next month.", { v: inr(open.s.due - open.s.payment.amount) })}` : ""}</p>}
          {open.s.payment && Math.abs(open.s.drift) > 1 && <p className="mt-2 text-sm text-destructive">{tr("Bookings or costs changed after this was paid. Today the amount due would be {v}.", { v: inr(open.s.due + open.s.drift) })}</p>}
        </Section>
      )}

      {editing && <EditOwner owner={editing === "new" ? null : editing} owners={data.owners} units={units} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); router.refresh() }} />}
      {paying && open && <Pay owner={open.o} s={open.s} onClose={() => setPaying(false)} onSaved={() => { setPaying(false); router.refresh() }} />}
    </>
  )
}

type Tr = ReturnType<typeof useTr>
const terms = (o: Owner, tr: Tr) => (o.feeBase === "COMPANY" ? tr("Your own units: no payout") : `${tr("Your share")} ${o.feePercent}% ${tr(LABEL[o.feeBase])}, TDS ${o.tdsPercent}%`)

function linesOf(o: Owner, s: OwnerMonth, tr: Tr): { label: string; value: number; sub?: boolean; strong?: boolean }[] {
  return [
    { label: tr("Revenue (without GST)"), value: s.gross },
    { label: tr("Channel commission"), value: -s.commission },
    ...(s.refunds ? [{ label: tr("Guest refunds"), value: -s.refunds }] : []),
    { label: tr("Revenue after commission"), value: s.revenue, strong: true },
    ...Object.entries(s.costs).sort((a, b) => b[1] - a[1]).map(([h, v]) => ({ label: tr(h), value: -v, sub: true })),
    { label: tr("Total costs"), value: -s.expenses },
    { label: tr("Profit"), value: s.profit, strong: true },
    ...(o.feeBase === "COMPANY" ? [] : [
      { label: `${tr("Management share")} (${o.feePercent}% ${tr(LABEL[o.feeBase])})`, value: -s.fee },
      ...(s.carried ? [{ label: tr("Loss from the month before"), value: s.carried }] : []),
      { label: `TDS (${o.tdsPercent}%)`, value: -s.tds },
      ...(s.unpaidBefore ? [{ label: tr("Still unpaid from before"), value: s.unpaidBefore }] : []),
      { label: tr("Due to owner"), value: s.due, strong: true },
    ]),
  ]
}

function download(o: Owner, s: OwnerMonth, tr: Tr) {
  saveCsv(`statement_${o.name.replace(/[^\p{L}\p{N}]+/gu, "_")}_${s.month}.csv`, [
    ["Owner", o.name], ["Month", monthName(s.month) + (s.partial ? " (so far)" : "")], ["Terms", terms(o, tr).replace(tr("Your share"), tr("Management share"))], [],
    ...linesOf(o, s, tr).map((l) => [l.label, l.value.toFixed(2)]), [],
    ["Unit", "Revenue", "Commission", "Refunds", "Costs", "Profit"],
    ...s.units.map((u) => [u.name, ...[u.gross, u.commission, u.refunds, u.expenses, u.profit].map((n) => n.toFixed(2))]),
    ...(s.payment ? [[], ["Paid", s.payment.amount.toFixed(2)], ["Paid on", s.payment.paidOn]] : []),
  ])
}

function Pay({ owner, s, onClose, onSaved }: { owner: Owner; s: OwnerMonth; onClose: () => void; onSaved: () => void }) {
  const tr = useTr()
  const [amount, setAmount] = useState(s.due.toFixed(2))
  const [paidOn, setPaidOn] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const r = await recordPaymentAction({ ownerId: owner.id, month: s.month, amount: Number(amount), paidOn, due: s.due }).catch(() => OFFLINE)
    setSaving(false)
    if (!r.ok) return setError(r.error)
    toast.success(tr("Marked as paid."))
    onSaved()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{tr("Mark as paid")}: {owner.name}</DialogTitle><DialogDescription>{tr("This only keeps a record. Send the money from your bank first. The month's figures are then locked; a smaller amount moves the rest to next month.")}</DialogDescription></DialogHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5"><Label htmlFor="pay-amount">{tr("Amount paid (₹)")}</Label><Input id="pay-amount" type="number" inputMode="decimal" min="0.01" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="pay-date">{tr("Paid on")}</Label><Input id="pay-date" type="date" required value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></div>
          {error && <p role="alert" className="text-sm text-destructive">{tr(error)}</p>}
          <Button type="submit" disabled={saving}>{saving && <Loader2 className="animate-spin" aria-hidden />}{tr("Save")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EditOwner({ owner, owners, units, onClose, onSaved }: { owner: Owner | null; owners: Owner[]; units: Report["profit"]["units"]; onClose: () => void; onSaved: () => void }) {
  const tr = useTr()
  const [name, setName] = useState(owner?.name ?? "")
  const [picked, setPicked] = useState<string[]>(owner?.unitIds ?? [])
  const [base, setBase] = useState<Owner["feeBase"]>(owner?.feeBase ?? "PROFIT")
  const [fee, setFee] = useState(owner ? String(owner.feePercent) : "")
  const [tds, setTds] = useState(owner ? String(owner.tdsPercent) : "1")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const taken = new Set(owners.filter((o) => o.id !== owner?.id).flatMap((o) => o.unitIds))
  const free = units.filter((u) => !taken.has(u.id))
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const r = await saveOwnerAction({ id: owner?.id, name, unitIds: picked, feeBase: base, feePercent: base === "COMPANY" ? 100 : Number(fee), tdsPercent: base === "COMPANY" ? 0 : Number(tds) }).catch(() => OFFLINE)
    setSaving(false)
    if (!r.ok) return setError(r.error)
    toast.success(tr("Saved."))
    onSaved()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{tr(owner ? "Edit terms" : "Add an owner")}</DialogTitle><DialogDescription>{tr("Changes apply to every month not yet marked as paid.")}</DialogDescription></DialogHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5"><Label htmlFor="owner-name">{tr("Owner")}</Label><Input id="owner-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="owner-base">{tr("Your share is a percentage of")}</Label><select id="owner-base" className={select} value={base} onChange={(e) => setBase(e.target.value as Owner["feeBase"])}><option value="PROFIT">{tr("Profit (after costs)")}</option><option value="REVENUE">{tr("Revenue after commission")}</option><option value="COMPANY">{tr("Nothing: these are our own units")}</option></select></div>
          {base !== "COMPANY" && <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5"><Label htmlFor="owner-fee">{tr("Your share (%)")}</Label><Input id="owner-fee" type="number" inputMode="decimal" min="0" max="100" step="0.01" required value={fee} onChange={(e) => setFee(e.target.value)} /></div>
            <div className="flex flex-col gap-1.5"><Label htmlFor="owner-tds">TDS (%)</Label><Input id="owner-tds" type="number" inputMode="decimal" min="0" max="100" step="0.01" required value={tds} onChange={(e) => setTds(e.target.value)} /></div>
          </div>}
          <fieldset><legend className="mb-2 text-sm font-medium">{tr("Which units")}</legend>
            {free.length === 0 ? <p className="text-sm text-muted-foreground">{tr("Every unit already has an owner.")}</p> : <div className="flex flex-wrap gap-1.5">{free.map((u) => <Button key={u.id} type="button" size="sm" className="max-w-full" variant={picked.includes(u.id) ? "default" : "outline"} aria-pressed={picked.includes(u.id)} onClick={() => setPicked((now) => (now.includes(u.id) ? now.filter((i) => i !== u.id) : [...now, u.id]))}><span className="truncate">{u.name}</span></Button>)}</div>}
          </fieldset>
          {error && <p role="alert" className="text-sm text-destructive">{tr(error)}</p>}
          <Button type="submit" disabled={saving}>{saving && <Loader2 className="animate-spin" aria-hidden />}{tr("Save")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
