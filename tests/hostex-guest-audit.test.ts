// Which Hostex bookings look attached to the wrong guest (lib/hostex/guest-audit.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import type { HostexReservation } from "../lib/hostex/client"
import { auditGuestLinks, type LinkedBooking } from "../lib/hostex/guest-audit"

const booking = (id: string, name: string, phone: string): LinkedBooking => ({
  id, hostexReservationCode: `C-${id}`, checkIn: new Date("2030-01-10"), status: "CONFIRMED", guest: { name, phone },
})
const hostex = (id: string, guest_name: string | null, guest_phone: string | null) => ({ reservation_code: `C-${id}`, guest_name, guest_phone }) as HostexReservation

test("flags a different name or number, and nothing else", () => {
  const { suspects, unchecked } = auditGuestLinks(
    [
      booking("same", "Asha Verma", "+12025550100"),
      booking("name", "Ravi", "+12025550101"),
      booking("phone", "Meera", "+12025550102"),
      booking("placeholder", "Kiran", ""),
      booking("gone", "Nobody", "+12025550104"),
    ],
    [
      hostex("same", "  asha  VERMA ", "+1 (202) 555-0100"),
      hostex("name", "Sunil", "+12025550101"),
      hostex("phone", "Meera", "+12025550999"),
      hostex("placeholder", "Hostex Guest", null),
    ],
  )
  assert.deepEqual(suspects.map((s) => [s.reservationId, s.reasons]), [["name", ["NAME"]], ["phone", ["PHONE"]]])
  assert.equal(unchecked, 1)
  // The report carries no personal data.
  assert.doesNotMatch(JSON.stringify(suspects), /Ravi|Sunil|Meera|2025550/)
})
