// The words staff see for each review flag. Safe to import in browser code.

export const REVIEW_REASONS = {
  LINK: "Contains a link",
  PAYMENT: "Mentions payment or bank details",
  ACCESS_DETAILS: "Asks for or quotes a code or password",
  REPEATED_TEXT: "Same words sent for another booking",
  IDENTITY: "Guest identity is unclear (no usable or a shared number)",
  BOOKING_OPEN: "Booking was never marked checked in or out",
  SECOND_ATTEMPT: "Someone tried to send different feedback for this stay",
  RATING_MISMATCH: "Rating and words disagree",
  UNCLASSIFIED: "Could not be classified automatically",
} as const

export type ReviewReason = keyof typeof REVIEW_REASONS
