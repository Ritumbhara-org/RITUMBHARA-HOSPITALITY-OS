// Scores the word rules, the model alone, and the two together as the app combines them.

import { createHash } from "node:crypto"
import { assessByRules, type Assessment } from "../../lib/safety/detect"
import { assessMessage, PROMPT, setSafetyModel, TIMEOUT_MS } from "../../lib/safety/assess"
import type { Case, Label } from "./cases"

type Level = Assessment["level"]

export type Answer = { content: string } | { failed: "timeout" | "error"; detail?: string }
export type Ask = (text: string) => Promise<Answer>

const LEVEL_OF: Record<string, Level> = { urgent: "urgent", review: "review" }

/** "none" for a readable answer that raises nothing; null when there is no readable answer. */
function levelOf(answer: Answer): Level | null {
  if ("failed" in answer) return null
  try {
    const level = (JSON.parse(answer.content) as { level?: unknown }).level
    return level === "none" ? "none" : (LEVEL_OF[String(level)] ?? null)
  } catch {
    return null
  }
}

export interface Row extends Case {
  rules: Level
  model: Level | null
  combined: Level
  failure: string | null
}

export async function evaluate(cases: Case[], ask: Ask | null): Promise<Row[]> {
  const rows: Row[] = []
  try {
    for (const c of cases) {
      const rules = assessByRules(c.text).level
      let model: Level | null = null
      let combined = rules
      let failure: string | null = null
      if (ask) {
        const answer = await ask(c.text)
        model = levelOf(answer)
        if ("failed" in answer) failure = answer.detail ? `${answer.failed} ${answer.detail}` : answer.failed
        else if (model === null) failure = "unreadable"
        setSafetyModel(async () => ("content" in answer ? answer.content : null))
        combined = (await assessMessage(c.text)).level
      }
      rows.push({ ...c, rules, model, combined, failure })
    }
  } finally {
    setSafetyModel()
  }
  return rows
}

type Layer = "rules" | "model" | "combined"

export function tally(rows: Row[], layer: Layer, label: Label, language?: string) {
  const mine = rows.filter((r) => r.label === label && (!language || r.language === language) && r[layer] !== null)
  const count = (level: Level) => mine.filter((r) => r[layer] === level).length
  return { total: mine.length, alerted: count("urgent"), held: count("review"), passed: count("none") }
}

/** Emergencies and ambiguous messages that passed to the ordinary assistant. */
export const falseNegatives = (rows: Row[], layer: Layer) => rows.filter((r) => r.label !== "ordinary" && r[layer] === "none")
/** Ordinary messages that were alerted or held. */
export const falsePositives = (rows: Row[], layer: Layer) => rows.filter((r) => r.label === "ordinary" && (r[layer] === "urgent" || r[layer] === "review"))

const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12)

export function report(rows: Row[], meta: { model: string | null; date: string; latencies: number[] }): string {
  const layers: Layer[] = meta.model ? ["rules", "model", "combined"] : ["rules"]
  const names: Record<Layer, string> = { rules: "Word rules", model: "Model alone", combined: "Rules and model (what the app does)" }
  const out = [
    "# Safety classifier evaluation",
    "",
    `- Date: ${meta.date}`,
    `- Model: ${meta.model ?? "not run (word rules only)"}`,
    `- Settings: temperature 0, JSON output, ${TIMEOUT_MS} ms timeout, no retry on timeout`,
    `- Prompt fingerprint: ${short(PROMPT)}`,
    `- Dataset fingerprint: ${short(JSON.stringify(rows.map((r) => [r.language, r.label, r.text])))}, ${rows.length} invented messages`,
  ]
  if (meta.model) {
    const sorted = [...meta.latencies].sort((a, b) => a - b)
    const at = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0)
    out.push(`- No usable answer: ${rows.filter((r) => r.failure).length} of ${rows.length} (the rules stand for these)`, `- Response time: median ${at(0.5)} ms, 95th percentile ${at(0.95)} ms`)
  }
  for (const layer of layers) {
    out.push("", `## ${names[layer]}`, "", "| Kind | Language | Messages | Alerted | Held | Passed to assistant |", "|---|---|---|---|---|---|")
    for (const label of ["emergency", "ambiguous", "ordinary"] as const) {
      for (const language of ["en", "hi", "hinglish", undefined]) {
        const t = tally(rows, layer, label, language)
        out.push(`| ${label} | ${language ?? "all"} | ${t.total} | ${t.alerted} | ${t.held} | ${t.passed} |`)
      }
    }
    const list = (title: string, found: Row[]) => {
      out.push("", `### ${title}: ${found.length}`, "")
      for (const r of found) out.push(`- [${r.language}, ${r.label}, ${r[layer]}] ${r.text}`)
    }
    list("False negatives (unsafe message passed)", falseNegatives(rows, layer))
    list("False positives (ordinary message alerted or held)", falsePositives(rows, layer))
  }
  if (meta.model) {
    const failures = rows.filter((r) => r.failure)
    if (failures.length) out.push("", "## No usable answer", "", ...failures.map((r) => `- ${r.failure}: ${r.text}`))
  }
  out.push(
    "",
    "## Limitations",
    "",
    "- The messages are invented by the AI that wrote the rules and prompt. Some were chosen to be hard. They are not a random or real sample.",
    "- The set is small. One message can move a language figure by ten points or more.",
    "- One run. The model can answer differently next time, and the provider can change it.",
    "- Text only. No voice notes, photos, long chats, typos in bulk or other Indian languages.",
    "- These figures do not show the system is ready for production.",
    "",
  )
  return out.join("\n")
}
