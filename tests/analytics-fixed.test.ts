// Fixed monthly costs: the split per unit, first and last months, changing an amount, and spotting the same cost entered twice. Figures invented.
import { test, mock, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { enteredTwice, expandFixed, nextMonth, type FixedCost } from "../lib/analytics/fixed"

const f = (x: Partial<FixedCost> = {}): FixedCost => ({ id: "f", category: "Housekeeping", amount: 100, unitIds: ["a", "b", "c"], from: "2026-12", until: null, note: null, ...x })

test("one cost per unit per month, adding up to the paisa, up to the current month", () => {
  const rows = expandFixed([f()], "2027-01")
  assert.deepEqual(rows.map((r) => [r.month, r.unitIds[0], r.amount]), [["2026-12", "a", 33.34], ["2026-12", "b", 33.33], ["2026-12", "c", 33.33], ["2027-01", "a", 33.34], ["2027-01", "b", 33.33], ["2027-01", "c", 33.33]])
  assert.equal(new Set(rows.map((r) => r.id)).size, 6)
  assert.equal(expandFixed([f({ from: "2027-02" })], "2027-01").length, 0)
  assert.equal(expandFixed([f({ until: "2026-12" })], "2027-05").length, 3)
  assert.deepEqual([nextMonth("2026-12"), nextMonth("2027-01", -1), nextMonth("2026-11", 14)], ["2027-01", "2026-12", "2028-01"])
})

test("the same head entered again for a unit is pointed out; other heads, units and months are not", () => {
  const more = (x: object) => ({ id: "h", month: "2027-01", category: "Housekeeping", amount: 5, unitIds: ["b", "z"], note: null, source: "hostex", ...x })
  const rows = expandFixed([f()], "2027-01")
  assert.deepEqual(enteredTwice([...rows, more({})], "2027-01"), [{ category: "Housekeeping", unitIds: ["b"] }])
  assert.deepEqual(enteredTwice([...rows, more({ category: "Laundry" }), more({ month: "2026-12" }), more({ unitIds: ["z"] })], "2027-01"), [])
})

type Row = FixedCost & { createdBy?: string }
let rows: Row[] = []
let store: typeof import("../lib/analytics/fixed-store")
const mod = (p: string) => pathToFileURL(path.join(path.resolve(__dirname, ".."), p)).href
before(async () => {
  const prisma = {
    unit: { count: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.filter((i) => "abc".includes(i)).length },
    fixedCost: {
      findUnique: async ({ where }: { where: { id: string } }) => { const r = rows.find((x) => x.id === where.id); return r ? { ...r } : null },
      create: async ({ data }: { data: Row }) => { rows.push({ ...data, until: data.until ?? null, id: `n${rows.length}` }) },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => { Object.assign(rows.find((r) => r.id === where.id)!, data) },
      delete: async ({ where }: { where: { id: string } }) => { rows = rows.filter((r) => r.id !== where.id) },
    },
    $transaction: async (w: Promise<unknown>[]) => Promise.all(w),
  }
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma } })
  store = await import("../lib/analytics/fixed-store")
})
beforeEach(() => { rows = [f({ from: "2027-01" })] })

test("raising an amount later keeps the old one for the months before", async () => {
  assert.equal(await store.saveFixed({ id: "f", category: "Housekeeping", amount: 150, unitIds: ["a", "b"], from: "2027-03" }, "me"), null)
  assert.deepEqual(rows.map((r) => [r.amount, r.from, r.until, r.unitIds.length]), [[100, "2027-01", "2027-02", 3], [150, "2027-03", null, 2]])
  const total = (m: string) => expandFixed(rows, "2027-04").filter((r) => r.month === m).reduce((a, r) => a + r.amount, 0)
  assert.deepEqual(["2027-02", "2027-03", "2027-04"].map((m) => Math.round(total(m))), [100, 150, 150])
})

test("changed from its first month it is replaced; bad input is refused", async () => {
  assert.equal(await store.saveFixed({ id: "f", category: "Rent", amount: 9, unitIds: ["a"], from: "2027-01" }, "me"), null)
  assert.deepEqual(rows.map((r) => [r.category, r.amount, r.from]), [["Rent", 9, "2027-01"]])
  for (const bad of [{ amount: 0 }, { unitIds: ["zz"] }, { unitIds: [] }, { from: "2026-11" }, { category: "Not counted" }]) assert.ok(await store.saveFixed({ category: "Rent", amount: 9, unitIds: ["a"], from: "2027-01", ...bad }, "me"))
  assert.equal(rows.length, 1)
})

test("stopping ends it after this month, or removes one that never started", async () => {
  await store.stopFixed("f", new Date("2027-02-10T06:00:00Z"))
  assert.equal(rows[0].until, "2027-02")
  rows = [f({ from: "2027-01" })]
  await store.stopFixed("f", new Date("2026-12-31T06:00:00Z"))
  assert.equal(rows.length, 0)
})
