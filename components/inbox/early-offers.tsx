"use client"

import { useState } from "react"
import { Check, Loader2, Sunrise } from "lucide-react"
import { toast } from "sonner"
import { holdNightForEarly } from "@/app/actions/inbox"
import type { EarlyOffer } from "@/lib/inbox/early"
import { useTr } from "@/components/i18n/language-provider"

/** Evening only: tomorrow's arrivals whose unit is empty tonight. The team sends each message; nothing goes out by itself. */
export function EarlyOffers({ offers, onWrite }: { offers: EarlyOffer[]; onWrite: (key: string, text: string) => void }) {
  const tr = useTr()
  const [busy, setBusy] = useState<string | null>(null)
  const [held, setHeld] = useState<string[]>([])
  if (!offers.length) return null

  const hold = async (o: EarlyOffer) => {
    setBusy(o.reservationId)
    const r = await holdNightForEarly(o.reservationId).catch(() => null)
    setBusy(null)
    if (!r?.success) return void toast.error(tr(r?.error ?? "Couldn't reach the OS. Check your connection."))
    setHeld((h) => [...h, o.reservationId])
    toast.success(tr("Tonight is closed for {unit}.", { unit: o.unit }))
  }

  return (
    <details className="border-b">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 py-2 text-sm font-medium">
        <Sunrise className="h-4 w-4 shrink-0 text-primary" />
        {tr("Can offer early check-in tomorrow")} <span className="ml-auto text-xs text-muted-foreground">{offers.length}</span>
      </summary>
      <ul className="max-h-72 space-y-2 overflow-y-auto px-3 pb-3">
        {offers.map((o) => (
          <li key={o.reservationId} className="rounded-xl border bg-background p-3">
            <p className="text-sm font-semibold">{o.unit} · {o.guest}</p>
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-medium">
              {o.conversationKey
                ? <button onClick={() => onWrite(o.conversationKey!, o.text)} className="min-h-10 rounded-lg bg-primary px-3 text-primary-foreground">{tr("Write message")}</button>
                : <span className="self-center text-muted-foreground">{tr("No chat with this guest yet")}</span>}
              {held.includes(o.reservationId)
                ? <span className="inline-flex items-center gap-1 px-1"><Check className="h-3.5 w-3.5" />{tr("Tonight is closed")}</span>
                : <button onClick={() => hold(o)} disabled={busy !== null} className="inline-flex min-h-10 items-center gap-1 rounded-lg border px-3 disabled:opacity-50">{busy === o.reservationId && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr("Guest said yes: close tonight")}</button>}
            </div>
          </li>
        ))}
      </ul>
      {offers.some((o) => o.onAirbnb) && <p className="px-3 pb-3 text-xs text-muted-foreground">{tr("Airbnb guests pay on Airbnb only, and the charge must be written in the listing first.")}</p>}
    </details>
  )
}
