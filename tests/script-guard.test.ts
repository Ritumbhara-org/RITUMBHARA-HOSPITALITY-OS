// The gate in front of scripts that delete, overwrite or send. No database is contacted.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { checkGuard } from "../scripts/lib/guard"

const root = path.resolve(__dirname, "..")
const LOCAL = "postgresql://u:p@127.0.0.1:5432/scratch"
const REMOTE = "postgresql://postgres.abcdefghijklmnopwxyz:p@aws-0-x.pooler.supabase.com:6543/postgres"
const wipe = { name: "clean-db", effect: "deletes everything" }
const careful = { name: "reconcile-stays", effect: "closes stays", remote: true }
const apply = (name: string) => ["--apply", `--confirm=${name}`]

test("without --apply every script is a dry run", () => {
  for (const url of [LOCAL, REMOTE]) for (const o of [wipe, careful]) {
    const r = checkGuard(o, [`--confirm=${o.name}`], { DATABASE_URL: url })
    assert.equal(r.ok && r.apply, false)
    assert.equal(r.ok, true)
  }
})

test("a wipe needs its name typed, and never runs on a remote database whatever is typed", () => {
  assert.equal(checkGuard(wipe, ["--apply"], { DATABASE_URL: LOCAL }).ok, false)
  assert.equal(checkGuard(wipe, ["--apply", "--confirm=yes"], { DATABASE_URL: LOCAL }).ok, false)
  const ok = checkGuard(wipe, apply("clean-db"), { DATABASE_URL: LOCAL })
  assert.equal(ok.ok && ok.apply, true)
  const r = checkGuard(wipe, [...apply("clean-db"), "--database=wxyz", "--backup-verified"], { DATABASE_URL: REMOTE })
  assert.ok(!r.ok && /not a local database/.test(r.reason))
})

test("an address that only looks local is not local", () => {
  for (const url of [LOCAL + "?host=db.example.com", "postgresql://u:p@127.0.0.1.example.com/x", "postgresql://localhost:p@db.example.com/x"]) {
    assert.equal(checkGuard(wipe, apply("clean-db"), { DATABASE_URL: url }).ok, false, url)
  }
})

test("a reviewed change on a remote database needs the name, the project and a checked backup", () => {
  const env = { DATABASE_URL: REMOTE }
  const all = [...apply("reconcile-stays"), "--database=wxyz", "--backup-verified"]
  assert.equal(checkGuard(careful, all, env).ok, true)
  for (const missing of all) assert.notEqual((checkGuard(careful, all.filter((a) => a !== missing), env) as { apply?: boolean }).apply, true, missing)
  assert.equal(checkGuard(careful, all.map((a) => a.replace("wxyz", "z")), env).ok, false)
  assert.equal(checkGuard(careful, all.map((a) => a.replace("wxyz", "aaaa")), env).ok, false)
})

test("no database address, or a run on Vercel, is refused", () => {
  assert.equal(checkGuard(wipe, [], {}).ok, false)
  assert.equal(checkGuard(wipe, [], { DATABASE_URL: "file:./dev.db" }).ok, false)
  assert.equal(checkGuard(wipe, [], { DATABASE_URL: LOCAL, VERCEL_ENV: "production" }).ok, false)
})

test("each risky script stops before connecting when pointed at a remote database", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-"))
  const scripts: [string, string][] = [
    ["clear-members.ts", "clear-members"], ["scripts/clean-db.ts", "clean-db"], ["scripts/fix-dirty-rooms.ts", "fix-dirty-rooms"],
    ["scripts/cleanup-locations.ts", "cleanup-locations"], ["scripts/send-booking-confirmations.ts", "send-booking-confirmations"],
    ["scripts/trigger-confirmations.ts", "trigger-confirmations"], ["scripts/send-checkout.ts", "send-checkout"], ["prisma/seed.ts", "seed"],
    ["scripts/fix-units.ts", "fix-units"], ["scripts/seed-locations.ts", "seed-locations"], ["seed-maps.ts", "seed-maps"],
    ["scripts/normalize-phones.ts", "normalize-phones"], ["lib/housekeeping/test-automation.ts", "test-automation"],
  ]
  for (const [file, name] of scripts) {
    // .invalid never resolves, so a script that tried to connect would say so.
    const url = "postgresql://u:p@db.production.invalid:5432/postgres"
    const r = spawnSync(process.execPath, ["--import", "tsx", path.join(root, file), ...apply(name)], { cwd: root, env: { PATH: process.env.PATH, HOME: dir, DATABASE_URL: url } as unknown as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 })
    assert.equal(r.status, 1, file + r.stderr)
    assert.match(r.stderr, /is not a local database/, file)
  }
})

test("no script writes to the database, emits an event or sends without the gate", () => {
  const list = (dir: string) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".ts")).map((f) => path.join(dir, f))
  const files = [...list("."), ...list("scripts"), "prisma/seed.ts", "lib/housekeeping/test-automation.ts"]
  // Links a room to its Hostex listing. Has its own dry run, and --set and --unset change one named room each.
  const exempt = ["scripts/hostex-map.ts"]
  const writes = /\w\.\w+\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|eventBus\.emit|sendWhatsAppMessage\(/
  let checked = 0
  for (const f of files.filter((f) => !exempt.includes(f))) {
    const s = fs.readFileSync(path.join(root, f), "utf8")
    if (!writes.test(s)) continue
    checked++
    assert.match(s, /runGuarded\(|requireGuard\(/, f)
  }
  assert.ok(checked >= 14, `only ${checked} scripts found`)
})
