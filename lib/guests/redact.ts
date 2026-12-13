// Keeps passwords and codes out of free text that goes somewhere they are not meant to: check-out guides, contacts,
// ticket text, staff notes. SERVER-ONLY. Two tests: the saved values of the room, and wording that hands out a code.
// The second can miss unusual wording, so codes belong only in their own fields.

interface Room {
  wifiPassword?: string | null
  gateAccessCode?: string | null
  doorLockCode?: string | null
  property?: { wifiPassword?: string | null } | null
}

export function roomSecrets(...rooms: (Room | null | undefined)[]): string[] {
  const values = rooms.flatMap((r) => [r?.wifiPassword, r?.property?.wifiPassword, r?.gateAccessCode, r?.doorLockCode])
  return [...new Set(values.map((v) => (v ?? "").trim().replace(/^[#*]+|[#*]+$/g, "")).filter((v) => v.length >= 3))]
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** True when one of the saved values appears in the text. */
export function holdsSecret(text: string, secrets: string[]): boolean {
  return secrets.some((s) =>
    /^\d+$/.test(s) ? new RegExp(`(?<!\\d)${s}(?!\\d)`).test(text) : new RegExp(escape(s), "i").test(text),
  )
}

// A keyword followed closely by 3 to 8 digits that are not part of a longer number (phone numbers), or
// "password is x". "PIN code 400001" is a postal code.
const CODE_NEAR_KEYWORD =
  /\b(pass\s?word|pass\s?code|pwd|access\s?code|code|pin|gate|door|lock\s?box|key\s?box|key\s?pad|lock|safe|wi-?fi)\b(?:(?!\b(?:room|floor|unit|flat|villa)\b)[^\n\d]){0,25}(?<![\d+][\s-]?)\d{3,8}(?![\s-]?\d)/i
const POSTAL_CODE = /\bpin\s*code\s*[:-]?\s*\d{6}\b/gi
const SPELLED_PASSWORD = /\b(pass\s?word|pass\s?code|pwd)\b\s*(is\s+|[:=]\s*|-\s+)\S+/i

export function holdsCredential(text: string, secrets: string[] = []): boolean {
  return holdsSecret(text, secrets) || CODE_NEAR_KEYWORD.test(text.replace(POSTAL_CODE, "")) || SPELLED_PASSWORD.test(text)
}

/** The text without the lines that hold a credential. Empty when nothing is left. */
export function withoutCredentials(text: string | null | undefined, secrets: string[] = []): string {
  return String(text ?? "")
    .split("\n")
    .filter((line) => !holdsCredential(line, secrets))
    .join("\n")
    .trim()
}

/** For addresses and links, where numbers are normal: only the saved values are looked for. */
export function withoutSecrets(text: string | null | undefined, secrets: string[]): string {
  const value = String(text ?? "")
  return holdsSecret(value, secrets) ? "" : value
}
