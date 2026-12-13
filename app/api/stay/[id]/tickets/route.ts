// Routine requests from the guest portal. Only for a viewer who proved the booking's number with a WhatsApp code.
// Emergencies don't need a code: see ../emergency/route.ts.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { TicketCategory, TicketPriority } from "@prisma/client";
import { isPortalOpen, stayViewer } from "@/lib/guests/portal-auth";
import { createGuestRequest } from "@/lib/guests/requests";
import { sameOrigin } from "@/lib/loyalty/member-api";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const { category, description, priority } = body ?? {};

    if (!category || typeof description !== "string" || !description.trim() || description.length > 1000
      || !Object.values(TicketCategory).includes(category) || (priority && !Object.values(TicketPriority).includes(priority))) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const reservation = await prisma.reservation.findUnique({ where: { id }, include: { unit: true } });
    if (!reservation || !isPortalOpen(reservation)) {
      return NextResponse.json({ error: "Stay not found" }, { status: 404 });
    }

    if (!(await stayViewer(reservation.id).catch(() => null))) {
      return NextResponse.json({ error: "Please verify your number on this page first.", code: "VERIFY_REQUIRED" }, { status: 401 });
    }

    const slaHours = priority === "HIGH" ? 2 : priority === "MEDIUM" ? 4 : 24;
    const result = await createGuestRequest(reservation, {
      category: category as TicketCategory,
      description,
      priority: (priority as TicketPriority) || "MEDIUM",
      slaHours,
      via: "CREATED_BY_GUEST",
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

    // Only the ID goes back: the row holds internal fields.
    return NextResponse.json({ success: true, ticketId: result.ticketId, ...(result.duplicate ? { duplicate: true } : {}) });
  } catch (error) {
    console.error("[Guest Ticket Error]", (error as Error)?.name);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
