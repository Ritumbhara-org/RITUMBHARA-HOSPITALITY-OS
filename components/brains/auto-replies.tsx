"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2, ThumbsDown, ThumbsUp } from "lucide-react"
import { toast } from "sonner"
import { rateAnswerAction, setAutoModeAction } from "@/app/actions/brain"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import type { Auto } from "@/lib/brain/auto"
import { LEFT_TEXT, type Mode } from "@/lib/brain/auto-rules"

const MODES: { mode: Mode; label: string; text: string }[] = [
  { mode: "OFF", label: "Off", text: "Your team answers everything." },
  { mode: "WATCH", label: "Watch", text: "Writes what it would have sent and lists it here. Nothing goes to guests." },
  { mode: "ON", label: "On", text: "Replies to simple questions by itself. Everything else is left for your team." },
]
const OFFLINE = { ok: false as const, error: "Couldn't reach the OS. Check your connection." }
const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso))

export function AutoReplies({ auto, units }: { auto: Auto | null; units: { id: string; name: string }[] }) {
  const tr = useTr()
  const router = useRouter()
  const [busy, setBusy] = useState("")
  const [asking, setAsking] = useState(false)
  const [only, setOnly] = useState<"written" | "left">("written")
  if (!auto) return <p className="text-sm text-muted-foreground">{tr("Automatic replies are not set up yet: their database tables are missing.")}</p>

  const n = (f: (c: Auto["counts"][number]) => boolean) => auto.counts.filter(f).reduce((a, c) => a + c.n, 0)
  const written = n((c) => c.outcome === "SENT" || c.outcome === "WOULD_SEND")
  const reasons = auto.counts.filter((c) => c.outcome === "LEFT" && c.left).sort((a, b) => b.n - a.n)
  const rows = auto.rows.filter((r) => (only === "left" ? r.outcome === "LEFT" : r.outcome !== "LEFT"))

  async function act(key: string, work: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) {
    setBusy(key)
    const r = await work().catch(() => OFFLINE)
    setBusy("")
    setAsking(false)
    if (!r.ok) return void toast.error(tr(r.error))
    toast.success(tr(done))
    router.refresh()
  }
  const choose = (mode: Mode) => (mode === auto.mode ? undefined : mode === "ON" ? setAsking(true) : void act(mode, () => setAutoModeAction(mode), mode === "OFF" ? "Automatic replies are off." : "Watching. Nothing goes to guests."))

  return (
    <>
      <section className="rounded-xl border border-border bg-card p-4 text-sm">
        <h2 className="font-semibold">{tr("Automatic replies on Airbnb, Booking.com and Agoda")}</h2>
        <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label={tr("Automatic replies")}>
          {MODES.map((m) => <Button key={m.mode} variant={auto.mode === m.mode ? "default" : "outline"} aria-pressed={auto.mode === m.mode} disabled={busy !== ""} onClick={() => choose(m.mode)}>{busy === m.mode && <Loader2 className="animate-spin" aria-hidden />}{tr(m.label)}</Button>)}
        </div>
        <p className="mt-3 text-muted-foreground">{tr(MODES.find((m) => m.mode === auto.mode)!.text)}</p>
        {asking && (
          <div className="mt-3 rounded-lg border border-border p-3">
            <p>{tr("Real guests will get these replies, with a line saying they are automated. Have you read enough of them in Watch?")}</p>
            <div className="mt-3 flex gap-2"><Button size="sm" disabled={busy !== ""} onClick={() => void act("ON", () => setAutoModeAction("ON"), "Automatic replies are on.")}>{busy === "ON" && <Loader2 className="animate-spin" aria-hidden />}{tr("Yes, turn on")}</Button><Button size="sm" variant="ghost" onClick={() => setAsking(false)}>{tr("Not yet")}</Button></div>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">{tr("It waits 45 seconds, and stops if your team answers first. Money, dates, keys, early or late times, problems and photos always go to your team.")}</p>
      </section>

      <div className="flex gap-1" role="group">
        <Button size="sm" variant={only === "written" ? "secondary" : "ghost"} aria-pressed={only === "written"} onClick={() => setOnly("written")}>{tr("Replies")} ({written})</Button>
        <Button size="sm" variant={only === "left" ? "secondary" : "ghost"} aria-pressed={only === "left"} onClick={() => setOnly("left")}>{tr("Left for the team")} ({n((c) => c.outcome === "LEFT")})</Button>
      </div>
      {only === "left" && reasons.length > 0 && <p className="text-sm text-muted-foreground">{reasons.map((c) => `${tr(LEFT_TEXT[c.left!])}: ${c.n}`).join(" · ")}</p>}
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{tr("Nothing in the last {n} days.", { n: auto.days })}</p> : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.id} className="rounded-xl border border-border bg-card p-4 text-sm">
              <p className="text-xs text-muted-foreground">{units.find((u) => u.id === r.unitId)?.name ?? tr("No unit")} · {when(r.at)} · {r.outcome === "SENT" ? tr("Sent") : r.outcome === "WOULD_SEND" ? tr("Not sent (Watch)") : tr(LEFT_TEXT[r.left ?? "failed"])}</p>
              <p className="mt-2 whitespace-pre-line break-words text-muted-foreground">{r.question}</p>
              {r.reply && <p className="mt-2 whitespace-pre-line break-words text-base sm:text-sm">{r.reply}</p>}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {r.outcome !== "LEFT" && r.questionId && (r.rating
                  ? <span className="text-muted-foreground">{tr(r.rating === "GOOD" ? "You marked it right." : "You marked it wrong.")}</span>
                  : <><Button size="sm" variant="outline" disabled={busy !== ""} onClick={() => void act(r.id, () => rateAnswerAction(r.questionId!, true), "Thanks, noted.")}><ThumbsUp aria-hidden />{tr("Right")}</Button><Button size="sm" variant="outline" disabled={busy !== ""} onClick={() => void act(r.id, () => rateAnswerAction(r.questionId!, false), "Noted. Teach the right answer under \"Doesn't know\".")}><ThumbsDown aria-hidden />{tr("Wrong")}</Button></>)}
                <Link className="min-h-8 content-center underline underline-offset-2" href={`/inbox?c=${encodeURIComponent(r.conversationId)}`}>{tr("Open chat")}</Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
