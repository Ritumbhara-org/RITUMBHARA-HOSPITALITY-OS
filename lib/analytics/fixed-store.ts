// Saving the costs that repeat every month. SERVER-ONLY; callers check the admin session.

import { prisma } from "@/lib/prisma"
import { istDay } from "@/lib/hostex/map"
import { isMonth } from "./expenses"
import { nextMonth, type FixedCost } from "./fixed"
import { CATEGORIES, HOSTEX_COSTS_FROM } from "./money"

/** Null when the table does not exist yet: everything else still works. */
export async function loadFixed(): Promise<FixedCost[] | null> {
  try {
    return await prisma.fixedCost.findMany({ select: { id: true, category: true, amount: true, unitIds: true, from: true, until: true, note: true }, orderBy: [{ from: "asc" }, { category: "asc" }, { createdAt: "asc" }] })
  } catch {
    return null
  }
}

export interface FixedInput { id?: string; category: string; amount: number; unitIds: string[]; from: string; note?: string }

/** A change made from a later month ends the old amount the month before, so earlier months keep it. */
export async function saveFixed(input: FixedInput, by: string): Promise<string | null> {
  const unitIds = Array.isArray(input.unitIds) ? [...new Set(input.unitIds.map(String))] : []
  if (!(CATEGORIES as readonly string[]).includes(input.category)) return "Choose what the cost is for."
  if (typeof input.amount !== "number" || !(input.amount > 0) || input.amount > 1e8) return "Enter the amount in rupees."
  if (!unitIds.length || (await prisma.unit.count({ where: { id: { in: unitIds } } })) !== unitIds.length) return "Choose at least one unit."
  if (!isMonth(input.from) || input.from < HOSTEX_COSTS_FROM) return "Choose a month."
  const data = { category: input.category, amount: Math.round(input.amount * 100) / 100, unitIds, from: input.from, note: String(input.note ?? "").trim().slice(0, 200) || null, createdBy: by }
  if (!input.id) {
    await prisma.fixedCost.create({ data })
    return null
  }
  const old = await prisma.fixedCost.findUnique({ where: { id: String(input.id) } })
  if (!old || (old.until !== null && old.until < input.from)) return "Reload the page and try again."
  if (input.from <= old.from) await prisma.fixedCost.update({ where: { id: old.id }, data: { ...data, from: old.from } })
  else await prisma.$transaction([prisma.fixedCost.update({ where: { id: old.id }, data: { until: nextMonth(input.from, -1) } }), prisma.fixedCost.create({ data: { ...data, until: old.until } })])
  return null
}

/** Stops it after the current month. One that has not started yet is removed. */
export async function stopFixed(id: string, now = new Date()): Promise<string | null> {
  const month = istDay(now).slice(0, 7)
  const old = await prisma.fixedCost.findUnique({ where: { id: String(id) } })
  if (!old) return "Reload the page and try again."
  if (old.from > month) await prisma.fixedCost.delete({ where: { id: old.id } })
  else await prisma.fixedCost.update({ where: { id: old.id }, data: { until: month } })
  return null
}
