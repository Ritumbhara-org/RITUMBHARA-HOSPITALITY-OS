"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { requireAdmin } from "@/lib/auth/guard"
import { giveBookingItsOwnGuest } from "@/lib/hostex/guest-fix"

export async function correctGuestLinkAction(formData: FormData): Promise<void> {
  const session = await requireAdmin()
  const reservationId = String(formData.get("reservationId") || "")
  if (!reservationId || formData.get("confirmed") !== "on") redirect("/guests/hostex-review")
  const result = await giveBookingItsOwnGuest(reservationId, session.u, String(formData.get("seen") || ""))
  revalidatePath("/guests/hostex-review")
  redirect(`/guests/hostex-review?result=${result.ok ? "done" : result.reason}`)
}
