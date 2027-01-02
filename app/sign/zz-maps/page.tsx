import { freeDrive, freePlace } from "@/lib/maps/free-maps"
import { distanceReply } from "@/lib/maps/distance-rules"
export const dynamic = "force-dynamic"
export const maxDuration = 120
const J = { lat: 26.788, lng: 75.872 }, A = { lat: 27.577, lng: 76.645 }
const Q: [string, { lat: number; lng: number }][] = [["Hawa Mahal", J], ["hawa mahal jaipur", J], ["JECC", J], ["Chokhi Dhani", J], ["malviya nagar jaipur", J], ["jaipur junction", J], ["jaipur airport", J], ["Amer Fort", J], ["railway station", J], ["jaipur railway station", J], ["Nahargarh fort", J], ["sariska", A], ["sariska tiger reserve", A], ["Bala Quila", A], ["City Palace", A], ["Siliserh", A], ["bhangarh fort", A]]
export default async function P() {
  const out: string[] = []
  for (const [q, p] of Q) try { const f = await freePlace(q, p); const l = f && await freeDrive(p, f); out.push(`${q} => ${f ? `${f.point.lat},${f.point.lng} ` : "no place"} ${l ? distanceReply([l], "How far is it?", "OpenStreetMap") : ""}`) } catch (e) { out.push(`${q} => ERR ${(e as Error).message}`) }
  return <pre>{out.join("\n")}</pre>
}
