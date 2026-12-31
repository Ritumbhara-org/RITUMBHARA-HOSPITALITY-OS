// What each asset owner is due for a month. PURE: no database, no clock. Follows the monthly accounts:
// revenue after commission and refunds - costs = profit; less the company's share = the owner's payout;
// a loss is carried into the next month; TDS comes off what is left. Names and terms live only in the database.

import type { ProfitLine, ProfitPeriod } from "./money"

/** Owner accounts start here: earlier months were settled from the monthly accounts. */
export const OWNERS_FROM = "2026-12"
export const REFUNDS = "Guest refunds"

export interface Owner { id: string; name: string; unitIds: string[]; /** Company's share, in percent. */ feePercent: number; /** What the share is a percentage of. COMPANY = the company's own units: no payout. */ feeBase: "PROFIT" | "REVENUE" | "COMPANY"; tdsPercent: number }

export interface Statement {
  units: { id: string; name: string; gross: number; commission: number; refunds: number; expenses: number; profit: number }[]
  gross: number; commission: number; uncertain: number; refunds: number; /** After commission and refunds. */ revenue: number
  costs: Record<string, number>; expenses: number; profit: number; fee: number; share: number
  /** A loss from the month before (zero or negative). */ carried: number
  tds: number; /** What this month adds to the payout, after TDS. */ payable: number
  /** Still unpaid from earlier months, TDS already taken. */ unpaidBefore: number; due: number
  /** A loss the next month starts with (zero or negative). */ carryNext: number
}
export interface Payment { ownerId: string; month: string; amount: number; paidOn: string; statement: Statement }
export interface OwnerMonth extends Statement { ownerId: string; month: string; partial: boolean; payment: { amount: number; paidOn: string } | null; /** After payment, how far today's figures are from what was settled. */ drift: number }

const paise = (n: number) => Math.round(n * 100) / 100

export function statementFor(owner: Owner, lines: ProfitLine[], carried: number, unpaidBefore: number): Statement {
  const own = lines.filter((l) => owner.unitIds.includes(l.id))
  const sum = (f: (l: ProfitLine) => number) => own.reduce((a, l) => a + f(l), 0)
  const costs: Record<string, number> = {}
  for (const l of own) for (const [c, v] of Object.entries(l.costs)) if (c !== REFUNDS) costs[c] = paise((costs[c] ?? 0) + v)
  const refundsOf = (l: ProfitLine) => l.costs[REFUNDS] ?? 0
  const [gross, commission, refunds] = [paise(sum((l) => l.gross)), paise(sum((l) => l.commission)), paise(sum(refundsOf))]
  const revenue = paise(gross - commission - refunds)
  const expenses = paise(Object.values(costs).reduce((a, b) => a + b, 0))
  const profit = paise(revenue - expenses)
  const company = owner.feeBase === "COMPANY"
  // No share of a loss; a share of revenue is due whatever the costs were.
  const fee = company ? profit : paise((Math.max(0, owner.feeBase === "PROFIT" ? profit : revenue) * owner.feePercent) / 100)
  const share = paise(profit - fee)
  const balance = company ? 0 : paise(share + carried)
  const tds = balance > 0 ? paise((balance * owner.tdsPercent) / 100) : 0
  const payable = balance > 0 ? paise(balance - tds) : 0
  return {
    units: own.map((l) => ({ id: l.id, name: l.name, gross: paise(l.gross), commission: paise(l.commission), refunds: paise(refundsOf(l)), expenses: paise(l.expenses - refundsOf(l)), profit: paise(l.net - l.expenses) })),
    gross, commission, uncertain: paise(sum((l) => l.uncertain)), refunds, revenue, costs, expenses, profit, fee, share,
    carried: company ? 0 : carried, tds, payable, unpaidBefore, due: paise(payable + unpaidBefore), carryNext: balance < 0 ? balance : 0,
  }
}

/** Every month in order, each starting from what the one before left. A paid month keeps the figures it was paid on. */
export function ownerMonths(owner: Owner, months: ProfitPeriod[], payments: Payment[]): OwnerMonth[] {
  let carried = 0
  let unpaid = 0
  return months.filter((m) => m.key >= OWNERS_FROM && m.key !== "all").sort((a, b) => a.key.localeCompare(b.key)).flatMap((m) => {
    const now = statementFor(owner, m.lines, carried, unpaid)
    const paid = payments.find((p) => p.ownerId === owner.id && p.month === m.key)
    if (!now.units.length && !carried && !unpaid && !paid) return []
    const s = paid?.statement ?? now
    carried = s.carryNext
    unpaid = paise(s.due - (paid?.amount ?? 0))
    return [{ ...s, ownerId: owner.id, month: m.key, partial: m.partial, payment: paid ? { amount: paid.amount, paidOn: paid.paidOn } : null, drift: paid ? paise(now.due - s.due) : 0 }]
  })
}
