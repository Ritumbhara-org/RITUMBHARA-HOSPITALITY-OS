// Builds the only replies that carry access details. The values come from the database and are sent as they are:
// they are never put into an AI prompt, so no message can talk a model into repeating or inventing them.

import { roomSecrets, withoutCredentials } from "./redact"

export const ACCESS_ITEMS = ["WIFI", "ENTRY", "CHECKOUT"] as const
export type AccessItem = (typeof ACCESS_ITEMS)[number]

export function parseAccessItems(value: unknown): AccessItem[] {
  return Array.isArray(value) ? ACCESS_ITEMS.filter((item) => value.includes(item)) : []
}

interface Room {
  name: string
  wifiNetwork?: string | null
  wifiPassword?: string | null
  gateAccessCode?: string | null
  doorLockCode?: string | null
  checkInGuide?: string | null
  checkOutGuide?: string | null
  property: { wifiNetwork?: string | null; wifiPassword?: string | null }
}

const HELP = "please call 9503002629"

export function wifiReply(room: Room): string {
  const network = room.wifiNetwork || room.property.wifiNetwork
  const password = room.wifiPassword || room.property.wifiPassword
  if (!network && !password) return `I don't have the Wi-Fi details for ${room.name}. For help, ${HELP}.`
  return `Wi-Fi for ${room.name}\nNetwork: ${network || "ask our team"}\nPassword: ${password || "ask our team"}`
}

function entryReply(room: Room): string {
  const lines = [`Entry details for ${room.name}`]
  if (room.gateAccessCode) lines.push(`Main gate code: ${room.gateAccessCode}`)
  lines.push(room.doorLockCode ? `Door PIN: ${room.doorLockCode}` : "No door PIN for this room. Keys are handed over in person.")
  if (room.checkInGuide) lines.push(`Check-in instructions: ${room.checkInGuide}`)
  return lines.join("\n")
}

export const ASK_REFERENCE =
  "To get gate and door details, reply with your booking reference (the confirmation code from your booking, or the one our team gave you)."

/** Only the items asked for. Entry details need both: the room is the guest's to enter, and the booking reference. */
export function accessReply(room: Room, items: AccessItem[], entryOpen: boolean, referenceConfirmed: boolean): string {
  return items
    .map((item) => {
      if (item === "WIFI") return wifiReply(room)
      if (item === "CHECKOUT") {
        // Sent without the booking reference, so it must not carry entry codes.
        const guide = withoutCredentials(room.checkOutGuide, roomSecrets(room))
        return guide ? `Check-out\n${guide}` : "Check-out: standard. Please return keys to reception."
      }
      if (!entryOpen) return `I can share gate and door details from 2 hours before check-in. If you need them sooner, ${HELP}.`
      return referenceConfirmed ? entryReply(room) : ASK_REFERENCE
    })
    .join("\n\n")
}
