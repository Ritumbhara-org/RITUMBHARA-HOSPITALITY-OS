"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Plus } from "lucide-react"
import { toast } from "sonner"
import { saveFixedAction, stopFixedAction } from "@/app/actions/analytics"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { nextMonth, type FixedCost } from "@/lib/analytics/fixed"
import { CATEGORIES } from "@/lib/analytics/money"
import { inr, Section } from "./parts"
import { OFFLINE, UnitPicker, monthName, select } from "./profit"

type Units = { id: string; name: string; property: string }[]

export function FixedCosts({ fixed, units, today }: { fixed: FixedCost[]; units: Units; today: string }) {
  const tr = useTr()
  const router = useRouter()
  const [editing, setEditing] = useState<FixedCost | "new" | null>(null)
  const [asking, setAsking] = useState("")
  const [busy, setBusy] = useState(false)
  const month = today.slice(0, 7)
  const going = fixed.filter((f) => f.until === null || f.until >= month)
  async function stop(id: string) {
    setBusy(true)
    const r = await stopFixedAction(id).catch(() => OFFLINE)
    setBusy(false)
    setAsking("")
    if (!r.ok) return void toast.error(tr(r.error))
    toast.success(tr("Stopped."))
    router.refresh()
  }
  return (
    <Section title={tr("Fixed every month")} note={tr("Added to each unit by itself, in full from the 1st. Don't enter these in Hostex too.")} action={<Button size="sm" variant="outline" onClick={() => setEditing("new")}><Plus aria-hidden />{tr("Add")}</Button>}>
      {going.length === 0 ? <p className="text-sm text-muted-foreground">{tr("None yet.")}</p> : (
        <ul className="divide-y divide-border text-sm">
          {going.map((f) => (
            <li key={f.id} className="py-3">
              <div className="flex justify-between gap-3"><span className="font-medium">{tr(f.category)}</span><span className="shrink-0 tabular-nums">{inr(f.amount)}</span></div>
              <p className="mt-0.5 text-xs text-muted-foreground">{f.unitIds.length > 1 ? `${tr("{v} each", { v: inr(f.amount / f.unitIds.length) })}: ` : ""}{f.unitIds.map((id) => units.find((u) => u.id === id)?.name ?? "?").join(", ")}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{tr("From {m}", { m: monthName(f.from) })}{f.until ? `, ${tr("last month {m}", { m: monthName(f.until) })}` : ""}</p>
              {!f.until && <div className="mt-1.5 flex flex-wrap gap-1.5">{asking === f.id
                ? <><Button size="sm" variant="destructive" disabled={busy} onClick={() => void stop(f.id)}>{f.from > month ? tr("Yes, remove it") : tr("Yes, stop after {m}", { m: monthName(month) })}</Button><Button size="sm" variant="ghost" onClick={() => setAsking("")}>{tr("Keep")}</Button></>
                : <><Button size="sm" variant="outline" onClick={() => setEditing(f)}>{tr("Change")}</Button><Button size="sm" variant="ghost" onClick={() => setAsking(f.id)}>{tr("Stop")}</Button></>}</div>}
            </li>
          ))}
        </ul>
      )}
      {editing && <EditFixed cost={editing === "new" ? null : editing} units={units} month={month} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); router.refresh() }} />}
    </Section>
  )
}

function EditFixed({ cost, units, month, onClose, onSaved }: { cost: FixedCost | null; units: Units; month: string; onClose: () => void; onSaved: () => void }) {
  const tr = useTr()
  // A cost that has not started can only be changed from its own first month on.
  const first = cost && cost.from > month ? cost.from : month
  const [category, setCategory] = useState(cost?.category ?? "")
  const [amount, setAmount] = useState(cost ? String(cost.amount) : "")
  const [from, setFrom] = useState(first)
  const [picked, setPicked] = useState<string[]>(cost?.unitIds ?? [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const each = Number(amount) > 0 && picked.length > 1 ? Number(amount) / picked.length : null
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const r = await saveFixedAction({ id: cost?.id, category, amount: Number(amount), unitIds: picked, from, note: cost?.note ?? undefined }).catch(() => OFFLINE)
    setSaving(false)
    if (!r.ok) return setError(r.error)
    toast.success(tr("Saved."))
    onSaved()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{tr(cost ? "Change a fixed cost" : "Add a fixed cost")}</DialogTitle><DialogDescription>{tr("The monthly amount for all the units chosen, split equally. Months before the one you choose stay as they are.")}</DialogDescription></DialogHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5"><Label htmlFor="fixed-category">{tr("What for")}</Label><select id="fixed-category" className={select} required value={category} onChange={(e) => setCategory(e.target.value)}><option value="">{tr("Choose")}</option>{CATEGORIES.map((c) => <option key={c} value={c}>{tr(c)}</option>)}</select></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex min-w-0 flex-col gap-1.5"><Label htmlFor="fixed-amount">{tr("Total a month (₹)")}</Label><Input id="fixed-amount" type="number" inputMode="decimal" min="0.01" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <div className="flex min-w-0 flex-col gap-1.5"><Label htmlFor="fixed-from">{tr("From")}</Label><select id="fixed-from" className={select} value={from} onChange={(e) => setFrom(e.target.value)}>{[0, 1, 2, 3].map((n) => nextMonth(first, n)).map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select></div>
          </div>
          {each !== null && <p className="-mt-2 text-sm text-muted-foreground">{tr("{v} for each of {n} units", { v: inr(each), n: picked.length })}</p>}
          <UnitPicker units={units} picked={picked} setPicked={setPicked} />
          {error && <p role="alert" className="text-sm text-destructive">{tr(error)}</p>}
          <Button type="submit" disabled={saving}>{saving && <Loader2 className="animate-spin" aria-hidden />}{tr("Save")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
