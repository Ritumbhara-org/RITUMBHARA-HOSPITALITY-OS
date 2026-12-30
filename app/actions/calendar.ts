"use server"

import { requireAdmin } from "@/lib/auth/guard"
import { hostexConfigured } from "@/lib/hostex/client"
import { CalendarEditError, applyEdit, calendarEditEnabled, channelPrices, checkBatch, previewEdit, type ApplyResult, type BatchLine, type ChannelPrice } from "@/lib/hostex/calendar-edit"
import { loadCalendar, refreshRange, type CalendarView } from "@/lib/hostex/calendar-live"
import { addDays, isDate, type EditInput, type Plan } from "@/lib/hostex/calendar-plan"

type Result<T> = { ok: true; data: T } | { ok: false; error: string }

const MAX_VIEW_DAYS = 31
const FRESH_MS = 60_000

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (e) {
    if (e instanceof CalendarEditError) return { ok: false, error: e.message }
    console.error("[calendar]", e instanceof Error ? e.message : e)
    return { ok: false, error: "Hostex or the database didn't answer. Nothing more was done; check the calendar before trying again." }
  }
}

function checkRange(start: string, end: string) {
  if (!isDate(start) || !isDate(end) || end < start || end > addDays(start, MAX_VIEW_DAYS)) throw new CalendarEditError("Pick valid dates.")
}

/** The nights on screen. With refresh, they are first copied again from Hostex unless that was done in the last minute. */
export async function getCalendarAction(start: string, end: string, refresh: boolean): Promise<Result<CalendarView>> {
  await requireAdmin()
  return run(async () => {
    checkRange(start, end)
    const view = await loadCalendar(start, end)
    if (!refresh || !hostexConfigured()) return view
    if (view.copiedAt && Date.now() - new Date(view.copiedAt).getTime() < FRESH_MS) return view
    await refreshRange(start, end)
    return loadCalendar(start, end)
  })
}

export async function channelPricesAction(unitIds: string[], start: string, end: string): Promise<Result<ChannelPrice[]>> {
  await requireAdmin()
  return run(() => channelPrices(unitIds, start, end))
}

export async function previewEditAction(edit: EditInput): Promise<Result<{ plan: Plan; hash: string }>> {
  await requireAdmin()
  return run(() => {
    if (!calendarEditEnabled()) throw new CalendarEditError("Editing is turned off.")
    return previewEdit(edit)
  })
}

export async function applyEditAction(edit: EditInput, hash: string, batchId: string): Promise<Result<ApplyResult>> {
  const session = await requireAdmin()
  return run(() => applyEdit(edit, hash, batchId, session.u))
}

export async function checkBatchAction(batchId: string): Promise<Result<BatchLine[]>> {
  await requireAdmin()
  return run(() => checkBatch(batchId))
}
