// TEMPORARY. Test-only trigger for the Week 8 feedback reservation-scoped test override. SERVER-ONLY.
//
// Delete this file alongside lib/feedback/test-override.ts once Week 8 testing is done - see that file's own
// rollback note.
//
// This route takes no input at all: no reservation id, no phone number, nothing in the body or query string.
// It only ever acts on whatever FEEDBACK_TEST_RESERVATION_ID currently names, and only while
// FEEDBACK_TEST_OVERRIDE_EXPIRES_AT has not passed - the same two variables and the same isTestReservationId()
// check that gate the override everywhere else. There is no way to point this at any other reservation, and it
// does nothing once the override is unconfigured or expired, regardless of FEEDBACK_ENABLED.
//
// It reuses createRequestForReservation() and sendDue() exactly as the checkout event and the cron sweep do.
// Neither function writes to Unit, Guest, or Reservation; both touch only FeedbackRequest, FeedbackSend, and the
// WhatsAppMessage inbox log, the same as any other request/send. This route never calls createDueRequests(),
// sendAllDue(), or updateReservationStatus() (the checkout action), so it cannot trigger the global sweep or
// change a reservation's status.
//
// Calling this twice is safe: createRequestForReservation() already returns `{ created: false, reason: "exists" }`
// once a FeedbackRequest exists for the reservation (enforced by a unique constraint and an advisory lock), so a
// repeat call cannot create a second request or a second send.

import { NextResponse } from "next/server"
import { adminApiGuard } from "@/lib/auth/guard"
import { createRequestForReservation, sendDue } from "@/lib/feedback/requests"
import { isTestReservationId } from "@/lib/feedback/test-override"

export async function POST() {
  const denied = await adminApiGuard()
  if (denied) return denied

  const reservationId = (process.env.FEEDBACK_TEST_RESERVATION_ID || "").trim()
  const now = new Date()
  if (!reservationId || !isTestReservationId(reservationId, now)) {
    return NextResponse.json({ ok: false, error: "test_override_not_active" }, { status: 409, headers: { "Cache-Control": "no-store" } })
  }

  const created = await createRequestForReservation(reservationId, now)
  if (!created.created) {
    return NextResponse.json({ ok: false, stage: "create", result: created }, { headers: { "Cache-Control": "no-store" } })
  }

  const send = created.status === "SCHEDULED" ? await sendDue(created.requestId, now) : null
  return NextResponse.json({ ok: true, requestId: created.requestId, status: created.status, send }, { headers: { "Cache-Control": "no-store" } })
}
