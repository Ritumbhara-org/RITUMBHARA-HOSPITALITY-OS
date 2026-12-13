// Everything the guest portal (/stay/<booking id>) sends to the browser. Anyone with the link sees it, so this is
// an explicit list: no phone, email, ID document, amounts, notes, gate or door codes. Add a field here only if the
// page shows it. Wi-Fi and membership also need proof of the booking's phone (lib/guests/portal-auth).

import { prisma } from "@/lib/prisma"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { isActiveStay, resolveGuestIdentity } from "./identity"

export interface PortalStay {
  id: string
  checkIn: Date
  checkOut: Date
  guestFirstName: string
  unitName: string
  propertyName: string
  mapsUrl: string | null
  /** True once this viewer has proved they hold the booking's phone. */
  verified: boolean
  /** Null unless verified, inside the stay window, and the number points to this booking without doubt. */
  wifi: { network: string; password: string } | null
  /**
   * { signedIn: false } until verified, member or not. Then null when not a member, and points and the referral code
   * only when the membership is registered to the verified number.
   */
  membership:
    | { signedIn: false }
    | {
        signedIn: true
        tier: string
        points: number
        referralCode: string
        transactions: { id: string; amount: number; description: string; createdAt: Date }[]
      }
    | null
}

/** `viewerPhone` is the number the viewer has proved for this booking (stayViewer), if any. */
export async function getPortalStay(id: string, viewerPhone: string | null = null, now: Date = new Date()): Promise<PortalStay | null> {
  const r = await prisma.reservation.findUnique({
    where: { id },
    select: {
      id: true, status: true, checkIn: true, checkOut: true,
      unit: {
        select: {
          name: true, wifiNetwork: true, wifiPassword: true,
          property: { select: { name: true, googleMapsUrl: true, wifiNetwork: true, wifiPassword: true } },
        },
      },
      guest: {
        select: {
          name: true, phone: true,
          membership: {
            select: {
              phone: true, tier: true, points: true, referralCode: true,
              transactions: { orderBy: { createdAt: "desc" }, take: 20, select: { id: true, amount: true, description: true, createdAt: true } },
            },
          },
        },
      },
    },
  })
  if (!r) return null

  const { unit, guest } = r
  const verified = !!viewerPhone && normalizePhoneNumber(guest.phone || "") === viewerPhone
  let showWifi = false
  if (verified && isActiveStay(r, now)) {
    const identity = await resolveGuestIdentity(viewerPhone, now)
    showWifi = identity.kind === "VERIFIED" && identity.candidates.some((s) => s.id === r.id)
  }
  const memberView = ({ tier, points, referralCode, transactions }: NonNullable<typeof guest.membership>) =>
    ({ signedIn: true as const, tier, points, referralCode, transactions })
  return {
    id: r.id,
    checkIn: r.checkIn,
    checkOut: r.checkOut,
    guestFirstName: guest.name.trim().split(/\s+/)[0] ?? "",
    unitName: unit.name,
    propertyName: unit.property.name,
    mapsUrl: unit.property.googleMapsUrl,
    verified,
    wifi: showWifi
      ? {
          network: unit.wifiNetwork || unit.property.wifiNetwork || "N/A",
          password: unit.wifiPassword || unit.property.wifiPassword || "N/A",
        }
      : null,
    membership: !verified
      ? { signedIn: false }
      : !guest.membership
        ? null
        : normalizePhoneNumber(guest.membership.phone) !== viewerPhone
          ? { signedIn: false }
          : memberView(guest.membership),
  }
}
