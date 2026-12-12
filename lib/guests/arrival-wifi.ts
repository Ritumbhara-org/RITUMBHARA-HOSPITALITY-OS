// The Wi-Fi lines of the arrival message. It goes out up to two days early and to whatever number is on the booking, so
// the network and password are filled in only inside the booking's window and when the number points to it alone.

import { normalizePhoneNumber } from "@/lib/utils/phone"
import { resolveGuestIdentity } from "./identity"

export async function arrivalWifi(reservationId: string, phone: string, now: Date = new Date()): Promise<{ network: string; password: string }> {
  const identity = await resolveGuestIdentity(normalizePhoneNumber(phone), now)
  const stay = identity.kind === "VERIFIED" ? identity.candidates.find((s) => s.id === reservationId) : undefined
  if (stay) {
    const unit = stay.unit
    return {
      network: unit.wifiNetwork || unit.property.wifiNetwork || "N/A",
      password: unit.wifiPassword || unit.property.wifiPassword || "N/A",
    }
  }
  const unclear = identity.kind === "UNVERIFIED" && identity.reason === "AMBIGUOUS"
  return {
    network: "Not shared yet",
    password: unclear ? "Please ask our team at check-in" : "Reply WIFI from 24 hours before check-in",
  }
}
