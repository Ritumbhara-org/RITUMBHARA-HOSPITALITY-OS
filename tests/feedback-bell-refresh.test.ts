// refreshBell (lib/feedback/notify.ts): a bell raised before classification finished gets the real summary
// afterwards. Prisma is faked, so this runs without a database; the end-to-end version is in feedback-db.test.ts.
// Run with: node --import tsx --experimental-test-module-mocks --test "tests/**/*.test.ts"
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href

let row: any
const updates: any[] = []
const fakePrisma = {
  feedback: { findUnique: async () => row },
  adminNotification: { updateMany: async (args: any) => { updates.push(args); return { count: 1 } } },
}
mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: fakePrisma }, defaultExport: fakePrisma })

const feedback = (over: any = {}) => ({
  id: "f1", propertyId: "p1", classifyStatus: "DONE", bellNotifiedAt: new Date(), summary: "The bathroom was not clean.",
  ticket: { id: "t1", priority: "HIGH", subcategory: "CLEANLINESS" }, property: { name: "Villa 65" }, ...over,
})

let refreshBell: typeof import("../lib/feedback/notify").refreshBell
beforeEach(async () => {
  updates.length = 0
  row = feedback()
  ;({ refreshBell } = await import("../lib/feedback/notify"))
})

test("a finished classification puts the real summary into the unread bell, and nothing else", async () => {
  await refreshBell("f1")
  assert.equal(updates.length, 1)
  const { where, data } = updates[0]
  assert.deepEqual(data, { body: "The bathroom was not clean." })
  assert.equal(where.groupKey, "ticket:t1")
  assert.equal(where.type, "FEEDBACK_COMPLAINT")
  assert.equal(where.readAt, null, "a bell the team has read is not rewritten")
  assert.deepEqual(where.NOT, { body: "The bathroom was not clean." }, "an up-to-date bell is not written again")
})

test("nothing changes while classification is not done, before a bell went out, or without a ticket", async () => {
  for (const over of [{ classifyStatus: "PENDING" }, { classifyStatus: "FAILED" }, { bellNotifiedAt: null }, { ticket: null }]) {
    row = feedback(over)
    await refreshBell("f1")
  }
  row = null
  await refreshBell("f1")
  assert.equal(updates.length, 0)
})

test("a safety ticket never has its summary put into the bell", async () => {
  row = feedback({ ticket: { id: "t1", priority: "CRITICAL", subcategory: "SAFETY_CONCERN" } })
  const { SAFETY_SUBCATEGORY } = await import("../lib/tickets/guest-visibility")
  row.ticket.subcategory = SAFETY_SUBCATEGORY
  await refreshBell("f1")
  assert.equal(updates.length, 1)
  assert.doesNotMatch(updates[0].data.body, /bathroom/)
})
