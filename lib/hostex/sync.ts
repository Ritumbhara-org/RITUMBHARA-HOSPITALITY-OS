// Hostex <-> OS sync. SERVER-ONLY.
//
// IN  (Hostex -> OS): reservations (create/update/cancel), guests, and guest conversations for the unified inbox.
//     Driven by the webhook (/api/hostex/webhook) in real time, and by /api/cron/hostex-sync as a safety net
//     (Hostex drops a webhook that fails; it never redelivers later).
// OUT (OS -> Hostex): inbox replies (sendHostexReply) and date blocks for bookings made in the OS (pushUnitBlock).
//
// A Hostex property is linked to an OS Unit through Unit.hostexPropertyId (set with scripts/hostex-map.ts).
// Reservations on unlinked properties are skipped and counted, never guessed.

import { prisma } from "@/lib/prisma"
import { eventBus } from "@/lib/events/bus"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { calculateEffectiveStatus } from "@/lib/reservations/auto-status"
import { notifyAdmin } from "@/lib/notifications/service"
import { otaMessage } from "@/lib/notifications/builders"
import {
  getConversation,
  listConversations,
  getReservation,
  listReservations,
  sendConversationMessage,
  updateAvailability,
  type HostexReservation,
} from "./client"
import { hostexAmounts, hostexNotes, hostexSourceName, istDateTime, istDay, mapHostexChannel, mapHostexStatus } from "./map"

export const HOSTEX_THREAD_PREFIX = "hostex:"
const CHECKIN_TIME = () => process.env.HOSTEX_CHECKIN_TIME || "14:00"
const CHECKOUT_TIME = () => process.env.HOSTEX_CHECKOUT_TIME || "11:00"

export type UpsertOutcome = "created" | "updated" | "linked" | "unchanged" | "skipped_unmapped" | "skipped_pending"

// ---------------------------------------------------------------- reservations

const sameName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ")

async function upsertGuest(r: HostexReservation) {
  const name = (r.guest_name || "").trim() || "Hostex Guest"
  const phone = r.guest_phone ? normalizePhoneNumber(r.guest_phone) : ""
  const email = (r.guest_email || "").trim() || null
  const or = [...(phone ? [{ phone }] : []), ...(email ? [{ email }] : [])]
  // A shared number or email is not proof of the same person, so a record is reused only when the name agrees too, and
  // on the booking's number (or its email when it has no number). Otherwise the booking gets its own record.
  const matches = or.length && name !== "Hostex Guest" ? await prisma.guest.findMany({ where: { OR: or }, orderBy: { createdAt: "asc" } }) : []
  const existing = matches.find((g) => sameName(g.name) === sameName(name) && (phone ? g.phone === phone : g.email === email))
  if (existing) {
    return email && !existing.email ? prisma.guest.update({ where: { id: existing.id }, data: { email } }) : existing
  }
  return prisma.guest.create({ data: { name, phone, email } })
}

/** Creates or updates the OS booking for one Hostex reservation. */
export async function upsertHostexReservation(r: HostexReservation): Promise<UpsertOutcome> {
  const code = String(r.reservation_code)
  const mapped = mapHostexStatus(r.status)
  const existing = await prisma.reservation.findUnique({ where: { hostexReservationCode: code } })
  if (!mapped && !existing) return "skipped_pending"

  const unit = await prisma.unit.findUnique({ where: { hostexPropertyId: Number(r.property_id) }, include: { property: true } })
  if (!unit) return "skipped_unmapped"

  const checkIn = istDateTime(r.check_in_date, CHECKIN_TIME())
  const checkOut = istDateTime(r.check_out_date, CHECKOUT_TIME())
  const amounts = hostexAmounts(r)
  const sourceDetail = hostexSourceName(r)
  const common = {
    unitId: unit.id,
    propertyId: unit.propertyId,
    checkIn,
    checkOut,
    totalAmount: amounts.total,
    taxAmount: amounts.tax,
    paidAmount: amounts.paid,
    paymentStatus: amounts.paymentStatus,
    sourceDetail,
    bookingNotes: hostexNotes(r),
  }
  const facts = (id: string, guestId: string, status: string) => ({
    reservationId: id, guestId, propertyId: unit.propertyId, externalBookingId: `hostex:${code}`, status, checkIn, checkOut,
  })

  if (existing) {
    // Once the team has checked a guest in or out in the OS, Hostex no longer moves the status (the OS owns those statuses).
    const osOwned = existing.status === "CHECKED_IN" || existing.status === "CHECKED_OUT"
    const nextStatus = mapped === "CANCELLED" ? "CANCELLED" : osOwned ? existing.status : calculateEffectiveStatus(mapped ?? existing.status, checkIn, checkOut)
    const updated = await prisma.reservation.update({ where: { id: existing.id }, data: { ...common, status: nextStatus } })
    if (existing.status !== nextStatus) {
      if (nextStatus === "CANCELLED") {
        await prisma.unit.update({ where: { id: unit.id }, data: { status: "AVAILABLE" } }).catch(() => {})
        await eventBus.emit("BOOKING_CANCELLED", facts(updated.id, updated.guestId, nextStatus))
      } else {
        await eventBus.emit("BOOKING_UPDATED", facts(updated.id, updated.guestId, nextStatus))
      }
      return "updated"
    }
    return "unchanged"
  }

  if (mapped === "CANCELLED") return "skipped_pending" // never imported, already cancelled: nothing to show

  const guest = await upsertGuest(r)

  // The same stay may already be in the OS from manual entry or the old Intellistay sync: link it instead of duplicating.
  const dayStart = new Date(`${r.check_in_date}T00:00:00+05:30`)
  const dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000)
  const twin = await prisma.reservation.findFirst({
    where: { unitId: unit.id, hostexReservationCode: null, status: { not: "CANCELLED" }, checkIn: { gte: dayStart, lt: dayEnd } },
  })
  if (twin) {
    await prisma.reservation.update({
      where: { id: twin.id },
      data: { hostexReservationCode: code, sourceDetail: twin.sourceDetail ?? sourceDetail, bookingNotes: [twin.bookingNotes, `Hostex: ${code}`].filter(Boolean).join("\n") },
    })
    return "linked"
  }

  const status = calculateEffectiveStatus("CONFIRMED", checkIn, checkOut)
  const created = await prisma.reservation.create({
    data: { ...common, hostexReservationCode: code, guestId: guest.id, status, source: sourceDetail === "Hostex Direct" ? "DIRECT" : "OTA" },
  })

  // Old stays pulled in by a backfill are stored quietly, without guest messages.
  if (status !== "CHECKED_OUT") {
    await eventBus.emit("BOOKING_CREATED", facts(created.id, guest.id, status))
    const today = istDay(new Date())
    const tomorrow = istDay(new Date(Date.now() + 24 * 3600 * 1000))
    if (r.check_in_date === today) await eventBus.emit("TODAY_CHECK_IN", facts(created.id, guest.id, status))
    else if (r.check_in_date === tomorrow) await eventBus.emit("UPCOMING_CHECK_IN", facts(created.id, guest.id, status))
  }
  if (status === "CHECKED_IN") await prisma.unit.update({ where: { id: unit.id }, data: { status: "OCCUPIED" } }).catch(() => {})
  return "created"
}

export async function syncHostexReservationByCode(code: string): Promise<UpsertOutcome | "not_found"> {
  const r = await getReservation(code)
  if (!r) return "not_found"
  return upsertHostexReservation(r)
}

/** Pulls recently booked/changed reservations (newest first). Used by the cron safety net and the first backfill. */
export async function syncHostexReservations(opts: { pages?: number; deadline?: number } = {}) {
  const log = await prisma.syncLog.create({ data: { status: "PARTIAL", source: "HOSTEX" } })
  const counts: Record<string, number> = {}
  const errors: string[] = []
  let processed = 0
  try {
    const pages = Math.max(1, Math.min(opts.pages ?? 1, 20))
    for (let page = 0; page < pages; page++) {
      const batch = await listReservations({ order_by: "booked_at", offset: page * 100, limit: 100 })
      for (const r of batch) {
        // Stop before the function is killed, so the cancellation check and the log still get written.
        if (opts.deadline && Date.now() > opts.deadline) break
        processed++
        try {
          const outcome = await upsertHostexReservation(r)
          counts[outcome] = (counts[outcome] ?? 0) + 1
        } catch (e: any) {
          errors.push(`${r.reservation_code}: ${e?.message ?? e}`.slice(0, 200))
        }
      }
      if (batch.length < 100 || (opts.deadline && Date.now() > opts.deadline)) break
    }
    // Cancellations are ordered by cancelled_at, so they are checked separately.
    const cancelled = await listReservations({ order_by: "cancelled_at", status: "cancelled", limit: 50 })
    for (const r of cancelled) {
      try {
        const outcome = await upsertHostexReservation(r)
        if (outcome === "updated") counts.updated = (counts.updated ?? 0) + 1
      } catch (e: any) {
        errors.push(`${r.reservation_code}: ${e?.message ?? e}`.slice(0, 200))
      }
    }
    await prisma.syncLog.update({
      where: { id: log.id },
      data: {
        completedAt: new Date(),
        status: errors.length ? "PARTIAL" : "SUCCESS",
        recordsProcessed: processed,
        recordsCreated: (counts.created ?? 0) + (counts.linked ?? 0),
        recordsUpdated: counts.updated ?? 0,
        error: [
          counts.skipped_unmapped ? `${counts.skipped_unmapped} booking(s) on Hostex properties not linked to a unit` : "",
          ...errors,
        ].filter(Boolean).join(" | ").slice(0, 4000) || null,
      },
    })
    return { success: true as const, processed, counts, errors }
  } catch (e: any) {
    await prisma.syncLog.update({ where: { id: log.id }, data: { completedAt: new Date(), status: "FAILED", error: String(e?.message ?? e).slice(0, 2000) } }).catch(() => {})
    return { success: false as const, error: String(e?.message ?? e) }
  }
}

// ---------------------------------------------------------------- conversations (inbox)

/** Copies a Hostex conversation's messages into the unified inbox. Safe to run repeatedly (dedupes on message id). */
export async function syncHostexConversation(conversationId: string, opts: { notify?: boolean } = {}) {
  const conv = await getConversation(conversationId)
  const channel = mapHostexChannel(conv.channel_type)
  const threadKey = HOSTEX_THREAD_PREFIX + conv.id
  const activity = conv.activities?.find((a) => a.reservation_code) ?? conv.activities?.[0]
  const reservation = activity?.reservation_code
    ? await prisma.reservation.findUnique({ where: { hostexReservationCode: activity.reservation_code } })
    : null
  const unit = !reservation && activity?.property?.id ? await prisma.unit.findUnique({ where: { hostexPropertyId: Number(activity.property.id) } }) : null

  const messages = (conv.messages ?? [])
    .filter((m) => m.id && (m.content || m.attachment))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  const latest = messages.at(-1)
  const latestInbound = [...messages].reverse().find((m) => m.sender_role === "guest")

  const conversation = await prisma.inboxConversation.upsert({
    where: { channel_externalThreadId: { channel, externalThreadId: threadKey } },
    create: {
      channel,
      externalThreadId: threadKey,
      subject: activity?.property?.title ? `${activity.property.title}` : null,
      guestName: conv.guest?.name || null,
      guestContact: conv.guest?.email || conv.guest?.phone || null,
      replyTo: threadKey, // replies go back through Hostex
      propertyId: reservation?.propertyId ?? unit?.propertyId ?? null,
      reservationId: reservation?.id ?? null,
      guestId: reservation?.guestId ?? null,
      lastMessageAt: latest ? new Date(latest.created_at) : new Date(),
      lastInboundAt: latestInbound ? new Date(latestInbound.created_at) : null,
      lastMessagePreview: (latest?.content || "").slice(0, 160) || null,
    },
    update: {
      replyTo: threadKey,
      ...(conv.guest?.name ? { guestName: conv.guest.name } : {}),
      ...(reservation ? { reservationId: reservation.id, guestId: reservation.guestId, propertyId: reservation.propertyId } : {}),
    },
  })

  let added = 0
  let newestNewInbound: { body: string; at: Date } | null = null
  for (const m of messages) {
    const externalMessageId = `hostex:${m.id}`
    const exists = await prisma.inboxMessage.findUnique({ where: { externalMessageId } })
    if (exists) continue
    const body = m.content?.trim() || (m.attachment ? "(attachment — open in Hostex)" : "(empty message)")
    const at = new Date(m.created_at)
    const inbound = m.sender_role === "guest"
    // A reply sent from the OS is stored as SENT without a Hostex id; claim it instead of duplicating it.
    if (!inbound) {
      const mine = await prisma.inboxMessage.findFirst({
        where: { conversationId: conversation.id, direction: "OUTBOUND", externalMessageId: null, body, createdAt: { gte: new Date(at.getTime() - 10 * 60 * 1000) } },
      })
      if (mine) {
        await prisma.inboxMessage.update({ where: { id: mine.id }, data: { externalMessageId } })
        continue
      }
    }
    try {
      await prisma.inboxMessage.create({
        data: {
          conversationId: conversation.id,
          direction: inbound ? "INBOUND" : "OUTBOUND",
          body,
          senderName: m.sender_name || (inbound ? conv.guest?.name : "Host") || null,
          externalMessageId,
          status: inbound ? "RECEIVED" : "SENT",
          createdAt: at,
        },
      })
      added++
      if (inbound && (!newestNewInbound || at > newestNewInbound.at)) newestNewInbound = { body, at }
    } catch {
      /* parallel delivery stored it first */
    }
  }

  if (added && latest) {
    const at = new Date(latest.created_at)
    const isNewer = at >= conversation.lastMessageAt
    await prisma.inboxConversation.update({
      where: { id: conversation.id },
      data: {
        ...(isNewer ? { lastMessageAt: at, lastMessagePreview: (latest.content || "").slice(0, 160) } : {}),
        ...(latestInbound ? { lastInboundAt: new Date(latestInbound.created_at) } : {}),
        ...(newestNewInbound ? { status: "OPEN" as const } : {}),
      },
    })
  }

  if (opts.notify !== false && newestNewInbound && Date.now() - newestNewInbound.at.getTime() < 24 * 3600 * 1000) {
    await notifyAdmin(otaMessage({ channel, guestName: conversation.guestName, body: newestNewInbound.body, conversationId: conversation.id, propertyId: conversation.propertyId }))
  }
  return { conversationId: conversation.id, added }
}

/**
 * Copies the most recent Hostex conversations into the inbox. The webhook only delivers NEW messages, so this fills
 * the inbox with existing chats and catches any dropped message_created webhook. Quiet: no admin alerts.
 */
export async function syncRecentHostexConversations(opts: { limit?: number; deadline?: number } = {}) {
  const limit = Math.max(1, Math.min(opts.limit ?? 30, 100))
  const list = await listConversations({ offset: 0, limit })
  let synced = 0
  let added = 0
  const errors: string[] = []
  for (const c of list) {
    if (opts.deadline && Date.now() > opts.deadline) break
    try {
      const r = await syncHostexConversation(String(c.id), { notify: false })
      synced++
      added += r.added
    } catch (e: any) {
      errors.push(`${c.id}: ${e?.message ?? e}`.slice(0, 200))
    }
  }
  return { found: list.length, synced, added, errors }
}

// ---------------------------------------------------------------- outbound

export function isHostexThread(replyTo: string | null | undefined): boolean {
  return Boolean(replyTo && replyTo.startsWith(HOSTEX_THREAD_PREFIX))
}

/** Sends an inbox reply to the guest through Hostex (which delivers it on Airbnb / Booking.com / Agoda...). */
export async function sendHostexReply(replyTo: string, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await sendConversationMessage(replyTo.slice(HOSTEX_THREAD_PREFIX.length), text)
    return { ok: true }
  } catch (e: any) {
    const code = e?.code
    if (code === 429) return { ok: false, error: "Hostex is limiting messages on this thread right now. Wait a minute and try again." }
    if (code === 420) return { ok: false, error: "The Hostex subscription doesn't allow API access. Reply from Hostex." }
    return { ok: false, error: "Hostex didn't accept the message. Reply from Hostex for now." }
  }
}

/**
 * Blocks (or reopens) a unit's dates on Hostex, and so on every OTA it is listed on. For bookings created in the OS
 * (long stays, walk-ins). End date is the last night (check-out day minus one).
 */
export async function pushUnitBlock(unitId: string, checkIn: Date, checkOut: Date, available = false) {
  const unit = await prisma.unit.findUnique({ where: { id: unitId }, select: { hostexPropertyId: true } })
  if (!unit?.hostexPropertyId) return { pushed: false as const, reason: "unit_not_linked" }
  const start = istDay(checkIn)
  const lastNight = istDay(new Date(checkOut.getTime() - 24 * 3600 * 1000))
  const today = istDay(new Date())
  if (lastNight < today) return { pushed: false as const, reason: "in_past" }
  await updateAvailability([unit.hostexPropertyId], available, start < today ? today : start, lastNight < start ? start : lastNight)
  return { pushed: true as const }
}

/** Called after a booking is made in the OS. Only acts when HOSTEX_PUSH_BLOCKS=true; never throws. */
export async function maybePushBlockForNewBooking(unitId: string, checkIn: Date, checkOut: Date) {
  if (String(process.env.HOSTEX_PUSH_BLOCKS || "").toLowerCase() !== "true") return
  try {
    const r = await pushUnitBlock(unitId, checkIn, checkOut, false)
    if (r.pushed) console.log("[hostex] blocked dates for unit", unitId)
  } catch (e: any) {
    console.error("[hostex] date block failed:", e?.message)
    await notifyAdmin({
      type: "SYNC_FAILED", severity: "ACTION",
      title: "Couldn't block dates on Hostex",
      body: `A booking made in the OS (${istDay(checkIn)} → ${istDay(checkOut)}) is not blocked on the OTAs. Block it in the Hostex calendar.`,
      href: "/reservations",
    })
  }
}
