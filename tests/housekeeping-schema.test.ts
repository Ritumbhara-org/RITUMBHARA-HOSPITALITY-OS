// Week 9 step 1: the schema and its SQL file agree, and the SQL file cannot touch existing tasks.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { Prisma } from "@prisma/client"

const root = path.resolve(__dirname, "..")
const sql = fs
  .readFileSync(path.join(root, "prisma/sql/2026-12-24_housekeeping_checkout_tasks.sql"), "utf8")
  .replace(/--.*$/gm, "")
const model = Prisma.dmmf.datamodel.models.find((m) => m.name === "HousekeepingTask")!
const field = (name: string) => model.fields.find((f) => f.name === name)!

test("the new task fields are optional, so older tasks stay valid", () => {
  for (const name of ["reservationId", "dueAt", "overdueAlertedAt"]) {
    assert.ok(field(name), name)
    assert.equal(field(name).isRequired, false, name)
    assert.equal(field(name).hasDefaultValue, false, name)
    assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS "${name}"\\s+(TEXT|TIMESTAMP\\(3\\));`), name)
  }
})

test("one task per booking is a database rule", () => {
  assert.equal(field("reservationId").isUnique, true)
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS "HousekeepingTask_reservationId_key"/)
})

test("the SQL file only adds: no row is written and nothing is dropped or made required", () => {
  const withoutForeignKeyRules = sql.replace(/ON DELETE SET NULL ON UPDATE CASCADE/g, "")
  assert.doesNotMatch(withoutForeignKeyRules, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|NOT NULL|DEFAULT|ALTER COLUMN)\b/i)
  assert.match(sql, /^\s*BEGIN;/)
  assert.match(sql, /COMMIT;\s*$/)
})
