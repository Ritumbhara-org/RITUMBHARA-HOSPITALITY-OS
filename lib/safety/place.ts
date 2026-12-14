// Where an urgent message is coming from, as far as the OS can tell without guessing. SERVER-ONLY.

import { prisma } from "@/lib/prisma"
import { resolveGuestIdentity } from "@/lib/guests/identity"
import { matchStay } from "@/lib/feedback/stay-match"

export interface Place {
  propertyId: string | null
  unitId: string | null
  reservationId: string | null
  guestId: string | null
}

export const NOWHERE: Place = { propertyId: null, unitId: null, reservationId: null, guestId: null }

export async function placeSender(phone: string, now: Date = new Date()): Promise<Place> {
  try {
    const identity = await resolveGuestIdentity(phone, now)
    if (identity.kind === "VERIFIED") {
      const s = identity.stay
      return { propertyId: s.unit.propertyId, unitId: s.unitId, reservationId: s.id, guestId: s.guestId }
    }
    // Recently checked out, and only one stay it can be.
    const match = await matchStay(phone, null, now)
    if (match.kind === "stay") {
      const { stay } = match
      const row = await prisma.reservation.findUnique({ where: { id: stay.reservationId }, select: { unitId: true } })
      return { propertyId: stay.propertyId, unitId: row?.unitId ?? null, reservationId: stay.reservationId, guestId: stay.guestId }
    }
    if (identity.kind === "UNKNOWN") return NOWHERE
    // Several bookings: the property's team is told only if they all agree on the property. No stay is picked.
    const properties = [...new Set(identity.candidates.map((s) => s.unit.propertyId))]
    return properties.length === 1 ? { ...NOWHERE, propertyId: properties[0] } : NOWHERE
  } catch (error) {
    console.error("[Safety] could not place the sender:", (error as Error)?.name)
    return NOWHERE
  }
}
