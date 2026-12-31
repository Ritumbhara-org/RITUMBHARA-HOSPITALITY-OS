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
The daily Hostex sync also fills older bookings by itself, a few hundred a run. Without the table everything else still works.

## Revenue, commission and profit (`lib/analytics/money.ts`)

`Reservation.totalAmount` means different things by channel, so analytics restates every booking first:

- Airbnb, and old OTA bookings with no channel name: the total is Airbnb's payout (rate + GST - 15.5% fee). The rate comes
  from the GST on the booking, or from the fee when there was no GST. Checked against the accounts, July-November 2026.
- Direct: what the guest paid. GST is taken out for stays from 25 September 2026 (5%, or 18% above 7,500 a night).
- Other channels: Hostex's own rate and commission from `ReservationFact`. Until known, commission is shown as unknown.

Profit = net revenue - costs, one calendar month at a time, per unit. Costs are in `UnitExpense`
(`prisma/sql/2026-12-31_unit_expenses.sql`, run once), from the monthly accounts up to November 2026
and from the expenses entered in Hostex from December 2026 (`copyFromHostex`: daily and whenever the Profit tab is opened;
read-only, replaces its own copy). More can be typed in on the Profit tab. A cost naming several units is split
equally. A Hostex expense with no unit is shared by the property its item names (first word of the property name), or by
all live units when it names none. Never enter channel commission or GST as a cost: both are already out of revenue. A unit with no costs entered
shows no profit. Loan EMIs, income tax and owner payouts are not included.

Fixed costs (`FixedCost`, `prisma/sql/2026-12-31_fixed_costs.sql`) are added to every month from their first, in full from the 1st, one per
unit. They are worked out when read, so nothing has to run. A change from a later month leaves earlier months alone. The Profit tab warns
when a unit's fixed cost was also entered in Hostex or by hand.

## Owner accounts
Rules in `lib/analytics/owners.ts`, from December 2026 (`OWNERS_FROM`). Tables: `prisma/sql/2026-12-31_owner_accounts.sql`, run once before
the code. Names and terms are only in the database (`AssetOwner`), never in the repo.
Revenue without GST - commission - guest refunds - costs = profit. The company's share is a percentage of profit, or of revenue after
commission; units marked as the company's own pay nobody. A loss is carried into the next month. TDS comes off the balance.
"Mark as paid" moves no money: it records the payment (`OwnerPayment`) and freezes that month's figures. A part payment carries the rest forward.
An admin can move a Hostex expense to another head (`UnitExpense.fixedCategory`); the next copy keeps it.
