// One cron run: find new checkouts, send what is due, finish classification, tickets and emails. SERVER-ONLY.

import { feedbackConfig } from "./config"
import { processPending } from "./process"
import { createDueRequests, sendAllDue } from "./requests"

export async function runFeedbackJobs(now: Date = new Date()) {
  const config = feedbackConfig()
  const created = await createDueRequests(now)
  const sends = await sendAllDue(now)
  // Feedback already received is finished even if the feature has since been switched off.
  const processed = await processPending(now)
  return { enabled: config.enabled, problems: config.switchedOn ? config.problems : [], created, sends, processed }
}
