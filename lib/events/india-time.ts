// The day and hour in India, whatever time zone the server is in. Pure.
export const HOUR = 60 * 60 * 1000
export const DAY = 24 * HOUR
const OFFSET = 5.5 * HOUR

/** Midnight in India at the start of the day `at` falls on, and the hour there (0-23). */
export function parseDay(at: Date): { start: Date; hour: number } {
  const local = new Date(at.getTime() + OFFSET)
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())
  return { start: new Date(midnight - OFFSET), hour: local.getUTCHours() }
}
