// Feedback buttons and replies arriving on the Twilio webhook. SERVER-ONLY.
//
// The caller must already have verified the Twilio signature and claimed the MessageSid.
// Returns null when the message is not about feedback, so the normal chat and staff flows handle it.

import { prisma } from "@/lib/prisma"
import { recordNotification } from "@/lib/notifications/service"
import { feedbackStayUnclear } from "@/lib/notifications/builders"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { feedbackConfig } from "./config"
import { isFeedbackMessage, likelyComplaint } from "./classify"
import { splitOptOut } from "./optout"
import { isUrgent } from "./tickets"
import { emailUnclearUrgent } from "./notify"
import { recordStayMessage } from "./record"
import { matchStay } from "./stay-match"
import { DAY, HOUR, MAX_REMINDERS, REQUEST_LIFETIME_MS, feedbackPhone, nextSendTime } from "./rules"
import { isOptedOut, lockKey, optOut, type Tx } from "./store"
import { isTestReservationId } from "./test-override"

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
  urgent: "Thank you for telling us. We have added this to your feedback and alerted our team.",
  saveLater: "Sorry, we could not save that just now. We have your message and will save it shortly, so there is no need to send it again.",
  sendAgain: "Sorry, we could not save that. Please send it again in a few minutes.",
  routed: "Thank you. We have passed your message to our team.",
} as const

/** The guest's words were understood but could not be written down. */
export class FeedbackSaveError extends Error {
  constructor(cause: unknown) {
    super("feedback could not be saved")
    this.name = "FeedbackSaveError"
    this.cause = cause
  }
}

async function saving<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    throw new FeedbackSaveError(error)
  }
}

const STAFF_COMMAND = /^\s*(accept|start|resolve|complete|done|noted)\b/i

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
  /** The message was found urgent and has already been escalated: it is not alerted a second time. */
  escalated?: boolean
}

export interface FeedbackReply {
  reply: string
  /** Set when new text was stored and needs classifying. */
  feedbackId?: string
  /** The stay could not be told: a person has to attach the message. */
  unclear?: boolean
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
  const isTest = isTestReservationId(found?.request.reservationId, now)
  if (!found || (!isTest && !feedbackConfig().enabled)) return { reply: REPLIES.expired }
  const { request } = found
  // Share still works after a submission: the guest may want to add to it, or someone else wrote it.
  if (request.status === "SUBMITTED" && button !== "share") return { reply: REPLIES.alreadySubmitted }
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
  const { optOut: wantsOut, rest } = splitOptOut(text)
  if (!wantsOut) return onFeedbackText(phone, text, input, now)

  if (!(await saving(() => prisma.feedbackRequest.findFirst({ where: { phone }, select: { id: true } })))) return null
  const { already } = await saving(() => optOut(phone, "TEXT", input.messageSid, now))
  const reply = already ? REPLIES.alreadyOptedOut : REPLIES.optedOut
  // "Never remind me. The bathroom was filthy." still tells us something.
  const kept = rest.length >= 3 ? await onFeedbackText(phone, rest, input, now) : null
  if (kept?.feedbackId) return { reply: `${reply} ${kept.reply}`, feedbackId: kept.feedbackId }
  return { reply, unclear: kept?.unclear }
}

// The number has more than one stay it could mean. Nothing is guessed: the message is in the Inbox, and a person
// is told to read it.
async function toStaff(phone: string, text: string, input: InboundFeedback, asked: boolean): Promise<FeedbackReply | null> {
  if (await isTeamMember(phone)) return null
  const urgent = input.escalated || isUrgent(text)
  if (!urgent && !asked && !likelyComplaint(text, parseRating(text)) && !(await isFeedbackMessage(text))) return null
  const stored = await recordNotification(feedbackStayUnclear({ messageSid: input.messageSid, urgent }))
  if (!stored) throw new FeedbackSaveError(new Error("alert not stored"))
  if (urgent && !input.escalated) await emailUnclearUrgent(input.messageSid).catch(() => console.error("[Feedback] unclear message email failed"))
  return { reply: REPLIES.routed, unclear: true }
}

async function onFeedbackText(phone: string, text: string, input: InboundFeedback, now: Date): Promise<FeedbackReply | null> {
  const config = feedbackConfig()
  if (!config.startAt || text.length < 1) return null
  const match = await matchStay(phone, input.repliedToSid, now)
  if (match.kind === "none" || match.kind === "live") return null
  const isTest = match.kind !== "unclear" && isTestReservationId(match.stay.reservationId, now)
  if (!config.enabled && !isTest) return null
  if (match.kind === "unclear") return toStaff(phone, text, input, match.asked)

  const { stay, quoted } = match
  const { request } = stay
  if (request && now.getTime() - request.createdAt.getTime() > REQUEST_LIFETIME_MS) return null
  const existing = await prisma.feedback.findUnique({ where: { reservationId: stay.reservationId }, select: { createdAt: true } })
  // Theft, safety and injury reports are taken without the usual time limit or model check.
  const urgent = input.escalated || isUrgent(text)
  // The guest answered our message, or tapped Share Feedback: what they send is about this stay.
  const tapped = request?.shareRequestedAt
  const shared = !!tapped && now.getTime() - tapped.getTime() < 48 * HOUR && (!existing || tapped > existing.createdAt)
  const explicit = quoted || shared
  if ((await isTeamMember(phone)) && (!explicit || urgent || STAFF_COMMAND.test(text))) return null

  const rating = parseRating(text)
  const looks = async () => explicit || urgent || rating !== null || likelyComplaint(text, rating) || (await isFeedbackMessage(text))
  const record = (chat: boolean) =>
    recordStayMessage(
      { reservationId: stay.reservationId, guestId: stay.guestId, propertyId: stay.propertyId, phone },
      { source: "WHATSAPP", externalId: input.messageSid, kind: "ADDITION", text: text.slice(0, 4000), rating, senderVerified: true, chat },
      now,
    )

  if (existing) {
    // Every later message is kept. A question also goes on to the normal chat, and raises nothing.
    if (!(await looks())) {
      // Not `saving`: if this fails the webhook keeps the message for a retry, and the chat still answers.
      await record(true)
      return null
    }
  } else {
    if (!explicit && urgent) {
      // Never asked about this stay: still taken, if it is one that feedback covers.
      if (!request && (stay.endedAt < config.startAt || now.getTime() - stay.endedAt.getTime() > 72 * HOUR)) return null
    } else if (!explicit) {
      if (!request || request.status === "CANCELLED" || request.status === "SUPPRESSED") return null
      if (!request.lastSentAt || now.getTime() - request.lastSentAt.getTime() > 72 * HOUR) return null
      if (!(await looks())) return null
    }
    if (text.length < 3 && rating === null) return null
  }

  const saved = await saving(() => record(false))
  if (!saved) return null
  return { reply: urgent ? REPLIES.urgent : saved.created ? REPLIES.thanks : REPLIES.added, feedbackId: saved.feedbackId }
}

export async function handleFeedbackInbound(input: InboundFeedback): Promise<FeedbackReply | null> {
  const phone = feedbackPhone(input.from)
  if (!phone) return null
  const now = input.now ?? new Date()
  const button = feedbackButton(input.buttonPayload)
  return button ? onButton(button, phone, input, now) : onText(phone, input, now)
}
