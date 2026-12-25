// The comparison page's content. A server component with no script of its own, and no button that changes anything.
import type { ReactNode } from "react"
import type { Row } from "@/lib/reconcile/compare"
import type { ComparisonResult } from "@/lib/reconcile/run"

const th = "px-3 py-2 text-left font-medium text-muted-foreground"
const td = "px-3 py-2 align-top"

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="border-b bg-muted/40"><tr>{head.map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((cells, i) => <tr key={i} className="border-b last:border-0">{cells.map((c, j) => <td key={j} className={td}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

function Section({ title, count, note, children }: { title: string; count: number; note?: string; children: ReactNode }) {
  return (
    <details className="rounded-lg border p-4" open={count > 0 && count <= 20}>
      <summary className="cursor-pointer font-semibold">{title} ({count})</summary>
      <div className="mt-3 space-y-3">
        {note && <p className="text-sm text-muted-foreground">{note}</p>}
        {count > 0 ? children : <p className="text-sm">None.</p>}
      </div>
    </details>
  )
}

const Rows = ({ rows, last }: { rows: Row[]; last: string }) => (
  <Table head={["Record", "Unit", "Stay", last]} rows={rows.map((r) => [r.ref, r.unit, r.stay, r.note])} />
)

export function ComparisonReport({ invented, action, missing, result }: { invented: boolean; action: string; missing: string[]; result: ComparisonResult | null }) {
  return (
    <div className="space-y-5">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Compare with Hostex</h1>
        <p className="text-sm text-muted-foreground">
          Read-only. It reads Hostex and the OS, shows where they differ, and changes nothing in either. No names or phone numbers are shown.
        </p>
      </header>

      {invented && (
        <p role="status" className="rounded-lg border-2 border-destructive p-3 text-sm font-semibold">
          Invented data. This preview is not connected to Hostex or to the OS bookings, and every booking below is made up.
        </p>
      )}

      {missing.length > 0 ? (
        <p role="status" className="rounded-lg border p-3 text-sm">Not set up on this deployment. Missing: {missing.join(", ")}.</p>
      ) : (
        <form method="get" action={action}>
          <input type="hidden" name="run" value="1" />
          <button type="submit" className="rounded-md border px-4 py-2 text-sm font-medium">Run comparison</button>
          <span className="ml-3 text-sm text-muted-foreground">{invented ? "Uses invented data." : "Takes up to a minute."}</span>
        </form>
      )}

      {result && !result.ok && <p role="alert" className="rounded-lg border border-destructive p-3 text-sm text-destructive">{result.message}</p>}
      {result?.ok && <Results {...result} />}
    </div>
  )
}

function Results({ report: r, ranAt, requests, changedWhileReading, invented }: Extract<ComparisonResult, { ok: true }>) {
  const t = r.totals
  return (
    <div className="space-y-4">
      <p className="text-sm">
        Read on {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(ranAt)} IST, {invented ? "with no request to Hostex" : `with ${requests} booking requests to Hostex`}.
      </p>
      {changedWhileReading && <p role="alert" className="rounded-lg border border-destructive p-3 text-sm">A booking arrived while this was running. Run it again before relying on the missing bookings.</p>}

      <Table
        head={["", "Count"]}
        rows={[
          ["Hostex stays", t.hostexStays], ["Active", t.hostexActive], ["Cancelled", t.hostexCancelled], ["Awaiting acceptance or payment", t.hostexPending],
          ["OS bookings", t.osBookings], ["With a Hostex code", t.osWithCode], ["Without a Hostex code", t.osWithoutCode],
          ["Found in both", t.matched], ["Found in both, no difference", t.identical], ["Cancelled in Hostex, never in the OS", t.cancelledNeverImported],
        ]}
      />

      <Section title="In Hostex, missing in the OS" count={r.missingInOs.length}><Rows rows={r.missingInOs} last="Channel" /></Section>
      <Section title="Has a Hostex code, not returned by Hostex" count={r.notInHostex.length} note="Check each one in Hostex. This is not proof that it was cancelled."><Rows rows={r.notInHostex} last="Note" /></Section>
      <Section title="Differences" count={r.differences.length}>
        <Table head={["Difference", "Bookings"]} rows={r.differenceCounts.map((c) => [c.difference, c.count])} />
        <Table head={["Record", "Unit", "Stay in the OS", "Differs"]} rows={r.differences.map((d) => [d.ref, d.unit, d.stay, d.differences.join(", ")])} />
      </Section>
      <Section title="Orders with several rooms" count={r.multiRoom.length}><Rows rows={r.multiRoom} last="Rooms" /></Section>
      <Section title="OS bookings with no Hostex code" count={r.noCode.length} note={`${r.noCodeWalkInsWithoutMatch} walk-in or direct bookings with no likely match are not listed.`}><Rows rows={r.noCode} last="Best match in Hostex" /></Section>
      <Section title="Departure not confirmed" count={r.unconfirmedDepartures.length} note="The booked checkout has passed, but nobody marked the guest as checked out. Hostex does not report departures, so this is not a Hostex difference."><Rows rows={r.unconfirmedDepartures} last="Evidence" /></Section>
      <Section title="Guest records shared by many bookings" count={r.sharedGuests.length} note="The same guest record is in different rooms on the same nights.">
        <Table head={["Guest record", "Bookings", "Units", "Overlapping pairs", "Different names in Hostex"]} rows={r.sharedGuests.map((g) => [g.ref, g.bookings, g.units, g.overlaps, g.hostexNames])} />
      </Section>
      <Section title="Units and properties not linked" count={r.mapping.length}><Table head={["Hostex property", "Unit", "Problem"]} rows={r.mapping.map((m) => [m.ref, m.unit, m.note])} /></Section>
      <Section title="Next 90 nights, by unit" count={r.nights.length} note="A closed night with no booking is a manual block or something Hostex does not return as a booking.">
        <Table head={["Unit", "Closed", "Booked in Hostex", "Closed, no booking", "Booked but open", "OS differs"]} rows={r.nights.map((n) => [n.unit, n.closed, n.hostexBooked, n.closedWithoutBooking, n.openButBooked, n.osDiffers])} />
      </Section>
    </div>
  )
}
