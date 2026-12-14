"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { useTr } from "@/components/i18n/language-provider"
import { acknowledgeSafetyAlert, attachGuestMessage, dismissGuestMessage } from "@/app/actions/safety"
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
  const chosen = m.options.find((o) => o.id === reservationId)
  return (
    <li className="space-y-2 rounded-lg border border-border/60 p-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {m.reasons.map((r) => <span key={r} className="rounded-lg bg-muted px-2 py-0.5 font-semibold">{tr(REVIEW_LABELS[r as QueueReason] ?? r)}</span>)}
        {m.incident && <span>{tr("Ref")} {m.incident.code}</span>}
        <span className="ml-auto">{m.phone} · {when(m.createdAt)}</span>
      </div>
      <p className="whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-sm">{m.text || tr("No text: voice note or file.")}</p>
      <Media urls={m.media} />
      <select aria-label={tr("Reservation")} value={reservationId} onChange={(e) => setReservationId(e.target.value)} className={input}>
        <option value="">{tr("Choose a reservation")}</option>
        {m.options.map((o) => <option key={o.id} value={o.id}>{o.sameNumber ? "★ " : ""}{o.label}</option>)}
      </select>
      <input value={reason} onChange={(e) => setReason(e.target.value)} className={input}
        placeholder={tr(chosen && !chosen.sameNumber ? "Reason (needed: the number is different)" : "Reason (needed to dismiss)")} />
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={complaint} onChange={(e) => setComplaint(e.target.checked)} /> {tr("It is a complaint")}
        </label>
        <Button size="sm" disabled={busy || !reservationId || !name.trim()} onClick={() => run(() => attachGuestMessage(m.id, { reservationId, staffName: name, reason, complaint }))}>{tr("Attach")}</Button>
        <Button size="sm" variant="ghost" disabled={busy || !reason.trim() || !name.trim()} onClick={() => run(() => dismissGuestMessage(m.id, name, reason))}>{tr("No action needed")}</Button>
      </div>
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
    return <div className="rounded-xl border border-amber-500/40 p-3 text-sm">{tr("Safety alerts and Needs review are not set up yet. Run the 2026-12-18 SQL file.")}</div>
  }
  if (!data.incidents.length && !data.queue.total) return null

  return (
    <div id="safety" className="space-y-4">
      <label className="flex max-w-xs flex-col gap-1 text-xs text-muted-foreground">
        {tr("Your name (recorded with what you do)")}
        <input value={name} onChange={(e) => setName(e.target.value)} className={input} />
      </label>

      {data.incidents.length > 0 && (
        <section className="rounded-xl border border-red-500/40 bg-card p-4">
          <h2 className="font-semibold">{tr("Safety alerts")}</h2>
          <ul className="mt-2 space-y-3">
            {data.incidents.map((i) => (
              <li key={i.id} className={`space-y-2 rounded-lg border p-3 ${i.acknowledgedAt ? "border-border/60" : "border-red-500/60"}`}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-mono text-xs">{i.code}</span>
                  <span className="font-medium">{i.property?.name ?? tr("Property not matched")}</span>
                  {i.overdue && <span className="rounded-lg bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">{tr("ESCALATION OVERDUE")}</span>}
                  {!i.overdue && !i.acknowledgedAt && <span className="rounded-lg bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700 dark:bg-red-500/10 dark:text-red-400">{tr("Not acknowledged")}</span>}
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
                    {i.audits.map((a) => (
                      <li key={a.id}>{when(a.createdAt)} · {a.action}{a.channel ? ` · ${a.channel}: ${a.outcome}` : ""}{a.detail ? ` · ${a.detail}` : ""}{a.actor !== "system" ? ` · ${a.actor}` : ""}</li>
                    ))}
                  </ul>
                </details>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  {i.ticket && <Link href={`/operations?ticket=${i.ticket.id}`} className="text-primary underline">{tr("Ticket")} #{i.ticket.id.slice(-6)}</Link>}
                  {i.acknowledgedAt
                    ? <span className="text-xs text-muted-foreground">{tr("Acknowledged")} {when(i.acknowledgedAt)} · {i.acknowledgedBy}</span>
                    : <Button size="sm" disabled={busy || !name.trim()} onClick={() => run(() => acknowledgeSafetyAlert(i.id, name))}>{tr("Acknowledge")}</Button>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.queue.total > 0 && (
        <section className="rounded-xl border border-amber-500/40 bg-card p-4">
          <h2 className="font-semibold">{tr("Needs review")} ({data.queue.total})</h2>
          <p className="text-xs text-muted-foreground">{tr("Messages the system would not act on by itself. ★ marks bookings under the sender's number.")}</p>
          <ul className="mt-2 space-y-3">
            {data.queue.messages.map((m) => <QueueItem key={m.id} m={m} name={name} busy={busy} run={run} />)}
          </ul>
        </section>
      )}
    </div>
  )
}
