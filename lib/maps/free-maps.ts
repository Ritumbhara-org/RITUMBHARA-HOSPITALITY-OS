// OpenStreetMap's free services: Nominatim finds the place, FOSSGIS measures the drive. SERVER-ONLY. No key.
// Their rules: at most one request a second, our name in every request, OpenStreetMap named where the result is shown,
// answers remembered, and a way to stop without new code (FREE_MAPS=off). Only a place name is ever sent.
// https://operations.osmfoundation.org/policies/nominatim/

import { extraWords, straightKm, type Found, type Leg, type Point } from "./distance-rules"

export const freeMapsOn = () => process.env.FREE_MAPS !== "off"

const AGENT = "RitumbharaHospitalityOS/1.0 (+https://www.ritumbhara.com)"
const GAP_MS = 1_100
let last: Promise<unknown> = Promise.resolve()

/** One after another, with a pause after each. */
function get<T>(url: string): Promise<T> {
  const call = last.then(async () => {
    const res = await fetch(url, { headers: { "User-Agent": AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(8_000), cache: "no-store" })
    if (!res.ok) throw new Error(`free maps ${res.status}`)
    return (await res.json()) as T
  })
  last = call.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, GAP_MS)))
  return call
}

const places = new Map<string, Found | null>()
/** Degrees around the property that are searched, and the farthest place taken, so a namesake in the next city is never picked. */
const REACH = 0.9
const MAX_KM = 70
/** Kilometres across. Of a town or a tiger reserve the map gives the middle, which is not where the guest arrives. */
const MAX_SIZE_KM = 6
interface Hit { name?: string; lat: string; lon: string; boundingbox?: string[] }
const size = (h: Hit) => { const [s, n, w, e] = (h.boundingbox ?? []).map(Number); return straightKm({ lat: s, lng: w }, { lat: n, lng: e }) || 0 }

export async function freePlace(text: string, near: Point): Promise<Found | null> {
  const key = `${text.toLowerCase()}|${near.lat.toFixed(2)},${near.lng.toFixed(2)}`
  const known = places.get(key)
  if (known !== undefined) return known
  const query = new URLSearchParams({ q: text, format: "jsonv2", limit: "15", countrycodes: "in", "accept-language": "en", bounded: "1", viewbox: [near.lng - REACH, near.lat + REACH, near.lng + REACH, near.lat - REACH].join(",") })
  const hits = await get<Hit[]>(`https://nominatim.openstreetmap.org/search?${query}`)
  // The closest name, then the closest place. Too big or too far: no answer rather than the next best.
  const best = hits.flatMap((h) => { const extra = h.name ? extraWords(text, h.name) : null; const point = { lat: Number(h.lat), lng: Number(h.lon) }; return extra === null || extra > 3 ? [] : [{ h, point, extra, km: straightKm(near, point) }] })
    .sort((a, b) => a.extra - b.extra || a.km - b.km)[0]
  const found = best && best.km <= MAX_KM && size(best.h) <= MAX_SIZE_KM ? { name: best.h.name!, point: best.point } : null
  if (places.size > 500) places.clear()
  places.set(key, found)
  return found
}

export async function freeDrive(from: Point, to: Found): Promise<Leg | null> {
  const r = await get<{ routes?: { distance: number; duration: number }[] }>(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${from.lng},${from.lat};${to.point.lng},${to.point.lat}?overview=false`)
  const route = r.routes?.[0]
  return route && route.distance > 0 && route.duration > 0 ? { name: to.name, metres: route.distance, seconds: null } : null
}
