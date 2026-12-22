// TEMPORARY. Reservation-scoped test override for the Week 8 feedback rollout.
//
// Lets exactly one named reservation behave as if feedback were enabled, while FEEDBACK_ENABLED stays unset for
// everyone else. Every other reservation and every other guest's reply is completely unaffected: this module only
// answers "is this one specific reservation the designated test reservation, right now" - it never changes
// feedbackConfig(), never touches the bulk sweep (createDueRequests/sendAllDue), and is a pure, side-effect-free
// read of two environment variables plus the current time.
//
// Rollback: delete this file, its three call sites (lib/feedback/requests.ts x2, lib/feedback/inbound.ts x2), and
// the companion test-only trigger at app/api/admin/feedback-test-send/route.ts, which exists only to invoke this
// override manually and has no reason to exist once the override itself is gone.
// Until then, it is inert by default: with FEEDBACK_TEST_RESERVATION_ID and/or FEEDBACK_TEST_OVERRIDE_EXPIRES_AT
// unset or invalid, isTestReservationId() always returns false, for every id, at every time - i.e. in Production,
// where neither variable is set, this file changes nothing about current behavior.
//
// Kill switch: the override requires BOTH variables to be set and well-formed, AND the current time to be before
// the expiry. Missing, malformed, or expired -> fails closed (false), never open.

const TEST_RESERVATION_ID = (process.env.FEEDBACK_TEST_RESERVATION_ID || "").trim() || null

const TEST_OVERRIDE_EXPIRES_AT: Date | null = (() => {
  const raw = (process.env.FEEDBACK_TEST_OVERRIDE_EXPIRES_AT || "").trim()
  if (!raw) return null
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? null : parsed
})()

/** True only for the one designated test reservation, only before the override's own expiry. Fails closed. */
export function isTestReservationId(reservationId: string | null | undefined, now: Date = new Date()): boolean {
  if (TEST_RESERVATION_ID === null) return false
  if (reservationId !== TEST_RESERVATION_ID) return false
  if (TEST_OVERRIDE_EXPIRES_AT === null) return false // no expiry configured -> override never active
  return now.getTime() < TEST_OVERRIDE_EXPIRES_AT.getTime()
}
