// The small language model behind every unit brain. SERVER-ONLY.
// One model serves all units. What makes each brain different is its own approved facts, which can be corrected in
// seconds; a model trained per unit would keep repeating whatever it was trained on.

import { ai } from "@/lib/ai/groq"

/** Models Groq has switched off. A setting that still names one must not break the chat. */
const RETIRED = ["llama-3.1-8b-instant", "llama-3.3-70b-versatile"]
export const SMALL_MODEL = "openai/gpt-oss-20b"
export function liveModel(name: string | undefined): string {
  const n = (name ?? "").trim()
  return !n || RETIRED.includes(n) ? SMALL_MODEL : n
}

export type Ask = (input: { system: string; user: string; name: string; schema: object; maxTokens?: number }) => Promise<unknown>

/** The answer always has the asked-for shape: the provider enforces the schema while writing. */
export const askModel: Ask = async ({ system, user, name, schema, maxTokens = 2000 }) => {
  const completion = await ai.chat.completions.create(
    {
      model: SMALL_MODEL,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      temperature: 0.2,
      reasoning_effort: "low",
      max_completion_tokens: maxTokens,
      response_format: { type: "json_schema", json_schema: { name, strict: true, schema: schema as Record<string, unknown> } },
    },
    { timeout: 20_000, maxRetries: 1 },
  )
  return JSON.parse(completion.choices[0]?.message?.content ?? "")
}
