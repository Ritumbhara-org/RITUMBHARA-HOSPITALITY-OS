// Hospitality metrics for the Analytics tab. PURE: no database, no clock. Definitions follow STR and USALI:
//   Occupancy = nights sold / nights available      ADR = room revenue / nights sold      RevPAR = room revenue / nights available
//
// - A "night" is the India date a guest goes to sleep. A stay's amount is spread evenly over its nights, so a stay that
//   crosses a month end counts in both months.
// - Nights available are every night a unit was in the portfolio, including nights that were closed or under repair.
//   Leaving those out would flatter occupancy.
// - Two bookings on one unit-night (old import overlaps) are one night sold.

import { addDays, nightsBetween, stayNights, toRanges, weekday } from "@/lib/hostex/calendar-plan"
import { istDay } from "@/lib/hostex/map"

export const NOT_STAYED = ["CANCELLED", "NO_SHOW", "PENDING"]
export const DIRECT = "Direct and walk-in"
export const UNNAMED_OTA = "OTA, name not recorded"

export interface BookingRow {
  id: string
  unitId: string
  checkIn: Date
  checkOut: Date
  status: string
  /** The rate for the stay, without GST and before commission (see money.ts). */
  amount: number
  source: string
  sourceDetail: string | null
  /** Same person across stays: a full phone number, else the guest record. */
  guestKey: string
  /** When the guest booked. Null when it was never recorded (old imports). */
  bookedAt: Date | null
  cancelledAt: Date | null
  /** Null when it is not known. */
  commission: number | null
}
export interface UnitInfo { id: string; name: string; property: string; propertyId: string; from: string; /** First night no longer in the portfolio. */ until: string | null }
export interface CalendarNight { unitId: string; date: string; available: boolean | null; price: number | null }
export interface Range { start: string; end: string }

export type Stays = Stay[]
interface Stay extends BookingRow { first: string; last: string; nights: number; channel: string }

export function channelOf(source: string, detail: string | null): string {
  const d = (detail ?? "").trim().toLowerCase()
  if (d && !/^(hostex )?direct$|walk|phone|booking ?site/.test(d)) return detail!.trim()
  if (d) return DIRECT
  return /ota/i.test(source) ? UNNAMED_OTA : DIRECT
}

export const inRange = (d: string, r: Range) => d >= r.start && d <= r.end
const div = (a: number, b: number) => (b > 0 ? a / b : null)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const lengthOf = (r: Range) => (r.end < r.start ? 0 : Math.round((Date.parse(r.end) - Date.parse(r.start)) / 86_400_000) + 1)

// ---------------------------------------------------------------- periods

export const PERIODS = ["last30", "month", "lastMonth", "last90", "fy", "custom"] as const
export type Period = (typeof PERIODS)[number]

const monthStart = (d: string) => d.slice(0, 8) + "01"
const lastOfMonth = (d: string) => addDays(monthStart(addDays(monthStart(d), 32)), -1)

/** The nights reported (finished nights only, up to last night) and the ones they are compared with. */
export function periodRange(period: Period, today: string, custom?: Range): { current: Range; previous: Range } {
  const lastNight = addDays(today, -1)
  const before = (r: Range): Range => ({ start: addDays(r.start, -lengthOf(r)), end: addDays(r.start, -1) })
  if (period === "month") {
    const current = { start: monthStart(today), end: lastNight }
    const start = monthStart(addDays(current.start, -1))
    // The same number of days of the month before, never past its end.
    const end = addDays(start, lengthOf(current) - 1)
    return { current, previous: { start, end: end > lastOfMonth(start) ? lastOfMonth(start) : end } }
  }
  if (period === "lastMonth") {
    const end = addDays(monthStart(today), -1)
    const prevEnd = addDays(monthStart(end), -1)
    return { current: { start: monthStart(end), end }, previous: { start: monthStart(prevEnd), end: prevEnd } }
  }
  let current: Range
  if (period === "fy") current = { start: `${Number(today.slice(0, 4)) - (today.slice(5, 7) < "04" ? 1 : 0)}-04-01`, end: lastNight }
  else if (period === "custom" && custom) current = { start: custom.start, end: custom.end > lastNight ? lastNight : custom.end }
  else current = { start: addDays(today, period === "last90" ? -90 : -30), end: lastNight }
  return { current, previous: before(current) }
}

// ---------------------------------------------------------------- core

export interface Core { sold: number; available: number; revenue: number; occupancy: number | null; adr: number | null; revpar: number | null }

function core(sold: number, available: number, revenue: number): Core {
  return { sold, available, revenue, occupancy: div(sold, available), adr: div(revenue, sold), revpar: div(revenue, available) }
}

export function toStays(rows: BookingRow[]): Stay[] {
  return rows.flatMap((r) => {
    const n = stayNights(r)
    return n ? [{ ...r, ...n, nights: lengthOf({ start: n.first, end: n.last }), channel: channelOf(r.source, r.sourceDetail) }] : []
  })
}

interface Night { unitId: string; date: string; revenue: number; stay: Stay }

function nightsOf(stays: Stay[], range: Range): Night[] {
  return stays.flatMap((s) => {
    const start = s.first > range.start ? s.first : range.start
    const end = s.last < range.end ? s.last : range.end
    return end < start ? [] : nightsBetween(start, end).map((date) => ({ unitId: s.unitId, date, revenue: s.amount / s.nights, stay: s }))
  })
}

const distinct = (nights: Night[]) => new Set(nights.map((n) => `${n.unitId}|${n.date}`)).size

/** Nights a unit was in the portfolio during the range. */
export function supplyRange(u: UnitInfo, range: Range): Range | null {
  const start = u.from > range.start ? u.from : range.start
  const last = u.until === null ? range.end : addDays(u.until, -1)
  const end = last < range.end ? last : range.end
  return end < start ? null : { start, end }
}
const supply = (units: UnitInfo[], range: Range) => sum(units.map((u) => { const r = supplyRange(u, range); return r ? lengthOf(r) : 0 }))

export function measure(units: UnitInfo[], stays: Stay[], range: Range): Core {
  if (range.end < range.start) return core(0, 0, 0)
  const nights = nightsOf(stays, range)
  return core(distinct(nights), supply(units, range), sum(nights.map((n) => n.revenue)))
}

export interface Net { /** Share of nights sold whose commission is known. */ coverage: number; commission: number | null; commissionRate: number | null; netAdr: number | null; netRevpar: number | null }

/**
 * After channel commission. Rates and Net ADR need at least half the nights covered to say anything about the period;
 * Net RevPAR needs nearly all of them, or it would mix known with unknown.
 */
export function netOf(stays: Stay[], range: Range, c: Core): Net {
  const nights = nightsOf(stays, range)
  const known = nights.filter((n) => n.stay.commission !== null)
  const gross = sum(known.map((n) => n.revenue))
  const commission = sum(known.map((n) => n.stay.commission! / n.stay.nights))
  const coverage = div(known.length, nights.length) ?? 0
  if (coverage < 0.5) return { coverage, commission: null, commissionRate: null, netAdr: null, netRevpar: null }
  const netAdr = div(gross - commission, known.length)
  return { coverage, commission, commissionRate: div(commission, gross), netAdr, netRevpar: coverage >= 0.95 && netAdr !== null && c.occupancy !== null ? netAdr * c.occupancy : null }
}

/** Earned in the range. Bookings whose commission is unknown count in full, and their value is reported as uncertain. */
export function moneyIn(stays: Stay[], range: Range): { gross: number; commission: number; uncertain: number } {
  const nights = nightsOf(stays, range)
  return {
    gross: sum(nights.map((n) => n.revenue)),
    commission: sum(nights.map((n) => (n.stay.commission ?? 0) / n.stay.nights)),
    uncertain: sum(nights.map((n) => (n.stay.commission === null ? n.revenue : 0))),
  }
}

// ---------------------------------------------------------------- breakdowns

export interface TrendPoint extends Core { key: string; start: string; end: string }

/** Days up to 31 nights, weeks up to 120, else calendar months. */
export function trend(units: UnitInfo[], stays: Stay[], range: Range): { unit: "day" | "week" | "month"; points: TrendPoint[] } {
  const n = lengthOf(range)
  const unit = n <= 31 ? "day" : n <= 120 ? "week" : "month"
  const points: TrendPoint[] = []
  for (let start = range.start; start <= range.end; ) {
    const natural = unit === "day" ? start : unit === "week" ? addDays(start, 6) : lastOfMonth(start)
    const end = natural > range.end ? range.end : natural
    points.push({ key: start, start, end, ...measure(units, stays, { start, end }) })
    start = addDays(end, 1)
  }
  return { unit, points }
}

export interface UnitLine extends Core { id: string; name: string; property: string; stays: number; alos: number | null; /** RevPAR against the whole selection: 100 = average. */ index: number | null; occIndex: number | null; adrIndex: number | null }

export function byUnit(units: UnitInfo[], stays: Stay[], range: Range, all: Core): UnitLine[] {
  return units.flatMap((u) => {
    if (!supplyRange(u, range)) return []
    const own = stays.filter((s) => s.unitId === u.id)
    const c = measure([u], own, range)
    const arrivals = own.filter((s) => inRange(s.first, range))
    const idx = (a: number | null, b: number | null) => (a === null || !b ? null : Math.round((a / b) * 100))
    return [{ id: u.id, name: u.name, property: u.property, ...c, stays: arrivals.length, alos: div(sum(arrivals.map((s) => s.nights)), arrivals.length), index: idx(c.revpar, all.revpar), occIndex: idx(c.occupancy, all.occupancy), adrIndex: idx(c.adr, all.adr) }]
  }).sort((a, b) => (b.revpar ?? 0) - (a.revpar ?? 0))
}

export interface ChannelLine { channel: string; nights: number; share: number; revenue: number; revenueShare: number; adr: number | null; stays: number; alos: number | null; cancelRate: number | null; commissionRate: number | null; netAdr: number | null; coverage: number }

export function byChannel(stays: Stay[], cancelled: Stay[], range: Range): ChannelLine[] {
  const nights = nightsOf(stays, range)
  const revenue = sum(nights.map((n) => n.revenue))
  return [...new Set(nights.map((n) => n.stay.channel))].map((channel) => {
    const own = nights.filter((n) => n.stay.channel === channel)
    const rev = sum(own.map((n) => n.revenue))
    const arrivals = stays.filter((s) => s.channel === channel && inRange(s.first, range))
    const lost = cancelled.filter((s) => s.channel === channel && inRange(s.first, range)).length
    const net = netOf(stays.filter((s) => s.channel === channel), range, core(own.length, 0, rev))
    return { channel, nights: own.length, share: own.length / nights.length, revenue: rev, revenueShare: div(rev, revenue) ?? 0, adr: div(rev, own.length), stays: arrivals.length, alos: div(sum(arrivals.map((s) => s.nights)), arrivals.length), cancelRate: div(lost, lost + arrivals.length), commissionRate: net.commissionRate, netAdr: net.netAdr, coverage: net.coverage }
  }).sort((a, b) => b.nights - a.nights)
}

export function byWeekday(units: UnitInfo[], stays: Stay[], range: Range): (Core & { day: number })[] {
  const nights = nightsOf(stays, range)
  const dates = range.end < range.start ? [] : nightsBetween(range.start, range.end)
  return [1, 2, 3, 4, 5, 6, 0].map((day) => {
    const own = nights.filter((n) => weekday(n.date) === day)
    const available = sum(dates.filter((d) => weekday(d) === day).map((d) => supply(units, { start: d, end: d })))
    return { day, ...core(distinct(own), available, sum(own.map((n) => n.revenue))) }
  })
}

export interface Bucket { label: string; count: number; share: number }
function buckets(values: number[], edges: [string, number][]): Bucket[] {
  let from = -Infinity
  return edges.map(([label, max]) => {
    const count = values.filter((v) => v > from && v <= max).length
    from = max
    return { label, count, share: div(count, values.length) ?? 0 }
  })
}
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null }

export interface Behaviour {
  arrivals: number
  alos: number | null
  los: Bucket[]
  leadMedian: number | null
  leadKnown: number
  lead: Bucket[]
  cancelRate: number | null
  cancelled: number
  repeatRate: number | null
  repeatStays: number
  /** Left out of the returning-guest figure: their guest record is shared by many bookings. */
  sharedStays: number
}

/** Guest records that can't be one person: three or more units on the same night. Old imports piled bookings on one record. */
export function sharedGuests(stays: Stay[]): Set<string> {
  const units = new Map<string, Set<string>>()
  const shared = new Set<string>()
  for (const s of stays) {
    for (const d of nightsBetween(s.first, s.last)) {
      const k = `${s.guestKey}|${d}`
      const u = units.get(k) ?? new Set<string>()
      u.add(s.unitId)
      units.set(k, u)
      if (u.size >= 3) shared.add(s.guestKey)
    }
  }
  return shared
}

/** About stays that ARRIVE in the range. Repeat = the same guest stayed before, at any unit. */
export function behaviour(stays: Stay[], cancelled: Stay[], range: Range, everyStay: Stay[]): Behaviour {
  const arrivals = stays.filter((s) => inRange(s.first, range))
  const leads = arrivals.flatMap((s) => (s.bookedAt ? [Math.max(0, lengthOf({ start: istDay(s.bookedAt), end: s.first }) - 1)] : []))
  const lost = cancelled.filter((s) => inRange(s.first, range)).length
  const shared = sharedGuests(everyStay)
  const people = arrivals.filter((s) => !shared.has(s.guestKey))
  const firstStay = new Map<string, string>()
  for (const s of everyStay) if (!firstStay.has(s.guestKey) || s.first < firstStay.get(s.guestKey)!) firstStay.set(s.guestKey, s.first)
  const repeat = people.filter((s) => firstStay.get(s.guestKey)! < s.first).length
  return {
    arrivals: arrivals.length,
    alos: div(sum(arrivals.map((s) => s.nights)), arrivals.length),
    los: buckets(arrivals.map((s) => s.nights), [["1 night", 1], ["2 nights", 2], ["3–6 nights", 6], ["7–27 nights", 27], ["28+ nights", Infinity]]),
    leadMedian: median(leads), leadKnown: leads.length,
    lead: buckets(leads, [["Same day", 0], ["1 day", 1], ["2–3 days", 3], ["4–7 days", 7], ["8–30 days", 30], ["Over 30 days", Infinity]]),
    cancelRate: div(lost, lost + arrivals.length), cancelled: lost,
    repeatRate: div(repeat, people.length), repeatStays: repeat, sharedStays: arrivals.length - people.length,
  }
}

// ---------------------------------------------------------------- looking ahead

export interface GapNight { unit: string; start: string; end: string; price: number | null }
export interface Forward {
  windows: (Core & { days: number })[]
  weeks: TrendPoint[]
  pickup: { days: number; nights: number; revenue: number; lostNights: number }
  soon: { date: string; booked: number; open: number; closed: number; avgPrice: number | null }[]
  gaps: GapNight[]
  /** How full the next 7 nights usually are at this same moment, over the last weeks. Null when not known. */
  usual: { occupancy: number; weeks: number } | null
}

/**
 * The fair yardstick for nights still being sold: at the same time of the week in each of the last 4 weeks, what share
 * of the 7 nights ahead was already booked? A week counts only if most of its booking times are known; the few unknown
 * ones are old imports, booked before.
 */
export function usualPace(units: UnitInfo[], stays: Stay[], today: string, now: Date): Forward["usual"] {
  const weeks = [1, 2, 3, 4].flatMap((k) => {
    const start = addDays(today, -7 * k)
    const range = { start, end: addDays(start, 6) }
    const then = now.getTime() - 7 * k * 86_400_000
    const nights = nightsOf(stays, range)
    if (!nights.length || nights.filter((n) => n.stay.bookedAt).length / nights.length < 0.8) return []
    return div(distinct(nights.filter((n) => !n.stay.bookedAt || n.stay.bookedAt.getTime() <= then)), supply(units, range)) ?? []
  })
  return weeks.length >= 2 ? { occupancy: sum(weeks) / weeks.length, weeks: weeks.length } : null
}

/** On the books from tonight. Pickup = future nights won (and lost) in the last 7 days. */
export function forward(units: UnitInfo[], stays: Stay[], cancelled: Stay[], calendar: CalendarNight[], today: string, now: Date): Forward {
  const live = units.filter((u) => u.until === null)
  const ahead = (days: number): Range => ({ start: today, end: addDays(today, days - 1) })
  const nights = nightsOf(stays, ahead(90))
  const booked = new Set(nights.map((n) => `${n.unitId}|${n.date}`))
  const cal = new Map(calendar.map((c) => [`${c.unitId}|${c.date}`, c]))
  const since = now.getTime() - 7 * 86_400_000
  const recent = (d: Date | null) => d !== null && d.getTime() >= since
  const won = nights.filter((n) => recent(n.stay.bookedAt))

  const gaps = live.flatMap((u) => {
    const dates = nightsBetween(today, addDays(today, 30))
    const open = dates.filter((d) => cal.get(`${u.id}|${d}`)?.available === true && !booked.has(`${u.id}|${d}`))
    return toRanges(open)
      .filter((r) => lengthOf(r) <= 2 && booked.has(`${u.id}|${addDays(r.end, 1)}`) && (r.start === today || booked.has(`${u.id}|${addDays(r.start, -1)}`)))
      .map((r) => ({ unit: u.name, start: r.start, end: r.end, price: cal.get(`${u.id}|${r.start}`)?.price ?? null }))
  }).sort((a, b) => a.start.localeCompare(b.start))

  return {
    windows: [7, 30, 60, 90].map((days) => ({ days, ...measure(live, stays, ahead(days)) })),
    weeks: Array.from({ length: 13 }, (_, i) => { const r = { start: addDays(today, i * 7), end: addDays(today, i * 7 + 6) }; return { key: r.start, ...r, ...measure(live, stays, r) } }),
    pickup: {
      days: 7, nights: won.length, revenue: sum(won.map((n) => n.revenue)),
      lostNights: nightsOf(cancelled.filter((s) => recent(s.cancelledAt)), ahead(90)).length,
    },
    soon: nightsBetween(today, addDays(today, 13)).map((date) => {
      const open = live.filter((u) => cal.get(`${u.id}|${date}`)?.available === true && !booked.has(`${u.id}|${date}`))
      const prices = open.flatMap((u) => cal.get(`${u.id}|${date}`)?.price ?? [])
      const b = live.filter((u) => booked.has(`${u.id}|${date}`)).length
      return { date, booked: b, open: open.length, closed: live.length - b - open.length, avgPrice: div(sum(prices), prices.length) }
    }),
    gaps,
    usual: usualPace(units, stays, today, now),
  }
}

// ---------------------------------------------------------------- what stands out

export interface Insight { tone: "act" | "watch" | "good"; text: string; vars: Record<string, string | number> }

const pct = (x: number) => Math.round(x * 100)
const rupees = (x: number) => "₹" + Math.round(x).toLocaleString("en-IN")

/** Fixed rules on the numbers above, not AI. Thresholds are rules of thumb; each needs enough nights to mean something. */
export function insights(r: { current: Core; units: UnitLine[]; channels: ChannelLine[]; weekdays: (Core & { day: number })[]; behaviour: Behaviour; forward: Forward }): Insight[] {
  const out: Insight[] = []
  const f = r.forward
  if (f.gaps.length) out.push({ tone: "act", text: "{n} short gaps of 1–2 nights sit between bookings in the next 30 days. They rarely sell at full price or with a minimum stay: lower the price or relax the minimum.", vars: { n: f.gaps.length } })
  const week = f.windows[0]
  if (f.usual && week.occupancy !== null && week.available >= 40) {
    const vars = { a: pct(week.occupancy), b: pct(f.usual.occupancy) }
    if (week.occupancy < f.usual.occupancy * 0.75) out.push({ tone: "act", text: "The next 7 nights are {a}% booked. At this point they are usually {b}%. Check prices for the open nights.", vars })
    else if (week.occupancy > f.usual.occupancy * 1.25) out.push({ tone: "good", text: "The next 7 nights are {a}% booked, ahead of the usual {b}% at this point. There may be room to raise prices on what is left.", vars })
  }
  const late = r.behaviour.leadKnown >= 30 ? r.behaviour.lead[0].share + r.behaviour.lead[1].share : 0
  if (late >= 0.6) out.push({ tone: "watch", text: "{a}% of guests book on the day or the day before. Prices for tonight and tomorrow matter most: check them every day.", vars: { a: pct(late) } })
  const group = (days: number[]) => { const d = r.weekdays.filter((x) => days.includes(x.day)); return core(sum(d.map((x) => x.sold)), sum(d.map((x) => x.available)), sum(d.map((x) => x.revenue))) }
  const [weekend, midweek] = [group([5, 6]), group([0, 1, 2, 3, 4])]
  if (weekend.available >= 40 && weekend.occupancy && midweek.occupancy && weekend.adr && midweek.adr) {
    const premium = weekend.adr / midweek.adr - 1
    if (weekend.occupancy >= 0.8 && premium < 0.15) out.push({ tone: "act", text: "Friday and Saturday nights are {a}% full but priced only {b}% above other nights. There may be room to raise weekend rates.", vars: { a: pct(weekend.occupancy), b: pct(premium) } })
    if (weekend.occupancy - midweek.occupancy >= 0.2) out.push({ tone: "watch", text: "Sunday to Thursday runs at {a}% against {b}% on weekends. Weekday or weekly-stay offers target the empty nights.", vars: { a: pct(midweek.occupancy), b: pct(weekend.occupancy) } })
  }
  for (const u of r.units.filter((x) => x.available >= 14 && x.index !== null && x.index < 70).slice(-3)) {
    if (!u.sold) {
      out.push({ tone: "act", text: "{unit} had no stays on {n} available nights. Check that its listings are live and its price is realistic.", vars: { unit: u.name, n: u.available } })
      continue
    }
    const byRate = (u.adrIndex ?? 100) < (u.occIndex ?? 100)
    out.push({ tone: "watch", text: byRate ? "{unit} earns {i}% of the average per available night, mainly because its rate is low ({rate})." : "{unit} earns {i}% of the average per available night, mainly because it is empty more often ({occ}% occupied).", vars: { unit: u.name, i: u.index!, rate: u.adr === null ? "–" : rupees(u.adr), occ: pct(u.occupancy ?? 0) } })
  }
  const top = r.channels.find((c) => c.channel !== UNNAMED_OTA && c.channel !== DIRECT)
  if (top && top.share >= 0.6 && top.nights >= 30) out.push({ tone: "watch", text: "{c} brings {a}% of nights. A ranking or policy change there would hit most of the business.", vars: { c: top.channel, a: pct(top.share) } })
  if (r.behaviour.cancelRate !== null && r.behaviour.arrivals >= 30 && r.behaviour.cancelRate >= 0.15) out.push({ tone: "watch", text: "{a}% of bookings were cancelled. Check cancellation policies by channel.", vars: { a: pct(r.behaviour.cancelRate) } })
  if (r.behaviour.repeatRate !== null && r.behaviour.arrivals >= 30 && r.behaviour.repeatRate >= 0.2) out.push({ tone: "good", text: "{a}% of stays are from returning guests. They cost nothing to win: invite them to book direct.", vars: { a: pct(r.behaviour.repeatRate) } })
  return out
}
