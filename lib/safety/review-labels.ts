// Why a message is waiting for a person. No server imports: the Feedback page uses these.

export const REVIEW_LABELS = {
  URGENT: "Urgent, no booking matched",
  UNCLEAR_STAY: "Which stay?",
  POSSIBLE_COMPLAINT: "Possible complaint",
  AI_UNAVAILABLE: "Assistant could not answer",
  MEDIA: "Voice note or file",
  LOCATION: "Shared location",
  SAFETY_CHECK: "May be about safety",
  STAFF_UPDATE: "Team message, no task closed",
} as const

export type QueueReason = keyof typeof REVIEW_LABELS
