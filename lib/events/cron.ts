// The scheduled automations: arrival and checkout messages, ticket deadlines, and the reminder about guests nobody has
// checked out. SERVER-ONLY. Called by /api/cron/automations. Setup and switches: docs/automations.md.
//
// Safe to call as often as you like, and twice at once: one run at a time, each message once per booking, each ticket
// escalated once. Each part runs on its own, so one failing does not stop the others. Every run is written to SyncLog.

import { Prisma } from "@prisma/client"
import { eventBus, type SlaBreachPayload } from "@/lib/events/bus"
import { DAY, HOUR, parseDay } from "@/lib/events/india-time"
import { CHECKIN_GRACE_MS, checkoutTime } from "@/lib/feedback/rules"
import { parseStartAt } from "@/lib/feedback/config"
import { staysNotCheckedOut } from "@/lib/notifications/builders"
import { recordNotification } from "@/lib/notifications/service"
import { prisma } from "@/lib/prisma"
import { sendOnce } from "@/lib/whatsapp/send-once"
import { sendCheckoutInstructions, sendPreArrival, stayMessageCheck, type StayMessageKind } from "@/lib/whatsapp/stay-messages"

type Env = Record<string, string | undefined>

const LOCK = "automations:run"
const LOCK_EXPIRES_MS = 5 * 60 * 1000 // longer than a run can last; only a crashed run leaves it behind
const TIME_BUDGET_MS = 40_000 // the rest is done by the next run, before the route's 60 seconds end

// India time. Checkout is in the morning, so its reminder is useless later in the day.
export const CHECKOUT_HOURS = { from: 7, until: 10 }
export const ARRIVAL_HOURS = { from: 10, until: 20 }
const STAY_REMINDER_HOURS = { from: 12, until: 20 }

export interface AutomationConfig {
  /** AUTOMATION_GUEST_MESSAGES=on. Otherwise the run only counts who would get a message. */
  guestMessages: boolean
  /** TICKET_ALERTS_START_AT=YYYY-MM-DD. Older tickets are never escalated. Not set or unreadable: off. */
  ticketsFrom: Date | null
}

export function automationConfig(env: Env = process.env): AutomationConfig {
  return {
    guestMessages: (env.AUTOMATION_GUEST_MESSAGES ?? "").trim().toLowerCase() === "on",
    ticketsFrom: parseStartAt(env.TICKET_ALERTS_START_AT),
  }
}

export type MessageCounts = Record<string, number>
export interface AutomationRun {
  status: "done" | "partial" | "busy" | "dry_run"
  preArrival: MessageCounts
  checkout: MessageCounts
  tickets: MessageCounts
  staysNotCheckedOut: number
  errors: string[]
}

export interface AutomationOptions {
  now?: Date
  env?: Env
  /** Counts only. Writes nothing, not even the log. */
  dryRun?: boolean
}

const within = (hour: number, w: { from: number; until: number }) => hour >= w.from && hour < w.until
const add = (counts: MessageCounts, key: string) => { counts[key] = (counts[key] ?? 0) + 1 }

export async function runAutomations(options: AutomationOptions = {}): Promise<AutomationRun> {
  const now = options.now ?? new Date()
  const dryRun = options.dryRun === true
  const config = automationConfig(options.env)
  const run: AutomationRun = { status: dryRun ? "dry_run" : "done", preArrival: {}, checkout: {}, tickets: {}, staysNotCheckedOut: 0, errors: [] }
  if (!dryRun && !(await takeLock())) return { ...run, status: "busy" }

  const startedAt = Date.now()
  const outOfTime = () => Date.now() - startedAt > TIME_BUDGET_MS
  // PARTIAL with no completedAt: the run was cut off.
  const log = dryRun ? null : await prisma.syncLog.create({ data: { source: "AUTOMATIONS", status: "PARTIAL" } }).catch(() => null)
  const part = async (name: string, work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      // Codes only: a database error can quote guest details.
      const code = (error as { code?: string })?.code ?? (error as Error)?.name ?? "error"
      console.error(`[Automations] ${name} failed:`, code)
      run.errors.push(`${name}: ${code}`)
    }
  }

  try {
    const { start, hour } = parseDay(now)
    const send = config.guestMessages && !dryRun
    // Most urgent first, in case the time runs out.
    if (within(hour, CHECKOUT_HOURS)) {
      await part("checkout", () => stayMessages("checkout", { status: "CHECKED_IN", checkOut: { gte: start, lt: new Date(start.getTime() + DAY) } }, run.checkout, send, outOfTime))
    }
    await part("tickets", () => ticketDeadlines(now, config.ticketsFrom, run.tickets, dryRun))
    if (within(hour, ARRIVAL_HOURS)) {
      await part("pre_arrival", () => stayMessages("pre_arrival", { status: "CONFIRMED", checkIn: { gte: start, lt: new Date(start.getTime() + 2 * DAY) } }, run.preArrival, send, outOfTime))
    }
    await part("stays", async () => {
      run.staysNotCheckedOut = await openStaysPastCheckout(now)
      if (dryRun || !run.staysNotCheckedOut || !within(hour, STAY_REMINDER_HOURS)) return
      const day = new Date(start.getTime() + 12 * HOUR).toISOString().slice(0, 10)
      await sendOnce(`stays_not_checked_out:${day}`, async () => ({ success: await recordNotification(staysNotCheckedOut(run.staysNotCheckedOut)) }))
    })
  } finally {
    if (!dryRun) {
      if (run.errors.length) run.status = "partial"
      const count = (c: MessageCounts, ...keys: string[]) => keys.reduce((n, k) => n + (c[k] ?? 0), 0)
      if (log) {
        await prisma.syncLog
          .update({
            where: { id: log.id },
            data: {
              completedAt: new Date(),
              status: run.errors.length ? "FAILED" : "SUCCESS",
              recordsProcessed: [run.checkout, run.preArrival, run.tickets].reduce((n, c) => n + Object.values(c).reduce((a, b) => a + b, 0), 0),
              recordsCreated: count(run.checkout, "sent") + count(run.preArrival, "sent"),
              recordsUpdated: count(run.tickets, "escalated"),
              error: run.errors.length ? run.errors.join("; ").slice(0, 2000) : null,
            },
          })
          .catch((error) => console.error("[Automations] run not logged", (error as { code?: string })?.code))
      }
      await prisma.messageClaim.deleteMany({ where: { key: LOCK } }).catch(() => {})
    }
  }
  console.log("[Automations]", JSON.stringify(run))
  return run
}

async function takeLock(): Promise<boolean> {
  await prisma.messageClaim.deleteMany({ where: { key: LOCK, createdAt: { lt: new Date(Date.now() - LOCK_EXPIRES_MS) } } })
  return (await prisma.messageClaim.createMany({ data: [{ key: LOCK }], skipDuplicates: true })).count === 1
}

async function stayMessages(kind: StayMessageKind, where: Prisma.ReservationWhereInput, counts: MessageCounts, send: boolean, outOfTime: () => boolean) {
  const bookings = await prisma.reservation.findMany({ where, orderBy: [{ checkIn: "asc" }, { id: "asc" }] })
  for (const b of bookings) {
    if (outOfTime()) {
      add(counts, "left_for_next_run")
      continue
    }
    const payload = {
      reservationId: b.id, guestId: b.guestId, propertyId: b.propertyId, status: b.status, checkIn: b.checkIn, checkOut: b.checkOut,
      externalBookingId: b.hostexReservationCode ? `hostex:${b.hostexReservationCode}` : b.intellistayReservationId || "direct",
    }
    try {
      if (send) add(counts, await (kind === "checkout" ? sendCheckoutInstructions : sendPreArrival)(payload))
      else {
        const check = await stayMessageCheck(kind, payload)
        add(counts, check.guest ? "would_send" : check.skip)
      }
    } catch (error) {
      add(counts, "failed")
      console.error(`[Automations] ${kind} failed for booking`, b.id, (error as { code?: string })?.code ?? (error as Error)?.name)
    }
  }
  if (counts.failed) throw Object.assign(new Error("some messages failed"), { code: `${counts.failed}_failed` })
}

const FINISHED = ["RESOLVED", "VERIFIED", "CLOSED"] as const

/**
 * Escalates tickets that missed a deadline and tells the team once. Two steps, so that a run that stops between them
 * loses nothing: the next one finds the escalation that has not been announced yet.
 */
async function ticketDeadlines(now: Date, from: Date | null, counts: MessageCounts, dryRun: boolean) {
  const late: Prisma.TicketWhereInput = {
    status: { notIn: [...FINISHED, "ESCALATED"] },
    OR: [{ slaDeadline: { lt: now } }, { responseSlaDeadline: { lt: now }, status: { in: ["OPEN", "TRIAGED", "ASSIGNED"] } }],
  }
  const older = await prisma.ticket.count({ where: { ...late, ...(from ? { createdAt: { lt: from } } : {}) } })
  if (older) counts.left_for_staff = older
  if (!from) return

  const tickets = await prisma.ticket.findMany({ where: { ...late, createdAt: { gte: from } }, select: { id: true, status: true }, orderBy: { slaDeadline: "asc" } })
  if (dryRun) {
    if (tickets.length) counts.would_escalate = tickets.length
    return
  }
  for (const ticket of tickets) {
    const escalated = await prisma.$transaction(async (tx) => {
      // Only if nobody has changed it since.
      const { count } = await tx.ticket.updateMany({ where: { id: ticket.id, status: ticket.status }, data: { status: "ESCALATED" } })
      if (count !== 1) return false
      await tx.ticketAuditLog.create({
        data: { ticketId: ticket.id, action: "TICKET_ESCALATED", actorId: "system", actorType: "MANAGEMENT", fromStatus: ticket.status, toStatus: "ESCALATED", notes: "Automated SLA breach escalation" },
      })
      return true
    })
    if (escalated) add(counts, "escalated")
  }

  const escalations = await prisma.ticketAuditLog.findMany({
    where: { action: "TICKET_ESCALATED", actorId: "system", createdAt: { gte: new Date(now.getTime() - DAY) }, ticket: { createdAt: { gte: from }, status: { notIn: [...FINISHED] } } },
    include: { ticket: true },
  })
  for (const { id, ticket } of escalations) {
    const told = await sendOnce(`ticket_escalated:${id}`, () =>
      eventBus.emit<SlaBreachPayload>("SLA_BREACHED", {
        ticketId: ticket.id, description: ticket.description, priority: ticket.priority,
        assignedToId: ticket.assignedToId, unitId: ticket.unitId, slaDeadline: ticket.slaDeadline,
      }),
    )
    if (told) add(counts, "announced")
  }
}

/** Stays still marked checked in well after their checkout time. Nobody is checked out here: staff confirm that. */
async function openStaysPastCheckout(now: Date): Promise<number> {
  const stays = await prisma.reservation.findMany({ where: { status: "CHECKED_IN", checkOut: { lt: now } }, select: { checkOut: true } })
  return stays.filter((s) => checkoutTime(s.checkOut).getTime() + CHECKIN_GRACE_MS < now.getTime()).length
}
