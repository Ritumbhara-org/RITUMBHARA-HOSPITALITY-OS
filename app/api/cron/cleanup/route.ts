import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { cronGuard } from "@/lib/auth/cron";
import { pruneNotifications } from "@/lib/notifications/service";
import { LIMIT_KEY_PREFIX } from "@/lib/feedback/limit";

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // Allow up to 60 seconds

export async function GET(request: Request) {
  // Cron service only: requires "Authorization: Bearer <CRON_SECRET>"; refused if CRON_SECRET is not configured.
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    console.log("Triggering scheduled WhatsApp message cleanup...");

    // Calculate the date 30 days ago
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    // Delete records older than 30 days
    const result = await prisma.whatsAppMessage.deleteMany({
      where: {
        createdAt: {
          lt: thirtyDaysAgo
        }
      }
    });

    console.log(`Deleted ${result.count} old WhatsApp messages.`);

    // Read admin notifications older than 30 days go too (best effort: never fails the cleanup).
    await pruneNotifications().catch((err) => console.error("Notification prune failed:", err));

    // Rate-limit slots are only needed for the hour they cover (best effort).
    await prisma.messageClaim
      .deleteMany({ where: { key: { startsWith: LIMIT_KEY_PREFIX }, createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } })
      .catch((err) => console.error("Limit cleanup failed:", (err as Error)?.name));

    return NextResponse.json({
      status: "success",
      message: `Cleanup completed. Deleted ${result.count} messages older than 30 days.`,
      timestamp: new Date().toISOString()
    }, { status: 200 });

  } catch (error: any) {
    console.error("Cron cleanup endpoint error:", error);
    return NextResponse.json({
      status: "skipped",
      reason: error.message || "Internal error during cleanup"
    }, { status: 200 });
  }
}
