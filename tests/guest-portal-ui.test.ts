// The guest portal renders from the minimal data it is given (lib/guests/portal.ts) and nothing more.
import { test, mock } from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { PortalStay } from "../lib/guests/portal"

mock.module("next/navigation", { namedExports: { useRouter: () => ({ refresh: () => {} }) } })

const stay: PortalStay = {
  id: "r1", checkIn: new Date("2030-01-10T08:30:00Z"), checkOut: new Date("2030-01-12T05:30:00Z"), guestFirstName: "Asha",
  unitName: "Room 101", propertyName: "Villa 65", mapsUrl: "https://maps.example.com/x", verified: true, wifi: { network: "net", password: "secret-pass" },
  membership: { signedIn: true, tier: "STAR", points: 120, referralCode: "REF123", transactions: [{ id: "t1", amount: 120, description: "Stay points", createdAt: new Date("2030-01-01T00:00:00Z") }] },
}

test("the portal page shows the stay, directions, WhatsApp link and membership", async () => {
  const { GuestPortalClient } = await import("../components/guest-portal/guest-portal-client")
  const html = renderToStaticMarkup(createElement(GuestPortalClient, { stay, whatsappNumber: "10000000000" }))
  for (const text of ["Welcome, Asha!", "Room 101", "Villa 65", "Jan 10, 2030", "Jan 12, 2030", "maps.example.com", "wa.me/10000000000", "Wi-Fi Details", "REF123", "Stay points"]) {
    assert.ok(html.includes(text), text)
  }
  // The password is shown only when the guest taps the button.
  assert.ok(!html.includes("secret-pass"))

  const out = renderToStaticMarkup(createElement(GuestPortalClient, { stay: { ...stay, wifi: null, membership: null }, whatsappNumber: "10000000000" }))
  assert.ok(out.includes("Join for Free"))

  const locked = renderToStaticMarkup(createElement(GuestPortalClient, { stay: { ...stay, membership: { signedIn: false } }, whatsappNumber: "10000000000" }))
  assert.ok(locked.includes('href="/member"'))
  assert.ok(!locked.includes("REF123") && !locked.includes("120") && !locked.includes("Join for Free"))
})

test("an unverified visitor sees the code request and nothing about rewards", async () => {
  const { GuestPortalClient } = await import("../components/guest-portal/guest-portal-client")
  const html = renderToStaticMarkup(createElement(GuestPortalClient, { stay: { ...stay, verified: false, wifi: null, membership: { signedIn: false } }, whatsappNumber: "10000000000" }))
  assert.ok(html.includes("Verify your number") && html.includes("Send code"))
  assert.ok(!html.includes("REF123") && !html.includes("Join for Free") && !html.includes("secret-pass"))
})
