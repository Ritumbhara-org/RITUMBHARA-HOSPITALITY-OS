// The arrival-day Wi-Fi message. SERVER-ONLY. Off until ARRIVAL_WIFI_ENABLED="true" and fully configured.
//
// Sends once per booking, on the check-in date, 10:00 to 20:00 IST, only when the guest's number points to that
// booking without doubt. A send is claimed in the database first. Only a send Twilio definitely refused is retried;
// one that may have gone is not. The password is never written to a log.

import { prisma } from "@/lib/prisma"
import { statusCallbackFor, statusCallbackUrl } from "@/lib/feedback/delivery"
import { feedbackPhone, inSendWindow } from "@/lib/feedback/rules"
import { sendTemplate } from "@/lib/feedback/transport"
import { resolveGuestIdentity } from "./identity"

export const ARRIVAL_WIFI_MAX_ATTEMPTS = 3
const LOGGED = "[Arrival-day Wi-Fi details sent to guest. Hidden from the log.]"

type Env = Record<string, string | undefined>

export function arrivalWifiConfig(env: Env = process.env): { enabled: boolean; problems: string[]; templateSid: string } {
  const val = (k: string) => (env[k] || "").trim()
  const problems: string[] = []
  if (!/^HX[0-9a-fA-F]{32}$/.test(val("ARRIVAL_WIFI_TEMPLATE_SID"))) problems.push("ARRIVAL_WIFI_TEMPLATE_SID")
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_WHATSAPP_NUMBER"]) if (!val(k)) problems.push(k)
  if (!statusCallbackUrl(env).startsWith("https://")) problems.push("TWILIO_STATUS_CALLBACK_URL or TWILIO_WEBHOOK_URL")
  if (val("WHATSAPP_PROVIDER").toLowerCase() === "meta") problems.push("WHATSAPP_PROVIDER must be twilio")
  return {
    enabled: val("ARRIVAL_WIFI_ENABLED").toLowerCase() === "true" && problems.length === 0,
    problems,
    templateSid: val("ARRIVAL_WIFI_TEMPLATE_SID"),
  }
}

/** Midnight-to-midnight in India around `now`. */
function istToday(now: Date): { gte: Date; lt: Date } {
  const offset = 5.5 * 60 * 60 * 1000
  const day = new Date(now.getTime() + offset).toISOString().slice(0, 10)
  const gte = new Date(`${day}T00:00:00+05:30`)
  return { gte, lt: new Date(gte.getTime() + 24 * 60 * 60 * 1000) }
}

async function claim(reservationId: string, now: Date): Promise<string | null> {
  const existing = await prisma.arrivalWifiSend.findUnique({ where: { reservationId } })
  if (!existing) {
    try {
      return (await prisma.arrivalWifiSend.create({ data: { reservationId, status: "CLAIMED", attempts: 1, claimedAt: now } })).id
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") return null // another run has it
      throw error
    }
  }
  const retry = await prisma.arrivalWifiSend.updateMany({
    where: { id: existing.id, status: "REJECTED", attempts: { lt: ARRIVAL_WIFI_MAX_ATTEMPTS } },
    data: { status: "CLAIMED", attempts: { increment: 1 }, claimedAt: now },
  })
  return retry.count === 1 ? existing.id : null
}

export async function runArrivalWifi(now: Date = new Date()): Promise<{ sent: number; failed: number; skipped: string | null }> {
  const config = arrivalWifiConfig()
  if (!config.enabled) return { sent: 0, failed: 0, skipped: "not enabled" }
  if (!inSendWindow(now)) return { sent: 0, failed: 0, skipped: "outside 10:00-20:00 IST" }

  const arriving = await prisma.reservation.findMany({
    where: {
      status: { in: ["CONFIRMED", "CHECKED_IN"] },
      checkIn: istToday(now),
      // Already handled bookings must not crowd out the rest.
      OR: [{ arrivalWifiSend: { is: null } }, { arrivalWifiSend: { is: { status: "REJECTED", attempts: { lt: ARRIVAL_WIFI_MAX_ATTEMPTS } } } }],
    },
    select: { id: true, guest: { select: { phone: true } } },
    orderBy: { checkIn: "asc" },
    take: 200,
  })

  let sent = 0
  let failed = 0
  for (const booking of arriving) {
    try {
      const phone = feedbackPhone(booking.guest.phone)
      if (!phone) continue
      const identity = await resolveGuestIdentity(phone, now)
      const stay = identity.kind === "VERIFIED" ? identity.candidates.find((s) => s.id === booking.id) : undefined
      if (!stay) continue
      const network = stay.unit.wifiNetwork || stay.unit.property.wifiNetwork
      const password = stay.unit.wifiPassword || stay.unit.property.wifiPassword
      if (!network || !password) continue

      const id = await claim(booking.id, now)
      if (!id) continue
      const outcome = await sendTemplate({
        to: phone,
        contentSid: config.templateSid,
        variables: {
          "1": stay.guest.name.trim().split(/\s+/)[0] || "there",
          "2": `${stay.unit.name}, ${stay.unit.property.name}`,
          "3": network,
          "4": password,
        },
        statusCallback: statusCallbackFor(id),
      })
      if (!outcome.ok) {
        failed++
        await prisma.arrivalWifiSend.update({
          where: { id },
          data: { status: outcome.kind === "rejected" ? "REJECTED" : "UNKNOWN", error: outcome.error.slice(0, 200) },
        })
        continue
      }
      sent++
      // updateMany: a delivery callback may already have moved the row on.
      await prisma.arrivalWifiSend.updateMany({ where: { id, status: "CLAIMED" }, data: { status: "SENT", error: null } })
      await prisma.arrivalWifiSend.update({ where: { id }, data: { providerSid: outcome.sid, sentAt: now } })
      await prisma.whatsAppMessage.create({
        data: {
          direction: "OUTBOUND", from: process.env.TWILIO_WHATSAPP_NUMBER || "SYSTEM", to: phone, messageType: "template",
          content: LOGGED, templateName: "arrival_wifi", status: "SENT", providerMessageId: outcome.sid,
          relatedEntityType: "Reservation", relatedEntityId: booking.id,
        },
      })
    } catch {
      failed++
      console.error("[Arrival Wi-Fi] failed for booking", booking.id)
    }
  }
  return { sent, failed, skipped: null }
}

/** A Twilio delivery report for one of these sends. An undelivered message is not sent again. */
export async function recordArrivalDelivery(update: { messageSid: string; status: string; sendId?: string | null }): Promise<boolean> {
  const status = update.status.trim().toLowerCase()
  if (!["sent", "delivered", "read", "undelivered", "failed"].includes(status)) return false
  const row = await prisma.arrivalWifiSend.findFirst({
    where: { OR: [{ providerSid: update.messageSid }, ...(update.sendId ? [{ id: update.sendId }] : [])] },
  })
  if (!row || (row.providerSid && row.providerSid !== update.messageSid)) return false
  const rank: Record<string, number> = { sent: 1, undelivered: 2, failed: 2, delivered: 3, read: 4 }
  if (row.deliveryStatus && rank[status] <= rank[row.deliveryStatus]) return true
  const lost = status === "undelivered" || status === "failed"
  await prisma.arrivalWifiSend.update({
    where: { id: row.id },
    data: { providerSid: update.messageSid, deliveryStatus: status, status: lost ? "UNDELIVERED" : "SENT", error: lost ? "not delivered by WhatsApp" : null },
  })
  return true
}
