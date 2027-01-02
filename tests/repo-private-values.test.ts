// Private operational values do not belong in this repository. Looks at every file Git tracks.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const root = path.resolve(__dirname, "..")
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((f) => f && fs.existsSync(path.join(root, f)) && !/\.(png|jpe?g|ico|svg|webp|gif|woff2?|mp[34]|pdf)$|package-lock\.json$/.test(f))
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8")

test("entry codes are never written into the code", () => {
  for (const f of files.filter((f) => !f.startsWith("tests/"))) {
    for (const [, name, value] of read(f).matchAll(/["']?(gateAccessCode|doorLockCode|wifiPassword)["']?\s*:\s*["'`]([^"'`\n]+)["'`]/g)) {
      assert.match(value, /^<.*>$/, `${f} holds a value for ${name}`)
    }
  }
})

test("scripts, seeds and examples hold no real-looking phone numbers", () => {
  const sample = /^(9876543210|9999999999|(\d)\2{4}\d{5}|[6-9]0{4,}\d*|9[08]765\d{5}|8765\d{6})$/
  for (const f of files.filter((f) => /^(scripts\/|prisma\/|[^/]+\.(ts|js|json|py)$)/.test(f) && f !== "scripts/seed-locations.ts")) {
    for (const [, n] of read(f).matchAll(/(?<![\d.])(?:\+?91[ -]?)?([6-9]\d{4}[ -]?\d{5})(?!\d)/g)) {
      assert.match(n.replace(/\D/g, ""), sample, `${f} holds a phone number`)
    }
  }
})

test("no database extracts, credential files or private data files are tracked", () => {
  const bad = files.filter((f) => /(^|\/)private\/|dump[^/]*\.json$|\.dump$|credentials|(^|\/)\.env/i.test(f))
  assert.deepEqual(bad, [])
})
