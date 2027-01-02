// What each admin notification says. Pure functions: no database, no network, easy to test.
// Each returns the fields notifyAdmin() stores. href is always a page inside the OS.

import { CHANNELS, type InboxChannelId } from "@/lib/inbox/channels"

export type NotificationSeverity = "INFO" | "ACTION" | "CRITICAL"

export interface NotificationDraft {
  type: string
  severity: NotificationSeverity
  title: string
  body?: string
  href?: string
  /** Unread notifications with the same key collapse into one row (count goes up). */
  groupKey?: string
  propertyId?: string | null
}

const SEVERITY_RANK: Record<NotificationSeverity, number> = { INFO: 0, ACTION: 1, CRITICAL: 2 }

export function higherSeverity(a: string, b: string): NotificationSeverity {
  const ra = SEVERITY_RANK[a as NotificationSeverity] ?? 0
  const rb = SEVERITY_RANK[b as NotificationSeverity] ?? 0
  return (rb > ra ? b : a) as NotificationSeverity
}

export function clip(text: string | null | undefined, max: number): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim()
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t
}

/** Only paths inside the OS are allowed as a notification link. */
export function safeHref(href: string | null | undefined): string | null {
  if (!href || !href.startsWith("/") || href.startsWith("//") || href.startsWith("/\\") || /[\u0000-\u001f\\]/.test(href)) return null
  return href.slice(0, 300)
}

function digits(phone: string): string {
  return phone.replace(/\D/g, "")
}

function shortPhone(phone: string): string {
  return phone.replace(/^whatsapp:/i, "").trim()
}

function day(d: Date): string {
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })
}

export const whatsappGroupKey = (phone: string) => `wa:${digits(shortPhone(phone))}`

/** A guest, lead or unknown number wrote on WhatsApp (staff commands like ACCEPT are not included). */
export function whatsappMessage(input: { from: string; text: string }): NotificationDraft {
  const phone = shortPhone(input.from)
  return {
    type: "WHATSAPP_MESSAGE",
    severity: "ACTION",
    title: `New WhatsApp message · ${phone}`,
    body: clip(input.text, 200) || "(media message)",
    href: "/inbox",
    groupKey: whatsappGroupKey(input.from),
  }
}

/** A guest message arrived by email from an OTA (Airbnb, Booking.com, Agoda...) or plain email. */
export function otaMessage(input: { channel: InboxChannelId; guestName?: string | null; body: string; conversationId: string; propertyId?: string | null }): NotificationDraft {
  const label = CHANNELS[input.channel]?.label ?? "Email"
  const who = input.guestName?.trim() || "a guest"
  return {
    type: "OTA_MESSAGE",
    severity: "ACTION",
    title: `New ${label} message from ${who}`,
    body: clip(input.body, 200),
    href: "/inbox",
    groupKey: `inbox:${input.conversationId}`,
    propertyId: input.propertyId ?? null,
  }
}

export interface BookingFacts {
  guestName: string
  unitName: string
  propertyName?: string | null
  checkIn: Date
  checkOut: Date
  source: string
  totalAmount?: number | null
  propertyId?: string | null
}

function bookingLine(b: BookingFacts): string {
  const parts = [`${day(b.checkIn)} → ${day(b.checkOut)}`, b.source]
  if (b.totalAmount && b.totalAmount > 0) parts.push(`₹${Math.round(b.totalAmount).toLocaleString("en-IN")}`)
  return parts.filter(Boolean).join(" · ")
}

export function bookingCreated(b: BookingFacts): NotificationDraft {
  return {
    type: "BOOKING_CREATED",
    severity: "INFO",
    title: `New booking · ${b.guestName} · ${b.unitName}`,
    body: bookingLine(b),
    href: "/reservations",
    propertyId: b.propertyId ?? null,
  }
}

export function bookingCancelled(b: BookingFacts): NotificationDraft {
  return {
    type: "BOOKING_CANCELLED",
    severity: "ACTION",
    title: `Booking cancelled · ${b.guestName} · ${b.unitName}`,
    body: bookingLine(b),
    href: "/reservations",
    propertyId: b.propertyId ?? null,
  }
}

export function ticketCreated(t: { ticketId: string; description: string; priority: string; category?: string | null; subcategory?: string | null; unitName?: string | null; propertyId?: string | null }): NotificationDraft {
  const urgent = t.priority === "CRITICAL" || t.priority === "URGENT"
  const where = t.unitName ? ` · ${t.unitName}` : ""
  return {
    type: "TICKET_CREATED",
    severity: urgent ? "CRITICAL" : "ACTION",
    title: t.subcategory?.startsWith("EMERGENCY")
      ? `${t.subcategory === "EMERGENCY_UNVERIFIED" ? "UNVERIFIED emergency" : "Emergency"}${where}`
      : `New guest request${where} · ${t.priority.toLowerCase()} priority`,
    body: clip(t.description, 200),
    href: "/operations",
    groupKey: `ticket:${t.ticketId}`,
    propertyId: t.propertyId ?? null,
  }
}

export function slaBreached(t: { ticketId: string; description: string; priority: string; unitName?: string | null }): NotificationDraft {
  return {
    type: "SLA_BREACHED",
    severity: "CRITICAL",
    title: `SLA missed${t.unitName ? ` · ${t.unitName}` : ""} · ${t.priority.toLowerCase()} priority`,
    body: clip(t.description, 200),
    href: "/operations",
    groupKey: `sla:${t.ticketId}`,
  }
}

/** Guests whose checkout time has passed but whom nobody has checked out in the OS. At most once a day (lib/events/cron.ts). */
export function staysNotCheckedOut(count: number): NotificationDraft {
  return {
    type: "STAYS_NOT_CHECKED_OUT",
    severity: "ACTION",
    title: `${count} ${count === 1 ? "stay is" : "stays are"} past checkout and still checked in`,
    body: "Confirm which guests have left.",
    href: "/operations/backlog",
    groupKey: "stays-not-checked-out",
  }
}

/** A cleaning task nobody can be given: the property has no active housekeeper. Sent once per task. */
export function housekeepingUnassigned(t: { taskId: string; unitName: string; propertyName: string; propertyId: string }): NotificationDraft {
  return {
    type: "HOUSEKEEPING_UNASSIGNED",
    severity: "ACTION",
    title: `Cleaning needs a housekeeper · ${t.unitName}`,
    body: `${t.propertyName} has no active housekeeper. Assign the task in Operations, or add one on the Team page.`,
    href: "/operations",
    groupKey: `housekeeping-unassigned:${t.taskId}`,
    propertyId: t.propertyId,
  }
}

export const overdueGroupKey = (taskId: string) => `housekeeping-overdue:${taskId}`

/** A cleaning task is past its deadline. Sent once per deadline (lib/housekeeping/overdue-alerts.ts). */
export function housekeepingOverdue(t: { taskId: string; unitName: string; propertyName: string; propertyId: string; dueAt: Date; started: boolean; assigneeName?: string | null }): NotificationDraft {
  const due = t.dueAt.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
  return {
    type: "HOUSEKEEPING_OVERDUE",
    severity: "ACTION",
    title: `Cleaning overdue · ${t.unitName}`,
    body: `${t.propertyName}. Due ${due}. ${t.started ? "Started, not finished" : "Not started"}. ${t.assigneeName ? `Assigned to ${t.assigneeName}` : "Nobody assigned"}.`,
    href: `/operations?ticket=${encodeURIComponent(t.taskId)}`,
    groupKey: overdueGroupKey(t.taskId),
    propertyId: t.propertyId,
  }
}

export function pointsRedeemed(p: { guestName?: string | null; pointsRedeemed: number; rupeeDiscount: number }): NotificationDraft {
  return {
    type: "POINTS_REDEEMED",
    severity: "ACTION",
    title: `Points redeemed${p.guestName ? ` · ${p.guestName}` : ""}`,
    body: `${p.pointsRedeemed} points for ₹${Math.round(p.rupeeDiscount).toLocaleString("en-IN")} off. Deduct it from the walk-in bill.`,
    href: "/operations",
  }
}

export function agreementSigned(a: { guestName: string; bookingId: string }): NotificationDraft {
  return {
    type: "LONG_STAY_SIGNED",
    severity: "INFO",
    title: `Long stay agreement signed · ${a.guestName}`,
    body: "The guest signed. The signed copy is on the booking.",
    href: "/long-stay",
    groupKey: `signed:${a.bookingId}`,
  }
}

export function syncFailed(error: string | null | undefined): NotificationDraft {
  return {
    type: "SYNC_FAILED",
    severity: "CRITICAL",
    title: "Booking sync failed",
    body: clip(error, 200) || "New bookings may be missing until the sync works again.",
    href: "/reservations",
    groupKey: "sync-failed",
  }
}

/** A monthly SEO or UX website audit did not finish, or its results could not be saved. */
export function auditFailed(a: { agent: string; month: string; error: string }): NotificationDraft {
  return {
    type: "AUDIT_FAILED",
    severity: "ACTION",
    title: `Monthly ${a.agent} audit failed (${a.month})`,
    body: clip(a.error, 250),
    href: a.agent === "UX" ? "/ux-audit" : "/seo-audit",
    groupKey: `audit-failed:${a.agent}:${a.month}`,
  }
}

/** A complaint raised from post-stay feedback. No guest name or phone in the alert. */
export function complaintFeedback(t: { ticketId: string; priority: string; summary?: string | null; propertyName: string; propertyId?: string | null }): NotificationDraft {
  return {
    type: "FEEDBACK_COMPLAINT",
    severity: t.priority === "CRITICAL" ? "CRITICAL" : "ACTION",
    title: `Guest complaint · ${t.propertyName} · ${t.priority.toLowerCase()} priority`,
    body: clip(t.summary, 200) || "Open the ticket for details.",
    href: `/operations?ticket=${encodeURIComponent(t.ticketId)}`,
    groupKey: `ticket:${t.ticketId}`,
    propertyId: t.propertyId ?? null,
  }
}

export function feedbackNeedsReview(t: { feedbackId: string; propertyName: string; propertyId?: string | null }): NotificationDraft {
  return {
    type: "FEEDBACK_REVIEW",
    severity: "ACTION",
    title: `Feedback to review · ${t.propertyName}`,
    body: "Check who sent it and what it says before acting.",
    href: `/feedback?id=${encodeURIComponent(t.feedbackId)}`,
    groupKey: `feedback-review:${t.feedbackId}`,
    propertyId: t.propertyId ?? null,
  }
}

/** The daily reading of new chats found facts for the unit brains. */
export function brainLearned(t: { facts: number; units: string[]; day: string }): NotificationDraft {
  return {
    type: "BRAIN_LEARNED",
    severity: "ACTION",
    title: `${t.facts} new ${t.facts === 1 ? "fact" : "facts"} for the AI Brain`,
    body: clip(`From yesterday's chats: ${t.units.join(", ")}. Approve or reject ${t.facts === 1 ? "it" : "them"}.`, 200),
    href: "/brains",
    groupKey: `brain-learned:${t.day}`,
    propertyId: null,
  }
}

/** A WhatsApp message that could belong to more than one stay. It is added to none. */
export function feedbackStayUnclear(t: { messageSid: string; urgent: boolean }): NotificationDraft {
  return {
    type: "FEEDBACK_REVIEW",
    severity: t.urgent ? "CRITICAL" : "ACTION",
    title: t.urgent ? "Urgent guest message: which stay?" : "Guest message: which stay?",
    body: "Read it in the Inbox and follow up. It was not added to any stay.",
    href: "/inbox",
    groupKey: `feedback-unclear:${t.messageSid}`,
    propertyId: null,
  }
}

export function complaintTicketFailed(t: { feedbackId: string; propertyId?: string | null }): NotificationDraft {
  return {
    type: "FEEDBACK_TICKET_FAILED",
    severity: "CRITICAL",
    title: "A complaint ticket could not be created",
    body: "Open the feedback and raise it by hand.",
    href: `/feedback?id=${encodeURIComponent(t.feedbackId)}`,
    groupKey: `feedback-ticket:${t.feedbackId}`,
    propertyId: t.propertyId ?? null,
  }
}

export function guestMessageNotSaved(t: { eventId: string }): NotificationDraft {
  return {
    type: "FEEDBACK_SAVE_FAILED",
    severity: "CRITICAL",
    title: "A guest's feedback message could not be saved",
    body: "Read it in the Inbox and follow up.",
    href: "/inbox",
    groupKey: `feedback-save:${t.eventId}`,
    propertyId: null,
  }
}

export function complaintEmailFailed(t: { ticketId: string; propertyId?: string | null }): NotificationDraft {
  return {
    type: "FEEDBACK_EMAIL_FAILED",
    severity: "CRITICAL",
    title: "Complaint email could not be sent",
    body: "Check the email settings. The ticket is on the Operations board.",
    href: `/operations?ticket=${encodeURIComponent(t.ticketId)}`,
    groupKey: `feedback-email:${t.ticketId}`,
    propertyId: t.propertyId ?? null,
  }
}

export type SafetyStage = "first" | "retry" | `repeat${number}` | "overdue"

/** Property, room and a reference only: nothing about the guest or what they wrote. */
export function safetyAlert(t: { code: string; propertyName: string | null; unitName: string | null; propertyId: string | null; stage: SafetyStage }): NotificationDraft {
  const where = [t.propertyName ?? "property not matched", t.unitName].filter(Boolean).join(" · ")
  const head = t.stage === "overdue" ? "OVERDUE, not acknowledged" : t.stage === "first" || t.stage === "retry" ? "URGENT guest safety alert" : "URGENT, still not acknowledged"
  return {
    type: "SAFETY_ALERT",
    severity: "CRITICAL",
    title: `${head} · ${where}`,
    body: `Ref ${t.code}. Open Ritumbhara OS, read it and acknowledge.`,
    href: "/feedback",
    groupKey: `safety:${t.code}`,
    propertyId: t.propertyId,
  }
}

/** A message waiting on the Needs review list. No message text. */
export function guestMessageReview(t: { messageId: string; reason: string; propertyId?: string | null }): NotificationDraft {
  return {
    type: "GUEST_MESSAGE_REVIEW",
    severity: "ACTION",
    title: `Guest message needs review · ${t.reason}`,
    body: "Open Feedback, Needs review.",
    href: "/feedback",
    groupKey: `guest-message:${t.messageId}`,
    propertyId: t.propertyId ?? null,
  }
}
