"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/guard"
import { backfillPage, type BackfillStep } from "@/lib/analytics/facts"
import { addCost, copyRecentFromHostex, copyStanding, removeCost, setHead, type CostInput } from "@/lib/analytics/expenses"
import { saveFixed, stopFixed, type FixedInput } from "@/lib/analytics/fixed-store"
import { recordPayment, saveOwner, undoPayment, type OwnerInput, type PaymentInput } from "@/lib/analytics/owner-store"
import { ownerReport } from "@/lib/analytics/report"
import { hostexConfigured } from "@/lib/hostex/client"

/** One page of the one-time copy of commission and booking dates from Hostex. The browser calls it until next is null. */
export async function backfillFactsAction(offset: number): Promise<({ ok: true } & BackfillStep) | { ok: false; error: string }> {
  await requireAdmin()
  if (!hostexConfigured()) return { ok: false, error: "Hostex is not connected." }
  if (!Number.isInteger(offset) || offset < 0 || offset % 100 !== 0) return { ok: false, error: "Reload the page and try again." }
  try {
    return { ok: true, ...(await backfillPage(offset)) }
  } catch (e) {
    console.error("[analytics] backfill:", e instanceof Error ? e.message.slice(0, 300) : e)
    return { ok: false, error: "Couldn't copy from Hostex. Try again: it carries on safely." }
  }
}

type Done = { ok: true } | { ok: false; error: string }
const FAILED = "Couldn't save. Try again."
const log = (e: unknown) => console.error("[analytics] costs:", e instanceof Error ? e.message.slice(0, 300) : e)

export async function addCostAction(input: CostInput): Promise<Done> {
  const session = await requireAdmin()
  try {
    const error = await addCost(input, session.u)
    if (error) return { ok: false, error }
    revalidatePath("/analytics")
    return { ok: true }
  } catch (e) { log(e); return { ok: false, error: FAILED } }
}

export async function removeCostAction(id: string): Promise<Done> {
  await requireAdmin()
  try {
    await removeCost(id)
    revalidatePath("/analytics")
    return { ok: true }
  } catch (e) { log(e); return { ok: false, error: FAILED } }
}

export async function copyStandingAction(month: string): Promise<Done> {
  const session = await requireAdmin()
  try {
    const r = await copyStanding(month, session.u)
    if ("error" in r) return { ok: false, error: r.error }
    revalidatePath("/analytics")
    return { ok: true }
  } catch (e) { log(e); return { ok: false, error: FAILED } }
}

async function attempt(work: () => Promise<string | null>): Promise<Done> {
  try {
    const error = await work()
    if (error) return { ok: false, error }
    revalidatePath("/analytics")
    return { ok: true }
  } catch (e) { log(e); return { ok: false, error: FAILED } }
}

export async function setHeadAction(id: string, category: string): Promise<Done> {
  await requireAdmin()
  return attempt(() => setHead(id, category))
}

export async function saveFixedAction(input: FixedInput): Promise<Done> {
  const session = await requireAdmin()
  return attempt(() => saveFixed(input, session.u))
}

export async function stopFixedAction(id: string): Promise<Done> {
  await requireAdmin()
  return attempt(() => stopFixed(id))
}

export async function saveOwnerAction(input: OwnerInput): Promise<Done> {
  const session = await requireAdmin()
  return attempt(() => saveOwner(input, session.u))
}

/** Only a record: no money moves. The figures are worked out again here, never taken from the browser. */
export async function recordPaymentAction(input: PaymentInput): Promise<Done> {
  const session = await requireAdmin()
  return attempt(async () => recordPayment(input, (await ownerReport())?.months.find((m) => m.ownerId === input.ownerId && m.month === input.month), session.u))
}

export async function undoPaymentAction(ownerId: string, month: string): Promise<Done> {
  await requireAdmin()
  return attempt(() => undoPayment(ownerId, month))
}

/** Brings in the newest expenses from Hostex. The Profit tab calls it once when opened. */
export async function refreshHostexCostsAction(): Promise<Done> {
  await requireAdmin()
  if (!hostexConfigured()) return { ok: false, error: "Hostex is not connected." }
  const { ok } = await copyRecentFromHostex()
  revalidatePath("/analytics")
  return ok ? { ok: true } : { ok: false, error: "Couldn't read costs from Hostex. Showing the last copy." }
}
