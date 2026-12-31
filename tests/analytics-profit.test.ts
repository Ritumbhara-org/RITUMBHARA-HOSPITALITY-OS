// Gross, commission, net and profit per unit, checked against answers worked out by hand and real invoices' arithmetic.
import { test } from "node:test"
import assert from "node:assert/strict"
import { headFor, headsMissing, joinMonths, moneyOf, monthsOf, profitMonth, propertyNamed, type Cost } from "../lib/analytics/money"
import { toStays, type BookingRow, type UnitInfo } from "../lib/analytics/metrics"

const near = (a: number | null, b: number, by = 0.01) => assert.ok(a !== null && Math.abs(a - b) <= by, `${a} != ${b}`)
const b = (x: object) => ({ total: 0, tax: 0, source: "OTA", sourceDetail: "Airbnb" as string | null, first: "2026-10-10", nights: 1, ...x })

test("Airbnb: the saved payout becomes rate, GST-free, and the 15.5% fee", () => {
  // Rate 1000, GST 50, fee 155: Airbnb pays out 895.
  const five = moneyOf(b({ total: 895, tax: 50 }))
  near(five.gross, 1000); near(five.commission, 155)
  // Villa at 18%: 10000 + 1800 - 1550.
  near(moneyOf(b({ total: 10250, tax: 1800 })).gross, 10000)
  // Before GST, and old OTA bookings with no channel name.
  near(moneyOf(b({ total: 845, first: "2026-07-01", sourceDetail: null })).gross, 1000)
})

test("direct: no commission, GST taken out only once it began, 18% above 7,500 a night", () => {
  const d = (x: object) => moneyOf(b({ source: "Walk-in", sourceDetail: null, ...x }))
  assert.deepEqual(d({ total: 2100, first: "2026-09-24" }), { gross: 2100, commission: 0 })
  near(d({ total: 2100, first: "2026-09-25" }).gross, 2000)
  near(d({ total: 11800 }).gross, 10000)
  near(d({ total: 12600, nights: 3 }).gross, 12000)
})

test("other channels use only Hostex's own commission; without it, it is unknown and never zero", () => {
  assert.deepEqual(moneyOf(b({ total: 800, sourceDetail: "Agoda" })), { gross: 800, commission: null })
  assert.deepEqual(moneyOf(b({ total: 800, sourceDetail: "Agoda" }), { rateAmount: 1000, commission: 200 }), { gross: 1000, commission: 200 })
  assert.deepEqual(moneyOf(b({ total: 800, sourceDetail: "Agoda" }), { rateAmount: 1000, commission: null }), { gross: 800, commission: null })
})

const units: UnitInfo[] = ["a", "b"].map((id) => ({ id, name: id, property: "P", propertyId: "p", from: "2026-01-01", until: null }))
const stay = (unitId: string, from: string, to: string, amount: number, commission: number | null): BookingRow => ({
  id: unitId + from, unitId, checkIn: new Date(from + "T08:30:00Z"), checkOut: new Date(to + "T05:30:00Z"), status: "CONFIRMED", amount, source: "OTA", sourceDetail: "Airbnb", guestKey: "g", bookedAt: null, cancelledAt: null, commission,
})
const cost = (month: string, category: string, amount: number, unitIds: string[]): Cost => ({ id: category + month, month, category, amount, unitIds, note: null })

test("a month: nights split at the month end, shared costs split equally, totals add up", () => {
  const stays = toStays([stay("a", "2026-01-10", "2026-01-12", 2000, 310), stay("b", "2026-01-31", "2026-02-02", 4000, null)])
  const p = profitMonth("2026-01", units, stays, [cost("2026-01", "Rent", 600, ["a"]), cost("2026-01", "Software", 400, ["a", "b"]), cost("2026-02", "Rent", 9999, ["a"])], "2026-03-01")
  const [a, c] = ["a", "b"].map((id) => p.lines.find((l) => l.id === id)!)
  assert.deepEqual([a.gross, a.commission, a.net, a.expenses, a.profit], [2000, 310, 1690, 800, 890])
  assert.deepEqual([c.gross, c.uncertain, c.expenses, c.profit], [2000, 2000, 200, 1800])
  assert.deepEqual(a.costs, { Rent: 600, Software: 200 })
  assert.deepEqual([p.total.gross, p.total.expenses, p.total.profit, p.total.available, p.partial], [4000, 1000, 2690, 62, false])
})

test("no costs entered means no profit figure, not a profit without costs", () => {
  const stays = toStays([stay("a", "2026-01-10", "2026-01-12", 2000, 0)])
  assert.equal(profitMonth("2026-01", units, stays, [], "2026-03-01").total.profit, null)
  const half = profitMonth("2026-01", units, stays, [cost("2026-01", "Rent", 600, ["a"])], "2026-03-01")
  assert.deepEqual([half.lines.find((l) => l.id === "a")!.profit, half.lines.find((l) => l.id === "b")!.profit, half.total.profit], [1400, null, null])
})

test("a cost on a unit with no nights still counts; months join; the current month stops at last night", () => {
  const gone: UnitInfo = { ...units[0], id: "z", name: "z", until: "2025-12-01" }
  assert.equal(profitMonth("2026-01", [gone], [], [cost("2026-01", "Rent", 100, ["z"])], "2026-03-01").total.profit, -100)
  const stays = toStays([stay("a", "2026-01-31", "2026-02-02", 2000, 0)])
  const costs = [cost("2026-01", "Rent", 100, ["a", "b"]), cost("2026-02", "Rent", 200, ["a", "b"])]
  const all = joinMonths("all", ["2026-01", "2026-02"].map((m) => profitMonth(m, units, stays, costs, "2026-03-01")))
  assert.deepEqual([all.total.gross, all.total.expenses, all.total.profit, all.start, all.end], [2000, 300, 1700, "2026-01-01", "2026-02-28"])
  assert.deepEqual(monthsOf({ start: "2026-11-15", end: "2027-01-02" }), ["2026-11", "2026-12", "2027-01"])
  const now = profitMonth("2026-01", units, [], [], "2026-01-10")
  assert.deepEqual([now.partial, now.total.available], [true, 20])
})

test("a month still missing costs the month before had says so", () => {
  const costs = [cost("2026-01", "Rent", 100, ["a"]), cost("2026-01", "Internet", 50, ["a"]), cost("2026-01", "Setup (one-time)", 50, ["a"]), cost("2026-02", "Internet", 50, ["a"])]
  const months = ["2026-01", "2026-02", "2026-03"].map((m) => profitMonth(m, units, [], costs, "2026-04-01"))
  assert.deepEqual(["2026-01", "2026-02", "2026-03"].map((m) => headsMissing(months, m)), [[], ["Rent"], []])
})

test("Hostex expenses find their head; commission, GST and owner money are never counted", () => {
  const h = (a: string | null, b: string | null = null) => headFor(a, b)
  assert.deepEqual([h("Cleaning"), h("Platform commission"), h("Other", "wifi recharge"), h("Rent"), h("Current account"), h(null), h("Linen"), h("Owner payout"), h("GST"), h("Electricity bill")],
    ["Housekeeping", "Not counted", "Internet", "Rent", "Legal and accounts", "Other", "Laundry", "Not counted", "Not counted", "Electricity and utilities"])
  const p = profitMonth("2026-12", units, toStays([stay("a", "2026-12-10", "2026-12-12", 2000, 0)]), [
    { ...cost("2026-12", "Laundry", 100, ["a"]), source: "hostex" }, { ...cost("2026-12", "Not counted", 900, ["a"]), source: "hostex" }], "2027-01-05")
  assert.deepEqual([p.total.expenses, p.total.profit, p.lines.find((l) => l.id === "b")!.profit], [100, 1900, 0])
})

test("everyday wording: linen and restocking are supplies, a phone company is internet, a power company is electricity", () => {
  const h = (note: string) => headFor("Common Expense", note)
  assert.deepEqual(["7 Towels", "8 bedsheets", "blanket cover", "instamart restock", "nov jvvnl bill", "15 month Jio Subscription", "Promition Expense", "Twillio Expense", "health faucet", "laundry bill", "refund to guest", "remote", "new connection charges", "wifi new connection"].map(h),
    ["Room supplies", "Room supplies", "Room supplies", "Room supplies", "Electricity and utilities", "Internet", "Marketing", "Software", "Repairs", "Laundry", "Guest refunds", "Other", "Electricity and utilities", "Internet"])
})

test("a property is recognised by its first word, never guessed", () => {
  const ps = [{ id: "1", name: "Lakeside Homes" }, { id: "2", name: "MS Valley" }, { id: "3", name: "Green Park" }, { id: "4", name: "Green Acres" }]
  assert.deepEqual(["Lakeside Common Expense", "lakeside", "MS Common", "Green Common Expense", "Lakesides", null].map((x) => propertyNamed(x, ps)), ["1", "1", null, null, null, null])
})
