"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { createBookingAction, directBookingOptionsAction, findGuestsAction, freeUnitsAction } from "@/app/actions/reservations"
import { useTr } from "@/components/i18n/language-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { addDays, nightsBetween } from "@/lib/hostex/calendar-plan"
import { istDay } from "@/lib/hostex/map"
import type { DirectBookingOptions } from "@/lib/hostex/direct-booking"
import type { FreeUnit } from "@/lib/reservations/new-booking"

type GuestHit = { id: string; name: string; phone: string }
const OFFLINE = "Couldn't reach the OS. Check your connection."
const selectClass = "h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-8 sm:text-sm"

/** Mount it only while open, so every booking starts from an empty form. */
export function NewBookingDialog({ guestId, checkIn: firstDay, onClose, onCreated }: { guestId?: string; checkIn?: string; onClose: () => void; onCreated?: () => void }) {
  const tr = useTr()
  const router = useRouter()
  const today = istDay(new Date())
  const [checkIn, setCheckIn] = useState(firstDay ?? today)
  const [checkOut, setCheckOut] = useState(addDays(firstDay ?? today, 1))
  const [free, setFree] = useState<{ key: string; units: FreeUnit[]; error: string | null } | null>(null)
  const [unitId, setUnitId] = useState("")
  const [mode, setMode] = useState<"new" | "existing">(guestId ? "existing" : "new")
  const [guest, setGuest] = useState<GuestHit | null>(null)
  const [query, setQuery] = useState("")
  const [hits, setHits] = useState<{ query: string; list: GuestHit[] } | null>(null)
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const [email, setEmail] = useState("")
  const [source, setSource] = useState("DIRECT")
  const [amount, setAmount] = useState("")
  const [received, setReceived] = useState("")
  const [guests, setGuests] = useState("")
  const [options, setOptions] = useState<DirectBookingOptions | null>(null)
  const [channelId, setChannelId] = useState<number | null>(null)
  const [methodId, setMethodId] = useState<number | null>(null)
  const [notes, setNotes] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saved = useRef(false)

  const datesOk = Boolean(checkIn && checkOut && checkOut > checkIn && checkIn >= today)
  const dates = datesOk ? `${checkIn}|${checkOut}` : ""

  // Units free for exactly these nights, in the OS and on Hostex.
  useEffect(() => {
    if (!dates) return
    let current = true
    const t = setTimeout(async () => {
      const [from, to] = dates.split("|")
      const r = await freeUnitsAction(from, to).catch(() => ({ ok: false as const, error: OFFLINE }))
      if (!current) return
      const units = r.ok ? r.units : []
      setFree({ key: dates, units, error: r.ok ? null : r.error })
      setUnitId((id) => (units.some((u) => u.id === id) ? id : ""))
    }, 400)
    return () => { current = false; clearTimeout(t) }
  }, [dates])

  // A guest chosen on their profile page.
  useEffect(() => {
    if (!guestId) return
    let current = true
    findGuestsAction({ id: guestId }).then((r) => { if (current && r[0]) setGuest(r[0]) }).catch(() => {})
    return () => { current = false }
  }, [guestId])

  // Channel and payment names exactly as they are in Hostex.
  useEffect(() => {
    let current = true
    directBookingOptionsAction().then((o) => { if (current) setOptions(o) }).catch(() => {})
    return () => { current = false }
  }, [])
  const channel = options?.channels.find((c) => c.id === channelId) ?? options?.channels[0]
  const method = options?.methods.find((m) => m.id === methodId) ?? options?.methods[0]
  const osSource = !channel ? source : /walk/i.test(channel.name) ? "WALK_IN" : /phone|call/i.test(channel.name) ? "PHONE" : "DIRECT"

  const text = query.trim()
  useEffect(() => {
    if (text.length < 2) return
    let current = true
    const t = setTimeout(async () => {
      const list = await findGuestsAction({ text }).catch(() => [])
      if (current) setHits({ query: text, list })
    }, 300)
    return () => { current = false; clearTimeout(t) }
  }, [text])

  const loadingUnits = Boolean(dates) && free?.key !== dates
  const units = free?.key === dates ? free.units : []
  const unitsError = free?.key === dates ? free.error : null
  const groups = [...new Set(units.map((u) => u.property))]

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (saving || saved.current) return
    if (!unitId) return setError("Pick a unit.")
    if (mode === "existing" && !guest) return setError("Pick a guest, or add a new one.")
    setSaving(true); setError(null)
    const r = await createBookingAction({
      checkIn, checkOut, unitId, source: osSource, notes, totalAmount: amount.trim() ? Number(amount) : 0,
      received: received.trim() ? Number(received) : 0, guests: guests.trim() ? Number(guests) : undefined, channelId: channel?.id, methodId: method?.id,
      ...(mode === "existing" ? { guestId: guest!.id } : { newGuest: { name, phone, email } }),
    }).catch(() => ({ ok: false as const, error: "The answer didn't arrive. Check the reservations list before trying again." }))
    setSaving(false)
    if (!r.ok) return setError(r.error)
    saved.current = true
    const { hostex, problem } = r.result
    if (hostex === "booked") toast.success(tr("Booking created"), { description: tr("It is in Hostex too, with the guest's details.") })
    else if (hostex === "not_listed") toast.success(tr("Booking created"))
    else if (hostex === "closed_only") toast.warning(tr("Booking created, but its details are not in Hostex"), { description: `${tr("The nights are closed. Open the booking on the Calendar and tap Send details to Hostex.")} ${problem ?? ""}`, duration: 20_000 })
    else toast.warning(tr("Booking created, but its nights are still open on Hostex"), { description: `${tr("Close these nights in Hostex now, or another channel can sell them again.")} ${problem ?? ""}`, duration: 20_000 })
    onCreated?.()
    router.refresh()
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="sm:max-w-[480px]">
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle className="text-lg">{tr("New Booking")}</DialogTitle>
            <DialogDescription>{tr("Pick the dates first. Only units free for every night are shown.")}</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="nb-in">{tr("Check-In *")}</Label>
              <Input id="nb-in" type="date" required min={today} value={checkIn} onChange={(e) => { const v = e.target.value; setCheckIn(v); if (v && checkOut <= v) setCheckOut(addDays(v, 1)) }} />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="nb-out">{tr("Check-Out *")}</Label>
              <Input id="nb-out" type="date" required min={checkIn ? addDays(checkIn, 1) : today} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="nb-unit">{tr("Unit / Room *")}</Label>
            <select id="nb-unit" className={selectClass} value={unitId} disabled={!units.length} onChange={(e) => setUnitId(e.target.value)}>
              <option value="">{loadingUnits ? tr("Checking free units…") : units.length ? tr("Select unit...") : tr("No unit to show")}</option>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {units.filter((u) => u.property === g).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </optgroup>
              ))}
            </select>
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {!datesOk ? tr("Check-out must be after check-in.") : loadingUnits ? tr("Checking the OS and Hostex…") : unitsError ? <span className="text-destructive">{tr(unitsError)}</span>
                : units.length ? tr("{n} free for {nights} night(s)", { n: units.length, nights: nightsBetween(checkIn, addDays(checkOut, -1)).length }) : tr("Every unit is booked or closed on at least one of these nights.")}
            </p>
          </div>

          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-sm font-medium">{tr("Guest *")}</legend>
            <div className="grid grid-cols-2 gap-1">
              {(["new", "existing"] as const).map((m) => (
                <Button key={m} type="button" size="sm" variant={mode === m ? "default" : "outline"} aria-pressed={mode === m} onClick={() => setMode(m)}>{tr(m === "new" ? "New guest" : "Existing guest")}</Button>
              ))}
            </div>
            {mode === "new" ? (
              <>
                <div className="grid gap-1.5"><Label htmlFor="nb-name">{tr("Name")}</Label><Input id="nb-name" required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></div>
                <div className="grid gap-1.5"><Label htmlFor="nb-phone">{tr("Phone (add the country code if it is not India)")}</Label><Input id="nb-phone" type="tel" required autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
                <div className="grid gap-1.5"><Label htmlFor="nb-email">{tr("Email (optional)")}</Label><Input id="nb-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              </>
            ) : guest ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5">
                <div className="min-w-0"><p className="truncate font-medium">{guest.name}</p><p className="text-muted-foreground">{guest.phone || tr("No phone number")}</p></div>
                <Button type="button" size="sm" variant="ghost" onClick={() => setGuest(null)}>{tr("Change")}</Button>
              </div>
            ) : (
              <>
                <Input aria-label={tr("Search by name or phone")} placeholder={tr("Search by name or phone")} autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} />
                {text.length >= 2 && (hits?.query === text ? (
                  hits.list.length ? (
                    <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                      {hits.list.map((g) => (
                        <li key={g.id}><button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-2.5 text-left hover:bg-muted" onClick={() => setGuest(g)}><span className="truncate">{g.name}</span><span className="shrink-0 text-muted-foreground">{g.phone}</span></button></li>
                      ))}
                    </ul>
                  ) : <p className="text-muted-foreground">{tr("No guest found. Add a new one.")}</p>
                ) : <p className="text-muted-foreground">{tr("Searching…")}</p>)}
              </>
            )}
          </fieldset>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="nb-source">{tr("Booking Source")}</Label>
              {channel ? (
                <select id="nb-source" className={selectClass} value={channel.id} onChange={(e) => setChannelId(Number(e.target.value))}>
                  {options!.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              ) : (
                <select id="nb-source" className={selectClass} value={source} onChange={(e) => setSource(e.target.value)}>
                  <option value="DIRECT">{tr("Direct")}</option>
                  <option value="PHONE">{tr("Phone")}</option>
                  <option value="WALK_IN">{tr("Walk-in")}</option>
                </select>
              )}
            </div>
            <div className="grid min-w-0 gap-1.5"><Label htmlFor="nb-guests">{tr("Number of guests")}</Label><Input id="nb-guests" type="number" inputMode="numeric" min="1" max="50" step="1" value={guests} onChange={(e) => setGuests(e.target.value)} /></div>
            <div className="grid min-w-0 gap-1.5"><Label htmlFor="nb-amount">{tr("Total Amount (₹)")}</Label><Input id="nb-amount" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <div className="grid min-w-0 gap-1.5"><Label htmlFor="nb-received">{tr("Received so far (₹)")}</Label><Input id="nb-received" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0" value={received} onChange={(e) => setReceived(e.target.value)} /></div>
            {Number(received) > 0 && method && (
              <div className="col-span-2 grid min-w-0 gap-1.5">
                <Label htmlFor="nb-method">{tr("Paid by")}</Label>
                <select id="nb-method" className={selectClass} value={method.id} onChange={(e) => setMethodId(Number(e.target.value))}>{options!.methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
              </div>
            )}
          </div>

          <div className="grid gap-1.5"><Label htmlFor="nb-notes">{tr("Notes")}</Label><Textarea id="nb-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={tr("Any special requests or notes...")} /></div>

          <p className="text-xs text-muted-foreground">{tr("The guest gets the usual WhatsApp booking confirmation as soon as you save.")}</p>
          {error && <p role="alert" className="text-destructive">{tr(error)}</p>}
          <Button type="submit" size="lg" disabled={saving || !unitId}>{saving && <Loader2 className="animate-spin" aria-hidden />}{tr(saving ? "Saving..." : "Create Booking")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
