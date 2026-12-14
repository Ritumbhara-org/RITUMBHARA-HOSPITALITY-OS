// Sends one safety alert over every channel the OS has, and says what each channel did. SERVER-ONLY.
//
// Nothing about the guest goes into an alert: no name, number, dates, message text, passwords or codes. Only the
// property, the room and a reference that staff look up in the OS.
//
// "accepted" means the provider took the message. It does not mean anybody has read it.

import { prisma } from "@/lib/prisma"
import { recordNotification } from "@/lib/notifications/service"
import { pushConfig, sendPushToAdmin } from "@/lib/notifications/push"
import { safetyAlert, type SafetyStage } from "@/lib/notifications/builders"
import { resendConfigured, sendEmailReply } from "@/lib/inbox/email-send"
import { feedbackConfig } from "@/lib/feedback/config"
import { sendWhatsAppMessage } from "@/lib/whatsapp/client"
import { META_ACCEPTED_STATUS } from "@/lib/whatsapp/meta/outbound"
import { normalizePhoneNumber } from "@/lib/utils/phone"

export type Channel = "dashboard" | "push" | "email" | "whatsapp"
export type Outcome = "accepted" | "failed" | "not_configured" | "no_recipient"

export interface ChannelResult {
  channel: Channel
  outcome: Outcome
  /** No guest or contact details: it is stored in the trail. */
  detail?: string
}

export interface AlertInput {
  incidentId: string | null
  code: string
  propertyId: string | null
  unitId: string | null
  stage: SafetyStage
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
export function reachedSomeone(results: ChannelResult[]): boolean {
  return results.some((r) => r.channel !== "dashboard" && r.outcome === "accepted")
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

async function byEmail(title: string, body: string, input: AlertInput): Promise<ChannelResult> {
  const to = feedbackConfig().teamEmail
  if (!to || !resendConfigured()) return { channel: "email", outcome: "not_configured" }
  const base = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "")
  const result = await sendEmailReply({
    to,
    subject: title,
    text: [body, "", base ? `Acknowledge it here: ${base}/feedback` : "Acknowledge it in the OS under Feedback."].join("\n"),
    timeoutMs: TIMEOUT_MS - 500,
    // One per incident and attempt, so a retried request cannot send the same attempt twice.
    idempotencyKey: `safety-${input.code}-${input.stage}-${Math.floor(Date.now() / 60_000)}`,
  })
  return { channel: "email", outcome: result.ok ? "accepted" : "failed" }
}

async function byPush(title: string, body: string, code: string): Promise<ChannelResult> {
  if (!pushConfig()) return { channel: "push", outcome: "not_configured" }
  const accepted = await sendPushToAdmin({ title, body, href: "/feedback", severity: "CRITICAL", groupKey: `safety:${code}` })
  return { channel: "push", outcome: accepted ? "accepted" : "failed", detail: `${accepted} device(s)` }
}

async function byWhatsApp(input: AlertInput, location: string): Promise<ChannelResult> {
  if (!input.propertyId) return { channel: "whatsapp", outcome: "no_recipient", detail: "property not known" }
  const team = await prisma.teamMember.findMany({
    where: { propertyId: input.propertyId, isActive: true },
    select: { whatsappNumber: true },
    orderBy: { createdAt: "asc" },
  })
  const numbers = [...new Set(team.map((t: { whatsappNumber: string }) => normalizePhoneNumber(t.whatsappNumber)).filter((n: string) => n.length >= 10))].slice(0, MAX_STAFF) as string[]
  if (!numbers.length) return { channel: "whatsapp", outcome: "no_recipient", detail: "no active team number for this property" }

  // The approved "ticket_assigned" template: location, issue, priority, then "Reply ACCEPT to acknowledge".
  const issue = `Urgent guest safety alert, ref ${input.code}. Open the OS now.`
  const content = `NEW TICKET\nLocation: ${location}\nIssue: ${issue}\nPriority: CRITICAL\n\nReply ACCEPT to acknowledge.`
  const sent = await Promise.all(
    numbers.map((number) =>
      within(
        sendWhatsAppMessage(number, "template", content, "ticket_assigned", "SafetyIncident", input.incidentId ?? input.code, {
          "1": location.slice(0, 60),
          "2": issue.slice(0, 100),
          "3": "CRITICAL",
        }),
        { success: false, status: "TIMEOUT" },
      ),
    ),
  )
  // Sandbox and preview sends report success without leaving the server.
  const accepted = sent.filter((s) => s.success && (s.status === "DELIVERED" || s.status === META_ACCEPTED_STATUS)).length
  const notSetUp = sent.every((s) => /SANDBOX|BLOCKED/.test(s.status))
  return {
    channel: "whatsapp",
    outcome: accepted ? "accepted" : notSetUp ? "not_configured" : "failed",
    detail: `${accepted} of ${numbers.length} staff number(s)`,
  }
}

export async function sendSafetyAlert(input: AlertInput): Promise<ChannelResult[]> {
  const { propertyName, unitName } = await placeNames(input.propertyId, input.unitId)
  const draft = safetyAlert({ code: input.code, propertyName, unitName, propertyId: input.propertyId, stage: input.stage })
  const location = [unitName, propertyName].filter(Boolean).join(" - ") || "Property not matched"
  const failed = (channel: Channel): ChannelResult => ({ channel, outcome: "failed" })

  const dashboard = within(
    recordNotification(draft, { push: false }).then((ok): ChannelResult => ({ channel: "dashboard", outcome: ok ? "accepted" : "failed" })),
    failed("dashboard"),
  )
  // The last notice only marks the case. Three attempts have already been made.
  if (input.stage === "overdue") return [await dashboard]
  return Promise.all([
    dashboard,
    within(byPush(draft.title, draft.body!, input.code), failed("push")),
    within(byEmail(draft.title, draft.body!, input), failed("email")),
    byWhatsApp(input, location).catch(() => failed("whatsapp")),
  ])
}
