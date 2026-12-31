// Running costs behind Analytics > Profit. SERVER-ONLY; callers check the admin session.

import { prisma } from "@/lib/prisma"
import { listExpenses } from "@/lib/hostex/client"
import { addDays } from "@/lib/hostex/calendar-plan"
import { istDay } from "@/lib/hostex/map"
import { CATEGORIES, HOSTEX_COSTS_FROM, NOT_COUNTED, STANDING, headFor, propertyNamed, type Cost } from "./money"

const select = { id: true, month: true, category: true, amount: true, unitIds: true, note: true, source: true } as const

/** Null when the table does not exist yet: the page then shows revenue without profit. */
export async function loadCosts(): Promise<Cost[] | null> {
  try {
    return await prisma.unitExpense.findMany({ select, orderBy: [{ month: "desc" }, { category: "asc" }, { createdAt: "asc" }] })
  } catch {
    return null
  }
}

export interface CostInput { month: string; category: string; amount: number; unitIds: string[]; note?: string }
export const isMonth = (m: unknown): m is string => typeof m === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(m)

/** Returns a message for the user, or null when saved. */
export async function addCost(input: CostInput, by: string): Promise<string | null> {
  const unitIds = Array.isArray(input.unitIds) ? [...new Set(input.unitIds.map(String))] : []
  if (!isMonth(input.month)) return "Choose a month."
  if (!(CATEGORIES as readonly string[]).includes(input.category)) return "Choose what the cost is for."
  if (typeof input.amount !== "number" || !(input.amount > 0) || input.amount > 1e8) return "Enter the amount in rupees."
  if (!unitIds.length || (await prisma.unit.count({ where: { id: { in: unitIds } } })) !== unitIds.length) return "Choose at least one unit."
  await prisma.unitExpense.create({ data: { month: input.month, category: input.category, amount: Math.round(input.amount * 100) / 100, unitIds, note: String(input.note ?? "").trim().slice(0, 200) || null, createdBy: by } })
  return null
}

/** Moves a Hostex expense to another head, for entries whose note does not say what they are. The amount stays Hostex's. */
export async function setHead(id: string, category: string): Promise<string | null> {
  if (![...CATEGORIES, NOT_COUNTED].includes(category as never)) return "Choose what the cost is for."
  const { count } = await prisma.unitExpense.updateMany({ where: { id: String(id), source: "hostex", unitIds: { isEmpty: false } }, data: { category, fixedCategory: category } })
  return count ? null : "Reload the page and try again."
}

/** Costs from Hostex are changed in Hostex: removing one here would only bring it back. */
export async function removeCost(id: string): Promise<void> {
  await prisma.unitExpense.deleteMany({ where: { id: String(id), source: { not: "hostex" } } })
}

/** Copies the costs that are the same every month from the month before. Refuses when the month already has any of them. */
export async function copyStanding(month: string, by: string): Promise<{ copied: number } | { error: string }> {
  if (!isMonth(month)) return { error: "Choose a month." }
  const [y, m] = month.split("-").map(Number)
  const before = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`
  const category = { in: STANDING }
  if (await prisma.unitExpense.count({ where: { month, category } })) return { error: "This month already has some of these costs. Add the rest one by one." }
  const rows = await prisma.unitExpense.findMany({ where: { month: before, category }, select })
  if (!rows.length) return { error: "The month before has no such costs to copy." }
  await prisma.unitExpense.createMany({ data: rows.map((r) => ({ month, category: r.category, amount: r.amount, unitIds: r.unitIds, note: r.note, source: "copied", createdBy: by })) })
  return { copied: rows.length }
}

/**
 * Copies one month's expenses from Hostex, replacing the copy from last time, so edits and deletions there follow.
 * READ-ONLY towards Hostex. An expense on a property goes to its unit; one that only names a property
 * ("... Common Expense") is shared by its live units, and one with neither by every live unit.
 */
export async function copyFromHostex(month: string): Promise<{ copied: number } | { error: string }> {
  if (!isMonth(month) || month < HOSTEX_COSTS_FROM) return { error: "Costs for this month come from the accounts." }
  // Never two sources for one month.
  if (await prisma.unitExpense.count({ where: { month, source: "accounts" } })) return { error: "Costs for this month come from the accounts." }
  const end = addDays(addDays(month + "-01", 32).slice(0, 8) + "01", -1)
  const expenses = await listExpenses(month + "-01", end)
  const [units, seen] = await Promise.all([
    prisma.unit.findMany({ where: { hostexPropertyId: { not: null } }, select: { id: true, hostexPropertyId: true, propertyId: true, property: { select: { name: true } } } }),
    prisma.hostexCalendarDay.groupBy({ by: ["hostexPropertyId"], where: { fetchedAt: { gte: new Date(Date.now() - 3 * 86_400_000) } } }),
  ])
  const live = units.filter((u) => seen.some((x) => x.hostexPropertyId === u.hostexPropertyId))
  const everyone = live.length ? live : units
  const properties = [...new Map(units.map((u) => [u.propertyId, { id: u.propertyId, name: u.property.name }])).values()]
  const sharedBy = (item: string | null) => {
    const property = propertyNamed(item, properties)
    const own = everyone.filter((u) => u.propertyId === property)
    return (own.length ? own : everyone).map((u) => u.id)
  }
  // Heads an admin chose stay, even though the rows are replaced.
  const fixed = new Map((await prisma.unitExpense.findMany({ where: { id: { in: expenses.map((t) => `hostex-${t.id}`) }, fixedCategory: { not: null } }, select: { id: true, fixedCategory: true } })).map((r) => [r.id, r.fixedCategory]))
  const data = expenses.filter((t) => t.direction === "expense" && Number(t.amount) > 0).map((t) => {
    const unit = t.property_id === null || t.property_id === undefined ? undefined : units.find((u) => u.hostexPropertyId === Number(t.property_id))
    const unlinked = Boolean(t.property_id) && !unit
    const foreign = Boolean(t.currency) && t.currency !== "INR"
    const note = [t.item_name, t.note, unlinked ? "property not linked in the OS" : "", foreign ? t.currency : ""].map((x) => String(x ?? "").trim()).filter(Boolean).join(" · ").slice(0, 200)
    const fixedCategory = fixed.get(`hostex-${t.id}`) ?? null
    return { id: `hostex-${t.id}`, month, category: unlinked || foreign ? NOT_COUNTED : fixedCategory ?? headFor(t.item_name, t.note), fixedCategory, amount: Number(t.amount), unitIds: unit ? [unit.id] : unlinked ? [] : sharedBy(t.item_name), note: note || null, source: "hostex", createdBy: "Hostex" }
  })
  await prisma.$transaction([prisma.unitExpense.deleteMany({ where: { OR: [{ month, source: "hostex" }, { id: { in: data.map((d) => d.id) } }] } }), prisma.unitExpense.createMany({ data })])
  return { copied: data.length }
}

/** This month, and last month too while late bills are still being entered. Never throws. */
export async function copyRecentFromHostex(now = new Date()): Promise<{ ok: boolean }> {
  const month = istDay(now).slice(0, 7)
  const last = addDays(month + "-01", -1).slice(0, 7)
  let ok = true
  for (const m of [last, month].filter((x) => x >= HOSTEX_COSTS_FROM)) {
    try {
      await copyFromHostex(m)
    } catch (e) {
      ok = false
      console.error("[analytics] Hostex costs:", (e as { code?: unknown } | null)?.code ?? "", e instanceof Error ? e.message.slice(0, 300) : e)
    }
  }
  return { ok }
}
