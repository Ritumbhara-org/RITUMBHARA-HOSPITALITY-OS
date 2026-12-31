"use server"

import { requireAdmin } from "@/lib/auth/guard"
import { backfillPage, type BackfillStep } from "@/lib/analytics/facts"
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
