// Checkout event -> feedback request. The cron sweep covers checkouts that raise no event.

import { eventBus, type BookingEventPayload } from "@/lib/events/bus"

export function initFeedbackListeners() {
  eventBus.on<BookingEventPayload>("GUEST_CHECKED_OUT", async (payload) => {
    try {
      const { createRequestForReservation, sendDue } = await import("./requests")
      const result = await createRequestForReservation(payload.reservationId)
      if (result.created && result.status === "SCHEDULED") await sendDue(result.requestId)
    } catch {
      console.error("[Feedback Listener] could not start the request for reservation", payload.reservationId)
    }
  })
}
