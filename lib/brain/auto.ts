// Answers simple guest questions on the booking sites through Hostex. SERVER-ONLY.
// OFF does nothing. WATCH writes what would have been sent, and sends nothing. ON sends it.
// Only an answer built from approved facts can go out (askBrain + checkDraft); everything else is left for the team.

import { prisma } from "@/lib/prisma"
import { getConversation } from "@/lib/hostex/client"
import { istDay } from "@/lib/hostex/map"
import { HOSTEX_THREAD_PREFIX, syncHostexConversation } from "@/lib/hostex/sync"
import { askBrain, type Answer } from "./answer"
import { DAILY_LIMIT, SIGN_OFF, TEAM_QUIET_MS, WAIT_MS, holdsContact, leftFor, type Left, type Mode } from "./auto-rules"
import { scrub } from "./check"
import { asksStayPrice, priceReply } from "@/lib/inbox/voice"
import type { InboxChannelId } from "@/lib/inbox/channels"

/** OFF when the table is missing or cannot be read: silence is the safe failure. */
export async function autoMode(): Promise<Mode> {
  try {
    const row = await prisma.autoReplySetting.findUnique({ where: { id: "default" } })
    return row?.mode === "ON" || row?.mode === "WATCH" ? row.mode : "OFF"
  } catch {
    return "OFF"
  }
}
export async function setAutoMode(mode: string, by: string): Promise<string | null> {
  if (!["OFF", "WATCH", "ON"].includes(mode)) return "Choose Off, Watch or On."
  await prisma.autoReplySetting.upsert({ where: { id: "default" }, create: { id: "default", mode, updatedBy: by }, update: { mode, updatedBy: by } })
  return null
}

const load = (key: string) => prisma.inboxConversation.findFirst({
  where: { replyTo: key },
  include: { messages: { orderBy: { createdAt: "desc" }, take: 20 }, reservation: { select: { id: true, unitId: true, status: true, checkIn: true, checkOut: true } } },
})
const day = (d: Date) => istDay(d)

interface Tools { wait: (ms: number) => Promise<void>; ask: typeof askBrain; send: (key: string, text: string) => Promise<{ success: boolean }>; now: () => Date }
const tools: Tools = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  ask: askBrain,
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
    const close = async (outcome: "SENT" | "WOULD_SEND" | "LEFT", x: { left?: Left; reply?: string; unitId?: string; brainQuestionId?: string | null } = {}) => {
      await prisma.autoReply.update({ where: { id: row.id }, data: { outcome, left: x.left ?? null, reply: x.reply ? scrub(x.reply, names) : null, unitId: x.unitId ?? null, brainQuestionId: x.brainQuestionId ?? null } })
      return x.left ? `left_${x.left}` : outcome.toLowerCase()
    }

    const booking = c.reservation
    // "Price?" before booking: the listing shows it. Fixed words, no model, never an amount.
    // A guest whose stay is over or cancelled is asking about a new one.
    const past = booking ? !["CONFIRMED", "CHECKED_IN"].includes(booking.status) || day(booking.checkOut) < day(t.now()) : false
    const price = (!booking || past) && asksStayPrice(question, stop >= 0) ? priceReply(c.channel as InboxChannelId, question, first.id) : null
    const left = price ? null : leftFor(question)
    const unitId = booking?.unitId ?? (await unitOf(hostexId))
    if (left) return close("LEFT", { left, unitId: unitId ?? undefined })
    if (!unitId && !price) return close("LEFT", { left: "no_unit" })
    if (past && !price) return close("LEFT", { left: "past_stay", unitId: unitId ?? undefined })

    const dayAgo = new Date(t.now().getTime() - 86_400_000)
    const mine = await prisma.autoReply.findMany({ where: { conversationId: c.id, outcome: "SENT", createdAt: { gte: dayAgo } }, select: { messageId: true } })
    if (mine.length >= DAILY_LIMIT) return close("LEFT", { left: "enough_today", unitId: unitId ?? undefined })
    const host = c.messages.find((m) => m.direction === "OUTBOUND" && !m.body.endsWith(SIGN_OFF.trim()))
    if (host && open[0].createdAt.getTime() - host.createdAt.getTime() < TEAM_QUIET_MS) return close("LEFT", { left: "team_talking", unitId: unitId ?? undefined })

    const answer: Answer = price ? { outcome: "ANSWERED", reply: price, used: [], topic: "Price and payment", id: null } : await t.ask({
      unitId: unitId!, question, audience: "GUEST", channel: "AUTO", names, strict: true, enquiry: !booking,
      earlier: c.messages.slice(open.length, open.length + 8).reverse().map((m) => `${m.direction === "INBOUND" ? "Guest" : "Host"}: ${m.body.slice(0, 600)}`).join("\n"),
      booking: booking ? `check-in ${day(booking.checkIn)}, check-out ${day(booking.checkOut)}, status ${booking.status}` : undefined,
      channelNote: " Do not share phone numbers, emails or links. Answer only what was asked. If the message asks more than one thing and the facts do not cover all of it, set known to false.",
    })
    const about = { unitId: unitId ?? undefined, brainQuestionId: answer.id }
    if (answer.outcome !== "ANSWERED") return close("LEFT", { ...about, left: answer.outcome === "HELD" ? "safety" : answer.outcome === "NOT_KNOWN" ? "not_known" : "failed" })
    if (holdsContact(answer.reply)) return close("LEFT", { ...about, left: "contact", reply: answer.reply })
    if (mode === "WATCH") return close("WOULD_SEND", { ...about, reply: answer.reply })

    // Last look: the model took a few seconds, and the switch or the chat may have changed.
    await syncHostexConversation(hostexId, { notify: false })
    const again = await load(key)
    if (again?.messages[0]?.id !== first.id || (await autoMode()) !== "ON") return close("LEFT", { ...about, left: "answered_already", reply: answer.reply })
    const text = answer.reply + SIGN_OFF
    const sent = await t.send(c.id, text)
    if (!sent.success) return close("LEFT", { ...about, left: "send_failed", reply: answer.reply })
    await prisma.inboxMessage.updateMany({ where: { conversationId: c.id, direction: "OUTBOUND", body: text, sentById: null, senderName: null }, data: { senderName: "Auto reply" } })
    return close("SENT", { ...about, reply: answer.reply })
  } catch (e) {
    console.error("[auto-reply]", (e as { code?: string } | null)?.code ?? (e instanceof Error ? e.message.slice(0, 200) : e))
    return "error"
  }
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
    const rated = await prisma.brainQuestion.findMany({ where: { id: { in: rows.flatMap((r) => r.brainQuestionId ?? []) } }, select: { id: true, rating: true } })
    const rating = new Map(rated.map((r) => [r.id, r.rating]))
    return {
      mode: (mode?.mode === "ON" || mode?.mode === "WATCH" ? mode.mode : "OFF") as Mode, days,
      counts: counts.map((c) => ({ outcome: c.outcome, left: c.left as Left | null, n: c._count._all })),
      rows: rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), unitId: r.unitId, conversationId: r.conversationId, outcome: r.outcome, left: r.left as Left | null, question: r.question, reply: r.reply, questionId: r.brainQuestionId, rating: (r.brainQuestionId && rating.get(r.brainQuestionId)) || null })),
    }
  } catch {
    return null // tables not created yet
  }
}
export type Auto = NonNullable<Awaited<ReturnType<typeof loadAuto>>>
