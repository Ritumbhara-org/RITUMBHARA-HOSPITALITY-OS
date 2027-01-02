// The two automatic messages of a stay: arrival instructions and checkout instructions. SERVER-ONLY.
// Used by booking events and by the scheduled job. Each booking gets each message at most once (sendOnce).

import type { BookingEventPayload } from "@/lib/events/bus"
import { feedbackPhone } from "@/lib/feedback/rules"
import { arrivalWifiPlaceholder } from "@/lib/guests/arrival-wifi"
import { prisma } from "@/lib/prisma"
import { sendWhatsAppMessage } from "./client"
import { sendOnce } from "./send-once"

export type StayMessageResult = "sent" | "already_sent" | "no_phone" | "opted_out" | "gave_up" | "failed"
export type StayMessageKind = "pre_arrival" | "checkout"

/** A number WhatsApp keeps refusing is not tried all day. */
export const MAX_FAILED_TRIES = 3

const TEMPLATES: Record<StayMessageKind, string[]> = {
  pre_arrival: ["pre_arrival_instructions"],
  checkout: ["checkout_instructions", "checkout_instructions_v2"],
}

/** The guest asked not to be messaged. Throws when that cannot be read, so nothing is sent on a guess. */
export async function guestOptedOut(phone: string): Promise<boolean> {
  const key = feedbackPhone(phone)
  if (!key) return false
  return (await prisma.guestMessagingPreference.findUnique({ where: { phone: key }, select: { feedbackOptOut: true } }))?.feedbackOptOut === true
}

/** Why this booking gets no message now, or the guest to send it to. Reads only, so a dry run uses it too. */
export async function stayMessageCheck(kind: StayMessageKind, booking: { reservationId: string; guestId: string }) {
  const [claimed, log, guest] = await Promise.all([
    prisma.messageClaim.findUnique({ where: { key: `${kind}:${booking.reservationId}` }, select: { key: true } }),
    prisma.whatsAppMessage.findMany({
      where: { templateName: { in: TEMPLATES[kind] }, relatedEntityId: booking.reservationId },
      select: { status: true },
    }),
    prisma.guest.findUnique({ where: { id: booking.guestId }, select: { name: true, phone: true } }),
  ])
  if (claimed || log.some((m) => m.status !== "FAILED")) return { skip: "already_sent" as const }
  if (!guest?.phone) return { skip: "no_phone" as const }
  if (log.length >= MAX_FAILED_TRIES) return { skip: "gave_up" as const }
  if (await guestOptedOut(guest.phone)) return { skip: "opted_out" as const }
  return { guest }
}

async function deliver(kind: StayMessageKind, booking: BookingEventPayload, phone: string, text: string, variables: Record<string, string>): Promise<StayMessageResult> {
  let tried = false
  const sent = await sendOnce(`${kind}:${booking.reservationId}`, () => {
    tried = true
    return sendWhatsAppMessage(phone, "template", text, TEMPLATES[kind][0], "Reservation", booking.reservationId, variables)
  })
  return sent ? "sent" : tried ? "failed" : "already_sent"
}

export async function sendPreArrival(booking: BookingEventPayload): Promise<StayMessageResult> {
  const check = await stayMessageCheck("pre_arrival", booking)
  if (!check.guest) return check.skip
  const { guest } = check
  const stay = await prisma.reservation.findUnique({
    where: { id: booking.reservationId },
    include: { unit: { include: { property: true } }, property: true },
  })
  const { network, password } = arrivalWifiPlaceholder()
  const date = booking.checkIn.toLocaleDateString()
  const text = `Hi ${guest.name},\n\nYour stay at ${stay?.unit?.name || "our property"} is coming up!\nCheck-in: anytime after 1PM on ${date}.\n\nWifi:\nNetwork: ${network}\nPassword: ${password}\n\nAction Required: Please share photos of IDs for all guests in this chat. This is required by local regulations to complete your registration.\n\nGood to know:\nHousekeeping: Complimentary, available in designated time slot on request.\n\nFriendly House Rules:\nQuiet Hours: 10PM - 8AM\nSmoking: Strictly NO smoking indoors\nEnergy: Please turn off AC/lights when leaving\nVisitors: Only registered guests allowed overnight\nDelivery: For safety, delivery persons are not allowed inside. Please self-pick up orders from the Gate.\n\nSupport: If you need anything, message us or use the call button!\n\nBest, Ritumbhara Hospitality`
  return deliver("pre_arrival", booking, guest.phone, text, {
    "1": guest.name,
    "2": stay?.unit?.name || "our property",
    "3": date,
    "4": network,
    "5": password,
    "6": stay?.property?.address || "Ritumbhara Property",
    "7": stay?.property?.googleMapsUrl || "https://maps.app.goo.gl",
    "8": `${process.env.NEXT_PUBLIC_APP_URL || "https://ritumbhara-hospitality-os-q6er.vercel.app"}/stay/${booking.reservationId}`,
  })
}

export async function sendCheckoutInstructions(booking: BookingEventPayload): Promise<StayMessageResult> {
  const check = await stayMessageCheck("checkout", booking)
  if (!check.guest) return check.skip
  const { guest } = check
  const text = `Hi ${guest.name}\n\nWe hope you enjoyed your stay with us! Just a friendly reminder that checkout is today at 10AM.\nTo help our cleaning team prepare for the next guest, we would truly appreciate it if you could follow these quick steps before heading out:\n\nLights & AC: Please turn off all lights and the air conditioning.\nTrash: Place any bagged trash in the bin\nDishes: Please leave any used dishes in the sink\nFinal Check: Double-check for any chargers or personal items!\n\nPlease send us a quick message once you have officially checked out so we can give our housekeeping team a head start.\n\nSafe travels, and we hope to see you again soon!\n\nBest, Ritumbhara Hospitality`
  return deliver("checkout", booking, guest.phone, text, { "1": guest.name })
}
