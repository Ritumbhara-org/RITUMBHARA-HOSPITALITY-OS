// One cron run: find new checkouts, send what is due, finish classification, tickets and emails. SERVER-ONLY.

import { runSafetyJobs } from "@/lib/safety/incidents"
import { feedbackConfig } from "./config"
import { processPending } from "./process"
import { createDueRequests, sendAllDue } from "./requests"
import { retryUnsaved } from "./retry"

export async function runFeedbackJobs(now: Date = new Date()) {
  // Also run here, so either scheduled job keeps urgent alerts repeating.
  const safety = await runSafetyJobs(now).catch(() => {
    console.error("[Safety] jobs failed")
    return null
  })
  const config = feedbackConfig()
  const created = await createDueRequests(now)
  const sends = await sendAllDue(now)
  // Guest messages that could not be saved when they arrived.
  const recovered = await retryUnsaved(now).catch(() => {
    console.error("[Feedback] retry of unsaved messages failed")
    return 0
  })
  // Feedback already received is finished even if the feature has since been switched off.
  const processed = await processPending(now)
  return { enabled: config.enabled, problems: config.switchedOn ? config.problems : [], created, sends, recovered, processed, safety }
}
