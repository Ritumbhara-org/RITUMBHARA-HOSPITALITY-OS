// Everything the guest portal (/stay/<booking id>) sends to the browser. Anyone with the link sees it, so this is
// an explicit list: no phone, email, ID document, amounts, notes, gate or door codes. Add a field here only if the
// page shows it.

import { prisma } from "@/lib/prisma"
import { isActiveStay } from "./identity"

export interface PortalStay {
  id: string
  checkIn: Date
  checkOut: Date
  guestFirstName: string
  unitName: string
  propertyName: string
  mapsUrl: string | null
  /** Null outside the stay (and for cancelled bookings). */
  wifi: { network: string; password: string } | null
  /** Null when the guest is not a member. Points and the referral code need the member's own WhatsApp code sign-in. */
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

/** `memberId` is the membership the viewer is signed in to (getMemberSession), if any. */
export async function getPortalStay(id: string, memberId: string | null = null, now: Date = new Date()): Promise<PortalStay | null> {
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
          name: true,
          membership: {
            select: {
              id: true, tier: true, points: true, referralCode: true,
              transactions: { orderBy: { createdAt: "desc" }, take: 20, select: { id: true, amount: true, description: true, createdAt: true } },
            },
          },
        },
      },
    },
  })
  if (!r) return null

  const { unit, guest } = r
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
    wifi: isActiveStay(r, now)
      ? {
          network: unit.wifiNetwork || unit.property.wifiNetwork || "N/A",
          password: unit.wifiPassword || unit.property.wifiPassword || "N/A",
        }
      : null,
    membership: !guest.membership ? null : guest.membership.id !== memberId ? { signedIn: false } : memberView(guest.membership),
  }
}
