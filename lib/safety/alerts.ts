// Sends one safety alert over every channel the OS has, and keeps a row for each place it was sent. SERVER-ONLY.
//
// The rows are written BEFORE anything is sent (planAlert), then completed with what the channel said
// (deliverAlert). A row still PENDING later means the send was interrupted: see runSafetyJobs.
//
// Nothing about the guest goes into an alert: no name, number, dates, message text, passwords or codes. Only the
// property, the room and a reference that staff look up in the OS.
//
// ACCEPTED means the provider took the message. It does not mean it was delivered or read.

import { prisma } from "@/lib/prisma"
import type { Tx } from "@/lib/feedback/store"
import { recordNotification } from "@/lib/notifications/service"
import { pushConfig, sendPushToAdmin } from "@/lib/notifications/push"
import { safetyAlert, type SafetyStage } from "@/lib/notifications/builders"
import { resendConfigured, sendEmailReply } from "@/lib/inbox/email-send"
import { feedbackConfig } from "@/lib/feedback/config"
import { sendWhatsAppMessage } from "@/lib/whatsapp/client"
import { META_ACCEPTED_STATUS } from "@/lib/whatsapp/meta/outbound"
import { normalizePhoneNumber } from "@/lib/utils/phone"

export type Channel = "dashboard" | "push" | "email" | "whatsapp"
export type Status = "PENDING" | "ACCEPTED" | "FAILED" | "NOT_CONFIGURED" | "NO_RECIPIENT" | "UNKNOWN"

export interface AlertTarget {
  incidentId: string | null
  code: string
  propertyId: string | null
  unitId: string | null
  /** 0 when the case could not be saved. */
  seq: number
  stage: SafetyStage
}

export interface Attempt {
  channel: Channel
  recipient: string
  /** Held only in memory: numbers are not copied into the trail. */
  number?: string
  status: Status
  detail?: string
}

const TIMEOUT_MS = 6000
const MAX_STAFF = 10

async function within<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), TIMEOUT_MS)))
  try {
    return await Promise.race([work.catch(() => fallback), late])
  } finally {
    clearTimeout(timer)
  }
}

/** A person outside the app can be reached: a dashboard row alone does not count. */
export function reachedSomeone(attempts: { channel: string; status: string }[]): boolean {
  return attempts.some((a) => a.channel !== "dashboard" && a.status === "ACCEPTED")
}

/** Who this alert goes to. The last, "overdue" notice only marks the case. */
async function recipients(db: Tx, target: AlertTarget): Promise<Attempt[]> {
  const pending = (channel: Channel, recipient = "", number?: string): Attempt => ({ channel, recipient, number, status: "PENDING" })
  const list = [pending("dashboard")]
  if (target.stage === "overdue") return list
  list.push(pending("push"), pending("email"))
  const none = (detail: string): Attempt => ({ channel: "whatsapp", recipient: "", status: "NO_RECIPIENT", detail })
  if (!target.propertyId) return [...list, none("property not known")]
  const team = await db.teamMember.findMany({
    where: { propertyId: target.propertyId, isActive: true },
    select: { id: true, whatsappNumber: true },
    orderBy: { createdAt: "asc" },
  })
  const seen = new Set<string>()
  const staff: Attempt[] = []
  for (const member of team as { id: string; whatsappNumber: string }[]) {
    const number = normalizePhoneNumber(member.whatsappNumber)
    if (number.length < 10 || seen.has(number) || staff.length >= MAX_STAFF) continue
    seen.add(number)
    staff.push(pending("whatsapp", member.id, number))
  }
  return [...list, ...(staff.length ? staff : [none("no active team number for this property")])]
}

/** Writes the rows. Run it in the transaction that claims the alert, so neither happens without the other. */
export async function planAlert(db: Tx, target: AlertTarget, now: Date): Promise<Attempt[]> {
  const list = await recipients(db, target)
  await db.safetyAlertAttempt.createMany({
    data: list.map((a) => ({
      incidentId: target.incidentId, code: target.code, seq: target.seq, stage: target.stage,
      channel: a.channel, recipient: a.recipient, status: a.status, detail: a.detail ?? null,
      createdAt: now, completedAt: a.status === "PENDING" ? null : now,
    })),
  })
  return list
}

/** When the case itself could not be saved: still try to record the attempt, and send either way. */
export async function planUnsaved(target: AlertTarget, now: Date): Promise<Attempt[]> {
  try {
    return await planAlert(prisma, target, now)
  } catch {
    console.error(`[Safety] alert ${target.code} could not be recorded before sending`)
    try {
      return await recipients(prisma, target)
    } catch {
      return recipients(prisma, { ...target, propertyId: null })
    }
  }
}

async function complete(target: AlertTarget, a: Attempt, status: Status, detail: string | undefined, now: Date): Promise<Attempt> {
  try {
    await prisma.safetyAlertAttempt.updateMany({
      where: { code: target.code, seq: target.seq, channel: a.channel, recipient: a.recipient },
      data: { status, detail: detail ?? null, completedAt: now },
    })
  } catch {
    // The row stays PENDING and is reported as interrupted. The console keeps what happened.
    console.error(`[Safety] alert ${target.code} ${a.channel}: ${status}, result not recorded`)
  }
  return { ...a, status, detail }
}

type Outcome = { status: Status; detail?: string }

async function byEmail(title: string, body: string, target: AlertTarget): Promise<Outcome> {
  const to = feedbackConfig().teamEmail
  if (!to || !resendConfigured()) return { status: "NOT_CONFIGURED" }
  const base = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "")
  const result = await sendEmailReply({
    to,
    subject: title,
    text: [body, "", base ? `Acknowledge it here: ${base}/feedback` : "Acknowledge it in the OS under Feedback."].join("\n"),
    timeoutMs: TIMEOUT_MS - 500,
    idempotencyKey: `safety-${target.code}-${target.seq}`,
  })
  return { status: result.ok ? "ACCEPTED" : "FAILED" }
}

async function byPush(title: string, body: string, code: string): Promise<Outcome> {
  if (!pushConfig()) return { status: "NOT_CONFIGURED" }
  const accepted = await sendPushToAdmin({ title, body, href: "/feedback", severity: "CRITICAL", groupKey: `safety:${code}` })
  return { status: accepted ? "ACCEPTED" : "FAILED", detail: `${accepted} device(s)` }
}

async function byWhatsApp(number: string, location: string, target: AlertTarget): Promise<Outcome> {
  // The approved "ticket_assigned" template ends "Reply ACCEPT to acknowledge", which does NOT acknowledge a
  // safety alert, so the issue line says what does.
  const issue = `Urgent safety alert. To acknowledge reply ACK ${target.code} (not ACCEPT).`
  const content = `NEW TICKET\nLocation: ${location}\nIssue: ${issue}\nPriority: CRITICAL`
  const sent = await sendWhatsAppMessage(number, "template", content, "ticket_assigned", "SafetyIncident", target.incidentId ?? target.code, {
    "1": location.slice(0, 60),
    "2": issue.slice(0, 100),
    "3": "CRITICAL",
  })
  // Sandbox and preview sends report success without leaving the server.
  if (sent.success && (sent.status === "DELIVERED" || sent.status === META_ACCEPTED_STATUS)) return { status: "ACCEPTED" }
  return { status: /SANDBOX|BLOCKED/.test(sent.status) ? "NOT_CONFIGURED" : "FAILED" }
}

async function placeNames(propertyId: string | null, unitId: string | null) {
  try {
    const [property, unit] = await Promise.all([
      propertyId ? prisma.property.findUnique({ where: { id: propertyId }, select: { name: true } }) : null,
      unitId ? prisma.unit.findUnique({ where: { id: unitId }, select: { name: true } }) : null,
    ])
    return { propertyName: property?.name ?? null, unitName: unit?.name ?? null }
  } catch {
    return { propertyName: null, unitName: null }
  }
}

export async function deliverAlert(target: AlertTarget, attempts: Attempt[], now: Date): Promise<Attempt[]> {
  const { propertyName, unitName } = await placeNames(target.propertyId, target.unitId)
  const draft = safetyAlert({ code: target.code, propertyName, unitName, propertyId: target.propertyId, stage: target.stage })
  const location = [unitName, propertyName].filter(Boolean).join(" - ") || "Property not matched"

  return Promise.all(
    attempts.map(async (a) => {
      if (a.status !== "PENDING") return a
      const send = async (): Promise<Outcome> => {
        if (a.channel === "dashboard") return { status: (await recordNotification(draft, { push: false })) ? "ACCEPTED" : "FAILED" }
        if (a.channel === "push") return byPush(draft.title, draft.body!, target.code)
        if (a.channel === "email") return byEmail(draft.title, draft.body!, target)
        return byWhatsApp(a.number!, location, target)
      }
      const outcome = await within(send(), { status: "FAILED", detail: "no answer" } as Outcome)
      return complete(target, a, outcome.status, outcome.detail, now)
    }),
  )
}
