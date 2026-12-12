import { getPortalStay } from "@/lib/guests/portal";
import { getMemberSession } from "@/lib/loyalty/member-session";
import { systemWhatsAppNumber } from "@/lib/whatsapp/meta/config";
import { notFound } from "next/navigation";
import { GuestPortalClient } from "@/components/guest-portal/guest-portal-client";
import { portalState } from "@/lib/feedback/portal";

export const dynamic = "force-dynamic";

export default async function StayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Only the fields the page shows reach the browser: see lib/guests/portal.ts.
  // Loyalty details show only to someone signed in as that member; the booking link alone is not enough.
  const member = await getMemberSession().catch(() => null);
  const stay = await getPortalStay(id, member?.id ?? null);

  if (!stay) {
    notFound();
  }

  // The number guests message: Meta's when Meta is the active provider, else Twilio's.
  const whatsappNumber = systemWhatsAppNumber().replace('+', '');

  // Feedback is extra: a problem there must not take the portal down.
  const feedback = await portalState(stay.id).catch(() => "closed" as const);

  return <GuestPortalClient stay={stay} whatsappNumber={whatsappNumber} feedback={feedback} />;
}
