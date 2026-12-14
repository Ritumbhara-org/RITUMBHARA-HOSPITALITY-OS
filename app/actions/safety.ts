"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/guard"
import { acknowledge, resolve } from "@/lib/safety/incidents"
import { attachMessage, dismissMessage } from "@/lib/safety/review"

type ActionResult = { ok: true } | { ok: false; error: string }

// The dashboard has one admin sign-in, so staff also give their own name. Both are recorded.
const actorName = (typed: string, login: string) => {
  const name = String(typed || "").trim().slice(0, 80)
  return name ? `${name} (${login})` : null
}

const NEEDS_NAME: ActionResult = { ok: false, error: "Enter your name first" }

export async function acknowledgeSafetyAlert(incidentId: string, staffName: string): Promise<ActionResult> {
  const session = await requireAdmin()
  const actor = actorName(staffName, session.u)
  if (!actor) return NEEDS_NAME
  const result = await acknowledge(String(incidentId), actor)
  revalidatePath("/feedback")
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

export async function resolveSafetyAlert(incidentId: string, staffName: string, note: string): Promise<ActionResult> {
  const session = await requireAdmin()
  const actor = actorName(staffName, session.u)
  if (!actor) return NEEDS_NAME
  const result = await resolve(String(incidentId), actor, String(note || ""))
  revalidatePath("/feedback")
  revalidatePath("/operations")
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

export async function attachGuestMessage(messageId: string, input: { reservationId: string; staffName: string; reason: string; complaint: boolean; ticket?: string }): Promise<ActionResult> {
  const session = await requireAdmin()
  const actor = actorName(input.staffName, session.u)
  if (!actor) return NEEDS_NAME
  const result = await attachMessage(String(messageId), String(input.reservationId), { actor, reason: String(input.reason || ""), complaint: !!input.complaint, ticket: String(input.ticket || "") })
  revalidatePath("/feedback")
  revalidatePath("/operations")
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

export async function dismissGuestMessage(messageId: string, staffName: string, reason: string): Promise<ActionResult> {
  const session = await requireAdmin()
  const actor = actorName(staffName, session.u)
  if (!actor) return NEEDS_NAME
  const result = await dismissMessage(String(messageId), actor, String(reason || ""))
  revalidatePath("/feedback")
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}
