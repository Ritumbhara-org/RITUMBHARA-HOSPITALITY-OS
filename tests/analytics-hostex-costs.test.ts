// Copying expenses from Hostex: which unit pays, what a second copy does, and which months are left alone.
import { test, mock, before } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.join(path.resolve(__dirname, ".."), p)).href
interface Row { id: string; month: string; category: string; amount: number; unitIds: string[]; source: string; fixedCategory?: string | null }
let rows: Row[] = []
let sent: object[] = []
let down = false
const calls: string[] = []
const prisma = {
  unit: { findMany: async () => [["a", 1, "p"], ["b", 2, "q"], ["old", 3, "q"]].map(([id, hostexPropertyId, propertyId]) => ({ id, hostexPropertyId, propertyId, property: { name: propertyId === "p" ? "Lakeside Homes" : "Hilltop Suites" } })) },
  hostexCalendarDay: { groupBy: async () => [{ hostexPropertyId: 1 }, { hostexPropertyId: 2 }] },
  unitExpense: {
    count: async ({ where }: { where: { month: string; source: string } }) => rows.filter((r) => r.month === where.month && r.source === where.source).length,
    findMany: async ({ where }: { where: { id: { in: string[] } } }) => rows.filter((r) => where.id.in.includes(r.id) && r.fixedCategory),
    deleteMany: ({ where }: { where: { OR: [{ month: string; source: string }, { id: { in: string[] } }] } }) => () => { const [m, i] = where.OR; rows = rows.filter((r) => !(r.month === m.month && r.source === m.source) && !i.id.in.includes(r.id)) },
    createMany: ({ data }: { data: Row[] }) => () => { rows.push(...data) },
  },
  $transaction: async (work: (() => void)[]) => { for (const w of work) w() },
}
let copyFromHostex: typeof import("../lib/analytics/expenses").copyFromHostex
let copyRecentFromHostex: typeof import("../lib/analytics/expenses").copyRecentFromHostex
before(async () => {
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  mock.module(mod("lib/hostex/client.ts"), { namedExports: { listExpenses: async (a: string, b: string) => { calls.push(`${a}..${b}`); if (down) throw new Error("down"); return sent } } })
  ;({ copyFromHostex, copyRecentFromHostex } = await import("../lib/analytics/expenses"))
})
const t = (id: number, item_name: string, amount: number, property_id: number | null, currency = "INR") => ({ id, direction: "expense", amount, currency, item_name, note: "", property_id })

test("an expense goes to its unit, one without a property to every live unit; copying again replaces", async () => {
  rows = [{ id: "m1", month: "2026-12", category: "Rent", amount: 5, unitIds: ["a"], source: "manual" }]
  sent = [t(1, "Laundry", 100, 2), t(2, "Internet", 60, null), t(3, "Laundry", 70, 99), t(4, "Laundry", 1, 1, "USD")]
  assert.deepEqual(await copyFromHostex("2026-12"), { copied: 4 })
  assert.equal(calls.pop(), "2026-12-01..2026-12-31")
  assert.deepEqual(rows.map((r) => [r.id, r.category, r.unitIds.join()]), [["m1", "Rent", "a"], ["hostex-1", "Laundry", "b"], ["hostex-2", "Internet", "a,b"], ["hostex-3", "Not counted", ""], ["hostex-4", "Not counted", "a"]])
  sent = [t(1, "Laundry", 150, 2)]
  await copyFromHostex("2026-12")
  assert.deepEqual(rows.map((r) => [r.id, r.amount]), [["m1", 5], ["hostex-1", 150]])
})

test("a shared expense naming one property is split between its live units only", async () => {
  rows = []
  sent = [t(1, "Hilltop Common Expense", 90, null), t(2, "Common Expense", 80, null), t(3, "Hilltop Common Expense", 70, 1), t(4, "Lakeside and Hilltop", 60, null)]
  await copyFromHostex("2026-12")
  assert.deepEqual(rows.map((r) => r.unitIds.join()), ["b", "a,b", "a", "a,b"])
  rows = [{ id: "m1", month: "2026-12", category: "Rent", amount: 5, unitIds: ["a"], source: "manual" }, { id: "hostex-1", month: "2026-12", category: "Laundry", amount: 1, unitIds: ["a"], source: "hostex" }]
})

test("a head an admin chose survives the next copy, with Hostex's new amount", async () => {
  const kept = rows
  rows = [{ id: "hostex-7", month: "2026-12", category: "Rent", fixedCategory: "Rent", amount: 10, unitIds: ["a"], source: "hostex" }]
  sent = [t(7, "Someone", 12, 1), t(8, "Someone", 5, 1)]
  await copyFromHostex("2026-12")
  assert.deepEqual(rows.map((r) => [r.id, r.category, r.amount]), [["hostex-7", "Rent", 12], ["hostex-8", "Other", 5]])
  rows = kept
})

test("Hostex being down keeps the last copy; months from the accounts are never mixed", async () => {
  down = true
  assert.deepEqual(await copyRecentFromHostex(new Date("2026-12-31T04:00:00Z")), { ok: false })
  assert.equal(rows.length, 2)
  down = false
  calls.length = 0
  assert.ok("error" in await copyFromHostex("2026-11"))
  rows.push({ id: "acc", month: "2026-12", category: "Rent", amount: 1, unitIds: ["a"], source: "accounts" })
  assert.ok("error" in await copyFromHostex("2026-12"))
  assert.deepEqual(calls, [])
  rows = []
  await copyRecentFromHostex(new Date("2026-12-31T19:00:00Z")) // already January in India
  assert.deepEqual(calls, ["2026-12-01..2026-12-31", "2027-01-01..2027-01-31"])
})
