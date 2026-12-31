// Early check-in: what can be said, and when. PURE.
// Only an evening decides it: before that, the night before can still be sold, and that is worth far more than the charge.

import type { InboxChannelId } from "./channels"

export const EARLY_CHARGE = 600
/** Earliest arrival for the charge. Before this, the guest books the night before. */
export const EARLY_FROM = "8 AM"
/** India time. From this hour the night before is treated as unsold. */
export const EVENING_HOUR = 19

export type EarlyState =
  | "taken" // someone stays the night before and leaves at 10 AM
  | "closed" // no booking, but the night is closed in the calendar: a person has to look
  | "too_soon" // free now, but that night can still sell
  | "free" // can be offered

export function earlyState(x: { checkIn: string; today: string; hour: number; nightBooked: boolean; nightOpen: boolean | null }): EarlyState {
  if (x.nightBooked) return "taken"
  if (x.checkIn === x.today) return "free" // last night passed with nobody in it
  if (x.nightOpen === false) return "closed"
  return daysTo(x.today, x.checkIn) === 1 && x.hour >= EVENING_HOUR ? "free" : "too_soon"
}
const daysTo = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000)

const hi = (name: string | null) => (name ? `Hi ${name}, ` : "Hi, ")
/** On Airbnb the charge may only be paid on Airbnb. Elsewhere the team decides how. */
const pay = (channel: InboxChannelId | null) => (channel === "AIRBNB" ? "We'll send the request here on Airbnb and you can pay it there." : "")

/** Sent by the team to a guest who has not asked. */
export function offerText(name: string | null, channel: InboxChannelId | null): string {
  return `${hi(name)}the place is free tonight, so you can come in early tomorrow if you like. Any time from ${EARLY_FROM} is ₹${EARLY_CHARGE} extra, or from 11:30 AM at no charge if it's ready. ${pay(channel) ? pay(channel) + " " : ""}Want it?`
}

export function answerText(state: EarlyState, channel: InboxChannelId | null): { draft: string; note: string } {
  switch (state) {
    case "taken": return { draft: "Someone's checking out at 10 that morning and we need time to clean, so 11:30 AM is the earliest, if it's ready by then. We'll tell you that morning.", note: "The unit is booked the night before. 11:30 AM is the best you can offer." }
    case "free": return { draft: `Yes, it's free. You can come any time from ${EARLY_FROM} for ₹${EARLY_CHARGE} extra, or from 11:30 AM at no charge if it's ready. ${pay(channel) ? pay(channel) + " " : ""}What time will you reach?`, note: "Nobody is in the unit the night before, so you can offer this. Make sure it is clean before you send it." }
    case "too_soon": return { draft: "Can't promise it yet, that night is still open for booking. We'll check the evening before and tell you. 11:30 AM is usually fine if it's ready.", note: "Free for now, but the night before can still sell. Look again after 7 PM the day before." }
    case "closed": return { draft: "", note: "No booking the night before, but the night is closed in the calendar. It may be held for this guest already; check before you offer early check-in." }
  }
}
