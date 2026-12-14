// Run:  SAFETY_EVAL_GROQ_API_KEY=<test key> npm run eval:safety
// Without a key:  npm run eval:safety -- --rules-only
// Sends only the invented messages in cases.ts. The key is never printed or saved.

import { mkdirSync, writeFileSync } from "node:fs"
import { groqModel, TIMEOUT_MS } from "../../lib/safety/assess"
import { CASES } from "./cases"
import { evaluate, report, type Ask } from "./evaluate"

/** Spaced out to stay inside small test-account rate limits. */
const PAUSE_MS = Number(process.env.SAFETY_EVAL_PAUSE_MS ?? 6000)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  const rulesOnly = process.argv.includes("--rules-only")
  const key = process.env.SAFETY_EVAL_GROQ_API_KEY
  if (!rulesOnly) {
    if (process.env.GROQ_API_KEY) throw new Error("GROQ_API_KEY is set. Unset it: this run must not use the app's own key.")
    if (!key) throw new Error("Set SAFETY_EVAL_GROQ_API_KEY to a test key, or add --rules-only.")
    process.env.GROQ_API_KEY = key // this process only; the app's model client reads it
    delete process.env.GROQ_LOG
  }
  const model = process.env.SAFETY_AI_MODEL || "openai/gpt-oss-120b"
  const latencies: number[] = []

  const ask: Ask = async (text) => {
    for (let attempt = 0; ; attempt++) {
      await pause(PAUSE_MS)
      const started = Date.now()
      try {
        const content = await groqModel(text, TIMEOUT_MS)
        latencies.push(Date.now() - started)
        process.stderr.write(".")
        return { content: content ?? "" }
      } catch (error) {
        const status = (error as { status?: number }).status
        const name = (error as Error).constructor?.name
        if (status === 429 && attempt < 3) {
          await pause(30_000)
          continue
        }
        // A wrong key or a blocked model would fail every message: stop at once.
        if (status === 401 || status === 403 || status === 404) throw new Error(`The provider refused the request (HTTP ${status}).`)
        process.stderr.write("x")
        return name?.includes("Timeout") ? { failed: "timeout" } : { failed: "error", detail: String(status ?? name ?? "unknown") }
      }
    }
  }

  const rows = await evaluate(CASES, rulesOnly ? null : ask)
  const text = report(rows, { model: rulesOnly ? null : model, date: new Date().toISOString(), latencies })
  mkdirSync("eval-results", { recursive: true })
  const file = `eval-results/safety-${rulesOnly ? "rules" : "model"}-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}`
  writeFileSync(`${file}.md`, text)
  writeFileSync(`${file}.json`, JSON.stringify(rows, null, 2))
  process.stderr.write(`\nSaved ${file}.md and .json\n`)
}

main().catch((error) => {
  console.error((error as Error).message)
  process.exit(1)
})
