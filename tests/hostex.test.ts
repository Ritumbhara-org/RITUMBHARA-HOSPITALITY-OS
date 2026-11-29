// Hostex mapping, webhook secret check and the webhook route's fail-closed behaviour.
// Run with: node --import tsx --experimental-test-module-mocks --test "tests/**/*.test.ts"
import { test, mock, before } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href

mock.module(mod("lib/prisma.ts"), { namedExports: { prisma: {} }, defaultExport: {} })
mock.module(mod("lib/notifications/service.ts"), { namedExports: { notifyAdmin: async () => undefined } })

let map: any
let webhook: any
before(async () => {
  map = await import(mod("lib/hostex/map.ts"))
  webhook = await import(mod("lib/hostex/webhook.ts"))
})

test("status: only accepted bookings are created; cancelled/denied/timeout cancel; pending is skipped", () => {
  assert.equal(map.mapHostexStatus("accepted"), "CONFIRMED")
  for (const s of ["cancelled", "denied", "timeout"]) assert.equal(map.mapHostexStatus(s), "CANCELLED")
  for (const s of ["wait_accept", "wait_pay", "", undefined]) assert.equal(map.mapHostexStatus(s), null)
})

test("channel: OTAs keep their own inbox badge; others fall back to HOSTEX", () => {
  assert.equal(map.mapHostexChannel("airbnb"), "AIRBNB")
  assert.equal(map.mapHostexChannel("booking.com"), "BOOKING_COM")
  assert.equal(map.mapHostexChannel("agoda"), "AGODA")
  assert.equal(map.mapHostexChannel("goibibo"), "MAKEMYTRIP")
  assert.equal(map.mapHostexChannel("hostex_direct"), "HOSTEX")
  assert.equal(map.mapHostexChannel("bookingsite"), "HOSTEX")
})

test("source: Hostex Direct counts as direct for loyalty; custom channel name wins", () => {
  assert.equal(map.hostexSourceName({ channel_type: "hostex_direct" }), "Hostex Direct")
  assert.equal(map.hostexSourceName({ channel_type: "airbnb" }), "Airbnb")
  assert.equal(map.hostexSourceName({ channel_type: "x", custom_channel: { id: 1, name: "Walk-in" } }), "Walk-in")
})

test("dates: IST check-in/out keep the same calendar date in UTC", () => {
  const ci = map.istDateTime("2026-12-05", "14:00")
  const co = map.istDateTime("2026-12-07", "11:00")
  assert.equal(ci.toISOString(), "2026-12-05T08:30:00.000Z")
  assert.equal(co.toISOString(), "2026-12-07T05:30:00.000Z")
})

test("amounts: payment block first, then rates; object or number", () => {
  assert.deepEqual(map.hostexAmounts({ payment: { total_amount: 5400, received_amount: 5400, status: "paid" } }), { total: 5400, paid: 5400, tax: 0, paymentStatus: "paid" })
  assert.equal(map.hostexAmounts({ rates: { total_rate: { amount: 3200.5, currency: "INR" } } }).total, 3200.5)
  assert.equal(map.hostexAmounts({}).total, 0)
})

test("webhook secret: constant-time match, missing secret disables the endpoint", () => {
  assert.equal(webhook.verifyHostexSecret("abc12345", "abc12345"), true)
  assert.equal(webhook.verifyHostexSecret("abc12346", "abc12345"), false)
  assert.equal(webhook.verifyHostexSecret(null, "abc12345"), false)
  assert.equal(webhook.webhookSecret({}), null)
  assert.equal(webhook.webhookSecret({ HOSTEX_WEBHOOK_SECRET: "short" }), null)
})

test("webhook body: needs an event name", () => {
  assert.equal(webhook.parseHostexEvent("not json"), null)
  assert.equal(webhook.parseHostexEvent("{}"), null)
  assert.equal(webhook.parseHostexEvent('{"event":"reservation_created","reservation_code":"0-ABC"}').reservation_code, "0-ABC")
})


test("webhookUrl: explicit env wins, then app URL, then production domain", () => {
  assert.equal(webhook.webhookUrl({ HOSTEX_WEBHOOK_URL: "https://x.test/hook" }), "https://x.test/hook")
  assert.equal(webhook.webhookUrl({ NEXT_PUBLIC_APP_URL: "https://os.example.com/" }), "https://os.example.com/api/hostex/webhook")
  assert.equal(webhook.webhookUrl({}), "https://ritumbhara-hospitality-os-q6er.vercel.app/api/hostex/webhook")
})
