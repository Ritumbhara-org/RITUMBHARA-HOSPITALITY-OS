// Early check-in against the real calendar. SERVER-ONLY. Nothing here writes to a guest.

import { prisma } from "@/lib/prisma"
import { istDay } from "@/lib/hostex/map"
import { addDays, stayNights } from "@/lib/hostex/calendar-plan"
import { closeNightsForBooking } from "@/lib/hostex/calendar-edit"
import { loadStays } from "@/lib/hostex/calendar-live"
import { EVENING_HOUR, earlyState, offerText, type EarlyState } from "./early-rules"
import type { InboxChannelId } from "./channels"

export interface EarlyOffer { reservationId: string; conversationKey: string | null; guest: string; unit: string; text: string; onAirbnb: boolean }

const hourIn = (now: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(now))
const dateOf = (d: string) => new Date(d + "T00:00:00Z")
const firstName = (n: string | null | undefined) => { const f = n?.trim().split(/\s+/)[0] ?? ""; return /^\p{L}{2,}$/u.test(f) ? f : null }

export async function earlyStateFor(b: { unitId: string; checkIn: Date }, now = new Date()): Promise<EarlyState> {
  const checkIn = istDay(b.checkIn)
  const night = addDays(checkIn, -1)
  const [stays, day] = await Promise.all([
    loadStays(night, night, [b.unitId]),
    prisma.hostexCalendarDay.findFirst({ where: { unitId: b.unitId, date: dateOf(night) }, select: { available: true } }),
  ])
  return earlyState({ checkIn, today: istDay(now), hour: hourIn(now), nightBooked: stays.length > 0, nightOpen: day?.available ?? null })
}

/** Tomorrow's arrivals whose unit is empty tonight. Empty before the evening, when tonight can still be sold. */
export async function tonightsOffers(now = new Date()): Promise<EarlyOffer[]> {
  if (hourIn(now) < EVENING_HOUR) return []
  const today = istDay(now)
  const tomorrow = addDays(today, 1)
  const [stays, closed] = await Promise.all([
    loadStays(today, tomorrow),
    prisma.hostexCalendarDay.findMany({ where: { date: dateOf(today), available: false, unitId: { not: null } }, select: { unitId: true } }),
  ])
  const busy = new Set([...closed.map((c) => c.unitId), ...stays.filter((s) => { const n = stayNights(s); return n && n.first <= today && n.last >= today }).map((s) => s.unitId)])
  const ids = stays.filter((s) => s.kind === "booking" && s.unitId && !busy.has(s.unitId) && stayNights(s)?.first === tomorrow).map((s) => s.id)
  if (!ids.length) return []
  const rows = await prisma.reservation.findMany({
    where: { id: { in: ids }, status: "CONFIRMED" },
    select: { id: true, source: true, sourceDetail: true, guest: { select: { name: true } }, unit: { select: { name: true } }, inboxConversations: { orderBy: { lastMessageAt: "desc" }, take: 1, select: { id: true, channel: true } } },
  })
  return rows.map((r) => {
    const chat = r.inboxConversations[0]
    const channel = (chat?.channel as InboxChannelId | undefined) ?? null
    return { reservationId: r.id, conversationKey: chat?.id ?? null, guest: r.guest.name, unit: r.unit?.name ?? "", text: offerText(firstName(r.guest.name), channel), onAirbnb: channel === "AIRBNB" || /airbnb/i.test(r.sourceDetail || r.source) }
  }).sort((a, b) => a.unit.localeCompare(b.unit))
}

/** After the guest says yes: tonight is closed on every channel, so nobody books it. Checked again first. */
export async function holdTonight(reservationId: string, actor: string, now = new Date()): Promise<string | null> {
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, select: { status: true, checkIn: true, unit: { select: { id: true, hostexPropertyId: true } } } })
  const today = istDay(now)
  if (!r?.unit || r.status !== "CONFIRMED" || istDay(r.checkIn) !== addDays(today, 1)) return "This only works the evening before check-in."
  if ((await earlyStateFor({ unitId: r.unit.id, checkIn: r.checkIn }, now)) !== "free") return "Tonight is no longer free for this unit. Don't confirm early check-in."
  return (await closeNightsForBooking(r.unit, [today], actor)) ? null : "Hostex didn't close tonight. Close it in the calendar before you confirm."
}
