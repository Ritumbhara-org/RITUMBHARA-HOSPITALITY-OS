"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2, ThumbsDown, ThumbsUp } from "lucide-react"
import { toast } from "sonner"
import { rateAnswerAction, saveManagerPhoneAction, setAutoModeAction } from "@/app/actions/brain"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Auto } from "@/lib/brain/auto"
import { LEFT_TEXT, type Mode } from "@/lib/brain/auto-rules"

const MODES: { mode: Mode; label: string; text: string }[] = [
  { mode: "OFF", label: "Off", text: "Your team answers everything." },
  { mode: "WATCH", label: "Watch", text: "Writes what it would have sent and lists it here. Nothing goes to guests." },
  { mode: "FIXED", label: "Set replies", text: "Sends only these by itself: early check-in any time after 11:45 AM, late check-out any time before 10:30 AM, where to see the price and open dates before booking, who may stay, what your approved facts say when the question is plain, how far places are, and a question back when a guest only says hi or that they have a query. A guest with a booking also gets the address, Wi-Fi and entry codes when they ask, a friendly line when they only tell you something, and the property manager's number for a problem or when the brain can't answer. Someone who has not booked gets a friendly line, or is told your team will reply soon. Everything else is only written here." },
  { mode: "ON", label: "On", text: "Sends the set replies, and answers simple questions from your approved facts. Everything else is left for your team." },
]
const OFFLINE = { ok: false as const, error: "Couldn't reach the OS. Check your connection." }
const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso))

export function AutoReplies({ auto, units }: { auto: Auto | null; units: { id: string; name: string }[] }) {
  const tr = useTr()
  const router = useRouter()
  const [busy, setBusy] = useState("")
  const [asking, setAsking] = useState<Mode | null>(null)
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
    setAsking(null)
    if (!r.ok) return void toast.error(tr(r.error))
    toast.success(tr(done))
    router.refresh()
  }
  const choose = (mode: Mode) => (mode === auto.mode ? undefined : mode === "ON" || mode === "FIXED" ? setAsking(mode) : void act(mode, () => setAutoModeAction(mode), mode === "OFF" ? "Automatic replies are off." : "Watching. Nothing goes to guests."))

  return (
    <>
      <section className="rounded-xl border border-border bg-card p-4 text-sm">
        <h2 className="font-semibold">{tr("Automatic replies on Airbnb, Booking.com and Agoda")}</h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label={tr("Automatic replies")}>
          {MODES.map((m) => <Button key={m.mode} variant={auto.mode === m.mode ? "default" : "outline"} aria-pressed={auto.mode === m.mode} disabled={busy !== ""} onClick={() => choose(m.mode)}>{busy === m.mode && <Loader2 className="animate-spin" aria-hidden />}{tr(m.label)}</Button>)}
        </div>
        <p className="mt-3 text-muted-foreground">{tr(MODES.find((m) => m.mode === auto.mode)!.text)}</p>
        {asking && (
          <div className="mt-3 rounded-lg border border-border p-3">
            <p>{tr("Real guests will get these replies, with a line saying they are automated. Have you read enough of them in Watch?")}</p>
            <div className="mt-3 flex gap-2"><Button size="sm" disabled={busy !== ""} onClick={() => void act(asking, () => setAutoModeAction(asking), "Automatic replies are on.")}>{busy === asking && <Loader2 className="animate-spin" aria-hidden />}{tr("Yes, turn on")}</Button><Button size="sm" variant="ghost" onClick={() => setAsking(null)}>{tr("Not yet")}</Button></div>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">{tr("It waits 45 seconds, and stops if your team answers first. Anything that may be about safety always goes to your team, and so does everything it does not answer.")}</p>
      </section>

      {auto.managers && <Managers managers={auto.managers} busy={busy} save={(id, phone) => act(`phone-${id}`, () => saveManagerPhoneAction(id, phone), "Saved.")} />}

      <div className="flex gap-1" role="group">
        <Button size="sm" variant={only === "written" ? "secondary" : "ghost"} aria-pressed={only === "written"} onClick={() => setOnly("written")}>{tr("Replies")} ({written})</Button>
        <Button size="sm" variant={only === "left" ? "secondary" : "ghost"} aria-pressed={only === "left"} onClick={() => setOnly("left")}>{tr("Left for the team")} ({n((c) => c.outcome === "LEFT")})</Button>
      </div>
      {only === "left" && reasons.length > 0 && <p className="text-sm text-muted-foreground">{reasons.map((c) => `${tr(LEFT_TEXT[c.left!])}: ${c.n}`).join(" · ")}</p>}
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{tr("Nothing in the last {n} days.", { n: auto.days })}</p> : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.id} className="rounded-xl border border-border bg-card p-4 text-sm">
              <p className="text-xs text-muted-foreground">{units.find((u) => u.id === r.unitId)?.name ?? tr("No unit")} · {when(r.at)} · {r.outcome === "SENT" ? tr("Sent") : r.outcome === "WOULD_SEND" ? tr("Written, not sent") : tr(LEFT_TEXT[r.left ?? "failed"])}</p>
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

function Managers({ managers, busy, save }: { managers: NonNullable<Auto["managers"]>; busy: string; save: (propertyId: string, phone: string) => Promise<void> }) {
  const tr = useTr()
  return (
    <section className="rounded-xl border border-border bg-card p-4 text-sm">
      <h2 className="font-semibold">{tr("Property manager numbers")}</h2>
      <p className="mt-1 text-muted-foreground">{tr("Shared only with guests who have a booking. Without a number, the question is left for your team.")}</p>
      <ul className="mt-3 flex flex-col gap-3">
        {managers.map((m) => (
          <li key={m.propertyId}>
            <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void save(m.propertyId, String(new FormData(e.currentTarget).get("phone") ?? "")) }}>
              <label className="min-w-40 flex-1" htmlFor={`phone-${m.propertyId}`}>{m.property}{!m.phone && <span className="text-muted-foreground"> · {tr("No number yet")}</span>}</label>
              <Input id={`phone-${m.propertyId}`} name="phone" type="tel" inputMode="tel" autoComplete="off" className="w-44" defaultValue={m.phone ?? ""} key={m.phone ?? ""} />
              <Button size="sm" variant="outline" type="submit" disabled={busy !== ""}>{busy === `phone-${m.propertyId}` && <Loader2 className="animate-spin" aria-hidden />}{tr("Save")}</Button>
            </form>
          </li>
        ))}
      </ul>
    </section>
  )
}
