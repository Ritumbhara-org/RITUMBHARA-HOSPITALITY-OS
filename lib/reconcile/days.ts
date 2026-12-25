import { istDay } from "@/lib/hostex/map"

/** First and last of `count` nights from today, in India, as YYYY-MM-DD. */
export function calendarDays(now: Date, count: number): [string, string] {
  const start = istDay(now)
  return [start, new Date(Date.parse(start + "T00:00:00Z") + (count - 1) * 86_400_000).toISOString().slice(0, 10)]
}
