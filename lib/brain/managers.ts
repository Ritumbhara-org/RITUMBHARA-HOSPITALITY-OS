// The number a booked guest gets when the brain has no answer. One per property, kept in the database, never in code.
// SERVER-ONLY; callers check the admin session.

import { prisma } from "@/lib/prisma"
import { normalizePhoneNumber } from "@/lib/utils/phone"

export interface Manager { propertyId: string; property: string; units: number; phone: string | null }

/** Null when none is saved, or the table is missing: then the guest is left for the team, as before. */
export async function managerPhone(propertyId: string): Promise<string | null> {
  try {
    return (await prisma.propertyManagerPhone.findUnique({ where: { propertyId } }))?.phone ?? null
  } catch (e) {
    console.error("[brain] manager phone:", (e as { code?: string } | null)?.code ?? (e as Error)?.name)
    return null
  }
}

/** Every property, also those without a number, so a gap is seen before a guest meets it. Null: table not created yet. */
export async function loadManagers(): Promise<Manager[] | null> {
  try {
    const [properties, phones] = await Promise.all([
      prisma.property.findMany({ select: { id: true, name: true, _count: { select: { units: true } } }, orderBy: { name: "asc" } }),
      prisma.propertyManagerPhone.findMany(),
    ])
    const by = new Map(phones.map((p) => [p.propertyId, p.phone]))
    return properties.filter((p) => p._count.units > 0).map((p) => ({ propertyId: p.id, property: p.name, units: p._count.units, phone: by.get(p.id) ?? null }))
  } catch {
    return null
  }
}

/** Returns a message for the user, or null. An empty number removes it. */
export async function saveManagerPhone(propertyId: string, typed: string, by: string): Promise<string | null> {
  if (!(await prisma.property.count({ where: { id: propertyId } }))) return "Choose a property."
  if (!typed.trim()) {
    await prisma.propertyManagerPhone.deleteMany({ where: { propertyId } })
    return null
  }
  const phone = normalizePhoneNumber(typed)
  if (!/^\+\d{10,15}$/.test(phone) || (phone.startsWith("+91") && !/^\+91[6-9]\d{9}$/.test(phone))) return "Enter a full mobile number, like 98765 43210."
  await prisma.propertyManagerPhone.upsert({ where: { propertyId }, create: { propertyId, phone, updatedBy: by }, update: { phone, updatedBy: by } })
  return null
}
