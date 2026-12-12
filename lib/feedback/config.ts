// Settings for post-checkout feedback. Everything is OFF until FEEDBACK_ENABLED="true" AND nothing is missing.
// Values are read from the environment on each call; nothing here is ever logged.

type Env = Record<string, string | undefined>

export interface FeedbackConfig {
  /** Switched on and fully configured: new requests are created and sent. */
  enabled: boolean
  switchedOn: boolean
  /** What stops it from running, as variable names a person can act on. */
  problems: string[]
  startAt: Date | null
  askTemplateSid: string
  finalTemplateSid: string
  teamEmail: string
}

// "2026-12-20" means midnight in India that day; a full ISO timestamp is used as written.
export function parseStartAt(value: string | undefined): Date | null {
  const raw = (value || "").trim()
  if (!/^\d{4}-\d{2}-\d{2}($|T)/.test(raw)) return null
  const d = new Date(raw.length === 10 ? raw + "T00:00:00+05:30" : raw)
  return Number.isNaN(d.getTime()) ? null : d
}

export function feedbackConfig(env: Env = process.env): FeedbackConfig {
  const val = (k: string) => (env[k] || "").trim()
  const problems: string[] = []
  const startAt = parseStartAt(env.FEEDBACK_START_AT)
  if (!startAt) problems.push("FEEDBACK_START_AT (YYYY-MM-DD)")
  for (const k of ["FEEDBACK_ASK_TEMPLATE_SID", "FEEDBACK_FINAL_TEMPLATE_SID"]) {
    if (!/^HX[0-9a-fA-F]{32}$/.test(val(k))) problems.push(k)
  }
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_WHATSAPP_NUMBER", "TWILIO_WEBHOOK_URL"]) {
    if (!val(k)) problems.push(k)
  }
  // Without enforcement anyone could post a forged message, so the feature does not start.
  const mode = val("TWILIO_SIGNATURE_MODE").toLowerCase()
  if (mode === "" || mode === "log") problems.push("TWILIO_SIGNATURE_MODE=enforce")
  if (val("WHATSAPP_PROVIDER").toLowerCase() === "meta") problems.push("WHATSAPP_PROVIDER must be twilio")

  const switchedOn = val("FEEDBACK_ENABLED").toLowerCase() === "true"
  return {
    enabled: switchedOn && problems.length === 0,
    switchedOn,
    problems,
    startAt,
    askTemplateSid: val("FEEDBACK_ASK_TEMPLATE_SID"),
    finalTemplateSid: val("FEEDBACK_FINAL_TEMPLATE_SID"),
    teamEmail: val("FEEDBACK_TEAM_EMAIL"),
  }
}
