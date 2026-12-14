"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { useTr } from "@/components/i18n/language-provider"
import { allowFeedbackMessages, markAsComplaint, markFeedbackReviewed, resendComplaintEmail, retryClassification } from "@/app/actions/feedback"
import type { FeedbackOverview, FeedbackFilters } from "@/lib/feedback/queries"
import { REVIEW_REASONS, type ReviewReason } from "@/lib/feedback/review-reasons"

const ISSUES = ["CLEANLINESS", "STAFF", "FOOD", "ROOM", "SERVICE", "PRICING", "FACILITIES", "OTHER"]
const SENTIMENTS = ["POSITIVE", "NEUTRAL", "NEGATIVE"]

const LABEL: Record<string, string> = {
  POSITIVE: "Positive", NEUTRAL: "Neutral", NEGATIVE: "Negative",
  CLEANLINESS: "Cleanliness", STAFF: "Staff", FOOD: "Food", ROOM: "Room", SERVICE: "Service", PRICING: "Pricing", FACILITIES: "Facilities", OTHER: "Other",
  SCHEDULED: "Scheduled", AWAITING: "Waiting for guest", SUBMITTED: "Feedback received", OPTED_OUT: "Opted out", SUPPRESSED: "Not sent (opted out)", EXHAUSTED: "No more reminders", CANCELLED: "Cancelled", FAILED: "Failed", UNCONFIRMED: "Delivery not confirmed",
}

const TONE: Record<string, string> = {
  POSITIVE: "text-emerald-700 bg-emerald-50 dark:text-emerald-400 dark:bg-emerald-500/10",
  NEUTRAL: "text-slate-700 bg-slate-100 dark:text-slate-300 dark:bg-slate-500/10",
  NEGATIVE: "text-red-700 bg-red-50 dark:text-red-400 dark:bg-red-500/10",
}

const when = (d: Date | string | null | undefined) =>
  d ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(d)) : "—"

function Badge({ tone, children }: { tone?: string; children: React.ReactNode }) {
  return <span className={`inline-block rounded-lg px-2 py-0.5 text-[11px] font-semibold ${tone || "bg-muted text-muted-foreground"}`}>{children}</span>
}

function Filter({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground">
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  )
}

export function FeedbackClient({ data, filters }: { data: FeedbackOverview; filters: FeedbackFilters }) {
  const tr = useTr()
  const router = useRouter()
  const [busy, start] = useTransition()
  const [copied, setCopied] = useState(false)
  const t = (key: string) => tr(LABEL[key] || key)

  const href = (next: Partial<FeedbackFilters>) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries({ ...filters, ...next })) if (v) q.set(k, v)
    const s = q.toString()
    return s ? `/feedback?${s}` : "/feedback"
  }
  const go = (next: Partial<FeedbackFilters>) => router.push(href({ ...next, id: undefined }), { scroll: false })

  const run = (action: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const res = await action()
      if (res.ok) toast.success(tr("Done"))
      else toast.error(tr(res.error || "Something went wrong"))
      router.refresh()
    })

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const s = data.selected
  const cards: [string, number][] = [
    ["Total feedback", data.totals.total],
    ["Positive", data.totals.POSITIVE],
    ["Neutral", data.totals.NEUTRAL],
    ["Negative", data.totals.NEGATIVE],
    ["Complaints", data.totals.complaints],
    ["To review", data.totals.toReview],
  ]

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{tr("Feedback")}</h1>
        <p className="text-sm text-muted-foreground">{tr("What guests said after checkout, and the complaints raised from it.")}</p>
      </div>

      {data.setup.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          {tr("Setup is not complete. Missing:")} <span className="font-mono text-xs break-all">{data.setup.join(" · ")}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
        {cards.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border/60 bg-card p-4">
            <div className="text-xs text-muted-foreground">{tr(label)}</div>
            <div className="text-2xl font-bold">{value}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Filter label={tr("Sentiment")} value={filters.sentiment || ""} onChange={(v) => go({ sentiment: v || undefined })}
          options={[["", tr("All")], ...SENTIMENTS.map((x): [string, string] => [x, t(x)])]} />
        <Filter label={tr("Issue")} value={filters.issue || ""} onChange={(v) => go({ issue: v || undefined })}
          options={[["", tr("All")], ...ISSUES.map((x): [string, string] => [x, t(x)])]} />
        <Filter label={tr("Complaint")} value={filters.complaint || ""} onChange={(v) => go({ complaint: v || undefined })}
          options={[["", tr("All")], ["yes", tr("Complaints only")], ["no", tr("Not complaints")]]} />
        <Filter label={tr("Review")} value={filters.review || ""} onChange={(v) => go({ review: v || undefined })}
          options={[["", tr("All")], ["needed", tr("Needs review")]]} />
        <Filter label={tr("Property")} value={filters.property || ""} onChange={(v) => go({ property: v || undefined })}
          options={[["", tr("All")], ...data.properties.map((p): [string, string] => [p.id, p.name])]} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className={`space-y-2 ${s ? "hidden lg:block" : ""}`}>
          {data.items.length === 0 && <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{tr("No feedback yet.")}</div>}
          {data.items.map((f) => (
            <Link key={f.id} href={href({ id: f.id })} scroll={false}
              className={`block rounded-xl border bg-card p-3.5 hover:border-border ${s?.id === f.id ? "border-primary" : "border-border/60"}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                {f.sentiment ? <Badge tone={TONE[f.sentiment]}>{t(f.sentiment)}</Badge> : <Badge>{tr("Not classified")}</Badge>}
                {f.isComplaint && <Badge tone={TONE.NEGATIVE}>{tr("Complaint")}</Badge>}
                {f.rating && <Badge>{f.rating}/5</Badge>}
                {f.reviewReasons.length > 0 && !f.reviewedAt && <Badge tone={TONE.NEGATIVE}>{tr("Needs review")}</Badge>}
                {f.updates.length > 0 && <Badge>+{f.updates.length} {tr("later")}</Badge>}
                <span className="ml-auto text-[11px] text-muted-foreground">{when(f.createdAt)}</span>
              </div>
              <p className="mt-2 line-clamp-2 text-sm">{f.text}</p>
              <p className="mt-1 text-xs text-muted-foreground">{f.guest?.name || tr("Guest")} · {f.property.name}</p>
            </Link>
          ))}
        </div>

        {s ? (
          <div className="space-y-4 rounded-xl border border-border/60 bg-card p-4 lg:sticky lg:top-4 lg:self-start">
            <Link href={href({ id: undefined })} scroll={false} className="text-xs text-primary">← {tr("Back to list")}</Link>
            <div>
              <div className="font-semibold">{s.guest?.name || tr("Guest")}</div>
              <div className="text-xs text-muted-foreground">
                {s.guest?.phone} · {s.property.name}{s.reservation?.unit?.name ? ` · ${s.reservation.unit.name}` : ""}
              </div>
              <div className="text-xs text-muted-foreground">
                {tr("Stay")}: {when(s.reservation?.checkIn)} → {when(s.reservation?.checkOut)} · {tr(s.source === "PORTAL" ? "Guest portal" : "WhatsApp")} · {when(s.createdAt)}
              </div>
            </div>
            <div>
              <div className="mb-1 text-xs font-semibold text-muted-foreground">
                1 · {tr("Original")} · {when(s.createdAt)} · {tr(s.source === "PORTAL" ? "Guest portal" : "WhatsApp")} · {tr(s.source === "WHATSAPP" || s.senderVerified ? "Number verified" : "Not verified")}
                {s.repeats > 0 && ` · ${tr("Sent again")} ×${s.repeats}`}
              </div>
              <p className="whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-sm">{s.text}</p>
            </div>
            {s.updates.map((u) => (
              <div key={u.id} className="border-l-2 border-amber-500/50 pl-3">
                <div className="mb-1 text-xs font-semibold text-muted-foreground">
                  {u.sequence} · {tr(u.kind === "CORRECTION" ? "Correction" : "Addition")} · {when(u.createdAt)} · {tr(u.source === "PORTAL" ? "Guest portal" : "WhatsApp")} · {tr(u.senderVerified ? "Number verified" : "Not verified")}
                  {u.rating ? ` · ${u.rating}/5` : ""}
                  {u.repeats > 0 && ` · ${tr("Sent again")} ×${u.repeats}`}
                </div>
                <p className="whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-sm">{u.text}</p>
                {u.flags.length > 0 && (
                  <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{u.flags.map((r) => tr(REVIEW_REASONS[r as ReviewReason] ?? r)).join(" · ")}</p>
                )}
              </div>
            ))}
            <div className="flex flex-wrap gap-1.5">
              {s.sentiment && <Badge tone={TONE[s.sentiment]}>{t(s.sentiment)}</Badge>}
              {s.isComplaint && <Badge tone={TONE.NEGATIVE}>{tr("Complaint")}</Badge>}
              {s.rating && <Badge>{s.rating}/5</Badge>}
              {s.issueTypes.map((i) => <Badge key={i}>{t(i)}</Badge>)}
            </div>

            {s.reviewReasons.length > 0 && (
              <div className="space-y-2 rounded-lg border border-amber-500/40 p-3 text-sm">
                <div className="font-semibold">{tr("Check before acting")}</div>
                <ul className="list-disc pl-4">
                  {s.reviewReasons.map((r) => <li key={r}>{tr(REVIEW_REASONS[r as ReviewReason] ?? r)}</li>)}
                </ul>
                {s.reviewedAt ? (
                  <div className="text-xs text-muted-foreground">{tr("Reviewed")} {when(s.reviewedAt)} · {s.reviewedBy}</div>
                ) : (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => markFeedbackReviewed(s.id))}>{tr("Mark reviewed")}</Button>
                )}
              </div>
            )}

            {s.classifyStatus !== "DONE" && (
              <div className="flex flex-wrap items-center gap-2 text-sm text-amber-700 dark:text-amber-400">
                {tr(s.classifyStatus === "FAILED" ? "Automatic classification failed." : "Classification is pending.")}
                {s.classifyStatus === "FAILED" && <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => retryClassification(s.id))}>{tr("Try again")}</Button>}
              </div>
            )}

            <div>
              <div className="mb-1 text-xs font-semibold text-muted-foreground">{tr("Suggested reply (not sent automatically)")}</div>
              {s.suggestedReply ? (
                <>
                  <p className="whitespace-pre-wrap rounded-lg border border-dashed p-3 text-sm">{s.suggestedReply}</p>
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => copy(s.suggestedReply!)}>{tr(copied ? "Copied" : "Copy reply")}</Button>
                </>
              ) : <p className="text-sm text-muted-foreground">{tr("Not ready yet.")}</p>}
            </div>

            <div>
              <div className="mb-1 text-xs font-semibold text-muted-foreground">{tr("Linked ticket")}</div>
              {s.ticket ? (
                <div className="space-y-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/operations?ticket=${s.ticket.id}`} className="font-mono text-xs text-primary underline">#{s.ticket.id.slice(-6)}</Link>
                    <Badge>{tr(s.ticket.status)}</Badge>
                    <Badge>{tr(s.ticket.priority)}</Badge>
                  </div>
                  {s.teamEmailedAt ? (
                    <div className="text-xs text-muted-foreground">{tr("Team emailed")} {when(s.teamEmailedAt)}</div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
                      {tr("Team email not sent yet.")} {s.emailError}
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => resendComplaintEmail(s.id))}>{tr("Send again")}</Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  {tr("No ticket.")}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => markAsComplaint(s.id))}>{tr("Raise a complaint ticket")}</Button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="hidden rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground lg:block">{tr("Select a feedback to see the details.")}</div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="rounded-xl border border-border/60 bg-card p-4">
          <h2 className="font-semibold">{tr("Requests and reminders")}</h2>
          <div className="my-2 flex flex-wrap gap-1.5">
            {Object.entries(data.requestCounts).map(([status, count]) => <Badge key={status}>{t(status)}: {count}</Badge>)}
          </div>
          {data.requests.length === 0 && <p className="text-sm text-muted-foreground">{tr("No requests yet.")}</p>}
          <ul className="divide-y divide-border/50">
            {data.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <span className="font-medium">{r.guest.name}</span>
                <span className="text-xs text-muted-foreground">{r.property.name}</span>
                <span className="ml-auto text-xs text-muted-foreground">{tr("Reminders")} {r.remindersSent}/2</span>
                <Badge>{t(r.displayStatus)}</Badge>
                {r.unverifiedWeb && <Badge tone={TONE.NEGATIVE}>{tr("Unverified web feedback")}</Badge>}
                {r.nextSendAt && <span className="w-full text-xs text-muted-foreground">{tr("Next message")}: {when(r.nextSendAt)}</span>}
                {r.statusReason && <span className="w-full text-xs text-muted-foreground">{r.statusReason}</span>}
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-xl border border-border/60 bg-card p-4">
          <h2 className="font-semibold">{tr("Opted out")}</h2>
          <p className="mb-2 text-xs text-muted-foreground">{tr("These numbers get no feedback messages. Allow again only if the guest asks.")}</p>
          {data.optOuts.length === 0 && <p className="text-sm text-muted-foreground">{tr("Nobody has opted out.")}</p>}
          <ul className="divide-y divide-border/50">
            {data.optOuts.map((o) => (
              <li key={o.phone} className="flex items-center gap-2 py-2 text-sm">
                <span>{o.phone}</span>
                <span className="text-xs text-muted-foreground">{when(o.optedOutAt)}</span>
                <Button size="sm" variant="ghost" className="ml-auto" disabled={busy}
                  onClick={() => { if (confirm(tr("Has the guest asked to receive messages again?"))) run(() => allowFeedbackMessages(o.phone)) }}>
                  {tr("Allow again")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
