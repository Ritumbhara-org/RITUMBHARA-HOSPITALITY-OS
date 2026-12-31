# Analytics tab (`/analytics`)

Occupancy, ADR and RevPAR by the standard hotel definitions (STR, USALI). Maths: `lib/analytics/metrics.ts` (pure, tested).
Data: `lib/analytics/report.ts` (read-only). Definitions and known data gaps are also shown on the page, under "How it works".

- Finished nights only, in India dates. A stay's amount is spread evenly over its nights.
- Nights available: every unit from its first stay (or first Hostex calendar copy) until it left. Closed nights count.
  A unit has left when Hostex stopped listing it, or when all its coming nights are closed with no booking (the same rule
  as the Daily Management Summary).
- "What stands out" is fixed rules, not AI. Each needs enough nights before it speaks.

## Commission, booking dates and net figures

Kept in `ReservationFact`, a separate table. Run `prisma/sql/2026-12-31_reservation_facts.sql` once, then use "Copy commission
and booking dates from Hostex" on the Channels tab for past bookings. New and changed bookings are saved by the Hostex sync.
Without the table everything else still works.
