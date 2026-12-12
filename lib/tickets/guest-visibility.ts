// Which tickets hold internal text that must never be sent (or quoted by the AI) to a guest.
//
// Complaint tickets carry an internal summary. Tickets created from guest feedback are also marked with a FEEDBACK
// subcategory, so they stay protected even if someone gives them a different category.

export const FEEDBACK_SUBCATEGORY = "FEEDBACK"

export function isInternalTicket(ticket: { category?: string | null; subcategory?: string | null }): boolean {
  return ticket.category === "GUEST_COMPLAINT" || (ticket.subcategory ?? "").startsWith(FEEDBACK_SUBCATEGORY)
}
