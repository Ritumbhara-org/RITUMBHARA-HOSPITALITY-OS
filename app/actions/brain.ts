"use server"

import { revalidatePath } from "next/cache"
import { requireAdmin } from "@/lib/auth/guard"
import { askBrain, type Answer } from "@/lib/brain/answer"
import { setAutoMode } from "@/lib/brain/auto"
import { learnFromMessages } from "@/lib/brain/learn"
import { saveManagerPhone } from "@/lib/brain/managers"
import { decideFacts, dismissGap, loadIdeas, rateAnswer, retireFact, saveFact, type FactInput } from "@/lib/brain/service"

type Result<T = unknown> = ({ ok: true } & T) | { ok: false; error: string }
const FAILED = { ok: false as const, error: "That didn't work. Try again." }

async function run<T>(work: () => Promise<Result<T>>, refresh = true): Promise<Result<T>> {
  try {
    const r = await work()
    if (refresh && r.ok) revalidatePath("/brains")
    return r
  } catch (e) {
    console.error("[brain]", (e as { code?: string } | null)?.code ?? (e instanceof Error ? e.message.slice(0, 200) : e))
    return FAILED
  }
}

export async function askBrainAction(unitId: string, question: string, audience: "GUEST" | "STAFF"): Promise<Result<{ answer: Answer }>> {
  await requireAdmin()
  if (!process.env.GROQ_API_KEY) return { ok: false, error: "The AI key is not set up." }
  return run(async () => ({ ok: true, answer: await askBrain({ unitId: String(unitId), question: String(question), audience: audience === "STAFF" ? "STAFF" : "GUEST", channel: "ASK" }) }), false)
}
export async function saveFactAction(input: FactInput): Promise<Result> {
  const s = await requireAdmin()
  return run(async () => { const error = await saveFact(input, s.u); return error ? { ok: false, error } : { ok: true } })
}
export async function decideFactsAction(ids: string[], approve: boolean): Promise<Result<{ count: number }>> {
  const s = await requireAdmin()
  return run(async () => ({ ok: true, count: await decideFacts(ids, approve === true, s.u) }))
}
export async function retireFactAction(id: string): Promise<Result> {
  const s = await requireAdmin()
  return run(async () => { await retireFact(id, s.u); return { ok: true } })
}
export async function dismissGapAction(id: string): Promise<Result> {
  await requireAdmin()
  return run(async () => { await dismissGap(id); return { ok: true } })
}
export async function rateAnswerAction(id: string, good: boolean): Promise<Result> {
  await requireAdmin()
  return run(async () => { await rateAnswer(id, good === true); return { ok: true } })
}
/** Off, Watch, Fixed or On. The last two send replies to real guests, so the page asks twice. */
export async function setAutoModeAction(mode: string): Promise<Result> {
  const s = await requireAdmin()
  if (mode !== "OFF" && !process.env.GROQ_API_KEY) return { ok: false, error: "The AI key is not set up." }
  return run(async () => { const error = await setAutoMode(String(mode), s.u); return error ? { ok: false, error } : { ok: true } })
}
export async function saveManagerPhoneAction(propertyId: string, phone: string): Promise<Result> {
  const s = await requireAdmin()
  return run(async () => { const error = await saveManagerPhone(String(propertyId), String(phone).slice(0, 40), s.u); return error ? { ok: false, error } : { ok: true } })
}
export async function learnAction(unitId: string): Promise<Result<{ proposed: number; read: number }>> {
  await requireAdmin()
  if (!process.env.GROQ_API_KEY) return { ok: false, error: "The AI key is not set up." }
  return run(async () => ({ ok: true, ...(await learnFromMessages(String(unitId))) }))
}
export async function ideasAction(): Promise<Result<Awaited<ReturnType<typeof loadIdeas>>>> {
  await requireAdmin()
  return run(async () => ({ ok: true, ...(await loadIdeas()) }), false)
}
