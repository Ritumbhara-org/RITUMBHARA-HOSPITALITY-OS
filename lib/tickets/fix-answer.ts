// Reads the guest's answer to "Is it fixed?" (fix-check.ts). No server imports.

const YES = new Set(["yes", "y", "yes fixed", "yes its fixed", "yes it is", "yes thanks", "yes thank you", "haan", "han", "haan ji", "ha", "ji haan", "हाँ", "हां", "जी हाँ", "जी हां"])
const NO = new Set(["no", "n", "not fixed", "no its not", "no not fixed", "not yet", "nahi", "nahin", "nahi hua", "नहीं", "नही", "नहीं हुआ"])

/** Only a plain yes or no. Anything longer goes to the normal chat, which can reopen a ticket itself. */
export function parseFixAnswer(text: string): "YES" | "NO" | null {
  const words = text.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()
  return YES.has(words) ? "YES" : NO.has(words) ? "NO" : null
}
