// Hostex OpenAPI v3 client. SERVER-ONLY.
//
// Auth: a self-service access token from Hostex (hostex.io/app/api/open-api -> "+ Add new"), stored in
// HOSTEX_ACCESS_TOKEN and sent in the Hostex-Access-Token header. Never logged or returned.
// Hostex reports most errors (rate limits included) as HTTP 200 with a non-200 `error_code` in the body,
// so every call checks the body, not just the HTTP status.

if (typeof window !== "undefined") {
  throw new Error("lib/hostex/client is server-only and must not be imported in browser code.")
}

export const HOSTEX_BASE_URL = "https://api.hostex.io/v3"

export class HostexError extends Error {
  constructor(message: string, public code: number, public retryAfter?: number) {
    super(message)
    this.name = "HostexError"
  }
}

export function hostexConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(String(env.HOSTEX_ACCESS_TOKEN || "").trim())
}

type Query = Record<string, string | number | boolean | undefined | null>

export async function hostexRequest<T = any>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  opts: { query?: Query; body?: unknown; retries?: number; timeoutMs?: number } = {},
): Promise<T> {
  const token = String(process.env.HOSTEX_ACCESS_TOKEN || "").trim()
  if (!token) throw new HostexError("HOSTEX_ACCESS_TOKEN is not set", 503)

  const url = new URL(HOSTEX_BASE_URL + path)
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v))
  }

  let attempt = 0
  const retries = opts.retries ?? 1
  while (true) {
    const res = await fetch(url, {
      method,
      headers: {
        "Hostex-Access-Token": token,
        Accept: "application/json",
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: "no-store",
      ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
    })
    let json: any = null
    try {
      json = await res.json()
    } catch {
      /* non-JSON error page */
    }
    const code = Number(json?.error_code ?? res.status)
    if (res.ok && code === 200) return json.data as T

    const retryAfter = Number(res.headers.get("retry-after") || 0) || undefined
    // Rate limited: wait once (short) and retry. Anything else (420 expired plan, 401, 400) is not retried.
    if (code === 429 && attempt < retries && (retryAfter ?? 1) <= 5) {
      attempt++
      await new Promise((r) => setTimeout(r, (retryAfter ?? 1) * 1000))
      continue
    }
    throw new HostexError(`Hostex ${method} ${path} failed: ${code} ${json?.error_msg ?? res.statusText}`.slice(0, 300), code, retryAfter)
  }
}

// ---------------------------------------------------------------- typed endpoints

export interface HostexReservation {
  reservation_code: string
  stay_code: string
  property_id: number
  channel_id: string
  channel_type: string
  listing_id: string
  check_in_date: string
  check_out_date: string
  number_of_guests: number
  status: string
  booked_at: string
  created_at: string
  cancelled_at?: string | null
  guest_name?: string | null
  guest_phone?: string | null
  guest_email?: string | null
  rates?: { total_rate?: { amount?: number; currency?: string } | number; total_commission?: unknown; tax?: unknown } | null
  payment?: { currency?: string; total_amount?: number; received_amount?: number; balance_amount?: number; status?: string } | null
  check_in_details?: { arrival_at?: string | null; departure_at?: string | null } | null
  remarks?: string | null
  channel_remarks?: string | null
  conversation_id?: string | null
  custom_channel?: { id: number; name: string } | null
}

export interface HostexProperty {
  id: number
  title: string
  channels: { channel_type: string; listing_id: string; currency?: string }[]
  address?: string
}

export interface HostexMessage {
  id: string
  sender_role: "host" | "guest"
  sender_name?: string | null
  display_type?: string
  content?: string | null
  attachment?: unknown
  created_at: string
}

export interface HostexConversation {
  id: string
  channel_type: string
  guest?: { name?: string | null; phone?: string | null; email?: string | null }
  activities?: { activity_type: string; reservation_code?: string | null; check_in_date?: string | null; check_out_date?: string | null; property?: { id: number; title: string } | null }[]
  messages?: HostexMessage[]
}

export async function getReservation(code: string): Promise<HostexReservation | null> {
  const data = await hostexRequest<{ reservations: HostexReservation[] }>("GET", "/reservations", { query: { reservation_code: code } })
  return data?.reservations?.[0] ?? null
}

export async function listReservations(query: Query): Promise<HostexReservation[]> {
  const data = await hostexRequest<{ reservations: HostexReservation[] }>("GET", "/reservations", { query })
  return data?.reservations ?? []
}

export async function listProperties(): Promise<HostexProperty[]> {
  const out: HostexProperty[] = []
  for (let offset = 0; offset < 1000; offset += 100) {
    const data = await hostexRequest<{ properties: HostexProperty[]; total?: number }>("GET", "/properties", { query: { offset, limit: 100 } })
    out.push(...(data?.properties ?? []))
    if (!data?.properties?.length || out.length >= (data.total ?? 0)) break
  }
  return out
}

export interface HostexConversationSummary {
  id: string
  channel_type: string
  last_message_at: string
}

/** GET /conversations, newest first. limit is capped at 100 by Hostex. */
export async function listConversations(query: { offset?: number; limit?: number } = {}): Promise<HostexConversationSummary[]> {
  const data = await hostexRequest<{ conversations: HostexConversationSummary[] }>("GET", "/conversations", { query })
  return data?.conversations ?? []
}

export async function getConversation(id: string): Promise<HostexConversation> {
  return hostexRequest<HostexConversation>("GET", `/conversations/${encodeURIComponent(id)}`)
}

/** Sends a guest message through Hostex to the OTA. NOT idempotent: never retried automatically. */
export async function sendConversationMessage(id: string, message: string): Promise<void> {
  await hostexRequest("POST", `/conversations/${encodeURIComponent(id)}`, { body: { message }, retries: 0 })
}

/** Opens or blocks dates on Hostex properties (cascades to every connected channel). Queued, not instant. */
export async function updateAvailability(propertyIds: number[], available: boolean, startDate: string, endDate: string): Promise<void> {
  await hostexRequest("POST", "/availabilities", {
    body: { property_ids: propertyIds, available, start_date: startDate, end_date: endDate },
    retries: 0,
  })
}

/** Opens or closes single nights on one Hostex property (cascades to every connected channel). Queued, not instant. */
export async function updateAvailabilityDates(propertyId: number, available: boolean, dates: string[]): Promise<void> {
  if (!dates.length) return
  await hostexRequest("POST", "/availabilities", {
    body: { property_ids: [propertyId], available, dates },
    timeoutMs: 15_000,
  })
}

/** Sets nightly prices (whole currency units) on one channel listing. Queued: 200 means accepted, not applied. */
export async function updateListingPrices(
  channelType: string,
  listingId: string,
  prices: { start_date: string; end_date: string; price: number }[],
): Promise<void> {
  if (!prices.length) return
  await hostexRequest("POST", "/listings/prices", {
    body: { channel_type: channelType, listing_id: listingId, prices },
    timeoutMs: 15_000,
  })
}

// ---------------------------------------------------------------- calendar (READ-ONLY)

export interface HostexAvailabilityDay {
  date: string
  available: boolean
  remarks?: string | null
}

/** GET /availabilities: per property, per day open/blocked. Read-only. */
export async function getAvailabilities(
  propertyIds: number[],
  startDate: string,
  endDate: string,
): Promise<{ id: number; availabilities: HostexAvailabilityDay[] }[]> {
  if (!propertyIds.length) return []
  const data = await hostexRequest<{ properties: { id: number; availabilities: HostexAvailabilityDay[] }[] }>("GET", "/availabilities", {
    query: { property_ids: propertyIds.join(","), start_date: startDate, end_date: endDate },
  })
  return data?.properties ?? []
}

export interface HostexListingCalendarDay {
  date: string
  price?: number | null
  inventory?: number | null
  restrictions?: { min_stay_on_arrival?: number | null; [k: string]: unknown } | null
}

/**
 * POST /listings/calendar: nightly price and restrictions per channel listing. This POST only READS
 * (Hostex uses POST because the body lists the listings); it changes nothing on Hostex.
 */
export async function getListingsCalendar(
  listings: { channel_type: string; listing_id: string }[],
  startDate: string,
  endDate: string,
): Promise<{ listing_id: string; channel_type?: string; calendar: HostexListingCalendarDay[] }[]> {
  if (!listings.length) return []
  const data = await hostexRequest<{ listings: { listing_id: string; channel_type?: string; calendar: HostexListingCalendarDay[] }[] }>(
    "POST",
    "/listings/calendar",
    { body: { start_date: startDate, end_date: endDate, listings } },
  )
  return data?.listings ?? []
}

export interface HostexCreatedWebhook {
  id: number
  secret_token: string
}

/** POST /webhooks. Hostex returns the secret_token only in this response, so the caller must store it. */
export async function createWebhook(url: string): Promise<HostexCreatedWebhook> {
  const data = await hostexRequest<any>("POST", "/webhooks", { body: { url }, retries: 0 })
  const w = data?.webhook ?? data
  const id = Number(w?.id)
  const secret = String(w?.secret_token ?? "")
  if (!id || secret.length < 8) throw new HostexError("Hostex created the webhook but returned no secret_token", 502)
  return { id, secret_token: secret }
}
