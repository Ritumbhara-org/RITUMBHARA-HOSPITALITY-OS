// Hands a guest message to staff when the number cannot be tied to one current booking. The ticket holds no guest
// link, so nothing about it is ever sent or quoted back to the sender.

import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { eventBus } from "@/lib/events/bus"
import { assignTicketRoundRobin } from "@/lib/operations/round-robin"
import type { GuestStay } from "./identity"

export const IDENTITY_SUBCATEGORY = "IDENTITY_CHECK"
const DAY = 24 * 60 * 60 * 1000

/** One ticket per property involved. Returns true when at least one team has it (now or from earlier today). */
export async function raiseIdentityCheck(phone: string, candidates: GuestStay[], request: string, dedupe: boolean): Promise<boolean> {
  const sender = "identity:" + createHash("sha256").update(phone).digest("hex").slice(0, 24)
  const propertyIds = [...new Set(candidates.map((s) => s.unit.propertyId))].slice(0, 3)
  let raised = false

  for (const propertyId of propertyIds) {
    if (dedupe) {
      const open = await prisma.ticket.findFirst({
        where: {
          propertyId, reporterId: sender, subcategory: IDENTITY_SUBCATEGORY,
          status: { notIn: ["RESOLVED", "VERIFIED", "CLOSED"] }, createdAt: { gte: new Date(Date.now() - DAY) },
        },
        select: { id: true },
      })
      if (open) {
        raised = true
        continue
      }
    }

    const rooms = [...new Set(candidates.filter((s) => s.unit.propertyId === propertyId).map((s) => s.unit.name))].join(", ")
    const description = `Identity check needed (number ending ${phone.slice(-4)}, rooms: ${rooms}). ${request} Confirm who this is before sharing anything.`
    const ticket = await prisma.ticket.create({
      data: {
        propertyId, description: description.slice(0, 1000), priority: "MEDIUM", status: "OPEN",
        category: "GUEST_REQUEST", subcategory: IDENTITY_SUBCATEGORY, reporterType: "MANAGEMENT", reporterId: sender,
        slaDeadline: new Date(Date.now() + DAY), responseSlaDeadline: new Date(Date.now() + 30 * 60 * 1000),
      },
    })
    raised = true
    await eventBus.emit("TICKET_CREATED", {
      ticketId: ticket.id, propertyId, category: ticket.category, priority: ticket.priority, description: ticket.description,
    })
    await assignTicketRoundRobin(ticket.id)
  }
  return raised
}
