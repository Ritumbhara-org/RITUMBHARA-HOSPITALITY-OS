// Owner statements: the share, a loss carried forward, TDS, part payments. Answers worked out by hand; all figures invented.
import { test } from "node:test"
import assert from "node:assert/strict"
import type { ProfitLine, ProfitPeriod } from "../lib/analytics/money"
import { ownerMonths, statementFor, type Owner, type Payment } from "../lib/analytics/owners"

const line = (id: string, gross: number, commission: number, costs: Record<string, number>): ProfitLine => {
  const expenses = Object.values(costs).reduce((a, b) => a + b, 0)
  return { id, name: id, property: "p", gross, commission, uncertain: 0, net: gross - commission, costed: true, costs, expenses, profit: gross - commission - expenses, available: 30 }
}
const month = (key: string, lines: ProfitLine[], partial = false) => ({ key, start: key + "-01", end: key + "-28", partial, lines, total: {} as ProfitPeriod["total"] })
const owner = (x: Partial<Owner> = {}): Owner => ({ id: "o", name: "Owner", unitIds: ["a", "b"], feePercent: 25, feeBase: "PROFIT", tdsPercent: 2, ...x })

test("a share of profit: several units, other owners' units left out", () => {
  const s = statementFor(owner(), [line("a", 10000, 1000, { Rent: 2000 }), line("b", 5000, 0, { Rent: 1000, Laundry: 1000 }), line("z", 9999, 0, {})], 0, 0)
  // 15000 - 1000 = 14000; - 4000 = 10000; share 2500; left 7500; TDS 150.
  assert.deepEqual([s.gross, s.revenue, s.expenses, s.profit, s.fee, s.share, s.tds, s.due], [15000, 14000, 4000, 10000, 2500, 7500, 150, 7350])
  assert.deepEqual(s.costs, { Rent: 3000, Laundry: 1000 })
  assert.equal(s.units.length, 2)
})

test("a share of revenue: refunds come off before it, and it is due even in a loss", () => {
  const s = statementFor(owner({ feeBase: "REVENUE", feePercent: 20, tdsPercent: 1 }), [line("a", 10000, 1500, { "Guest refunds": 500, Rent: 7000 })], 0, 0)
  // 10000 - 1500 - 500 = 8000; fee 1600; profit 1000; owner is 600 down.
  assert.deepEqual([s.revenue, s.refunds, s.expenses, s.profit, s.fee, s.share, s.tds, s.due, s.carryNext], [8000, 500, 7000, 1000, 1600, -600, 0, 0, -600])
})

test("no share is taken of a loss, and own units pay nobody", () => {
  const loss = statementFor(owner(), [line("a", 1000, 0, { Rent: 3000 })], 0, 0)
  assert.deepEqual([loss.fee, loss.share, loss.due, loss.carryNext], [0, -2000, 0, -2000])
  const own = statementFor(owner({ feeBase: "COMPANY" }), [line("a", 5000, 0, { Rent: 1000 })], 0, 0)
  assert.deepEqual([own.fee, own.tds, own.due, own.carryNext], [4000, 0, 0, 0])
})

test("a loss is carried, a part payment leaves the rest without a second TDS, months before the start are ignored", () => {
  const months = [month("2027-01", [line("a", 6000, 0, {})]), month("2026-11", [line("a", 9e5, 0, {})]), month("2026-12", [line("a", 0, 0, { Rent: 1000 })]), month("2027-02", [line("a", 4000, 0, {})])]
  const [dec, jan, feb] = ownerMonths(owner({ tdsPercent: 10 }), months, [])
  assert.deepEqual([dec.month, dec.due, dec.carryNext], ["2026-12", 0, -1000])
  // 6000 - 1500 - 1000 = 3500, less 350.
  assert.deepEqual([jan.carried, jan.due], [-1000, 3150])
  assert.deepEqual([feb.unpaidBefore, feb.payable, feb.due], [3150, 2700, 5850])
  const paid: Payment[] = [{ ownerId: "o", month: "2027-01", amount: 3000, paidOn: "2027-02-08", statement: jan }]
  const after = ownerMonths(owner({ tdsPercent: 10 }), months, paid)
  assert.deepEqual([after[2].unpaidBefore, after[2].due], [150, 2850])
})

test("a paid month keeps the figures it was paid on and says when they have moved", () => {
  const before = ownerMonths(owner({ tdsPercent: 0 }), [month("2026-12", [line("a", 4000, 0, {})])], [])[0]
  const late = ownerMonths(owner({ tdsPercent: 0 }), [month("2026-12", [line("a", 4000, 0, { Rent: 400 })])], [{ ownerId: "o", month: "2026-12", amount: 3000, paidOn: "2027-01-08", statement: before }])[0]
  assert.deepEqual([late.due, late.expenses, late.drift, late.payment?.amount], [3000, 0, -300, 3000])
})
