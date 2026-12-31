"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Check, Loader2, Pencil, Plus, Send, Sparkles, ThumbsDown, ThumbsUp, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { askBrainAction, decideFactsAction, dismissGapAction, ideasAction, learnAction, rateAnswerAction, retireFactAction, saveFactAction } from "@/app/actions/brain"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { AutoReplies } from "./auto-replies"
import { Textarea } from "@/components/ui/textarea"
import type { Auto } from "@/lib/brain/auto"
import type { Answer } from "@/lib/brain/answer"
import type { Brains, FactRow, GapRow } from "@/lib/brain/service"

const TABS = ["Ask", "To approve", "Knows", "Doesn't know", "Auto replies", "Ideas"] as const
type Tab = (typeof TABS)[number]
const select = "h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 sm:text-sm"
const OFFLINE = { ok: false as const, error: "Couldn't reach the OS. Check your connection." }
type Editing = { fact?: FactRow; gap?: GapRow; unitId: string | null; propertyId: string | null }

export function BrainsClient({ data, auto }: { data: Brains; auto: Auto | null }) {
  const tr = useTr()
  const router = useRouter()
  const [unitId, setUnitId] = useState(data.units[0]?.id ?? "")
  const waiting = data.facts.filter((f) => f.status === "PROPOSED")
  const [tab, setTab] = useState<Tab>(waiting.length ? "To approve" : "Ask")
  const [editing, setEditing] = useState<Editing | null>(null)
  const [busy, setBusy] = useState("")
  const unit = data.units.find((u) => u.id === unitId)
  if (!unit) return <p className="text-sm text-muted-foreground">{tr("No units yet.")}</p>

  const applies = (f: { unitId: string | null; propertyId: string | null }) => f.unitId === unit.id || (!f.unitId && (!f.propertyId || f.propertyId === unit.propertyId))
  const proposed = waiting.filter(applies)
  const known = data.facts.filter((f) => f.status === "APPROVED" && applies(f))
  const gaps = data.gaps.filter((g) => g.unitId === unit.id)
  const count: Partial<Record<Tab, number>> = { "To approve": proposed.length, "Doesn't know": gaps.length }
  const scope = (f: { unitId: string | null; propertyId: string | null }) => (f.unitId ? unit.name : f.propertyId ? unit.property : tr("All units"))

  async function act(key: string, work: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) {
    setBusy(key)
    const r = await work().catch(() => OFFLINE)
    setBusy("")
    if (!r.ok) return void toast.error(tr(r.error))
    if (done) toast.success(tr(done))
    router.refresh()
  }
  async function learn() {
    setBusy("learn")
    const r = await learnAction(unit!.id).catch(() => OFFLINE)
    setBusy("")
    if (!r.ok) return void toast.error(tr(r.error))
    toast.success(r.proposed ? tr("{n} new facts to approve, from {m} past replies.", { n: r.proposed, m: r.read }) : tr("Nothing new in {m} past replies.", { m: r.read }))
    if (r.proposed) setTab("To approve")
    router.refresh()
  }

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <select aria-label={tr("Unit")} className={`${select} sm:w-80`} value={unit.id} onChange={(e) => setUnitId(e.target.value)}>
          {[...new Set(data.units.map((u) => u.property))].map((p) => <optgroup key={p} label={p}>{data.units.filter((u) => u.property === p).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</optgroup>)}
        </select>
        <p className="text-sm text-muted-foreground">{tr("Knows {a} of {b} things guests usually ask.", { a: data.core - unit.missing.length, b: data.core })}</p>
      </div>

      <div className="-mx-1 flex gap-1 overflow-x-auto border-b border-border px-1" role="tablist" aria-label={tr("Unit Brains")}>
        {TABS.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`min-h-11 shrink-0 border-b-2 px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${tab === t ? "border-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>{tr(t)}{count[t] ? ` (${count[t]})` : ""}</button>)}
      </div>

      <div role="tabpanel" aria-label={tr(tab)} className="flex min-w-0 flex-col gap-4">
        {tab === "Ask" && <AskBox key={unit.id} unitId={unit.id} name={unit.name} onTeach={() => setEditing({ unitId: unit.id, propertyId: unit.propertyId })} />}

        {tab === "To approve" && (
          <>
            {proposed.length ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">{tr("Read each one. Nothing here is used until you approve it.")}</p>
                <Button disabled={busy !== ""} onClick={() => void act("all", () => decideFactsAction(proposed.map((f) => f.id), true), "Approved.")}>{busy === "all" ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}{tr("Approve all {n}", { n: proposed.length })}</Button>
              </div>
            ) : <p className="text-sm text-muted-foreground">{tr("Nothing to approve for this unit.")}</p>}
            <ul className="flex flex-col gap-3">
              {proposed.map((f) => (
                <li key={f.id} className="rounded-xl border border-border bg-card p-4 text-sm">
                  <p className="text-xs text-muted-foreground">{tr(f.topic)} · {scope(f)}</p>
                  <p className="mt-1 text-base sm:text-sm">{f.text}</p>
                  {f.evidence && <details className="mt-2 text-muted-foreground"><summary className="min-h-8 cursor-pointer">{tr("Where this came from")}</summary><p className="whitespace-pre-line">{f.evidence}</p></details>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy !== ""} onClick={() => void act(f.id, () => decideFactsAction([f.id], true))}><Check aria-hidden />{tr("Approve")}</Button>
                    <Button size="sm" variant="outline" disabled={busy !== ""} onClick={() => setEditing({ fact: f, unitId: f.unitId, propertyId: f.propertyId })}><Pencil aria-hidden />{tr("Correct it")}</Button>
                    <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => void act(f.id, () => decideFactsAction([f.id], false))}><X aria-hidden />{tr("Not true")}</Button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="rounded-xl border border-border p-4 text-sm">
              <p>{tr("The brain can read your team's past replies about {unit} and suggest facts from them.", { unit: unit.name })}</p>
              <Button className="mt-3" variant="outline" disabled={busy !== ""} onClick={() => void learn()}>{busy === "learn" ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}{tr("Learn from past replies")}</Button>
            </div>
          </>
        )}

        {tab === "Knows" && (
          <>
            <div className="flex justify-end"><Button onClick={() => setEditing({ unitId: unit.id, propertyId: unit.propertyId })}><Plus aria-hidden />{tr("Add a fact")}</Button></div>
            <ul className="divide-y divide-border rounded-xl border border-border bg-card px-4 text-sm">
              {known.map((f) => (
                <li key={f.id} className="flex items-start justify-between gap-2 py-3">
                  <div className="min-w-0"><p className="text-xs text-muted-foreground">{tr(f.topic)} · {scope(f)}{f.audience === "STAFF" ? ` · ${tr("staff only")}` : ""}</p><p className="mt-0.5 break-words">{f.text}</p></div>
                  <div className="flex shrink-0"><Button size="icon" variant="ghost" aria-label={`${tr("Change")}: ${f.text}`} onClick={() => setEditing({ fact: f, unitId: f.unitId, propertyId: f.propertyId })}><Pencil aria-hidden /></Button><Button size="icon" variant="ghost" aria-label={`${tr("Remove")}: ${f.text}`} disabled={busy !== ""} onClick={() => void act(f.id, () => retireFactAction(f.id), "Removed. The brain no longer uses it.")}><Trash2 aria-hidden /></Button></div>
                </li>
              ))}
              {unit.built.map((f) => <li key={f.text} className="py-3"><p className="text-xs text-muted-foreground">{tr(f.topic)} · {tr("from the OS")}</p><p className="mt-0.5 break-words">{f.text}</p></li>)}
            </ul>
          </>
        )}

        {tab === "Doesn't know" && (
          <>
            {gaps.length > 0 && (
              <ul className="flex flex-col gap-3">
                {gaps.map((g) => (
                  <li key={g.id} className="rounded-xl border border-border bg-card p-4 text-sm">
                    <p className="text-xs text-muted-foreground">{tr(g.topic)}</p>
                    <p className="mt-1 break-words">{g.question}</p>
                    <div className="mt-3 flex gap-2"><Button size="sm" onClick={() => setEditing({ gap: g, unitId: unit.id, propertyId: unit.propertyId })}>{tr("Teach the answer")}</Button><Button size="sm" variant="ghost" disabled={busy !== ""} onClick={() => void act(g.id, () => dismissGapAction(g.id))}>{tr("Skip")}</Button></div>
                  </li>
                ))}
              </ul>
            )}
            {unit.missing.length > 0 ? (
              <section className="rounded-xl border border-border bg-card p-4 text-sm">
                <h2 className="font-semibold">{tr("Guests usually ask, and there is no fact yet")}</h2>
                <ul className="mt-3 flex flex-wrap gap-2">{unit.missing.map((t) => <li key={t}><Button size="sm" variant="outline" onClick={() => setEditing({ gap: { id: "", unitId: unit.id, topic: t, question: "", at: "" }, unitId: unit.id, propertyId: unit.propertyId })}><Plus aria-hidden />{tr(t)}</Button></li>)}</ul>
              </section>
            ) : gaps.length === 0 && <p className="text-sm text-muted-foreground">{tr("Nothing is missing right now.")}</p>}
          </>
        )}

        {tab === "Auto replies" && <AutoReplies auto={auto} units={data.units} />}
        {tab === "Ideas" && <Ideas />}
      </div>

      {editing && <FactDialog editing={editing} unit={unit} topics={data.topics} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); router.refresh() }} />}
    </>
  )
}

function AskBox({ unitId, name, onTeach }: { unitId: string; name: string; onTeach: () => void }) {
  const tr = useTr()
  const router = useRouter()
  const [question, setQuestion] = useState("")
  const [audience, setAudience] = useState<"GUEST" | "STAFF">("GUEST")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ answer: Answer; rated?: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function ask(e: React.FormEvent) {
    e.preventDefault()
    if (!question.trim()) return
    setBusy(true)
    setError(null)
    setResult(null)
    const r = await askBrainAction(unitId, question, audience).catch(() => OFFLINE)
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setResult({ answer: r.answer })
    if (r.answer.outcome === "NOT_KNOWN") router.refresh()
  }
  async function rate(good: boolean) {
    if (!result?.answer.id) return
    const r = await rateAnswerAction(result.answer.id, good).catch(() => OFFLINE)
    if (!r.ok) return void toast.error(tr(r.error))
    setResult({ ...result, rated: true })
    if (!good) router.refresh()
  }
  const a = result?.answer
  return (
    <>
      <form onSubmit={ask} className="flex flex-col gap-3">
        <div className="flex gap-1" role="group" aria-label={tr("Who is asking")}>
          {(["GUEST", "STAFF"] as const).map((x) => <Button key={x} type="button" size="sm" variant={audience === x ? "secondary" : "ghost"} aria-pressed={audience === x} onClick={() => setAudience(x)}>{tr(x === "GUEST" ? "As a guest" : "As staff")}</Button>)}
        </div>
        <Label htmlFor="brain-q" className="sr-only">{tr("Question")}</Label>
        <Textarea id="brain-q" rows={3} maxLength={1500} className="text-base sm:text-sm" placeholder={tr(audience === "GUEST" ? "Paste a guest's message, in any language" : "Example: when is the next check-in?")} value={question} onChange={(e) => setQuestion(e.target.value)} />
        <Button type="submit" className="self-start" disabled={busy || !question.trim()}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}{tr("Ask {unit}", { unit: name })}</Button>
      </form>
      <div aria-live="polite">
        {error && <p className="text-sm text-destructive">{tr(error)}</p>}
        {a && (
          <div className="rounded-xl border border-border bg-card p-4 text-sm">
            {a.outcome === "ANSWERED" ? (
              <>
                <p className="whitespace-pre-line text-base">{a.reply}</p>
                <p className="mt-3 text-xs font-medium text-muted-foreground">{tr("Based on")}</p>
                <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">{a.used.map((f) => <li key={f.id}>{f.text}</li>)}</ul>
                {a.id && <div className="mt-3 flex items-center gap-2">{result.rated ? <span className="text-muted-foreground">{tr("Thanks, noted.")}</span> : <><Button size="sm" variant="outline" onClick={() => void rate(true)}><ThumbsUp aria-hidden />{tr("Right")}</Button><Button size="sm" variant="outline" onClick={() => void rate(false)}><ThumbsDown aria-hidden />{tr("Wrong")}</Button></>}</div>}
              </>
            ) : a.outcome === "NOT_KNOWN" ? (
              <><p className="font-medium">{tr("This brain doesn't know that yet.")}</p><p className="mt-1 text-muted-foreground">{tr("It won't guess. The question is saved under \"Doesn't know\".")}</p><Button size="sm" className="mt-3" onClick={onTeach}>{tr("Teach the answer")}</Button></>
            ) : a.outcome === "HELD" ? <p className="font-medium">{tr("This sounds like a safety matter, so the brain does not answer it. A person must call the guest.")}</p>
              : <p className="text-destructive">{tr("The AI did not answer. Try again in a minute.")}</p>}
          </div>
        )}
      </div>
    </>
  )
}

function Ideas() {
  const tr = useTr()
  const [state, setState] = useState<Awaited<ReturnType<typeof ideasAction>> | null>(null)
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current) return
    asked.current = true
    void ideasAction().catch(() => OFFLINE).then(setState)
  }, [])
  if (!state) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{tr("Reading what guests wrote…")}</p>
  if (!state.ok) return <p className="text-sm text-destructive">{tr(state.error)}</p>
  const label = { fix: "Check", earn: "Earn more", tell: "Tell guests" } as const
  return (
    <>
      <p className="text-sm text-muted-foreground">{tr("All units. Counted from the messages of {n} guests in the last {d} days, with fixed rules. A mention is not always a complaint.", { n: state.guests, d: state.days })}</p>
      {state.ideas.length ? <ul className="flex flex-col gap-3">{state.ideas.map((i, n) => <li key={n} className="rounded-xl border border-border bg-card p-4 text-sm"><strong className="font-medium">{tr(label[i.kind])}.</strong> {tr(i.text, { ...i.vars, ...(i.vars.topic ? { topic: tr(String(i.vars.topic)).toLowerCase() } : {}) })}</li>)}</ul> : <p className="text-sm text-muted-foreground">{tr("No clear pattern yet.")}</p>}
    </>
  )
}

function FactDialog({ editing, unit, topics, onClose, onSaved }: { editing: Editing; unit: Brains["units"][number]; topics: string[]; onClose: () => void; onSaved: () => void }) {
  const tr = useTr()
  const { fact, gap } = editing
  const [text, setText] = useState(fact?.text ?? "")
  const [topic, setTopic] = useState(fact?.topic ?? gap?.topic ?? "")
  const [scope, setScope] = useState(fact ? (fact.unitId ? "unit" : fact.propertyId ? "property" : "all") : "unit")
  const [audience, setAudience] = useState(fact?.audience === "STAFF" ? "STAFF" : "GUEST")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const r = await saveFactAction({ id: fact?.id, text, topic, audience: audience as "GUEST" | "STAFF", unitId: scope === "unit" ? (fact?.unitId ?? unit.id) : null, propertyId: scope === "all" ? null : unit.propertyId, gapId: gap?.id || undefined }).catch(() => OFFLINE)
    setSaving(false)
    if (!r.ok) return setError(r.error)
    toast.success(tr("Saved. The brain uses it from now on."))
    onSaved()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{tr(fact ? "Correct a fact" : "Teach a fact")}</DialogTitle><DialogDescription>{gap?.question ? gap.question : tr("One fact in plain words. Never a password or code.")}</DialogDescription></DialogHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5"><Label htmlFor="fact-text">{tr("Fact")}</Label><Textarea id="fact-text" rows={4} required maxLength={600} className="text-base sm:text-sm" placeholder={tr("Example: Free parking in the open area, first come first served.")} value={text} onChange={(e) => setText(e.target.value)} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="fact-scope">{tr("True for")}</Label><select id="fact-scope" className={select} value={scope} onChange={(e) => setScope(e.target.value)}><option value="unit">{unit.name}</option><option value="property">{tr("Every unit at {p}", { p: unit.property })}</option><option value="all">{tr("All units")}</option></select></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex min-w-0 flex-col gap-1.5"><Label htmlFor="fact-topic">{tr("Topic")}</Label><select id="fact-topic" className={select} value={topic} onChange={(e) => setTopic(e.target.value)}><option value="">{tr("Choose for me")}</option>{topics.map((t) => <option key={t} value={t}>{tr(t)}</option>)}</select></div>
            <div className="flex min-w-0 flex-col gap-1.5"><Label htmlFor="fact-who">{tr("Who may know")}</Label><select id="fact-who" className={select} value={audience} onChange={(e) => setAudience(e.target.value)}><option value="GUEST">{tr("Guests and staff")}</option><option value="STAFF">{tr("Staff only")}</option></select></div>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{tr(error)}</p>}
          <Button type="submit" disabled={saving}>{saving && <Loader2 className="animate-spin" aria-hidden />}{tr("Save and approve")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
