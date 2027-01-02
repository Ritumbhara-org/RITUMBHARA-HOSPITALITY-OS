// Safety gate for every script that deletes, overwrites or sends. Nothing connects to a database until it has passed.
//
//   (no flags)                         dry run: shows what would change and changes nothing
//   --apply --confirm=<script name>    runs it, on a LOCAL database only
//
// A script may also allow a remote database (`remote: true`). It then needs all of:
//   --apply --confirm=<script name> --database=<last 4 characters of the project ref> --backup-verified
//
// Scripts that wipe data never allow a remote database, and there is no flag to change that.

import fs from "node:fs"
import { databaseFingerprint } from "../../lib/db/preview-isolation"

type Env = Record<string, string | undefined>

export interface GuardOptions {
  /** What has to be typed after --confirm= */
  name: string
  /** One line saying what the script does when applied. */
  effect: string
  /** Only for scripts that change reviewed records one by one. Never for a wipe. */
  remote?: boolean
}

export type GuardResult =
  | { ok: true; apply: boolean; local: boolean; url: string; database: string }
  | { ok: false; reason: string }

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

export function checkGuard(options: GuardOptions, argv: string[] = process.argv.slice(2), env: Env = process.env): GuardResult {
  const flag = (name: string) => argv.includes(`--${name}`)
  const value = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ""
  const refuse = (reason: string): GuardResult => ({ ok: false, reason })

  if (env.VERCEL || env.VERCEL_ENV) return refuse("This script never runs on Vercel.")
  const url = (env.DATABASE_URL ?? "").trim()
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return refuse("DATABASE_URL is missing or not a URL.")
  }
  if (!/^postgres(ql)?:$/.test(parsed.protocol)) return refuse("DATABASE_URL is not a PostgreSQL URL.")
  // "?host=" makes PostgreSQL connect somewhere other than the address says.
  const local = LOCAL_HOSTS.has(parsed.hostname) && !parsed.searchParams.has("host")
  const database = databaseFingerprint(url)
  const pass = (apply: boolean): GuardResult => ({ ok: true, apply, local, url, database })

  if (!flag("apply")) return pass(false)
  if (!local && !options.remote) return refuse(`Refused: ${database} is not a local database. ${options.name} only ever runs on a local one.`)
  if (value("confirm") !== options.name) return refuse(`To run it, add --confirm=${options.name}`)
  if (!local) {
    if (!value("database") || !database.endsWith("…" + value("database"))) return refuse("Add --database= with the last 4 characters of the project ref.")
    if (!flag("backup-verified")) return refuse("Add --backup-verified once a backup taken today has been restored and checked.")
  }
  return pass(true)
}

export interface GuardedRun {
  /** Counts shown in every run. Must only read. */
  preview: (prisma: GuardedPrisma) => Promise<Record<string, number | string>>
  apply: (prisma: GuardedPrisma) => Promise<unknown>
}
export type GuardedPrisma = import("@prisma/client").PrismaClient

/** Checks the gate, shows the preview, and applies only when asked. The client uses exactly the URL that was checked. */
export async function runGuarded(options: GuardOptions, run: GuardedRun): Promise<void> {
  if (!process.env.DATABASE_URL && fs.existsSync(".env")) process.loadEnvFile(".env")
  const gate = checkGuard(options)
  if (!gate.ok) {
    console.error(gate.reason)
    process.exitCode = 1
    return
  }
  const { PrismaClient } = await import("@prisma/client")
  const prisma = new PrismaClient({ datasourceUrl: gate.url })
  try {
    console.log(`${options.name}: ${options.effect}`)
    console.log(`Database: ${gate.local ? "local" : gate.database}`)
    console.table(await run.preview(prisma))
    if (!gate.apply) {
      console.log("DRY RUN. Nothing was changed.")
      return
    }
    await run.apply(prisma)
    console.log("Done.")
  } catch (error) {
    console.error(`${options.name} failed:`, (error as Error)?.message)
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

/** For older scripts that build their own client: call first. Ends the process unless the run was allowed with --apply. */
export function requireGuard(options: GuardOptions): void {
  if (!process.env.DATABASE_URL && fs.existsSync(".env")) process.loadEnvFile(".env")
  const gate = checkGuard(options)
  if (gate.ok && gate.apply) return
  console.error(gate.ok ? `DRY RUN. ${options.name} ${options.effect}. Nothing was changed. To run it: --apply --confirm=${options.name}` : gate.reason)
  process.exit(gate.ok ? 0 : 1)
}

/** Reads a private JSON file (git-ignored folder "private"). The values are never printed. */
export function readPrivateJson<T>(envName: string, fallback: string, env: Env = process.env): T {
  const file = (env[envName] ?? "").trim() || fallback
  if (!fs.existsSync(file)) throw new Error(`${file} not found. Copy the example from scripts/examples and fill it in, or set ${envName}.`)
  return JSON.parse(fs.readFileSync(file, "utf8")) as T
}
