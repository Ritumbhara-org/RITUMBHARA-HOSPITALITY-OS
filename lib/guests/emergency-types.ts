// The emergency choices on the guest portal. Safe to import in browser code.

export const EMERGENCY_TYPES = {
  FIRE: "Fire or smoke",
  GAS: "Gas smell",
  ELECTRICAL: "Electrical danger",
  MEDICAL: "Medical emergency",
  SECURITY: "Security threat or intruder",
  FLOOD: "Flooding or major leak",
  OTHER: "Other urgent danger",
} as const

export type EmergencyType = keyof typeof EMERGENCY_TYPES

export const TEAM_PHONE = "9503002629"
export const EMERGENCY_PHONE = "112"
export const CALL_NOW = `If anyone is in danger, call ${EMERGENCY_PHONE}, then our team on ${TEAM_PHONE}.`
