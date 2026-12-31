// Saved replies for the unified inbox. {guest}, {unit}, {property}, {address}, {checkIn}, {checkOut}
// are filled from the linked booking; missing values are dropped cleanly.
// OTA messages must not include phone numbers, emails or outside links before check-in.

export interface QuickReply {
  id: string;
  label: string;
  text: string;
}

export const QUICK_REPLIES: QuickReply[] = [
  {
    id: "thanks",
    label: "Thanks for booking",
    text: "Hi {guest}, thanks for booking {unit}! See you on {checkIn}. Message us here if you need anything before that.",
  },
  {
    id: "price",
    label: "Price is on the listing",
    text: "It's on the listing. Just put in your dates and you'll see the total.",
  },
  {
    id: "checkin-time",
    label: "Check-in / check-out times",
    text: "Hi {guest}, check-in is any time after 1 PM on {checkIn} and check-out is by 10 AM on {checkOut}.",
  },
  {
    id: "early-checkin",
    label: "Early check-in request",
    text: "Hi {guest}, you can check in from 11:30 AM if the place is ready, subject to availability. We'll tell you on the morning of {checkIn}.",
  },
  {
    id: "late-checkout",
    label: "Late check-out request",
    text: "Hi {guest}, it depends on whether someone's coming in after you. We'll check and tell you the day before {checkOut}.",
  },
  {
    id: "directions",
    label: "Directions",
    text: "Hi {guest}, the address is {address}. We'll send the map pin and how to get in before check-in.",
  },
  {
    id: "parking",
    label: "Parking",
    text: "Yes, there's parking at the property. We'll show you where when you arrive.",
  },
  {
    id: "id-docs",
    label: "ID required",
    text: "Hi {guest}, we need a photo ID for every guest before check-in. You can send them right here.",
  },
  {
    id: "after-stay",
    label: "Thank you after stay",
    text: "Hi {guest}, thanks for staying with us! Hope you had a good time. Come back soon.",
  },
];

export function fillQuickReply(
  text: string,
  values: Partial<Record<"guest" | "unit" | "property" | "address" | "checkIn" | "checkOut", string | null>>
): string {
  return text
    .replace(/\{(\w+)\}/g, (_, k: string) => (values as Record<string, string | null | undefined>)[k] || "")
    .replace(/Hi ,/g, "Hi,")
    .replace(/ on \./g, ".")
    .replace(/ {2,}/g, " ")
    .replace(/ ([.,!])/g, "$1")
    .trim();
}
