# Monthly website audits

`GET /api/cron/seo-audit` runs the Website SEO Audit (`docs/seo-audit.md`) on https://www.ritumbhara.com/ once a month and
records it in the Implementation Log Google Sheet (`docs/dashboard.md`).

The UX audit is not scheduled yet. The UX Agent's server sleeps when idle and then answers automated requests with a bot check.

## Schedule
`vercel.json` calls it on the 1st, 2nd and 3rd at 04:20 UTC (between 9:30 and 10:30 AM IST on Vercel Hobby). Once a month is
recorded, later calls do nothing, so the 2nd and 3rd are retries: Vercel does not repeat a failed job. To run it by
hand: Vercel, Settings, Cron Jobs, Run.

## What it writes
Everything from one run goes to Google in a single request that is applied completely or not at all.

- **Implementation Log**: one `Recommended`, `Live` row for each new rule-based issue. Existing rows are never changed.
- **Audit Runs**: one row for every run, failed ones included: times, status, score, pages, issue counts, new log IDs and AI
  suggestions. The first run creates the tab. AI suggestions are only kept here.

`Partial` means the AI answer was missing or incomplete, or a page did not load. The rule-based issues are still logged,
and the month counts as done. `Failed` runs log no issues and are tried again.

## No duplicates
Each row's Notes end with a key such as `Key: seo:thin_content`. **Do not remove it.** An issue is added only when:

- no row has its key (or, if the key was removed, the same Area and Change), or
- every row that has it is `Implemented` or `Measured`, meaning the issue came back.

Rows with any other status, even one the team made up, stop the issue from being added again. An open row covers the
issue for the whole website: new pages with the same issue show in Audit Runs, not as a new row.

To run a month again, delete its rows from Audit Runs, then run the job.

## Failures
Every attempt that starts an audit has a `SyncLog` row with `source = 'SEO_AUDIT'`. A failure also alerts the admin (bell and
phone). A row that stays `PARTIAL` with no `completedAt` means the job was cut off; no alert is sent for that, and the
next retry runs normally. A `MessageClaim` row stops two runs at the same time and expires after 15 minutes.

## Setup
1. Share the Implementation Log Sheet with the OS service account (`GCP_SERVICE_ACCOUNT_EMAIL`) as **Editor**.
2. Nothing else: `IMPLEMENTATION_LOG_SHEET_ID`, `GCP_*`, `CRON_SECRET` and `GEMINI_API_KEY` are already used by the OS.
