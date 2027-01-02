// OpenStreetMap's free services: Nominatim finds the place, FOSSGIS measures the drive. SERVER-ONLY. No key.
// Their rules: at most one request a second, our name in every request, OpenStreetMap named where the result is shown,
// answers remembered, and a way to stop without new code (FREE_MAPS=off). Only a place name is ever sent.
// https://operations.osmfoundation.org/policies/nominatim/

import { sameplace, type Found, type Leg, type Point } from "./distance-rules"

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
/** Within about 150 km of the property, so a namesake in another state is never picked. */
const REACH = 1.4

export async function freePlace(text: string, near: Point): Promise<Found | null> {
  const key = `${text.toLowerCase()}|${near.lat.toFixed(2)},${near.lng.toFixed(2)}`
  const known = places.get(key)
  if (known !== undefined) return known
  const query = new URLSearchParams({ q: text, format: "jsonv2", limit: "1", countrycodes: "in", "accept-language": "en", bounded: "1", viewbox: [near.lng - REACH, near.lat + REACH, near.lng + REACH, near.lat - REACH].join(",") })
  const [hit] = await get<{ name?: string; lat: string; lon: string }[]>(`https://nominatim.openstreetmap.org/search?${query}`)
  const found = hit?.name && sameplace(text, hit.name) ? { name: hit.name, point: { lat: Number(hit.lat), lng: Number(hit.lon) } } : null
  if (places.size > 500) places.clear()
  places.set(key, found)
  return found
}

export async function freeDrive(from: Point, to: Found): Promise<Leg | null> {
  const r = await get<{ routes?: { distance: number; duration: number }[] }>(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${from.lng},${from.lat};${to.point.lng},${to.point.lat}?overview=false`)
  const route = r.routes?.[0]
  return route && route.distance > 0 && route.duration > 0 ? { name: to.name, metres: route.distance, seconds: route.duration } : null
}
