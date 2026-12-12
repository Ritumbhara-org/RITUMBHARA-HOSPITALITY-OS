// Feedback buttons and replies arriving on the Twilio webhook. SERVER-ONLY.
//
// The caller must already have verified the Twilio signature and claimed the MessageSid.
// Returns null when the message is not about feedback, so the normal chat and staff flows handle it.

import { prisma } from "@/lib/prisma"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { feedbackConfig } from "./config"
import { isFeedbackMessage } from "./classify"
import { DAY, HOUR, MAX_REMINDERS, REQUEST_LIFETIME_MS, feedbackPhone, nextSendTime } from "./rules"
import { isOptedOut, isUniqueViolation, lockKey, optOut, type Tx } from "./store"

export const BUTTONS = { share: "fb_share", remind: "fb_remind", never: "fb_never" } as const
export type FeedbackButton = keyof typeof BUTTONS

export function feedbackButton(payload: string | null | undefined): FeedbackButton | null {
  const p = (payload || "").trim()
  return (Object.keys(BUTTONS) as FeedbackButton[]).find((k) => BUTTONS[k] === p) ?? null
}

export const REPLIES = {
  share: "Thank you. Please type your feedback here. You can start with a rating from 1 to 5.",
  remind: "Sure, we will remind you in 1 day.",
  alreadyScheduled: "Your reminder is already set.",
  noMoreReminders: "We won't send more reminders. You can still reply here with your feedback any time.",
  optedOut: "Done. We won't send feedback reminders to this number again.",
  alreadyOptedOut: "You have already opted out. We won't send feedback reminders to this number.",
  alreadySubmitted: "We already have your feedback. Thank you!",
  expired: "This feedback request has expired. Thank you for thinking of us.",
  thanks: "Thank you for your feedback. Our team will read it.",
  added: "Thank you, we have added that to your feedback.",
} as const

const OPT_OUT_TEXT = /^\s*(never remind( me)?|stop reminders?|stop feedback( reminders?)?)\s*[.!]*\s*$/i
const STAFF_COMMAND = /^\s*(accept|start|resolve|complete|done|noted)\b/i
const APPEND_WINDOW_MS = 30 * 60 * 1000

export function parseRating(text: string): number | null {
  const m =
    /^\s*([1-5])\s*(?:\/\s*5|out of 5|stars?|⭐)?\s*(?:$|[.,:;!\n-])/i.exec(text) ||
    /\b([1-5])\s*(?:\/\s*5|out of 5\b|stars?\b|⭐)/i.exec(text) ||
    /\brating\s*[:=-]?\s*([1-5])\b/i.exec(text)
  return m ? Number(m[1]) : null
}

export interface InboundFeedback {
  from: string // "+91..." (the "whatsapp:" prefix may be present)
  text: string
  buttonPayload?: string | null
  repliedToSid?: string | null // OriginalRepliedMessageSid
  messageSid: string
  now?: Date
}

export interface FeedbackReply {
  reply: string
  /** Set when new text was stored and needs classifying. */
  feedbackId?: string
}

async function isTeamMember(phone: string): Promise<boolean> {
  const team = await prisma.teamMember.findMany({ where: { isActive: true }, select: { whatsappNumber: true } })
  return team.some((t: { whatsappNumber: string }) => normalizePhoneNumber(t.whatsappNumber) === phone)
}

// The request the message belongs to: the one whose message was replied to, else the newest for this number.
async function findRequest(phone: string, repliedToSid?: string | null) {
  if (repliedToSid) {
    const send = await prisma.feedbackSend.findUnique({ where: { providerSid: repliedToSid }, include: { request: true } })
    if (send && send.request.phone === phone) return { request: send.request, direct: true }
  }
  const request = await prisma.feedbackRequest.findFirst({ where: { phone }, orderBy: { createdAt: "desc" } })
  return request ? { request, direct: false } : null
}

async function onButton(button: FeedbackButton, phone: string, input: InboundFeedback, now: Date): Promise<FeedbackReply> {
  // Opting out is always honoured, whatever else is going on.
  if (button === "never") {
    const { already } = await optOut(phone, "BUTTON", input.messageSid, now)
    return { reply: already ? REPLIES.alreadyOptedOut : REPLIES.optedOut }
  }
  const found = await findRequest(phone, input.repliedToSid)
  if (!found || !feedbackConfig().enabled) return { reply: REPLIES.expired }
  const { request } = found
  if (request.status === "SUBMITTED") return { reply: REPLIES.alreadySubmitted }
  if (now.getTime() - request.createdAt.getTime() > REQUEST_LIFETIME_MS) return { reply: REPLIES.expired }

  if (button === "share") {
    await prisma.feedbackRequest.update({ where: { id: request.id }, data: { shareRequestedAt: now } })
    return { reply: REPLIES.share }
  }

  return prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-phone:" + phone)
    if (await isOptedOut(phone, tx)) return { reply: REPLIES.alreadyOptedOut }
    const fresh = await tx.feedbackRequest.findUnique({ where: { id: request.id }, include: { sends: true } })
    if (!fresh || fresh.status === "CANCELLED" || fresh.status === "SUPPRESSED") return { reply: REPLIES.expired }
    if (fresh.status === "SUBMITTED") return { reply: REPLIES.alreadySubmitted }
    if (fresh.status === "SCHEDULED") return { reply: REPLIES.alreadyScheduled }
    if (fresh.status === "EXHAUSTED" || fresh.sends.length > MAX_REMINDERS) {
      await tx.feedbackRequest.update({ where: { id: fresh.id }, data: { status: "EXHAUSTED", statusReason: "Both reminders used", nextSendAt: null } })
      return { reply: REPLIES.noMoreReminders }
    }
    await tx.feedbackRequest.update({
      where: { id: fresh.id },
      data: { status: "SCHEDULED", statusReason: "Guest asked for a reminder", nextSendAt: nextSendTime(new Date(now.getTime() + DAY)) },
    })
    return { reply: REPLIES.remind }
  })
}

async function onText(phone: string, input: InboundFeedback, now: Date): Promise<FeedbackReply | null> {
  const text = input.text.trim()
  if (OPT_OUT_TEXT.test(text)) {
    if (!(await prisma.feedbackRequest.findFirst({ where: { phone }, select: { id: true } }))) return null
    const { already } = await optOut(phone, "TEXT", input.messageSid, now)
    return { reply: already ? REPLIES.alreadyOptedOut : REPLIES.optedOut }
  }
  if (!feedbackConfig().enabled || text.length < 1) return null
  const found = await findRequest(phone, input.repliedToSid)
  if (!found) return null
  const { request, direct } = found
  if (now.getTime() - request.createdAt.getTime() > REQUEST_LIFETIME_MS) return null

  if (request.status === "SUBMITTED") {
    // A second message shortly after the first belongs to the same feedback.
    const recent = await prisma.feedback.findUnique({ where: { reservationId: request.reservationId } })
    if (!recent || recent.source !== "WHATSAPP" || now.getTime() - recent.createdAt.getTime() > APPEND_WINDOW_MS) return null
    if ((await isTeamMember(phone)) || !(await isFeedbackMessage(text))) return null
    await prisma.$transaction(async (tx: Tx) => {
      await lockKey(tx, "feedback-ticket:" + recent.id)
      const current = await tx.feedback.findUnique({ where: { id: recent.id } })
      await tx.feedback.update({
        where: { id: recent.id },
        data: { text: `${current.text}\n${text}`.slice(0, 4000), classifyStatus: "PENDING", classifyTries: 0, nextClassifyAt: null, lockedUntil: null },
      })
    })
    return { reply: REPLIES.added, feedbackId: recent.id }
  }

  const askedToShare = !!request.shareRequestedAt && now.getTime() - request.shareRequestedAt.getTime() < 48 * HOUR
  if (!askedToShare && !direct) {
    if (request.status === "CANCELLED" || request.status === "SUPPRESSED") return null
    if (!request.lastSentAt || now.getTime() - request.lastSentAt.getTime() > 72 * HOUR) return null
    if ((await isTeamMember(phone)) || !(await isFeedbackMessage(text))) return null
  } else if (STAFF_COMMAND.test(text) && (await isTeamMember(phone))) {
    return null
  }
  const rating = parseRating(text)
  if (text.length < 3 && rating === null) return null

  try {
    const feedbackId = await prisma.$transaction(async (tx: Tx) => {
      const feedback = await tx.feedback.create({
        data: {
          source: "WHATSAPP",
          externalId: input.messageSid,
          requestId: request.id,
          reservationId: request.reservationId,
          guestId: request.guestId,
          propertyId: request.propertyId,
          text: text.slice(0, 4000),
          rating,
          createdAt: now,
        },
      })
      await tx.feedbackRequest.update({
        where: { id: request.id },
        data: { status: "SUBMITTED", statusReason: "Feedback received", submittedAt: now, nextSendAt: null },
      })
      return feedback.id as string
    })
    return { reply: REPLIES.thanks, feedbackId }
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    await prisma.feedbackRequest.update({ where: { id: request.id }, data: { status: "SUBMITTED", nextSendAt: null } })
    return { reply: REPLIES.alreadySubmitted }
  }
}

export async function handleFeedbackInbound(input: InboundFeedback): Promise<FeedbackReply | null> {
  const phone = feedbackPhone(input.from)
  if (!phone) return null
  const now = input.now ?? new Date()
  const button = feedbackButton(input.buttonPayload)
  return button ? onButton(button, phone, input, now) : onText(phone, input, now)
}
