// Data for the Unit Brains page. SERVER-ONLY; callers check the admin session.

import { prisma } from "@/lib/prisma"
import { holdsCredential, roomSecrets } from "@/lib/guests/redact"
import { recordFacts, type Audience } from "./facts"
import { ideasFrom, type Idea, type TopicCount } from "./ideas"
import { CORE_TOPICS, OTHER, TOPIC_NAMES, topicOf } from "./topics"

export interface FactRow { id: string; unitId: string | null; propertyId: string | null; topic: string; text: string; audience: string; status: string; source: string; evidence: string | null }
export interface GapRow { id: string; unitId: string | null; topic: string; question: string; at: string }

export async function loadBrains() {
  const units = await prisma.unit.findMany({ include: { property: true }, orderBy: [{ property: { name: "asc" } }, { name: "asc" }] })
  let ready = true
  const [facts, gaps, answered] = await Promise.all([
    prisma.brainFact.findMany({ where: { status: { not: "REJECTED" } }, orderBy: [{ topic: "asc" }, { createdAt: "asc" }] }),
    prisma.brainQuestion.findMany({ where: { outcome: "NOT_KNOWN", handledAt: null }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.brainQuestion.groupBy({ by: ["outcome"], _count: { _all: true } }),
  ]).catch(() => { ready = false; return [[], [], []] as const })
  const rows: FactRow[] = facts.map((f) => ({ id: f.id, unitId: f.unitId, propertyId: f.propertyId, topic: f.topic, text: f.text, audience: f.audience, status: f.status, source: f.source, evidence: f.evidence }))
  return {
    ready,
    units: units.map((u) => {
      const built = recordFacts(u, "GUEST")
      const mine = rows.filter((f) => f.status === "APPROVED" && f.audience === "GUEST" && (f.unitId === u.id || (!f.unitId && (f.propertyId === u.propertyId || !f.propertyId))))
      const topics = new Set([...built, ...mine].map((f) => f.topic))
      return { id: u.id, name: u.name, property: u.property.name, propertyId: u.propertyId, built: built.map((f) => ({ topic: f.topic, text: f.text })), missing: CORE_TOPICS.filter((t) => !topics.has(t)) }
    }),
    core: CORE_TOPICS.length,
    topics: TOPIC_NAMES,
    facts: rows,
    gaps: gaps.map((g): GapRow => ({ id: g.id, unitId: g.unitId, topic: g.topic, question: g.question, at: g.createdAt.toISOString() })),
    asked: Object.fromEntries(answered.map((a) => [a.outcome, a._count._all])) as Record<string, number>,
  }
}
export type Brains = Awaited<ReturnType<typeof loadBrains>>

export interface FactInput { id?: string; unitId: string | null; propertyId: string | null; topic: string; text: string; audience: Audience; /** Question this answers. */ gapId?: string }

/** A fact typed or edited by the team is approved by the act of saving it. Returns a message for the user, or null. */
export async function saveFact(input: FactInput, by: string): Promise<string | null> {
  const text = String(input.text ?? "").trim()
  if (text.length < 5 || text.length > 600) return "Write one clear fact, up to 600 characters."
  const topic = TOPIC_NAMES.includes(input.topic) ? input.topic : topicOf(text)
  const audience = input.audience === "STAFF" ? "STAFF" : "GUEST"
  const unit = input.unitId ? await prisma.unit.findUnique({ where: { id: String(input.unitId) }, include: { property: true } }) : null
  if (input.unitId && !unit) return "Choose a unit."
  const propertyId = unit ? unit.propertyId : input.propertyId ? String(input.propertyId) : null
  if (propertyId && !unit && !(await prisma.property.count({ where: { id: propertyId } }))) return "Choose a unit."
  // Checked against every room: a fact for all units must not carry one room's code.
  const rooms = await prisma.unit.findMany({ where: unit ? { id: unit.id } : propertyId ? { propertyId } : {}, include: { property: true } })
  if (holdsCredential(text, roomSecrets(...rooms, ...rooms.map((r) => r.property)))) return "Leave out passwords and codes. They stay on the Units page, and the OS sends them only after its own checks."
  const data = { unitId: unit?.id ?? null, propertyId, topic, text, audience, status: "APPROVED", decidedBy: by }
  if (input.id) await prisma.brainFact.update({ where: { id: String(input.id) }, data })
  else await prisma.brainFact.create({ data: { ...data, source: "team" } })
  if (input.gapId) await prisma.brainQuestion.updateMany({ where: { id: String(input.gapId) }, data: { handledAt: new Date() } })
  return null
}

export async function decideFacts(ids: string[], approve: boolean, by: string): Promise<number> {
  const list = ids.map(String).slice(0, 500)
  const done = await prisma.brainFact.updateMany({ where: { id: { in: list }, status: "PROPOSED" }, data: { status: approve ? "APPROVED" : "REJECTED", decidedBy: by } })
  return done.count
}

/** Taken out of use. Kept as rejected so it is not suggested again. */
export async function retireFact(id: string, by: string): Promise<void> {
  await prisma.brainFact.updateMany({ where: { id: String(id) }, data: { status: "REJECTED", decidedBy: by } })
}
export async function dismissGap(id: string): Promise<void> {
  await prisma.brainQuestion.updateMany({ where: { id: String(id) }, data: { handledAt: new Date() } })
}
/** A bad answer goes back to the list of things to teach. */
export async function rateAnswer(id: string, good: boolean): Promise<void> {
  await prisma.brainQuestion.updateMany({ where: { id: String(id) }, data: good ? { rating: "GOOD" } : { rating: "BAD", outcome: "NOT_KNOWN", handledAt: null } })
}

export async function loadIdeas(days = 60, now = new Date()): Promise<{ ideas: Idea[]; guests: number; days: number }> {
  const messages = await prisma.inboxMessage.findMany({
    where: { direction: "INBOUND", createdAt: { gte: new Date(now.getTime() - days * 86_400_000) }, conversation: { reservation: { isNot: null } } },
    select: { body: true, conversationId: true, conversation: { select: { reservation: { select: { unitId: true, unit: { select: { name: true } } } } } } },
    take: 20_000,
  })
  const units = new Map<string, { name: string; all: Set<string>; topics: Map<string, Set<string>> }>()
  for (const m of messages) {
    const r = m.conversation.reservation!
    const u = units.get(r.unitId) ?? { name: r.unit.name, all: new Set<string>(), topics: new Map<string, Set<string>>() }
    u.all.add(m.conversationId)
    const topic = topicOf(m.body)
    if (topic !== OTHER) u.topics.set(topic, (u.topics.get(topic) ?? new Set<string>()).add(m.conversationId))
    units.set(r.unitId, u)
  }
  const counts: TopicCount[] = [...units].flatMap(([unitId, u]) => [
    { unitId, unit: u.name, topic: OTHER, guests: 0, conversations: u.all.size },
    ...[...u.topics].map(([topic, set]) => ({ unitId, unit: u.name, topic, guests: set.size, conversations: u.all.size })),
  ])
  return { ideas: ideasFrom(counts, days), guests: [...units.values()].reduce((a, u) => a + u.all.size, 0), days }
}
