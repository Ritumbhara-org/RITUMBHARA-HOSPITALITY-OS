// What a booking and a unit really earned. PURE: no database, no clock.
//
// Reservation.totalAmount is not one thing. For Airbnb (and every OTA booking from the old system) it is what the channel
// PAYS OUT: rate + GST - Airbnb's 15.5% fee. For direct bookings it is what the guest paid, GST included since GST began.
// Everything here is restated the way hotels and the accounts do it: rate without GST, then commission, then net.

import { addDays, nightsBetween } from "@/lib/hostex/calendar-plan"
import { DIRECT, UNNAMED_OTA, channelOf, measure, moneyIn, supplyRange, type Range, type Stays, type UnitInfo } from "./metrics"

/** Airbnb's host-only fee, on the rate before GST. Checked against the accounts, July to November 2026. */
export const AIRBNB_FEE = 0.155
/** First stays with GST in the price. */
export const GST_FROM = "2026-09-25"
/** Hotel GST: 5% up to this rate a night, 18% above it. */
const GST_SLAB = 7500

export interface Money { /** Rate without GST, before commission. */ gross: number; /** Null = the channel's commission is not known. */ commission: number | null }

export function moneyOf(b: { total: number; tax: number; source: string; sourceDetail: string | null; first: string; nights: number }, fact?: { rateAmount: number | null; commission: number | null } | null): Money {
  const channel = channelOf(b.source, b.sourceDetail)
  // The GST recorded on a booking gives its rate exactly, whatever else the total has in it.
  const fromTax = b.tax > 0 && b.total > 0 ? b.tax / (b.tax / b.total < 0.1 ? 0.05 : 0.18) : null
  if (channel === "Airbnb" || channel === UNNAMED_OTA) {
    const gross = fromTax ?? b.total / (1 - AIRBNB_FEE)
    return { gross, commission: gross * AIRBNB_FEE }
  }
  if (channel === DIRECT) {
    if (fromTax !== null) return { gross: fromTax, commission: 0 }
    if (b.first < GST_FROM) return { gross: b.total, commission: 0 }
    return { gross: b.total / 1.05 / b.nights <= GST_SLAB ? b.total / 1.05 : b.total / 1.18, commission: 0 }
  }
  // Other channels each have their own terms: only Hostex's own figures are used.
  if (fact?.rateAmount && fact.commission !== null) return { gross: fact.rateAmount, commission: fact.commission }
  return { gross: b.total, commission: null }
}

// ---------------------------------------------------------------- costs

/** The accounts' own heads, joined where they mean the same thing. */
export const CATEGORIES = [
  "Rent", "Housekeeping", "Electricity and utilities", "Maintenance", "Internet", "Laundry", "Room supplies", "Diesel and petrol", "Software",
  "Staff salaries", "Sales team", "Marketing", "Legal and accounts", "Licences", "Repairs", "Guest refunds", "Setup (one-time)", "Other",
] as const
/** Entered as an expense but not a running cost. Kept visible, never added up. */
export const NOT_COUNTED = "Not counted"
/** From this month costs come from the expenses entered in Hostex. Earlier months come from the monthly accounts. */
export const HOSTEX_COSTS_FROM = "2026-12"

/**
 * Which head a Hostex expense belongs under, from its item name and note. Commission and GST are already out of revenue;
 * owner payouts, loans and deposits are money moving, not a cost of running the unit.
 */
export function headFor(item: string | null, note: string | null): string {
  const find = (text: string): string | null => {
    const t = text.toLowerCase()
    if (/commission|host service|platform fee|service fee|\bgst\b|\btds\b|\btcs\b|payout|owner|settlement|\bemi\b|\bloan|deposit/.test(t)) return NOT_COUNTED
    if (/house ?keep|cleaning|cleaner|maid/.test(t)) return "Housekeeping"
    if (/laundry|linen/.test(t)) return "Laundry"
    if (/diesel|petrol|fuel|transport|travel|logistic|cab\b/.test(t)) return "Diesel and petrol"
    if (/electric|utilit|water|power|\bgas\b|\bjvvnl\b|\bavvnl\b|\bdiscom\b|bijli/.test(t)) return "Electricity and utilities"
    if (/internet|wi-?fi|broadband|\bjio\b|\bairtel\b/.test(t)) return "Internet"
    if (/refund/.test(t)) return "Guest refunds"
    if (/\bconnection\b|\bnew conn\b/.test(t)) return "Electricity and utilities"
    if (/software|subscription|hostex|\btwill?io\b/.test(t)) return "Software"
    if (/marketing|advert|\bads?\b|prom[oi]tion/.test(t)) return "Marketing"
    if (/legal|account|audit/.test(t)) return "Legal and accounts"
    if (/licen[cs]e|govt|government|permit/.test(t)) return "Licences"
    if (/repair|plumb|carpent|faucet|pigeon net/.test(t)) return "Repairs"
    if (/maint|society/.test(t)) return "Maintenance"
    if (/\brent(al)?\b/.test(t)) return "Rent"
    if (/salar|wages|staff/.test(t)) return "Staff salaries"
    if (/sales/.test(t)) return "Sales team"
    if (/setup|furnish|furniture|renovat/.test(t)) return "Setup (one-time)"
    if (/suppl|consumable|toiletr|amenit|grocer|room expense|kitchen|towel|bed ?sheet|blanket|pillow|mattress|re-?stock|chemical/.test(t)) return "Room supplies"
    return null
  }
  return find(item ?? "") ?? find(note ?? "") ?? "Other"
}
/**
 * An expense on no unit whose item names one property ("Lakeside Common Expense") is that property's alone.
 * A property is known by the first word of its name; when that word is short or fits several properties, nothing is guessed.
 */
export function propertyNamed(item: string | null, properties: { id: string; name: string }[]): string | null {
  const words = new Set((item ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u))
  const found = properties.filter((p) => { const first = p.name.trim().toLowerCase().split(/[^\p{L}\p{N}]+/u)[0]; return first.length > 3 && words.has(first) })
  return found.length === 1 ? found[0].id : null
}
/** The same every month, so they can be copied forward. Bills that change are never copied. */
export const STANDING = ["Rent", "Housekeeping", "Software", "Sales team", "Marketing", "Legal and accounts"]

export interface Cost { id: string; /** "YYYY-MM" */ month: string; category: string; amount: number; /** Shared equally between these units. */ unitIds: string[]; note: string | null; /** manual | accounts | copied | hostex | fixed */ source?: string }

export interface ProfitLine {
  id: string; name: string; property: string
  gross: number; commission: number; /** Part of gross whose commission is not known yet. */ uncertain: number; net: number
  /** False = no cost was entered for this unit, so it has no profit figure. */ costed: boolean
  costs: Record<string, number>; expenses: number; profit: number | null; available: number
}
export interface ProfitPeriod { key: string; start: string; end: string; partial: boolean; lines: ProfitLine[]; total: Omit<ProfitLine, "id" | "name" | "property"> }

const monthRange = (month: string): Range => ({ start: month + "-01", end: addDays(addDays(month + "-01", 32).slice(0, 8) + "01", -1) })

function total(lines: ProfitLine[]): ProfitPeriod["total"] {
  const add = (f: (l: ProfitLine) => number) => lines.reduce((a, l) => a + f(l), 0)
  const costs: Record<string, number> = {}
  for (const l of lines) for (const [c, v] of Object.entries(l.costs)) costs[c] = (costs[c] ?? 0) + v
  const costed = lines.length > 0 && lines.every((l) => l.costed)
  return { gross: add((l) => l.gross), commission: add((l) => l.commission), uncertain: add((l) => l.uncertain), net: add((l) => l.net), costed, costs, expenses: add((l) => l.expenses), profit: costed ? add((l) => l.profit ?? 0) : null, available: add((l) => l.available) }
}

const byProfit = (a: ProfitLine, b: ProfitLine) => (b.profit ?? b.net) - (a.profit ?? a.net)

/** One calendar month, unit by unit. Costs are monthly, so profit is never shown for part of a month's costs. */
export function profitMonth(month: string, units: UnitInfo[], stays: Stays, costs: Cost[], lastNight: string): ProfitPeriod {
  const whole = monthRange(month)
  const range = { start: whole.start, end: whole.end > lastNight ? lastNight : whole.end }
  const inMonth = costs.filter((c) => c.month === month && c.unitIds.length && c.category !== NOT_COUNTED)
  // Hostex is the whole record for its months, so a unit with nothing entered there had no costs.
  const complete = inMonth.some((c) => c.source === "hostex")
  const lines = units.flatMap((u) => {
    const own = stays.filter((s) => s.unitId === u.id)
    const mine = inMonth.filter((c) => c.unitIds.includes(u.id))
    if (!mine.length && !supplyRange(u, range)) return []
    const m = moneyIn(own, range)
    const heads: Record<string, number> = {}
    for (const c of mine) heads[c.category] = (heads[c.category] ?? 0) + c.amount / c.unitIds.length
    const expenses = Object.values(heads).reduce((a, b) => a + b, 0)
    const net = m.gross - m.commission
    return [{ id: u.id, name: u.name, property: u.property, ...m, net, costed: complete || mine.length > 0, costs: heads, expenses, profit: complete || mine.length ? net - expenses : null, available: measure([u], own, range).available }]
  }).sort(byProfit)
  return { key: month, ...range, partial: range.end !== whole.end, lines, total: total(lines) }
}

/** Several months as one. Only ever called with months whose costs are in. */
export function joinMonths(key: string, months: ProfitPeriod[]): ProfitPeriod {
  const ids = [...new Set(months.flatMap((m) => m.lines.map((l) => l.id)))]
  const lines = ids.map((id) => {
    const own = months.flatMap((m) => m.lines.filter((l) => l.id === id))
    return { id, name: own[0].name, property: own[0].property, ...total(own) }
  }).sort(byProfit)
  return { key, start: months.map((m) => m.start).sort()[0], end: months.map((m) => m.end).sort().pop()!, partial: false, lines, total: total(lines) }
}

export const monthsOf = (range: Range) => (range.end < range.start ? [] : [...new Set(nightsBetween(range.start, range.end).map((d) => d.slice(0, 7)))])

/** Cost heads the month before had (one-time setup aside) and this month does not. Empty when either has no costs. */
export function headsMissing(months: ProfitPeriod[], key: string): string[] {
  const now = months.find((m) => m.key === key)
  const before = months.filter((m) => m.key < key && m.total.expenses > 0).pop()
  if (!now || !before || !(now.total.expenses > 0)) return []
  return Object.keys(before.total.costs).filter((h) => !["Setup (one-time)", "Licences", "Repairs", "Guest refunds", "Other"].includes(h) && !now.total.costs[h])
}
