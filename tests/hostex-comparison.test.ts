// The read-only Hostex comparison: what it finds, and that it cannot write to Hostex or the database.
import { test, mock, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { compare, type CompareInput } from "../lib/reconcile/compare"
import type { HostexReservation } from "../lib/hostex/client"
import type { OsBooking } from "../lib/reconcile/os-readonly"

const root = path.resolve(__dirname, "..")
const mod = (p: string) => pathToFileURL(path.join(root, p)).href
let signedIn = true
mock.module("@prisma/client", { namedExports: { PrismaClient: class { constructor() { throw new Error("no database in this test") } } } })
mock.module(mod("lib/auth/guard.ts"), { namedExports: { requireAdmin: async () => { if (!signedIn) throw new Error("Not signed in") } } })

const TOKEN = "test-token-never-shown"
const NOW = new Date("2026-12-25T07:00:00Z")
const units = [{ id: "u1", name: "Studio 1", hostexPropertyId: 1 }, { id: "u2", name: "Studio 2", hostexPropertyId: 2 }]

const stay = (code: string, o: Partial<HostexReservation> = {}): HostexReservation => ({
  reservation_code: code, stay_code: code, property_id: 1, channel_id: "c", channel_type: "airbnb", listing_id: "l", check_in_date: "2026-12-26",
  check_out_date: "2026-12-28", number_of_guests: 2, status: "accepted", booked_at: "", created_at: "", guest_name: "Asha Invented", guest_phone: "+919800000001",
  payment: { total_amount: 4000, received_amount: 4000, status: "received" }, ...o,
})
const booking = (code: string | null, o: Partial<OsBooking> = {}): OsBooking => ({
  id: "id-" + (code ?? "none1"), hostexReservationCode: code, unitId: "u1", guestId: "g-" + code, checkIn: new Date("2026-12-26T08:30:00Z"), checkOut: new Date("2026-12-28T05:30:00Z"),
  status: "CONFIRMED", source: "OTA", sourceDetail: "Airbnb", totalAmount: 4000, paidAmount: 4000, bookingNotes: "Hostex: x\nGuests: 2", guest: { name: "asha  invented", phone: "9800000001" }, ...o,
})
const run = (stays: HostexReservation[], bookings: OsBooking[], o: Partial<CompareInput> = {}) =>
  compare({ stays, properties: [{ id: 1 }, { id: 2 }], nights: [], os: { units, bookings }, from: "2026-04-01", now: NOW, ...o })

test("a booking that agrees has no difference", () => {
  const r = run([stay("A0001")], [booking("A0001")])
  assert.equal(r.totals.identical, 1)
  assert.deepEqual([r.differences, r.missingInOs, r.notInHostex, r.sharedGuests, r.mapping], [[], [], [], [], []])
})

test("each kind of difference is named", () => {
  const diff = (s: Partial<HostexReservation>, b: Partial<OsBooking> = {}) => run([stay("A0001", s)], [booking("A0001", b)]).differences[0]?.differences
  assert.deepEqual(diff({ check_out_date: "2026-12-30" }), ["Checkout date"])
  assert.deepEqual(diff({ property_id: 2 }), ["Room"])
  assert.deepEqual(diff({ status: "cancelled", payment: { total_amount: 0 } }), ["Cancelled in Hostex, active in OS"])
  assert.deepEqual(diff({}, { status: "CANCELLED", totalAmount: 0 }), ["Active in Hostex, cancelled in OS"])
  assert.deepEqual(diff({ status: "wait_pay" }), ["Pending in Hostex, active in OS"])
  assert.deepEqual(diff({ channel_type: "x", custom_channel: { id: 1, name: "Direct" } }, { sourceDetail: "Direct" }), ["Direct or OTA label"])
  assert.deepEqual(diff({ payment: { total_amount: 5000, received_amount: 1000 }, number_of_guests: 3 }), ["Total", "Paid amount", "Guest count"])
  assert.deepEqual(diff({ guest_name: "Other Invented", guest_phone: "+919800000002" }), ["Guest name", "Guest phone"])
  assert.deepEqual(diff({}, { guest: { name: "Asha Invented", phone: "" } }), ["Guest phone missing in OS"])
})

test("missing, not returned, cancelled and several rooms", () => {
  const r = run(
    [stay("NEW01"), stay("GONE1", { status: "cancelled" }), stay("MULTI", { stay_code: "MULTI_1" }), stay("MULTI", { stay_code: "MULTI_2", property_id: 2 })],
    [booking("MULTI"), booking("LOST1"), booking("OLD01", { checkIn: new Date("2026-03-01T08:30:00Z"), checkOut: new Date("2026-03-02T05:30:00Z") })],
  )
  assert.deepEqual(r.missingInOs.map((x) => x.ref), ["…EW01"])
  assert.equal(r.totals.cancelledNeverImported, 1)
  assert.deepEqual(r.notInHostex.map((x) => x.ref), ["…OST1"], "a stay from before the period read is not called missing")
  assert.match(r.multiRoom[0].note, /2 rooms in Hostex, 1 in the OS: Studio 1, Studio 2/)
})

test("a passed checkout is never called a departure or a Hostex difference", () => {
  const past = { check_in_date: "2026-12-20", check_out_date: "2026-12-22" }
  const os = { checkIn: new Date("2026-12-20T08:30:00Z"), checkOut: new Date("2026-12-22T05:30:00Z"), status: "CHECKED_IN" }
  const note = (stays: HostexReservation[]) => { const r = run(stays, [booking("A0001", os)]); assert.deepEqual(r.differences.flatMap((d) => d.differences).filter((d) => d !== "Checkout date"), []); return r.unconfirmedDepartures[0].note }
  assert.equal(note([stay("A0001", past)]), "No supporting evidence")
  assert.equal(note([stay("A0001", past), stay("B0002", { check_in_date: "2026-12-23", check_out_date: "2026-12-24" })]), "A later booking in this room has started")
  assert.equal(note([stay("A0001", { ...past, check_out_date: "2026-12-29" })]), "Hostex now has a later checkout: 2026-12-29")
})

test("a booking with no code: matched on evidence, and never linked", () => {
  const note = (s: Partial<HostexReservation>, linkedToo = false) => run([stay("A0001", s)], [booking(null), ...(linkedToo ? [booking("A0001")] : [])]).noCode[0].note
  assert.match(note({}), /^Strong match: …0001, same room, dates, guest, total$/)
  assert.match(note({}, true), /possible duplicate/)
  assert.match(note({ guest_name: "X", guest_phone: "", payment: null }), /^Possible match: …0001, same room, dates$/)
  assert.match(note({ check_in_date: "2026-12-27", guest_name: "X", guest_phone: "", payment: null }), /^Overlap only/)
  assert.equal(note({ property_id: 2, guest_name: "X", guest_phone: "", payment: null }), "No match in Hostex")
})

test("a guest record in several rooms on the same nights is reported once", () => {
  const list = ["S0001", "S0002", "S0003"].map((c, i) => booking(c, { guestId: "guest-9999", unitId: i % 2 ? "u2" : "u1" }))
  const r = run([stay("S0001", { guest_name: "One" }), stay("S0002", { guest_name: "Two", property_id: 2 })], list)
  assert.deepEqual(r.sharedGuests, [{ ref: "G-9999", bookings: 3, units: 2, overlaps: 2, hostexNames: 2 }])
})

test("closed nights: booked, blocked and different in the OS", () => {
  const availabilities = [{ date: "2026-12-26", available: false }, { date: "2026-12-27", available: true }, { date: "2026-12-28", available: false }, { date: "2026-12-29", available: true }]
  const r = run([stay("A0001")], [], { nights: [{ id: 1, availabilities }] })
  assert.deepEqual(r.nights, [{ unit: "Studio 1", closed: 2, hostexBooked: 2, closedWithoutBooking: 1, openButBooked: 1, osDiffers: 2 }])
})

test("the report holds no guest name, phone, amount or full code", () => {
  const r = run([stay("SECRETCODE1", { guest_name: "Other Invented", guest_phone: "+919811112222", payment: { total_amount: 7654 } }), stay("UNKNOWNCODE2")], [booking("SECRETCODE1"), booking(null)])
  assert.doesNotMatch(JSON.stringify(r), /invented|98\d{8}|7654|4000|SECRETCODE1|UNKNOWNCODE2/i)
})

// ---------- it cannot write ----------

type Call = { url: URL; init: RequestInit }
let calls: Call[] = []
const realFetch = globalThis.fetch
const reply = (data: unknown, code = 200) => new Response(JSON.stringify({ error_code: code, error_msg: "quoted guest data", data }), { status: 200 })
function hostex(answer: (url: URL) => Response) {
  globalThis.fetch = (async (input: URL, init: RequestInit) => { calls.push({ url: new URL(input), init }); return answer(new URL(input)) }) as typeof fetch
}
beforeEach(() => { calls = []; signedIn = true; process.env.HOSTEX_READONLY_TOKEN = TOKEN; process.env.RECONCILE_DATABASE_URL = "postgresql://reader@db.invalid/x" })
afterEach(() => { globalThis.fetch = realFetch; delete process.env.HOSTEX_READONLY_TOKEN; delete process.env.RECONCILE_DATABASE_URL })
const client = () => import(mod("lib/reconcile/hostex-readonly.ts")) as Promise<typeof import("../lib/reconcile/hostex-readonly")>
const soon = () => ({ deadline: Date.now() + 5000 })

test("every Hostex request is a GET with no body, to an allowed path", async () => {
  const many = Array.from({ length: 100 }, (_, i) => stay("P" + i))
  hostex((u) => u.pathname.endsWith("/properties") ? reply({ properties: [{ id: 1 }] }) : u.pathname.endsWith("/availabilities") ? reply({ properties: [] })
    : reply({ reservations: u.searchParams.get("status") ? [stay("C1", { status: "cancelled" })] : u.searchParams.get("offset") === "0" ? many : [stay("LAST")] }))
  const c = await client()
  await c.readProperties(soon())
  const read = await c.readStays("2026-04-01", soon())
  await c.readNights([1], "2026-12-25", "2027-03-24", soon())
  assert.equal(read.stays.length, 102)
  assert.equal(read.changedWhileReading, false)
  assert.ok(calls.length >= 6)
  for (const { url, init } of calls) {
    assert.equal(init.method, "GET")
    assert.equal(init.body, undefined)
    assert.equal(init.redirect, "error")
    assert.equal(url.origin, "https://api.hostex.io")
    assert.ok(c.ALLOWED_PATHS.some((p) => url.pathname === "/v3" + p), url.pathname)
    assert.ok(!url.href.includes(TOKEN), "the token is never in the address")
  }
  assert.ok(calls.filter((x) => x.url.pathname.endsWith("/reservations")).every((x) => x.url.searchParams.get("start_check_out_date") === "2026-04-01"))
})

test("any other path is refused before a request is made", async () => {
  hostex(() => reply({}))
  const c = await client()
  for (const p of ["/webhooks", "/conversations/1", "/listings/calendar", "/reservations/1/stay_status"]) await assert.rejects(c.hostexGet(p as "/properties", {}, soon()), /not allowed/)
  assert.equal(calls.length, 0)
})

test("the token used by the sync is never used here", async () => {
  delete process.env.HOSTEX_READONLY_TOKEN
  process.env.HOSTEX_ACCESS_TOKEN = "write-token"
  hostex(() => reply({}))
  const c = await client()
  await assert.rejects(c.readProperties(soon()), /not_configured/)
  assert.equal(calls.length, 0)
  delete process.env.HOSTEX_ACCESS_TOKEN
})

test("a failed page fails the whole read, and a booking that arrives meanwhile is flagged", async () => {
  const c = await client()
  hostex((u) => (u.searchParams.get("offset") === "100" ? reply(null, 500) : reply({ reservations: Array.from({ length: 100 }, (_, i) => stay("P" + i)) })))
  await assert.rejects(c.readStays("2026-04-01", soon()), (e: Error) => /500/.test(e.message) && !/quoted guest data/.test(e.message))
  let first = 0
  hostex((u) => reply({ reservations: u.searchParams.get("status") ? [] : first++ ? [stay("LATE"), stay("A1")] : [stay("A1")] }))
  assert.equal((await c.readStays("2026-04-01", soon())).changedWhileReading, true)
})

test("the database is read only after it confirms a read-only transaction", async () => {
  const { readOsSnapshot } = (await import(mod("lib/reconcile/os-readonly.ts"))) as typeof import("../lib/reconcile/os-readonly")
  const db = (mode: string, log: string[], rows: unknown[] = [booking("A1")]) => ({
    $transaction: (fn: (tx: never) => Promise<never>) => fn({
      $executeRaw: async (q: TemplateStringsArray) => (log.push(q.join("")), 0), $queryRaw: async (q: TemplateStringsArray) => (log.push(q.join("")), [{ transaction_read_only: mode }]),
      unit: { findMany: async () => (log.push("units"), units) }, reservation: { findMany: async () => (log.push("bookings"), rows) },
    } as never),
  }) as never
  const log: string[] = []
  assert.equal((await readOsSnapshot(db("on", log))).units.length, 2)
  assert.deepEqual(log, ["SET TRANSACTION READ ONLY", "SHOW transaction_read_only", "units", "bookings"])
  const refused: string[] = []
  await assert.rejects(readOsSnapshot(db("off", refused)), /did not confirm/)
  assert.ok(!refused.includes("bookings"))
  await assert.rejects(readOsSnapshot(db("on", [], [])), /cannot see/, "an empty table is an access problem, not missing bookings")
})

test("signed out, not set up, or failing: no report, and nothing sensitive in the message", async () => {
  const { runComparison } = (await import(mod("lib/reconcile/run.ts"))) as typeof import("../lib/reconcile/run")
  hostex(() => reply({ properties: [], reservations: [] }))
  signedIn = false
  await assert.rejects(runComparison(), /Not signed in/)
  assert.equal(calls.length, 0)
  signedIn = true
  const failed = await runComparison() // the database client throws in this test
  assert.ok(!failed.ok && /could not be read/.test(failed.message) && !failed.message.includes("db.invalid"))
  delete process.env.RECONCILE_DATABASE_URL
  const off = await runComparison()
  assert.ok(!off.ok && /RECONCILE_DATABASE_URL/.test(off.message))
})

test("invented data: only on a preview with no real settings, and it contacts nobody", async () => {
  const { inventedDataOnly } = await import("../lib/reconcile/invented")
  assert.equal(inventedDataOnly({ VERCEL_ENV: "preview" }), true)
  for (const env of [{}, { VERCEL_ENV: "production" }, { VERCEL_ENV: "development" }, { VERCEL_ENV: "preview", HOSTEX_READONLY_TOKEN: "x" }, { VERCEL_ENV: "preview", RECONCILE_DATABASE_URL: "x" }]) assert.equal(inventedDataOnly(env), false)
  const { runComparison } = (await import(mod("lib/reconcile/run.ts"))) as typeof import("../lib/reconcile/run")
  hostex(() => reply({}))
  delete process.env.HOSTEX_READONLY_TOKEN
  delete process.env.RECONCILE_DATABASE_URL
  process.env.VERCEL_ENV = "preview"
  try {
    signedIn = false
    await assert.rejects(runComparison(), /Not signed in/)
    signedIn = true
    const r = await runComparison() // the database client throws in this test, so reaching it would fail
    assert.ok(r.ok && r.invented)
    assert.equal(calls.length, 0)
    const { report } = r
    for (const list of [report.missingInOs, report.notInHostex, report.differences, report.multiRoom, report.noCode, report.unconfirmedDepartures, report.sharedGuests, report.mapping, report.nights]) assert.ok(list.length > 0, "every section has an example")
  } finally { delete process.env.VERCEL_ENV }
})

test("the code has no way to write, sync, message or touch loyalty", () => {
  const files = ["lib/reconcile/hostex-readonly.ts", "lib/reconcile/os-readonly.ts", "lib/reconcile/compare.ts", "lib/reconcile/run.ts", "lib/reconcile/days.ts", "lib/reconcile/invented.ts", "components/reconcile/comparison-report.tsx", "app/(dashboard)/reservations/hostex-comparison/page.tsx"]
  const allowed = [/^react$/, /^next$/, /^@prisma\/client$/, /^@\/lib\/(reconcile\/|auth\/guard$|utils\/phone$|hostex\/(map|guest-audit)$|db\/preview-isolation$)/, /^@\/components\/reconcile\//, /^\.\//]
  for (const file of files) {
    const code = fs.readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
    assert.doesNotMatch(code, /["'](POST|PUT|PATCH|DELETE)["']|\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|RawUnsafe|["']use (server|client)["']|HOSTEX_ACCESS_TOKEN/, file)
    assert.equal((code.match(/\$executeRaw`([^`]*)`/g) ?? []).filter((s) => s !== "$executeRaw`SET TRANSACTION READ ONLY`").length, 0, file)
    for (const [, type, from] of code.matchAll(/import\s+(type\s+)?[^"']*["']([^"']+)["']/g)) {
      if (type && from === "@/lib/hostex/client") continue // shapes only; removed when compiled
      assert.ok(allowed.some((a) => a.test(from)), `${file} imports ${from}`)
    }
  }
})

test("the page checks the admin session and is not a public path", async () => {
  const { isPublicPath, isCronPath, isSelfAuthenticatedMachinePath } = await import("../lib/auth/policy")
  const p = "/reservations/hostex-comparison"
  assert.ok(!isPublicPath(p) && !isCronPath(p) && !isSelfAuthenticatedMachinePath(p))
  assert.match(fs.readFileSync(path.join(root, "app/(dashboard)/reservations/hostex-comparison/page.tsx"), "utf8"), /await requireAdminPage\(PATH\)\s+const run/)
})
