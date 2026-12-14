import Link from "next/link"
import { correctGuestLinkAction } from "@/app/actions/hostex-review"
import { requireAdminPage } from "@/lib/auth/guard"
import { loadGuestLinkReview } from "@/lib/hostex/guest-fix"

export const dynamic = "force-dynamic"

const RESULTS: Record<string, string> = {
  done: "Done. The booking now has its own guest record.",
  no_longer_differs: "Nothing changed: the booking now matches Hostex.",
  no_name: "Nothing changed: Hostex has no guest name for this booking.",
  not_found: "Nothing changed: the booking was not found in Hostex.",
  changed: "Nothing changed: someone else edited this booking. Check it again.",
}

export default async function HostexReviewPage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  await requireAdminPage("/guests/hostex-review")
  const { result } = await searchParams
  const review = await loadGuestLinkReview().catch(() => null)

  return (
    <div className="space-y-4">
      <div>
        <Link href="/guests" className="text-sm underline">Guests</Link>
        <h1 className="text-2xl font-bold">Check Hostex guests</h1>
        <p className="text-sm text-muted-foreground">
          Bookings where the guest in the OS differs from Hostex. Check each one in Hostex first. Correcting creates a new
          guest record for that booking only. Tickets, loyalty points and inbox chats stay with the old record.
        </p>
      </div>
      {result && RESULTS[result] && <p role="status" className="rounded-lg border p-3 text-sm">{RESULTS[result]}</p>}
      {!review ? (
        <p className="text-sm text-destructive">Could not read Hostex. Check the connection and try again.</p>
      ) : (
        <>
          <p className="text-sm">
            {review.checked} current and upcoming bookings checked, {review.rows.length} to review
            {review.unchecked ? `, ${review.unchecked} not returned by Hostex (not checked)` : ""}.
          </p>
          <ul className="space-y-3">
            {review.rows.map((row) => (
              <li key={row.reservationId} className="rounded-lg border p-4 text-sm">
                <p className="font-semibold">
                  {row.checkIn} · {row.code} · {row.status}
                </p>
                <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">In the OS</dt>
                    <dd>{row.os.name}<br />{row.os.phone || "no number"}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">In Hostex</dt>
                    <dd>{row.hostex.name || "no name"}<br />{row.hostex.phone || "no number"}</dd>
                  </div>
                </dl>
                <form action={correctGuestLinkAction} className="mt-3 flex flex-wrap items-center gap-3">
                  <input type="hidden" name="reservationId" value={row.reservationId} />
                  <input type="hidden" name="seen" value={`${row.hostex.name}|${row.hostex.phone}`} />
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="confirmed" required /> I checked: Hostex is right
                  </label>
                  <button type="submit" className="rounded-md border px-3 py-1.5 font-medium">Give this booking its own guest</button>
                </form>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
