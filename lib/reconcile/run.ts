// Runs one comparison. SERVER-ONLY. Reads Hostex, then the OS, then compares. Stores nothing.
// Callers must have checked the admin session; this checks it again, so no other caller can get a report.

import { requireAdmin } from "@/lib/auth/guard"
import { calendarDays } from "./days"
import { compare, type Report } from "./compare"
import { inventedInput, inventedDataOnly } from "./invented"
import { HostexReadError, readNights, readonlyTokenSet, readProperties, readStays } from "./hostex-readonly"
import { readonlyDatabaseSet, readOsSnapshot } from "./os-readonly"

/** Before the oldest booking in the OS (April 2026). */
export const COMPARE_FROM = "2026-04-01"
const NIGHTS = 90
const TIME_LIMIT_MS = 40_000 // the page has 60 s

export type ComparisonResult =
  | { ok: true; report: Report; ranAt: Date; requests: number; changedWhileReading: boolean; invented: boolean }
  | { ok: false; message: string }

/** True on a preview with no real settings: the page then shows invented bookings. */
export const showsInventedData = () => inventedDataOnly()

export function missingSettings(): string[] {
  return [...(readonlyTokenSet() ? [] : ["HOSTEX_READONLY_TOKEN"]), ...(readonlyDatabaseSet() ? [] : ["RECONCILE_DATABASE_URL"])]
}

export async function runComparison(now: Date = new Date()): Promise<ComparisonResult> {
  await requireAdmin()
  if (inventedDataOnly()) return { ok: true, report: compare(inventedInput(now)), ranAt: now, requests: 0, changedWhileReading: false, invented: true }
  const missing = missingSettings()
  if (missing.length) return { ok: false, message: `Not set up: ${missing.join(", ")}` }
  try {
    const opts = { deadline: Date.now() + TIME_LIMIT_MS }
    const properties = await readProperties(opts)
    const { stays, requests, changedWhileReading } = await readStays(COMPARE_FROM, opts)
    const [start, end] = calendarDays(now, NIGHTS)
    const nights = await readNights(properties.map((p) => Number(p.id)), start, end, opts)
    const os = await readOsSnapshot()
    return { ok: true, report: compare({ stays, properties, nights, os, from: COMPARE_FROM, now }), ranAt: now, requests, changedWhileReading, invented: false }
  } catch (e) {
    // Database and network errors can quote addresses or data, so only their kind is logged and shown.
    const message = e instanceof HostexReadError ? e.message : "The OS bookings could not be read"
    console.error("[hostex-comparison]", e instanceof HostexReadError ? e.message : (e as Error)?.name)
    return { ok: false, message: `${message}. Nothing is shown, because part of a comparison would be misleading.` }
  }
}
