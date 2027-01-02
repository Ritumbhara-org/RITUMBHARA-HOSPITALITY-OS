// Answers simple guest questions on the booking sites through Hostex. SERVER-ONLY.
// OFF does nothing. WATCH writes what would have been sent, and sends nothing. ON sends it. FIXED sends only the
// fixed replies (fixed-replies.ts: early check-in, late check-out, Wi-Fi and entry details, the property manager's number, and a question back to a bare "hi"), where the price is (voice.ts) and how far places are (from a fact,
// else Google Maps), and writes down the rest.
// Beyond those, only an answer built from approved facts can go out (askBrain + checkDraft); the rest is left for the team.

import { prisma } from "@/lib/prisma"
import { getConversation } from "@/lib/hostex/client"
import { istDay } from "@/lib/hostex/map"
import { HOSTEX_THREAD_PREFIX, syncHostexConversation } from "@/lib/hostex/sync"
import { askBrain, type Answer } from "./answer"
import { CHAT_LIMIT, DAILY_LIMIT, MODES, SIGN_OFF, TEAM_QUIET_MS, WAIT_MS, holdsContact, isOurs, leftFor, type Left, type Mode } from "./auto-rules"
import { scrub } from "./check"
import { HOSTGPT, addressReply, byeReply, detailsReply, hideDetails, holdReply, isHandOff, isScheduled, managerReply, openerReply, roomDetails, timesReply, type Situation } from "./fixed-replies"
import { chatReply } from "./chat-replies"
import { approvedFacts } from "./facts"
import { knownReply } from "./known-replies"
import { loadManagers, managerPhone } from "./managers"
import { asksStayPrice, isPriceReply, priceReply } from "@/lib/inbox/voice"
import type { InboxChannelId } from "@/lib/inbox/channels"
import { roomSecrets, withoutCredentials } from "@/lib/guests/redact"
import { assessByRules } from "@/lib/safety/detect"
import { distanceAnswer } from "@/lib/maps/distance"
import { asksDistance } from "@/lib/maps/distance-rules"

const asMode = (m: string | undefined): Mode => MODES.find((x) => x === m) ?? "OFF"

/** OFF when the table is missing or cannot be read: silence is the safe failure. */
export async function autoMode(): Promise<Mode> {
  try {
    const row = await prisma.autoReplySetting.findUnique({ where: { id: "default" } })
    return asMode(row?.mode)
  } catch {
    return "OFF"
  }
}
export async function setAutoMode(mode: string, by: string): Promise<string | null> {
  if (!MODES.some((m) => m === mode)) return "Choose Off, Watch, Set replies or On."
  await prisma.autoReplySetting.upsert({ where: { id: "default" }, create: { id: "default", mode, updatedBy: by }, update: { mode, updatedBy: by } })
  return null
}

/** Newest first. Lines that are no answer are left out, so they do not silence ours: HostGPT passing a question on, Hostex's scheduled messages. */
async function load(key: string) {
  const c = await prisma.inboxConversation.findFirst({
    where: { replyTo: key },
    include: { messages: { orderBy: { createdAt: "desc" }, take: 40 }, reservation: { select: { id: true, unitId: true, propertyId: true, status: true, checkIn: true, checkOut: true } } },
  })
  return c && { ...c, messages: c.messages.filter((m) => !isHandOff(m) && !isScheduled(m)) }
}
const day = (d: Date) => istDay(d)

interface Tools { wait: (ms: number) => Promise<void>; ask: typeof askBrain; distance: typeof distanceAnswer; send: (key: string, text: string) => Promise<{ success: boolean }>; now: () => Date }
const tools: Tools = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  ask: askBrain,
  distance: distanceAnswer,
  send: async (key, text) => (await import("@/lib/inbox/service")).sendReply(key, text, null),
  now: () => new Date(),
}

/** Called after a Hostex message event was saved. Never throws. Returns what happened, for the log. */
export async function autoReply(hostexId: string, t: Tools = tools): Promise<string> {
  try {
    if ((await autoMode()) === "OFF") return "off"
    const key = HOSTEX_THREAD_PREFIX + hostexId
    const first = (await load(key))?.messages[0]
    if (!first || first.direction !== "INBOUND" || t.now().getTime() - first.createdAt.getTime() > 10 * 60_000) return "nothing_new"

    await t.wait(WAIT_MS)
    // Read Hostex again: the team may have answered there, or the guest may have written more (that event answers instead).
    await syncHostexConversation(hostexId, { notify: false })
    const c = await load(key)
    if (!c || c.messages[0]?.id !== first.id) return "moved_on"
    // Read again after the wait, so switching it off works at once.
    const mode = await autoMode()
    if (mode === "OFF") return "off"

    // The guest's newest messages in a row are one question.
    const stop = c.messages.findIndex((m) => m.direction === "OUTBOUND")
    const open = (stop < 0 ? [...c.messages] : c.messages.slice(0, stop)).reverse()
    const question = open.map((m) => m.body).join("\n").slice(0, 1500)
    const names = [c.guestName ?? ""]

    // One row per guest message, taken before anything is sent, so a repeated event can never send twice.
    const row = await prisma.autoReply.create({ data: { messageId: first.id, conversationId: c.id, mode, outcome: "WORKING", question: scrub(question, names) } }).catch((e: { code?: string }) => { if (e?.code === "P2002") return null; throw e })
    if (!row) return "duplicate"
    let room: Situation["room"] = null
    const close = async (outcome: "SENT" | "WOULD_SEND" | "LEFT", x: { left?: Left; reply?: string; unitId?: string; brainQuestionId?: string | null } = {}) => {
      await prisma.autoReply.update({ where: { id: row.id }, data: { outcome, left: x.left ?? null, reply: x.reply ? scrub(hideDetails(x.reply, room), names) : null, unitId: x.unitId ?? null, brainQuestionId: x.brainQuestionId ?? null } })
      return x.left ? `left_${x.left}` : outcome.toLowerCase()
    }

    const booking = c.reservation
    const unitId = booking?.unitId ?? (await unitOf(hostexId))
    const past = !!booking && (!["CONFIRMED", "CHECKED_IN"].includes(booking.status) || day(booking.checkOut) < day(t.now()))
    // Codes only while the booking stands: after check-out the door belongs to the next guest.
    if (booking?.unitId && !past && booking.checkOut > t.now()) room = await roomOf(booking.unitId)
    const dayAgo = new Date(t.now().getTime() - 86_400_000)
    const s: Situation = {
      question, booked: !!booking && !past, danger: assessByRules(question).level === "urgent",
      arriving: !booking || past || (booking.status === "CONFIRMED" && day(t.now()) <= day(booking.checkIn)),
      phone: booking && !past ? await managerPhone(booking.propertyId) : null,
      place: booking && !past && booking.unitId ? await placeOf(booking.unitId) : null,
      room, ...(past ? {} : await aboutUnit(unitId)),
      said: c.messages.filter((m) => m.direction === "OUTBOUND" && m.createdAt >= dayAgo && isOurs(m.body)).map((m) => m.body),
    }
    // What we know for certain, all of it in one reply, goes before anything else.
    const known = past ? null : knownReply(s)
    const early = known?.text ?? timesReply(s)
    // "Price?" from someone without a booking: the listing shows it. Fixed words, never an amount, once a day.
    const where = !early && !s.booked && !s.danger && asksStayPrice(question, stop >= 0) ? priceReply(c.channel as InboxChannelId, question, first.id) : null
    const price = where && !s.said.some((m) => isPriceReply(m)) ? where : null
    // "Hi" or "I had a query" and nothing else: ask what it is. Without an answer many guests never write the question.
    const opener = early || price || past ? null : openerReply(s)
    const details = early || price || opener ? null : (detailsReply(s) ?? addressReply(s))
    const bye = early || price || opener || details ? null : byeReply(s)
    const fixed = early ?? price ?? opener ?? details ?? bye
    const left = fixed ? null : leftFor(question)
    const forManager = fixed ? null : managerReply(s)
    // Not booked yet: no number may be shared, so say that a person will answer instead of staying silent.
    const hold = fixed || past ? null : holdReply(s)
    // No question at all: a host still answers. Not when we have already written several times today.
    const chat = left && !forManager && !hold ? chatReply(s, past) : null
    if (left && !forManager && !hold && !chat) return close("LEFT", { left, unitId: unitId ?? undefined })
    if (!unitId) return close("LEFT", { left: "no_unit" })
    if (past && !early && !price && !chat) return close("LEFT", { left: "past_stay", unitId })

    const mine = await prisma.autoReply.findMany({ where: { conversationId: c.id, outcome: "SENT", createdAt: { gte: dayAgo } }, select: { messageId: true } })
    if (mine.length >= DAILY_LIMIT && !(s.danger && forManager)) return close("LEFT", { left: "enough_today", unitId })
    if (chat && mine.length >= CHAT_LIMIT) return close("LEFT", { left: "enough_today", unitId })
    const host = c.messages.find((m) => m.direction === "OUTBOUND" && m.senderName !== HOSTGPT && !isOurs(m.body))
    if (host && open[0].createdAt.getTime() - host.createdAt.getTime() < TEAM_QUIET_MS) return close("LEFT", { left: "team_talking", unitId })

    const send = async (reply: string, x: { fixed: boolean; brainQuestionId?: string | null }) => {
      const about = { unitId, brainQuestionId: x.brainQuestionId, reply }
      if (mode === "WATCH" || (mode === "FIXED" && !x.fixed)) return close("WOULD_SEND", about)
      // Last look: the model took a few seconds, and the switch or the chat may have changed.
      await syncHostexConversation(hostexId, { notify: false })
      const again = await load(key)
      if (again?.messages[0]?.id !== first.id || (await autoMode()) !== mode || (s.booked && !["CONFIRMED", "CHECKED_IN"].includes(again.reservation?.status ?? ""))) return close("LEFT", { ...about, left: "answered_already" })
      const text = greeting(c.guestName, reply, s.danger || c.messages.some((m) => m.direction === "OUTBOUND" && m.createdAt >= dayAgo)) + reply + SIGN_OFF
      const sent = await t.send(c.id, text)
      if (!sent.success) return close("LEFT", { ...about, left: "send_failed" })
      await prisma.inboxMessage.updateMany({ where: { conversationId: c.id, direction: "OUTBOUND", body: text, sentById: null, senderName: null }, data: { senderName: "Auto reply" } })
      // A goodbye also tells the team the room is free. A number, or a question back, is not an answer: the chat stays unread, so the team still sees it.
      if (reply === forManager || (known?.open && reply === known.text) || reply === opener || reply === hold || reply === bye || (chat && chat.kind !== "welcome" && chat.kind !== "loved")) await prisma.inboxConversation.update({ where: { id: c.id }, data: { lastReadAt: c.lastReadAt } })
      return close("SENT", about)
    }
    if (fixed) return send(fixed, { fixed: true })
    if (chat) return send(chat.text, { fixed: true })
    const person = forManager ?? hold
    if (left && person) return send(person, { fixed: true })

    const answer: Answer = await t.ask({
      unitId, question, audience: "GUEST", channel: "AUTO", names, strict: true, enquiry: !booking,
      earlier: c.messages.slice(open.length, open.length + 8).reverse().map((m) => `${m.direction === "INBOUND" ? "Guest" : "Host"}: ${withoutCredentials(m.body).slice(0, 600)}`).join("\n"),
      booking: booking ? `check-in ${day(booking.checkIn)}, check-out ${day(booking.checkOut)}, status ${booking.status}` : undefined,
      channelNote: " Do not share phone numbers, emails or links. Answer only what was asked. If the message asks more than one thing and the facts do not cover all of it, set known to false.",
    })
    const about = { unitId, brainQuestionId: answer.id }
    const far = !s.danger && asksDistance(question)
    if (answer.outcome === "NOT_KNOWN" && far) {
      const live = await t.distance(unitId, question)
      if (live) return send(live, { fixed: true, brainQuestionId: answer.id })
    }
    if ((answer.outcome === "NOT_KNOWN" && person) || (answer.outcome === "HELD" && forManager)) return send((forManager ?? person)!, { fixed: true, brainQuestionId: answer.id })
    if (answer.outcome !== "ANSWERED") return close("LEFT", { ...about, left: answer.outcome === "HELD" ? "safety" : answer.outcome === "NOT_KNOWN" ? "not_known" : "failed" })
    if (holdsContact(answer.reply)) return close("LEFT", { ...about, left: "contact", reply: answer.reply })
    return send(answer.reply, { fixed: far, brainQuestionId: answer.id })
  } catch (e) {
    console.error("[auto-reply]", (e as { code?: string } | null)?.code ?? (e instanceof Error ? e.message.slice(0, 200) : e))
    return "error"
  }
}

/** "Hi Rohan, " on the first message of the day, as a person would. Not for a name we cannot be sure is one. */
function greeting(name: string | null, reply: string, talked: boolean): string {
  const first = name?.trim().split(/\s+/)[0] ?? ""
  if (talked || /^(hi|नमस्ते)\b/i.test(reply) || !/^[A-Za-z]{3,15}$/.test(first) || /^(guest|user|airbnb|booking|agoda|mr|mrs|miss)$/i.test(first)) return ""
  return `Hi ${first[0].toUpperCase()}${first.slice(1).toLowerCase()}! `
}

/** Null without a map link: a vague address sends people to the wrong place. */
async function placeOf(unitId: string): Promise<Situation["place"]> {
  const u = await prisma.unit.findUnique({ where: { id: unitId }, select: { name: true, googleMapsUrl: true, property: { select: { name: true, address: true, googleMapsUrl: true } } } })
  const map = u?.googleMapsUrl || u?.property.googleMapsUrl
  return u && map && u.property.address ? { name: `${u.name}, ${u.property.name}`, address: u.property.address, map } : null
}

/** What is known about the unit, for lib/brain/known-replies.ts. */
async function aboutUnit(unitId: string | null): Promise<Pick<Situation, "facts" | "sleeps" | "keysOut">> {
  const u = unitId ? await prisma.unit.findUnique({ where: { id: unitId }, select: { id: true, propertyId: true, capacity: true, checkOutGuide: true, wifiPassword: true, gateAccessCode: true, doorLockCode: true, property: { select: { wifiPassword: true } } } }) : null
  return u ? { facts: await approvedFacts(u, "GUEST", roomSecrets(u)), sleeps: u.capacity, keysOut: u.checkOutGuide } : {}
}

async function roomOf(unitId: string): Promise<Situation["room"]> {
  const u = await prisma.unit.findUnique({ where: { id: unitId }, select: { name: true, wifiNetwork: true, wifiPassword: true, gateAccessCode: true, doorLockCode: true, checkInGuide: true, property: { select: { wifiNetwork: true, wifiPassword: true } } } })
  return u && roomDetails(u)
}

/** Before a booking exists, Hostex still says which listing the guest is asking about. */
async function unitOf(hostexId: string): Promise<string | null> {
  const conv = await getConversation(hostexId)
  const id = conv.activities?.find((a) => a.property?.id)?.property?.id
  return id ? (await prisma.unit.findUnique({ where: { hostexPropertyId: Number(id) }, select: { id: true } }))?.id ?? null : null
}

export async function loadAuto(days = 14, now = new Date()) {
  try {
    const since = new Date(now.getTime() - days * 86_400_000)
    const [mode, rows, counts] = await Promise.all([
      prisma.autoReplySetting.findUnique({ where: { id: "default" } }),
      prisma.autoReply.findMany({ where: { createdAt: { gte: since }, outcome: { not: "WORKING" } }, orderBy: { createdAt: "desc" }, take: 80 }),
      prisma.autoReply.groupBy({ by: ["outcome", "left"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    ])
    const managers = await loadManagers()
    const rated = await prisma.brainQuestion.findMany({ where: { id: { in: rows.flatMap((r) => r.brainQuestionId ?? []) } }, select: { id: true, rating: true } })
    const rating = new Map(rated.map((r) => [r.id, r.rating]))
    return {
      mode: asMode(mode?.mode), days, managers,
      counts: counts.map((c) => ({ outcome: c.outcome, left: c.left as Left | null, n: c._count._all })),
      rows: rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), unitId: r.unitId, conversationId: r.conversationId, outcome: r.outcome, left: r.left as Left | null, question: r.question, reply: r.reply, questionId: r.brainQuestionId, rating: (r.brainQuestionId && rating.get(r.brainQuestionId)) || null })),
    }
  } catch {
    return null // tables not created yet
  }
}
export type Auto = NonNullable<Awaited<ReturnType<typeof loadAuto>>>
