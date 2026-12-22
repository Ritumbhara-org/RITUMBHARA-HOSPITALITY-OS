// Creating one feedback request per stay, and sending what is due. SERVER-ONLY.
//
// The schedule lives in the database (FeedbackRequest.nextSendAt). Every send is first claimed in a transaction
// that inserts a FeedbackSend row, unique on (request, sequence), so two schedulers or a repeated checkout can
// never send the same message twice.

import { prisma } from "@/lib/prisma"
import { UNCONFIRMED_ONLY, stayAnswered } from "./answered"
import { feedbackConfig } from "./config"
import { statusCallbackFor } from "./delivery"
import { CHECKIN_GRACE_MS, DAY, MAX_REMINDERS, REQUEST_LIFETIME_MS, checkoutEligibility, checkoutTime, feedbackPhone, inSendWindow, nextSendTime } from "./rules"
import { isOptedOut, isUniqueViolation, lockKey, type Tx } from "./store"
import { sendTemplate } from "./transport"
import { isTestReservationId } from "./test-override"

export const MAX_SEND_ATTEMPTS = 3
const RETRY_DELAY_MS = 30 * 60 * 1000

export type CreateResult =
  | { created: true; requestId: string; status: "SCHEDULED" | "SUPPRESSED" | "CANCELLED" }
  | { created: false; reason: string }

export async function createRequestForReservation(reservationId: string, now: Date = new Date()): Promise<CreateResult> {
  const config = feedbackConfig()
  const isTest = isTestReservationId(reservationId, now)
  if (!isTest && !config.enabled) return { created: false, reason: "disabled" }
  if (!config.startAt) return { created: false, reason: "disabled" }

  const reservation = await prisma.reservation.findUnique({
    where: { id: reservationId },
    include: { guest: true, feedbackRequest: true },
  })
  if (!reservation) return { created: false, reason: "not_found" }
  if (reservation.feedbackRequest) return { created: false, reason: "exists" }
  if (await stayAnswered(prisma, reservationId)) return { created: false, reason: "already_has_feedback" }
  const eligible = checkoutEligibility(reservation, config.startAt, now)
  if (!eligible.ok) return { created: false, reason: eligible.reason }
  // No usable number: nothing is stored, so correcting the number within the window still works.
  const phone = feedbackPhone(reservation.guest?.phone)
  if (!phone) return { created: false, reason: "no_phone" }

  try {
    return await prisma.$transaction(async (tx: Tx) => {
      await lockKey(tx, "feedback-phone:" + phone)
      await lockKey(tx, "feedback-stay:" + reservationId)
      // Again under the lock: a verified answer may have just arrived.
      if (await stayAnswered(tx, reservationId)) return { created: false as const, reason: "already_has_feedback" }
      let status: "SCHEDULED" | "SUPPRESSED" | "CANCELLED" = "SCHEDULED"
      let statusReason: string | null = null
      if (await isOptedOut(phone, tx)) {
        status = "SUPPRESSED"
        statusReason = "This number asked not to be reminded"
      } else {
        const open = await tx.feedbackRequest.findFirst({
          where: { phone, status: { in: ["SCHEDULED", "AWAITING"] }, createdAt: { gt: new Date(now.getTime() - 7 * DAY) } },
        })
        if (open) {
          status = "CANCELLED"
          statusReason = "Another request is already open for this number"
        }
      }
      const request = await tx.feedbackRequest.create({
        data: {
          reservationId,
          guestId: reservation.guestId,
          propertyId: reservation.propertyId,
          phone,
          status,
          statusReason,
          nextSendAt: status === "SCHEDULED" ? nextSendTime(now) : null,
          createdAt: now,
        },
      })
      return { created: true as const, requestId: request.id, status }
    })
  } catch (error) {
    if (isUniqueViolation(error)) return { created: false, reason: "exists" }
    throw error
  }
}

/** Finds recent checkouts that have no request yet (the sweep behind the checkout event). */
export async function createDueRequests(now: Date = new Date(), limit = 100): Promise<number> {
  const config = feedbackConfig()
  if (!config.enabled || !config.startAt) return 0
  const from = new Date(Math.max(now.getTime() - 4 * DAY, config.startAt.getTime() - DAY))
  const candidates = await prisma.reservation.findMany({
    where: {
      status: { in: ["CHECKED_OUT", "CHECKED_IN"] },
      checkOut: { gte: from, lte: new Date(now.getTime() + 30 * DAY) },
      feedbackRequest: null,
      OR: [{ feedback: null }, { feedback: { is: UNCONFIRMED_ONLY } }],
    },
    select: { id: true, status: true, checkOut: true, updatedAt: true },
    orderBy: { checkOut: "asc" },
    take: 1000,
  })
  let created = 0
  for (const r of candidates) {
    if (created >= limit) break
    if (!checkoutEligibility(r, config.startAt, now).ok) continue
    if ((await createRequestForReservation(r.id, now)).created) created++
  }
  return created
}

interface Claim {
  requestId: string
  sendId: string
  sequence: number
  attempts: number
  phone: string
  guestName: string
  propertyName: string
}

async function claimSend(requestId: string, now: Date): Promise<Claim | null> {
  const first = await prisma.feedbackRequest.findUnique({ where: { id: requestId }, select: { phone: true } })
  if (!first) return null
  return prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-phone:" + first.phone)
    const request = await tx.feedbackRequest.findUnique({
      where: { id: requestId },
      include: { sends: { orderBy: { sequence: "desc" } }, reservation: true, guest: true, property: true },
    })
    if (!request || request.status !== "SCHEDULED" || !request.nextSendAt || request.nextSendAt > now) return null

    const close = async (status: string, statusReason: string) => {
      await tx.feedbackRequest.update({ where: { id: requestId }, data: { status, statusReason, nextSendAt: null } })
      return null
    }
    if (await isOptedOut(request.phone, tx)) return close("OPTED_OUT", "This number asked not to be reminded")
    const stay = request.reservation
    if (await stayAnswered(tx, stay.id)) return close("SUBMITTED", "Feedback received")
    if (stay.status !== "CHECKED_OUT" && stay.status !== "CHECKED_IN") return close("CANCELLED", "Booking is no longer a completed stay")
    const leftAt = checkoutTime(stay.checkOut)
    if (stay.status === "CHECKED_IN" && leftAt.getTime() + CHECKIN_GRACE_MS > now.getTime()) {
      // The stay was extended: wait for the new checkout.
      await tx.feedbackRequest.update({ where: { id: requestId }, data: { nextSendAt: nextSendTime(new Date(leftAt.getTime() + CHECKIN_GRACE_MS)) } })
      return null
    }
    if (now.getTime() - request.createdAt.getTime() > REQUEST_LIFETIME_MS) return close("CANCELLED", "Request expired before it could be sent")

    const last = request.sends[0]
    let sendId: string
    let sequence: number
    let attempts = 1
    if (last && last.status === "FAILED" && last.error?.startsWith("rejected:") && last.attempts < MAX_SEND_ATTEMPTS) {
      // Twilio refused it last time: try the same message again.
      sendId = last.id
      sequence = last.sequence
      attempts = last.attempts + 1
      await tx.feedbackSend.update({
        where: { id: sendId },
        // A new attempt is a new message: the last one's SID and status must not be carried over.
        data: { status: "CLAIMED", attempts, error: null, providerSid: null, deliveryStatus: null, deliveryErrorCode: null, deliveredAt: null, statusUpdatedAt: null },
      })
    } else {
      sequence = request.sends.length
      if (sequence > MAX_REMINDERS) return close("EXHAUSTED", "Both reminders used")
      sendId = (await tx.feedbackSend.create({ data: { requestId, sequence } })).id
    }
    await tx.feedbackRequest.update({
      where: { id: requestId },
      data: { status: "AWAITING", statusReason: null, nextSendAt: null, lastSentAt: now, remindersSent: sequence },
    })
    return {
      requestId,
      sendId,
      sequence,
      attempts,
      phone: request.phone,
      guestName: (request.guest.name || "there").replace(/\s+/g, " ").trim().split(" ")[0].slice(0, 40) || "there",
      propertyName: (request.property.name || "our property").replace(/\s+/g, " ").trim().slice(0, 60),
    }
  })
}

export type SendResult = "sent" | "skipped" | "rejected" | "unknown"

/** Sends the message due for one request, if it is still due. Safe to call from two places at once. */
export async function sendDue(requestId: string, now: Date = new Date()): Promise<SendResult> {
  const config = feedbackConfig()
  const requestRow = await prisma.feedbackRequest.findUnique({ where: { id: requestId }, select: { reservationId: true } })
  const isTest = isTestReservationId(requestRow?.reservationId, now)
  if (!isTest && (!config.enabled || !inSendWindow(now))) return "skipped"
  if (isTest && !inSendWindow(now)) return "skipped"
  const claim = await claimSend(requestId, now)
  if (!claim) return "skipped"

  // Last look before handing over to Twilio.
  const current = await prisma.feedbackRequest.findUnique({ where: { id: requestId }, select: { status: true } })
  if (current?.status !== "AWAITING" || (await isOptedOut(claim.phone))) {
    await prisma.feedbackSend.update({ where: { id: claim.sendId }, data: { status: "FAILED", error: "answered or opted out before sending" } })
    return "skipped"
  }

  const final = claim.sequence === MAX_REMINDERS
  const outcome = await sendTemplate({
    to: claim.phone,
    contentSid: final ? config.finalTemplateSid : config.askTemplateSid,
    variables: { "1": claim.guestName, "2": claim.propertyName },
    statusCallback: statusCallbackFor(claim.sendId),
  })

  if (outcome.ok) {
    await prisma.feedbackSend.update({ where: { id: claim.sendId }, data: { providerSid: outcome.sid } })
    // A status callback may already have marked it undelivered; do not overwrite that.
    await prisma.feedbackSend.updateMany({ where: { id: claim.sendId, status: "CLAIMED" }, data: { status: "SENT" } })
  } else {
    await prisma.feedbackSend.update({ where: { id: claim.sendId }, data: { status: "FAILED", error: `${outcome.kind}: ${outcome.error}` } })
    if (outcome.kind === "rejected") {
      const retry = claim.attempts < MAX_SEND_ATTEMPTS
      // Only if nothing else (an opt-out, a submission) changed the request meanwhile.
      await prisma.feedbackRequest.updateMany({
        where: { id: claim.requestId, status: "AWAITING" },
        data: retry
          ? { status: "SCHEDULED", nextSendAt: nextSendTime(new Date(now.getTime() + RETRY_DELAY_MS)), statusReason: "Retrying: " + outcome.error }
          : { status: "FAILED", statusReason: outcome.error },
      })
    } else {
      await prisma.feedbackRequest.updateMany({ where: { id: claim.requestId, status: "AWAITING" }, data: { statusReason: "Delivery unconfirmed: " + outcome.error } })
    }
  }

  // Shown in the unified inbox like other outbound messages. The log never blocks the send.
  await prisma.whatsAppMessage
    .create({
      data: {
        direction: "OUTBOUND",
        from: process.env.TWILIO_WHATSAPP_NUMBER || "SYSTEM",
        to: claim.phone,
        messageType: "template",
        content: claim.sequence === 0 ? `Feedback request for ${claim.propertyName}` : `Feedback reminder ${claim.sequence} for ${claim.propertyName}`,
        templateName: final ? "feedback_final_reminder" : "feedback_request",
        status: outcome.ok ? "SENT" : "FAILED",
        relatedEntityType: "FEEDBACK",
        relatedEntityId: claim.requestId,
        providerMessageId: outcome.ok ? outcome.sid : null,
      },
    })
    .catch(() => console.error("[Feedback] could not log the outbound message"))

  // A callback that arrived before the Inbox entry existed is applied to it now.
  if (outcome.ok) {
    const send = await prisma.feedbackSend.findUnique({ where: { id: claim.sendId }, select: { deliveryStatus: true } })
    if (send?.deliveryStatus) {
      await prisma.whatsAppMessage.updateMany({ where: { providerMessageId: outcome.sid }, data: { status: send.deliveryStatus.toUpperCase() } })
    }
  }

  return outcome.ok ? "sent" : outcome.kind
}

export async function sendAllDue(now: Date = new Date(), limit = 25): Promise<Record<SendResult, number>> {
  const counts: Record<SendResult, number> = { sent: 0, skipped: 0, rejected: 0, unknown: 0 }
  if (!feedbackConfig().enabled || !inSendWindow(now)) return counts
  const due = await prisma.feedbackRequest.findMany({
    where: { status: "SCHEDULED", nextSendAt: { lte: now } },
    select: { id: true },
    orderBy: { nextSendAt: "asc" },
    take: limit,
  })
  const startedAt = Date.now()
  for (const r of due) {
    if (Date.now() - startedAt > 35_000) break // leave time for the rest of the cron run
    try {
      counts[await sendDue(r.id, now)]++
    } catch {
      console.error("[Feedback] send failed for request", r.id)
    }
  }
  return counts
}
