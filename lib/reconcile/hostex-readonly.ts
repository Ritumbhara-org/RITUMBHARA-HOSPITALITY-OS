// Read-only Hostex client for the comparison page. SERVER-ONLY.
//
// Kept apart from lib/hostex/client.ts on purpose: that client can send messages, register webhooks and block dates.
// This one cannot. It has no way to pass a method or a body, sends GET only, and refuses any path not listed below.
// It uses its own variable, HOSTEX_READONLY_TOKEN, and never falls back to HOSTEX_ACCESS_TOKEN, so setting it does not
// switch on the booking sync, and the page stays off until someone sets it. The token is never logged, returned or shown.

import type { HostexProperty, HostexReservation } from "@/lib/hostex/client"

if (typeof window !== "undefined") {
  throw new Error("lib/reconcile/hostex-readonly is server-only and must not be imported in browser code.")
}

const BASE_URL = "https://api.hostex.io/v3"
export const ALLOWED_PATHS = ["/properties", "/reservations", "/availabilities"] as const
type AllowedPath = (typeof ALLOWED_PATHS)[number]

const PAGE = 100
const MAX_PAGES = 50
const REQUEST_TIMEOUT_MS = 10_000

/** Safe to show: holds a code and a path, never Hostex's own text. */
export class HostexReadError extends Error {
  constructor(public code: number | "timeout" | "network" | "not_configured" | "too_slow", path: string) {
    super(`Hostex read failed (${code}) on ${path}`)
    this.name = "HostexReadError"
  }
}

type Env = Record<string, string | undefined>
export const readonlyTokenSet = (env: Env = process.env) => Boolean((env.HOSTEX_READONLY_TOKEN || "").trim())

export interface ReadOptions {
  deadline: number // epoch ms: give up rather than show a partial comparison
}

export async function hostexGet<T>(path: AllowedPath, query: Record<string, string | number>, opts: ReadOptions): Promise<T> {
  if (!ALLOWED_PATHS.includes(path)) throw new Error("This path is not allowed on the read-only Hostex client")
  const token = (process.env.HOSTEX_READONLY_TOKEN || "").trim()
  if (!token) throw new HostexReadError("not_configured", path)
  const url = new URL(BASE_URL + path)
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v))

  for (let attempt = 0; ; attempt++) {
    const left = opts.deadline - Date.now()
    if (left <= 0) throw new HostexReadError("too_slow", path)
    let res: Response
    let json: { error_code?: number; data?: T } | null
    try {
      res = await fetch(url, {
        method: "GET",
        headers: { "Hostex-Access-Token": token, Accept: "application/json", "User-Agent": "Ritumbhara-OS-comparison" },
        cache: "no-store",
        redirect: "error", // never carry the token to another address
        signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, left)),
      })
      json = await res.json().catch(() => null)
    } catch (e) {
      const timedOut = (e as Error)?.name === "TimeoutError"
      if (attempt < 1) continue
      throw new HostexReadError(timedOut ? "timeout" : "network", path)
    }
    // Hostex reports most errors as HTTP 200 with another error_code.
    const code = Number(json?.error_code ?? res.status)
    if (res.ok && code === 200 && json?.data) return json.data
    const wait = Math.max(1, Number(res.headers.get("retry-after")) || 1) * 1000
    if (code === 429 && attempt < 2 && wait <= 5000) {
      await new Promise((r) => setTimeout(r, wait))
      continue
    }
    throw new HostexReadError(Number.isFinite(code) ? code : 500, path)
  }
}

export async function readProperties(opts: ReadOptions): Promise<HostexProperty[]> {
  const out: HostexProperty[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { properties } = await hostexGet<{ properties: HostexProperty[] }>("/properties", { offset: page * PAGE, limit: PAGE }, opts)
    out.push(...(properties ?? []))
    if ((properties ?? []).length < PAGE) return out
  }
  throw new HostexReadError("too_slow", "/properties")
}

export interface StaysRead {
  stays: HostexReservation[]
  requests: number
  /** A booking arrived while the pages were being read, so one may have been missed: run it again. */
  changedWhileReading: boolean
}

/**
 * Every stay with checkout on or after `from`. All pages or an error: a partial list would make bookings look missing.
 * Hostex documents no total, so a page shorter than the limit is the end. Without start_check_out_date Hostex limits
 * the result by itself. Cancelled bookings are asked for again by status, in case the plain list leaves some out.
 */
export async function readStays(from: string, opts: ReadOptions): Promise<StaysRead> {
  const byStay = new Map<string, HostexReservation>()
  let requests = 0
  const key = (r: HostexReservation) => String(r.stay_code || r.reservation_code)
  const page = async (offset: number, extra: Record<string, string> = {}) => {
    requests++
    const data = await hostexGet<{ reservations: HostexReservation[] }>(
      "/reservations", { start_check_out_date: from, order_by: "booked_at", offset, limit: PAGE, ...extra }, opts,
    )
    return data.reservations ?? []
  }
  const readAll = async (extra: Record<string, string> = {}) => {
    for (let n = 0; n < MAX_PAGES; n++) {
      const batch = await page(n * PAGE, extra)
      for (const r of batch) byStay.set(key(r), r)
      if (batch.length < PAGE) return
    }
    throw new HostexReadError("too_slow", "/reservations")
  }
  await readAll()
  await readAll({ status: "cancelled" })
  const again = await page(0)
  const changedWhileReading = again.some((r) => !byStay.has(key(r)))
  for (const r of again) byStay.set(key(r), r)
  return { stays: [...byStay.values()], requests, changedWhileReading }
}

export interface PropertyNights {
  id: number
  availabilities: { date: string; available: boolean }[]
}

export async function readNights(propertyIds: number[], start: string, end: string, opts: ReadOptions): Promise<PropertyNights[]> {
  const out: PropertyNights[] = []
  for (let i = 0; i < propertyIds.length; i += PAGE) {
    const data = await hostexGet<{ properties: PropertyNights[] }>(
      "/availabilities", { property_ids: propertyIds.slice(i, i + PAGE).join(","), start_date: start, end_date: end }, opts,
    )
    out.push(...(data.properties ?? []))
  }
  return out
}
