// Loyalty messages that failed before 8 Dec 2026 are held: never sent, never changed. Newer ones are still retried.
import { test, mock } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const mod = (p: string) => pathToFileURL(path.resolve(__dirname, "..", p)).href
type Row = { id: string; status: string; attempts: number; createdAt: Date; updatedAt: Date; lastError: string | null; kind: string; to: string; body: string; variables: object; membershipId: string }
const row = (id: string, created: string, o: Partial<Row> = {}): Row => ({ id, status: "FAILED", attempts: 1, createdAt: new Date(created), updatedAt: new Date(created), lastError: "x", kind: "POINTS_CREDITED", to: "t", body: "b", variables: {}, membershipId: "m", ...o })
let rows: Row[] = []
type Where = { id?: string; status?: string; attempts?: { lt: number }; createdAt?: { gte: Date }; updatedAt?: Date | { lt: Date } }
const matches = (r: Row, w: Where) =>
  (!w.id || r.id === w.id) && (!w.status || r.status === w.status) && (!w.attempts || r.attempts < w.attempts.lt) && (!w.createdAt || r.createdAt >= w.createdAt.gte) &&
  (!w.updatedAt || (w.updatedAt instanceof Date ? r.updatedAt.getTime() === w.updatedAt.getTime() : r.updatedAt < w.updatedAt.lt))
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: { loyaltyNotification: {
  findMany: async ({ where }: { where: Where }) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r })),
  updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => { const hit = rows.filter((r) => matches(r, where)); hit.forEach((r) => Object.assign(r, data)); return { count: hit.length } },
  update: async ({ where, data }: { where: Where; data: Record<string, unknown> }) => { const r = rows.find((x) => x.id === where.id)!; r.status = data.status as string; r.attempts++; return r },
} } } })

test("messages from before 8 Dec are not sent or changed; newer failures are retried once", async () => {
  const notify = await import(mod("lib/loyalty/notify.ts"))
  const sent: string[] = []
  notify.setLoyaltyTransport(async (m: { to: string }) => { sent.push(m.to); return { ok: true, status: "SENT" } })
  rows = [
    row("first-held", "2026-11-07T04:30:24.938Z", { attempts: 2, to: "old1" }),
    row("last-held", "2026-12-07T07:12:49.209Z", { to: "old2" }),
    row("new", "2026-12-24T07:00:00Z", { to: "new1" }),
    row("exhausted", "2026-12-20T07:00:00Z", { attempts: 3, to: "done" }),
  ]
  const before = structuredClone(rows.filter((r) => r.id.endsWith("-held")))
  assert.equal(await notify.retryFailedNotifications(new Date("2026-12-26T04:02:00Z")), 1)
  assert.deepEqual(sent, ["new1"])
  assert.deepEqual(rows.filter((r) => r.id.endsWith("-held")), before, "status, attempts, times and error are untouched")
  notify.setLoyaltyTransport(null)
})
