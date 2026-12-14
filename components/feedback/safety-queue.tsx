"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { useTr } from "@/components/i18n/language-provider"
import { acknowledgeSafetyAlert, attachGuestMessage, dismissGuestMessage, resolveSafetyAlert } from "@/app/actions/safety"
import { REVIEW_LABELS, type QueueReason } from "@/lib/safety/review-labels"
import type { safetyBoard } from "@/lib/safety/incidents"
import type { reviewQueue } from "@/lib/safety/review"

export interface SafetyData {
  /** False when the tables could not be read, for example before the SQL file is run. */
  available: boolean
  incidents: Awaited<ReturnType<typeof safetyBoard>>
  queue: Awaited<ReturnType<typeof reviewQueue>>
}

const when = (d: Date | string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(d))
// Pages and the open/resolved switch live in the address, so a reload keeps the place.
function href(data: SafetyData, change: { view?: string; alerts?: number; review?: number }) {
  const view = change.view ?? data.incidents.view
  const q = new URLSearchParams()
  if (view === "resolved") q.set("safety", "resolved")
  const alerts = change.alerts ?? data.incidents.page
  const review = change.review ?? data.queue.page
  if (alerts > 1) q.set("alerts", String(alerts))
  if (review > 1) q.set("review", String(review))
  return `/feedback?${q.toString()}#safety`
}

function Pager({ page, pages, to }: { page: number; pages: number; to: (page: number) => string }) {
  const tr = useTr()
  if (pages <= 1) return null
  return (
    <nav className="mt-3 flex items-center gap-3 text-sm">
      {page > 1 && <Link href={to(page - 1)} className="text-primary underline">{tr("Previous")}</Link>}
      <span className="text-xs text-muted-foreground">{tr("Page")} {page} / {pages}</span>
      {page < pages && <Link href={to(page + 1)} className="text-primary underline">{tr("Next")}</Link>}
    </nav>
  )
}

const input = "h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"

type Run = (action: () => Promise<{ ok: boolean; error?: string }>) => void

function Media({ urls }: { urls: string[] }) {
  const tr = useTr()
  if (!urls.length) return null
  return (
    <div className="mt-1 flex flex-wrap gap-2 text-xs">
      {urls.map((url, i) => <a key={url} href={url} target="_blank" rel="noreferrer noopener" className="text-primary underline">{tr("Attachment")} {i + 1}</a>)}
    </div>
  )
}

function QueueItem({ m, name, busy, run }: { m: SafetyData["queue"]["messages"][number]; name: string; busy: boolean; run: Run }) {
  const tr = useTr()
  const [reservationId, setReservationId] = useState("")
  const [reason, setReason] = useState("")
  const [complaint, setComplaint] = useState(false)
  const [ticket, setTicket] = useState("")
  const chosen = m.options.find((o) => o.id === reservationId)
  return (
    <li className="space-y-2 rounded-lg border border-border/60 p-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {m.reasons.map((r) => <span key={r} className="rounded-lg bg-muted px-2 py-0.5 font-semibold">{tr(REVIEW_LABELS[r as QueueReason] ?? r)}</span>)}
        {m.reasons.some((r) => r === "MEDIA" || r === "LOCATION") && <span className="rounded-lg border border-amber-500/50 px-2 py-0.5 font-semibold">{tr("Not processed")}</span>}
        {m.incident && <span>{tr("Ref")} {m.incident.code}</span>}
        <span className="ml-auto">{m.phone} · {when(m.createdAt)}</span>
      </div>
      <p className="whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-sm">{m.text || tr("No text: voice note or file. Open it to see what was sent.")}</p>
      <Media urls={m.media} />
      <select aria-label={tr("Reservation")} value={reservationId} onChange={(e) => { setReservationId(e.target.value); setTicket("") }} className={input}>
        <option value="">{tr("Choose a reservation")}</option>
        {m.options.map((o) => <option key={o.id} value={o.id}>{o.sameNumber ? "★ " : ""}{o.label}</option>)}
      </select>
      {!m.incident && !!chosen?.tickets.length && (
        <select aria-label={tr("Ticket")} value={ticket} onChange={(e) => setTicket(e.target.value)} className={input}>
          <option value="">{tr("Ticket: decide automatically")}</option>
          {chosen.tickets.map((t) => <option key={t.id} value={t.id}>{tr("Add to")} {t.label}</option>)}
          <option value="new">{tr("New issue: raise a new ticket")}</option>
        </select>
      )}
      <input value={reason} onChange={(e) => setReason(e.target.value)} className={input}
        placeholder={tr(chosen && !chosen.sameNumber ? "Reason (needed: the number is different)" : "Reason (needed to dismiss)")} />
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={complaint} onChange={(e) => setComplaint(e.target.checked)} /> {tr("It is a complaint")}
        </label>
        <Button size="sm" disabled={busy || !reservationId || !name.trim()} onClick={() => run(() => attachGuestMessage(m.id, { reservationId, staffName: name, reason, complaint, ticket }))}>{tr("Attach")}</Button>
        <Button size="sm" variant="ghost" disabled={busy || !reason.trim() || !name.trim()} onClick={() => run(() => dismissGuestMessage(m.id, name, reason))}>{tr("No action needed")}</Button>
      </div>
    </li>
  )
}

function Alert({ i, name, busy, run }: { i: SafetyData["incidents"]["items"][number]; name: string; busy: boolean; run: Run }) {
  const tr = useTr()
  const [note, setNote] = useState("")
  return (
    <li className={`space-y-2 rounded-lg border p-3 ${i.acknowledgedAt ? "border-border/60" : "border-red-500/60"}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-mono text-xs">{i.code}</span>
        <span className="font-medium">{i.property?.name ?? tr("Property not matched")}</span>
        {i.overdue && <span className="rounded-lg bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">{tr("ESCALATION OVERDUE")}</span>}
        {!i.overdue && !i.acknowledgedAt && <span className="rounded-lg bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700 dark:bg-red-500/10 dark:text-red-400">{tr("Not acknowledged")}</span>}
        {i.acknowledgedAt && !i.resolvedAt && <span className="rounded-lg bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">{tr("Acknowledged, not resolved")}</span>}
        {!i.notifiedAt && <span className="text-xs font-semibold text-red-700 dark:text-red-400">{tr("No alert got through")}</span>}
        <span className="ml-auto text-xs text-muted-foreground">{i.phone} · {when(i.createdAt)}</span>
      </div>
      {i.messages.map((m) => (
        <div key={m.id}>
          <p className="whitespace-pre-wrap rounded-lg bg-muted/50 p-2 text-sm">{m.text}</p>
          <Media urls={m.media} />
        </div>
      ))}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{tr("Alert history")}</summary>
        <ul className="mt-1 space-y-0.5">
          {i.attempts.map((a) => (
            <li key={a.id}>{when(a.createdAt)} · {a.stage} · {a.channel}: {a.status}{a.detail ? ` · ${a.detail}` : ""}</li>
          ))}
          {i.audits.map((a) => (
            <li key={a.id}>{when(a.createdAt)} · {a.action}{a.detail ? ` · ${a.detail}` : ""}{a.actor !== "system" ? ` · ${a.actor}` : ""}</li>
          ))}
        </ul>
        <p className="mt-1">{tr("ACCEPTED means the provider took the message, not that it was delivered or read.")}</p>
      </details>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {i.ticket && <Link href={`/operations?ticket=${i.ticket.id}`} className="text-primary underline">{tr("Ticket")} #{i.ticket.id.slice(-6)}</Link>}
        {i.acknowledgedAt
          ? <span className="text-xs text-muted-foreground">{tr("Acknowledged")} {when(i.acknowledgedAt)} · {i.acknowledgedBy}</span>
          : <Button size="sm" disabled={busy || !name.trim()} onClick={() => run(() => acknowledgeSafetyAlert(i.id, name))}>{tr("Acknowledge")}</Button>}
      </div>
      {i.resolvedAt ? (
        <p className="text-xs text-muted-foreground">{tr("Resolved")} {when(i.resolvedAt)} · {i.resolvedBy} · {i.resolutionNote}</p>
      ) : i.acknowledgedAt && (
        <div className="flex flex-wrap items-center gap-2">
          <input value={note} onChange={(e) => setNote(e.target.value)} className={`${input} flex-1`} placeholder={tr("What was done (needed to resolve)")} />
          <Button size="sm" variant="outline" disabled={busy || note.trim().length < 3 || !name.trim()} onClick={() => run(() => resolveSafetyAlert(i.id, name, note))}>{tr("Resolve")}</Button>
        </div>
      )}
    </li>
  )
}

export function SafetyQueue({ data }: { data: SafetyData }) {
  const tr = useTr()
  const router = useRouter()
  const [busy, start] = useTransition()
  const [name, setName] = useState("")

  const run: Run = (action) =>
    start(async () => {
      const res = await action()
      if (res.ok) toast.success(tr("Done"))
      else toast.error(tr(res.error || "Something went wrong"))
      router.refresh()
    })

  if (!data.available) {
    return <div className="rounded-xl border border-red-500/60 p-3 text-sm font-medium">{tr("Safety alerts could not be loaded. Check Operations and WhatsApp directly, and check that the 2026-12-18 and 2026-12-19 SQL files have been run.")}</div>
  }
  const { incidents, queue } = data
  const resolved = incidents.view === "resolved"

  return (
    <div id="safety" className="space-y-4">
      <label className="flex max-w-xs flex-col gap-1 text-xs text-muted-foreground">
        {tr("Your name (recorded with what you do)")}
        <input value={name} onChange={(e) => setName(e.target.value)} className={input} />
      </label>

      <section className={`rounded-xl border bg-card p-4 ${incidents.unacknowledged ? "border-red-500/40" : "border-border/60"}`}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">{tr("Safety alerts")}</h2>
          {incidents.unacknowledged > 0 && <span className="text-xs font-semibold text-red-700 dark:text-red-400">{incidents.unacknowledged} {tr("not acknowledged")}</span>}
          <Link href={href(data, { view: resolved ? "open" : "resolved", alerts: 1 })} className="ml-auto text-sm text-primary underline">
            {tr(resolved ? "Show open" : "Show resolved")}
          </Link>
        </div>
        {incidents.items.length === 0 && <p className="mt-2 text-sm text-muted-foreground">{tr(resolved ? "Nothing resolved yet." : "No open safety alerts.")}</p>}
        <ul className="mt-2 space-y-3">
          {incidents.items.map((i) => <Alert key={i.id} i={i} name={name} busy={busy} run={run} />)}
        </ul>
        <Pager page={incidents.page} pages={incidents.pages} to={(alerts) => href(data, { alerts })} />
      </section>

      {queue.total > 0 && (
        <section className="rounded-xl border border-amber-500/40 bg-card p-4">
          <h2 className="font-semibold">{tr("Needs review")} ({queue.total})</h2>
          <p className="text-xs text-muted-foreground">{tr("Messages the system would not act on by itself, oldest first. ★ marks bookings under the sender's number.")}</p>
          <ul className="mt-2 space-y-3">
            {queue.messages.map((m) => <QueueItem key={m.id} m={m} name={name} busy={busy} run={run} />)}
          </ul>
          <Pager page={queue.page} pages={queue.pages} to={(review) => href(data, { review })} />
        </section>
      )}
    </div>
  )
}
