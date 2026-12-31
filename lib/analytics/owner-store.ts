// Asset owners, their terms and what was paid to them. SERVER-ONLY; callers check the admin session.

import { prisma } from "@/lib/prisma"
import { isDate } from "@/lib/hostex/calendar-plan"
import { OWNERS_FROM, type Owner, type OwnerMonth, type Payment, type Statement } from "./owners"

/** Null when the tables do not exist yet. */
export async function loadOwners(): Promise<{ owners: Owner[]; payments: Payment[] } | null> {
  try {
    const [owners, payments] = await Promise.all([prisma.assetOwner.findMany({ orderBy: { name: "asc" } }), prisma.ownerPayment.findMany()])
    return {
      owners: owners.map((o) => ({ id: o.id, name: o.name, unitIds: o.unitIds, feePercent: o.feePercent, feeBase: o.feeBase as Owner["feeBase"], tdsPercent: o.tdsPercent })),
      payments: payments.map((p) => ({ ownerId: p.ownerId, month: p.month, amount: p.amount, paidOn: p.paidOn, statement: p.statement as unknown as Statement })),
    }
  } catch {
    return null
  }
}

export type OwnerInput = Omit<Owner, "id"> & { id?: string }
const percent = (n: unknown) => typeof n === "number" && n >= 0 && n <= 100

/** Returns a message for the user, or null when saved. Paid months keep the terms they were paid on. */
export async function saveOwner(input: OwnerInput, by: string): Promise<string | null> {
  const name = String(input.name ?? "").trim().slice(0, 120)
  const unitIds = Array.isArray(input.unitIds) ? [...new Set(input.unitIds.map(String))] : []
  if (!name) return "Enter the owner's name."
  if (!unitIds.length || (await prisma.unit.count({ where: { id: { in: unitIds } } })) !== unitIds.length) return "Choose at least one unit."
  if (!["PROFIT", "REVENUE", "COMPANY"].includes(input.feeBase)) return "Choose how your share is worked out."
  if (!percent(input.feePercent) || !percent(input.tdsPercent)) return "Percentages go from 0 to 100."
  // One owner per unit, or the same money would be paid out twice.
  if (await prisma.assetOwner.count({ where: { unitIds: { hasSome: unitIds }, ...(input.id ? { id: { not: String(input.id) } } : {}) } })) return "One of these units already belongs to another owner."
  const data = { name, unitIds, feeBase: input.feeBase, feePercent: input.feePercent, tdsPercent: input.tdsPercent, updatedBy: by }
  if (input.id) await prisma.assetOwner.update({ where: { id: String(input.id) }, data })
  else await prisma.assetOwner.create({ data })
  return null
}

export interface PaymentInput { ownerId: string; month: string; amount: number; paidOn: string; /** The amount due the person saw. */ due: number }

/** Records a payment made outside the OS (no money moves here) and freezes the month's figures. */
export async function recordPayment(input: PaymentInput, current: OwnerMonth | undefined, by: string): Promise<string | null> {
  if (!current || current.month < OWNERS_FROM) return "Reload the page and try again."
  if (current.partial) return "This month is not over yet."
  if (current.payment) return "This month is already marked as paid."
  // A later settled month already counted this one as unpaid.
  if (await prisma.ownerPayment.count({ where: { ownerId: current.ownerId, month: { gt: current.month } } })) return "A later month is already paid, and it included this one."
  if (Math.abs(current.due - input.due) > 1) return "The figures changed while you were looking. Reload and check them again."
  if (typeof input.amount !== "number" || !(input.amount > 0) || input.amount > current.due + 1) return "Enter the amount paid, up to the amount due."
  if (!isDate(input.paidOn)) return "Choose the date it was paid."
  const { units, gross, commission, uncertain, refunds, revenue, costs, expenses, profit, fee, share, carried, tds, payable, unpaidBefore, due, carryNext } = current
  const statement: Statement = { units, gross, commission, uncertain, refunds, revenue, costs, expenses, profit, fee, share, carried, tds, payable, unpaidBefore, due, carryNext }
  await prisma.ownerPayment.create({ data: { ownerId: current.ownerId, month: current.month, amount: Math.round(input.amount * 100) / 100, paidOn: input.paidOn, statement: statement as object, createdBy: by } })
  return null
}

export async function undoPayment(ownerId: string, month: string): Promise<string | null> {
  // A later paid month was worked out from this one.
  if (await prisma.ownerPayment.count({ where: { ownerId: String(ownerId), month: { gt: String(month) } } })) return "A later month is already paid. Undo that one first."
  await prisma.ownerPayment.deleteMany({ where: { ownerId: String(ownerId), month: String(month) } })
  return null
}
