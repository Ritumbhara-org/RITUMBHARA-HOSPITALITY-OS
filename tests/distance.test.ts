// Distances from Google Maps: what is asked, what is said, and every doubt ending in silence. Invented places and answers.
import { test, mock, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { asksDistance, distanceReply, extraWords, pointInLink, sameplace, saidByGuest } from "../lib/maps/distance-rules"
import { leftFor } from "../lib/brain/auto-rules"

test("distance questions are recognised, and are not taken for money questions", () => {
  for (const q of ["How far is the fort?", "What is the distance from City Park", "how much distance is it from the station?", "fort kitni door hai", "How long does it take to reach the airport?"]) assert.ok(asksDistance(q), q)
  for (const q of ["How long is check-in open?", "Is the door locked?", "Is there parking nearby?"]) assert.ok(!asksDistance(q), q)
  assert.equal(leftFor("how much distance is it from the station?"), null)
})

test("only the guest's own words, and only a match, count as the place", () => {
  assert.ok(saidByGuest("hawa Mahal", "How far is Hawa mahal?"))
  assert.ok(!saidByGuest("Hawa Mahal Jaipur", "How far is Hawa mahal?"))
  assert.ok(sameplace("JECC", "Jaipur Exhibition & Convention Centre"))
  assert.ok(sameplace("hawa mahal jaipur", "Hawa Mahal"))
  assert.ok(!sameplace("blue lagoon", "Central Bakery"))
  assert.ok(!sameplace("lake view jaipur", "Jaipur Junction"))
  assert.deepEqual(pointInLink("https://www.google.com/maps/place/X/@1,2/data=!3d26.5!4d75.25!16s"), { lat: 26.5, lng: 75.25 })
  assert.equal(pointInLink("https://maps.app.goo.gl/abc"), null)
})

test("the reply in the guest's language, rounded, with its source", () => {
  const leg = { name: "Old Fort", metres: 18_640, seconds: 2_530 }
  assert.equal(distanceReply([leg], "How far is old fort?"), "Old Fort is about 19 km from us by road, around 40 min by car. This is from Google Maps, traffic can change it.")
  assert.match(distanceReply([leg], "old fort kitni door hai"), /lagbhag 19 km hai/)
  assert.match(distanceReply([{ name: "Lake", metres: 92_000, seconds: 7_500 }], "How far is the lake?"), /92 km from us by road, around 2 hr 5 min/)
  assert.match(distanceReply([{ name: "Park", metres: 400, seconds: 60 }], "How far is the park?"), /less than 1 km/)
})

const s = { calls: [] as { url: string; body: Record<string, unknown> }[], place: "Old Fort", metres: 18_640, status: 200, point: true, hits: null as object[] | null }
let maps: typeof import("../lib/maps/distance")
const mod = (p: string) => pathToFileURL(path.join(path.resolve(__dirname, ".."), p)).href
before(async () => {
  mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: { unit: { findUnique: async () => ({ googleMapsUrl: null, property: { googleMapsUrl: null, hkLocations: s.point ? [{ latitude: 26.5, longitude: 75.5 }] : [] } }) } } } })
  mock.method(globalThis, "fetch", async (url: string, init: { body?: string; headers: Record<string, string> }) => {
    s.calls.push({ url, body: init.body ? JSON.parse(init.body) : init.headers })
    if (url.includes("nominatim")) return new Response(JSON.stringify(s.place ? s.hits ?? [{ name: s.place, lat: "26.6", lon: "75.6" }] : []), { status: s.status })
    if (url.includes("openstreetmap.de")) return new Response(JSON.stringify({ routes: [{ distance: s.metres, duration: 2530 }] }), { status: s.status })
    const body = url.includes("searchText") ? { places: s.place ? [{ displayName: { text: s.place }, location: { latitude: 26.6, longitude: 75.6 } }] : [] } : { routes: [{ distanceMeters: s.metres, duration: "2530s" }] }
    return new Response(JSON.stringify(body), { status: s.status })
  })
  mock.method(console, "error", () => {})
  maps = await import("../lib/maps/distance")
})
beforeEach(() => { Object.assign(s, { calls: [], place: "Old Fort", metres: 18_640, status: 200, point: true }); process.env.GOOGLE_MAPS_API_KEY = "test"; delete process.env.FREE_MAPS })
const run = (q = "How far is old fort?", got: object = { places: ["old fort"], onlyDistance: true }) => maps.distanceAnswer("u1", q, async () => got)

test("looks the place up near the property and measures from it", async () => {
  assert.match((await run())!, /^Old Fort is about 19 km/)
  assert.equal(s.calls.length, 2)
  assert.match(JSON.stringify(s.calls[1].body), /26\.5.*26\.6/)
})

test("silent on every doubt", async () => {
  const none = async (why: string, set: () => void, q?: string, got?: object) => { Object.assign(s, { calls: [], place: "Old Fort", metres: 18_640, status: 200, point: true }); set(); assert.equal(await run(q, got), null, why) }
  await none("no place named", () => {}, undefined, { places: [], onlyDistance: true })
  await none("more was asked", () => {}, undefined, { places: ["old fort"], onlyDistance: false })
  await none("a place the guest did not write", () => {}, undefined, { places: ["Red Palace"], onlyDistance: true })
  assert.equal(s.calls.length, 0)
  await none("found something else", () => { s.place = "Central Bakery" })
  await none("nothing found", () => { s.place = "" })
  await none("too far", () => { s.metres = 900_000 })
  await none("maps refused", () => { s.status = 403 })
  await none("no point for the property", () => { s.point = false })
  await none("no key and the free maps switched off", () => { delete process.env.GOOGLE_MAPS_API_KEY; process.env.FREE_MAPS = "off" })
  assert.equal(s.calls.length, 0)
})

test("without a key: the free map, named in the reply, with our name and only the place sent, and remembered", async () => {
  delete process.env.GOOGLE_MAPS_API_KEY
  assert.match((await run("Hi I am Asha, how far is old fort?"))!, /^Old Fort is about 19 km from us by road\. \(Distance from OpenStreetMap\)$/)
  assert.equal(s.calls.length, 2)
  assert.match(s.calls[0].url, /q=old\+fort&/)
  assert.doesNotMatch(s.calls.map((c) => c.url).join(), /Asha/i)
  assert.match(String(s.calls[0].body["User-Agent"]), /Ritumbhara/)
  await run()
  assert.equal(s.calls.filter((c) => c.url.includes("nominatim")).length, 1)
})

test("free map: the right name, then the nearest; never a namesake far away, a whole reserve, or just 'railway station'", async () => {
  assert.equal(extraWords("city palace jaipur", "City Palace"), 0)
  assert.equal(extraWords("JECC", "Jaipur Exhibition and Convention Centre"), 0)
  assert.equal(extraWords("jaipur airport", "Jaipur International Airport"), 1)
  for (const [a, f] of [["railway station", "Railway Station"], ["blue lake", "Blue Cafe"], ["jaipur airport", "City Airport Road"]]) assert.equal(extraWords(a, f), null, a)
  delete process.env.GOOGLE_MAPS_API_KEY
  const at = (lat: string, name: string, more = {}) => ({ name, lat, lon: "75.5", ...more })
  s.hits = [at("27.3", "Lake House"), at("26.7", "Lake House"), at("26.51", "Lake House Road Market")]
  assert.match((await run("How far is lake house?", { places: ["lake house"], onlyDistance: true }))!, /^Lake House is/)
  assert.match(s.calls[1].url, /,26\.7\?/)
  s.hits = [at("27.3", "Hill View")]
  assert.equal(await run("How far is hill view?", { places: ["hill view"], onlyDistance: true }), null)
  s.hits = [at("26.6", "Deer Reserve", { boundingbox: ["26.4", "26.8", "75.3", "75.7"] })]
  assert.equal(await run("How far is deer reserve?", { places: ["deer reserve"], onlyDistance: true }), null)
  s.hits = null
})
