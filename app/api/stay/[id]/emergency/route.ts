// Safety, security and medical emergencies from the guest portal. No code needed, on purpose.
//
// Without a verified session the report is marked UNVERIFIED and the answer says nothing about the booking: the
// same words whoever holds the link. Staff confirm the guest before treating it as theirs.

import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { CALL_NOW, EMERGENCY_TYPES, type EmergencyType } from "@/lib/guests/emergency-types"
import { stayViewer } from "@/lib/guests/portal-auth"
import { reportEmergency } from "@/lib/guests/requests"
import { json, readJson, sameOrigin } from "@/lib/loyalty/member-api"
import { isCurrentStay } from "@/lib/tickets/ownership"

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return json({ error: "forbidden" }, 403)
  try {
    const { id } = await params
    const body = await readJson(request)
    const type = String(body.type ?? "") as EmergencyType
    const details = typeof body.details === "string" ? body.details.slice(0, 1000) : ""
    if (!Object.hasOwn(EMERGENCY_TYPES, type)) return json({ error: `Choose what is happening. ${CALL_NOW}` }, 400)

    const reservation = await prisma.reservation.findUnique({ where: { id }, include: { unit: true } })
    // Current stays only: an old forwarded link must not be able to raise an alarm.
    if (!reservation || !isCurrentStay(reservation, new Date())) {
      return json({ error: `We can't take this report online. ${CALL_NOW}` }, 404)
    }

    const verified = Boolean(await stayViewer(reservation.id).catch(() => null))
    const result = await reportEmergency(reservation, { type, details, verified })
    if (!result.ok) return json({ error: result.error }, result.status)

    const received = result.alerted ? "Your report is logged for our team." : "We saved your report but could not alert the team."
    const next = verified ? "" : " They will confirm your booking with you."
    return NextResponse.json({ success: true, message: `${received}${next} ${CALL_NOW}` }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[Guest Emergency Error]", (error as Error)?.name)
    return json({ error: `Something went wrong. ${CALL_NOW}` }, 500)
  }
}
