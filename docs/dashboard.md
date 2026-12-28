# Dashboard

Page: `/dashboard` (admin only). The Daily Management Summary (`lib/dashboard/daily-summary.ts`) covers bookings, new leads,
open complaints and open tasks. Under it, "Website, feedback and implementation" (`components/dashboard/growth-section.tsx`)
has three more cards. All of it is read live on each load: no tables, no scheduled jobs, nothing is stored.

| Card | Source | Code |
|---|---|---|
| Website visitors | Google Analytics 4: last 7 full days, the 7 before, top 3 channels | `lib/dashboard/website-traffic.ts` |
| Guest feedback | `Feedback` table, the same counts as `/feedback` | `lib/dashboard/feedback-metrics.ts` |
| Changes implemented | The Implementation Log Google Sheet | `lib/dashboard/implementation-log.ts` |

Each card loads on its own. When its source cannot be read it says "Unavailable", never zero.

## Settings

Both Google cards use the leads service account (`GCP_*`, see `lib/leads/google-auth.ts`) with read-only scopes.

| Variable | Value | Access the service account needs |
|---|---|---|
| `GA4_PROPERTY_ID` | The numeric property ID, not the `G-` tag ID | Viewer on the GA4 property. The Google Analytics Data API must be on in the Google Cloud project |
| `IMPLEMENTATION_LOG_SHEET_ID` | Sheet ID or URL | Viewer on the Sheet. Editor for the monthly audits (`docs/monthly-audits.md`) |

Without them the cards say "not connected yet" and the rest of the page is unchanged.

## Implementation Log

A separate Sheet, because the leads Sheet holds guest phone numbers. The tab must be called `Implementation Log`.

`Log ID, Date, Area, Change, Status, System, Evidence, Result, Entry type, Logged on, Notes`

- The dashboard needs `Date` (yyyy-mm-dd), `Change`, `Status` and `Entry type`.
- Status: `Recommended`, `Approved`, `Implemented`, `Measured`. The big number counts Implemented and Measured.
- Entry type: `Live`, or `Retrospective` for an entry added later from records.
- The monthly SEO and UX audits add `Recommended` rows and an `Audit Runs` tab (`docs/monthly-audits.md`).
