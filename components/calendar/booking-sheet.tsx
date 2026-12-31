"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Loader2, Mail, MessageCircle, Phone } from "lucide-react"
import { bookingDetailsAction, sendToHostexAction } from "@/app/actions/reservations"
import { useTr } from "@/components/i18n/language-provider"
import { Button, buttonVariants } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import type { GridBooking } from "@/lib/hostex/calendar-plan"
import type { BookingDetails } from "@/lib/reservations/details"

const STATUS: Record<string, string> = { CONFIRMED: "Confirmed", CHECKED_IN: "Checked In", CHECKED_OUT: "Checked Out", UPCOMING: "Upcoming" }

function when(iso: string, given: string | null): string {
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(iso))
  // Saved with a date only: there is no time to show.
  if (!given && iso.includes("T00:00:00")) return day
  const at = given ? new Date(`2000-01-01T${given}:00+05:30`) : new Date(iso)
  return `${day}, ${new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }).format(at)}`
}

function Row({ label, children, strong }: { label: string; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className={`min-w-0 text-right break-words tabular-nums ${strong ? "text-base font-semibold" : ""}`}>{children}</dd>
    </div>
  )
}

export function BookingSheet({ booking, unitName, onClose }: { booking: GridBooking; unitName: string; onClose: () => void }) {
  const tr = useTr()
  const [state, setState] = useState<{ d: BookingDetails | null; error: boolean } | null>(null)

  useEffect(() => {
    let current = true
    bookingDetailsAction(booking.kind, booking.id)
      .then((d) => { if (current) setState({ d, error: !d }) })
      .catch(() => { if (current) setState({ d: null, error: true }) })
    return () => { current = false }
  }, [booking.kind, booking.id])

  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  async function send() {
    setSending(true); setSendError(null)
    const r = await sendToHostexAction(booking.id).catch(() => ({ ok: false, error: "The answer didn't arrive. Try again: it will not be added twice." }))
    setSending(false)
    if (!r.ok) return setSendError(r.error ?? "Try again.")
    const fresh = await bookingDetailsAction(booking.kind, booking.id).catch(() => null)
    if (fresh) setState({ d: fresh, error: false })
  }

  const d = state?.d ?? null
  const money = (n: number | null) => (n === null ? tr("Not known") : new Intl.NumberFormat("en-IN", { style: "currency", currency: d?.currency || "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(n))
  const phone = d?.guest.phone && d.guest.phone.replace(/\D/g, "").length >= 8 ? d.guest.phone : null
  const action = buttonVariants({ variant: "outline", size: "sm" }) + " h-10 flex-1"

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{d?.guest.name ?? booking.guest}</SheetTitle>
          <SheetDescription>{unitName}{d ? ` · ${d.property}` : ""}</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
          {!state && <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{tr("Loading booking…")}</p>}
          {state?.error && <p role="alert" className="text-destructive">{tr("Couldn't load this booking. Close it and try again.")}</p>}
          {d && (
            <>
              {d.canSend && (
                <section className="rounded-lg border border-border p-3">
                  <p>{tr("This booking is only in the OS. Hostex doesn't have the guest's details.")}</p>
                  <Button className="mt-2 h-10 w-full" disabled={sending} onClick={() => void send()}>{sending && <Loader2 className="animate-spin" aria-hidden />}{tr("Send details to Hostex")}</Button>
                  {sendError && <p role="alert" className="mt-2 break-words text-destructive">{tr(sendError)}</p>}
                </section>
              )}
              <section>
                {phone ? (
                  <>
                    <p className="mb-2 text-base font-medium tabular-nums select-all">{phone}</p>
                    <div className="flex gap-2">
                      <a className={action} href={`tel:${phone.replace(/[^\d+]/g, "")}`}><Phone aria-hidden />{tr("Call")}</a>
                      <a className={action} href={`https://wa.me/${phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"><MessageCircle aria-hidden />WhatsApp</a>
                    </div>
                  </>
                ) : <p className="text-muted-foreground">{tr("The channel has not shared a phone number. Reply from the Inbox.")}</p>}
                {d.guest.email && <a className="mt-3 flex items-center gap-2 break-all text-primary underline-offset-4 hover:underline" href={`mailto:${d.guest.email}`}><Mail className="h-4 w-4 shrink-0" aria-hidden />{d.guest.email}</a>}
              </section>

              <section>
                <h3 className="font-medium">{tr("Stay")}</h3>
                <dl className="divide-y divide-border">
                  <Row label={tr("Check-in")}>{when(d.checkIn, d.arrival)}</Row>
                  <Row label={tr("Check-out")}>{when(d.checkOut, d.departure)}</Row>
                  <Row label={tr("Nights")}>{d.nights}</Row>
                  {d.guests !== null && <Row label={tr("Guests")}>{d.guests}{d.children ? ` (${tr("adults {a}, children {c}", { a: d.adults ?? d.guests - d.children, c: d.children })})` : ""}</Row>}
                  <Row label={tr("Status")}>{tr(STATUS[d.status] ?? d.status)}</Row>
                </dl>
              </section>

              <section>
                <h3 className="font-medium">{tr("Payment")}</h3>
                <dl className="divide-y divide-border">
                  <Row label={tr("Booking total")}>{money(d.money.total)}</Row>
                  <Row label={tr("Channel commission")}>{d.money.commission ? `− ${money(d.money.commission)}` : money(d.money.commission)}</Row>
                  <Row label={tr("Net payout")} strong>{money(d.money.net)}</Row>
                  {d.money.received !== null && <Row label={tr("Received so far")}>{money(d.money.received)}</Row>}
                  {d.money.balance !== null && d.money.balance > 0 && <Row label={tr("Still to receive")}>{money(d.money.balance)}</Row>}
                </dl>
                <p className="mt-1 text-xs text-muted-foreground">
                  {d.source === "unavailable" ? tr("Hostex didn't answer, so commission and guest count are missing. Close this and try again.")
                    : d.money.net === null ? tr("Hostex has no commission for this booking, so the payout can't be worked out.")
                    : tr("Total minus commission. Tax or fees held back by the channel can make the bank credit lower.")}
                </p>
              </section>

              <section>
                <h3 className="font-medium">{tr("Booking")}</h3>
                <dl className="divide-y divide-border">
                  <Row label={tr("Channel")}>{d.channel}</Row>
                  {d.reference && <Row label={tr("Reference")}><span className="select-all">{d.reference}</span></Row>}
                  {d.bookedOn && !Number.isNaN(Date.parse(d.bookedOn)) && <Row label={tr("Booked on")}>{new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }).format(new Date(d.bookedOn))}</Row>}
                </dl>
                {d.notes && <p className="mt-2 rounded-lg bg-muted p-3 whitespace-pre-wrap break-words">{d.notes}</p>}
              </section>
              <Link className={buttonVariants({ variant: "outline" })} href={d.href}>{tr(booking.kind === "long-stay" ? "Open long stay" : "Open guest profile")}</Link>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
