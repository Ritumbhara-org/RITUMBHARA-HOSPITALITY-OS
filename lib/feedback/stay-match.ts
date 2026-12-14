// Which stay is a WhatsApp message about? SERVER-ONLY.
//
// A number can have several stays. An older one is never chosen once a newer one has started, and when two are
// equally possible nothing is guessed: the message goes to a person.

import { prisma } from "@/lib/prisma"
import { DAY, HOUR, REQUEST_LIFETIME_MS, checkoutTime, feedbackPhone } from "./rules"

const RECENT_MS = 72 * HOUR
const SHARE_MS = 48 * HOUR

export interface MatchedStay {
  reservationId: string
  guestId: string
  propertyId: string
  checkIn: Date
  endedAt: Date
  request: { id: string; status: string; createdAt: Date; lastSentAt: Date | null; shareRequestedAt: Date | null } | null
}

export type StayMatch =
  /** `quoted`: the guest replied to the message we sent about this stay. */
  | { kind: "stay"; stay: MatchedStay; quoted: boolean }
  /** Staying with us now: the live chat's business. */
  | { kind: "live" }
  /** `asked`: they quoted our message or tapped Share Feedback, so this is meant as feedback. */
  | { kind: "unclear"; asked: boolean }
  | { kind: "none" }

export async function matchStay(phone: string, repliedToSid: string | null | undefined, now: Date): Promise<StayMatch> {
  const send = repliedToSid
    ? await prisma.feedbackSend.findUnique({ where: { providerSid: repliedToSid }, include: { request: { select: { phone: true, reservationId: true } } } })
    : null
  const quotedId = send && send.request.phone === phone ? send.request.reservationId : null

  // Only widens the search, for numbers written with spaces on the guest record. The filter below still decides.
  const asked = await prisma.feedbackRequest.findMany({ where: { phone, status: { not: "CANCELLED" } }, select: { guestId: true } })
  const guestIds = asked.map((a) => a.guestId)

  const rows = await prisma.reservation.findMany({
    where: {
      status: { notIn: ["CANCELLED", "NO_SHOW"] },
      checkIn: { lte: now },
      // A day of slack for bookings stored as a bare date.
      checkOut: { gte: new Date(now.getTime() - REQUEST_LIFETIME_MS - DAY) },
      OR: [{ guest: { phone: { endsWith: phone.slice(-10) } } }, { guestId: { in: guestIds } }],
    },
    include: { guest: { select: { phone: true } }, feedbackRequest: true },
  })
  // A request cancelled for this number may mean the booking was moved to someone else.
  const mine = rows.filter(
    (r) => feedbackPhone(r.guest.phone) === phone || (r.feedbackRequest?.phone === phone && r.feedbackRequest.status !== "CANCELLED"),
  )

  const all = mine.map((r) => {
    const due = checkoutTime(r.checkOut)
    const left = r.status === "CHECKED_OUT"
    return {
      pending: r.status === "PENDING",
      active: !left && due > now,
      reservationId: r.id,
      guestId: r.guestId,
      propertyId: r.propertyId,
      checkIn: r.checkIn,
      // Checked out early: they left when the booking was updated.
      endedAt: left && due > now ? (r.updatedAt < now ? r.updatedAt : now) : due,
      request: r.feedbackRequest,
    }
  })
  const pick = (stay: MatchedStay, quoted: boolean): StayMatch => ({ kind: "stay", stay, quoted })
  // An unconfirmed booking is never chosen, but one that has started still casts doubt on an older stay.
  const stays = all.filter((s) => !s.pending)
  const newerThan = (s: MatchedStay) => all.some((o) => o.reservationId !== s.reservationId && o.checkIn >= s.endedAt)

  if (quotedId) {
    const quoted = stays.find((s) => s.reservationId === quotedId)
    // Outside the window, or a newer stay has started since: the quote alone does not settle it.
    if (!quoted) return stays.length ? { kind: "unclear", asked: true } : { kind: "none" }
    return newerThan(quoted) ? { kind: "unclear", asked: true } : pick(quoted, true)
  }
  const tapped = (s: MatchedStay) => !!s.request?.shareRequestedAt && now.getTime() - s.request.shareRequestedAt.getTime() < SHARE_MS
  // Staying now. If they also tapped Share Feedback on an earlier stay, it could be either.
  if (stays.some((s) => s.active)) return stays.some((s) => !s.active && tapped(s)) ? { kind: "unclear", asked: true } : { kind: "live" }

  const ended = stays.filter((s) => now.getTime() - s.endedAt.getTime() <= REQUEST_LIFETIME_MS).sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime())
  if (!ended.length) return { kind: "none" }

  // "Share Feedback" tapped on one stay says which one is meant.
  const shared = ended.filter(tapped)
  if (shared.length === 1 && !newerThan(shared[0])) return pick(shared[0], false)

  const recent = ended.filter((s) => now.getTime() - s.endedAt.getTime() <= RECENT_MS)
  if (recent.length > 1) return { kind: "unclear", asked: false }
  const target = recent[0] ?? ended[0]
  // We last asked about another stay after this one was over.
  const askedSince = ended.some((s) => s !== target && s.request?.lastSentAt && s.request.lastSentAt > target.endedAt)
  return askedSince || newerThan(target) ? { kind: "unclear", asked: false } : pick(target, false)
}
