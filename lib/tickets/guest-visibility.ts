// Which tickets hold internal text that must never be sent (or quoted by the AI) to a guest.
//
// Complaint tickets carry an internal summary. Tickets created from guest feedback are also marked with a FEEDBACK
// subcategory, so they stay protected even if someone gives them a different category. Emergency reports sent
// without a code are kept from guests too, until staff have confirmed who sent them.

export const FEEDBACK_SUBCATEGORY = "FEEDBACK"
/** An emergency report from someone who proved their number (or was confirmed by staff afterwards). */
export const EMERGENCY_SUBCATEGORY = "EMERGENCY"
/** An emergency report sent without a code: not authenticated. */
export const UNVERIFIED_SUBCATEGORY = "EMERGENCY_UNVERIFIED"

/** Raised from an urgent WhatsApp message. The sender is not shown what staff write on it. */
export const SAFETY_SUBCATEGORY = "SAFETY_ESCALATION"

export function isUnverifiedReport(ticket: { subcategory?: string | null }): boolean {
  return ticket.subcategory === UNVERIFIED_SUBCATEGORY
}

export function isInternalTicket(ticket: { category?: string | null; subcategory?: string | null }): boolean {
  return ticket.category === "GUEST_COMPLAINT" || (ticket.subcategory ?? "").startsWith(FEEDBACK_SUBCATEGORY) || ticket.subcategory === SAFETY_SUBCATEGORY || isUnverifiedReport(ticket)
}
