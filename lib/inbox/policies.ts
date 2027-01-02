// House rules the inbox and WhatsApp assistant must follow when replying to guests.
// Keep wording here so AI drafts, quick replies, automatic replies and the WhatsApp bot all say the same thing.

export const EARLY_CHECKIN_FROM = "11:45 AM";
export const LATE_CHECKOUT_UNTIL = "10:30 AM";

export const EARLY_CHECKIN_POLICY =
  `Early check-in: any time after ${EARLY_CHECKIN_FROM}. ` +
  `Never promise or confirm a time before ${EARLY_CHECKIN_FROM}. ` +
  `Late check-out: any time before ${LATE_CHECKOUT_UNTIL}. Never promise or confirm a later time.`;
