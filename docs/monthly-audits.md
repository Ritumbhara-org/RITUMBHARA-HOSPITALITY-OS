# Monthly website audits

The SEO and UX audits of https://www.ritumbhara.com/ run once a month and are recorded in the Implementation Log Google
Sheet (`docs/dashboard.md`).

| Audit | Runs in | Started by | Time |
|---|---|---|---|
| SEO (`docs/seo-audit.md`) | This app: `GET /api/cron/seo-audit` | `vercel.json` | 04:20 UTC, between 9:30 and 10:30 AM IST on Vercel Hobby |
| UX | GitHub Actions, repo `website-ux-conversion-agent`, because it needs a real browser. It sends its result to `POST /api/audits/ux` | `.github/workflows/monthly-ux-audit.yml` there | 06:50 UTC, 12:20 PM IST. GitHub can start late |

Both are started on the 1st, 2nd and 3rd. Once a month is recorded, later runs do nothing, so the 2nd and 3rd are retries.
To run one by hand: Vercel, Settings, Cron Jobs, Run (SEO), or GitHub, Actions, Monthly UX audit, Run workflow (UX).

## What is written
Everything from one run goes to Google in a single request that is applied completely or not at all.

- **Implementation Log**: one `Recommended`, `Live` row for each new rule-based issue. Existing rows are never changed.
- **Audit Runs**: one row for every run, failed ones included: times, status, score, pages, issue counts, new log IDs and AI
  suggestions. The first run creates the tab. AI suggestions are only kept here.

`Partial` means the AI answer was missing or incomplete, or a page did not load properly. The rule-based issues are still
logged, and the month counts as done. `Failed` runs log no issues and are tried again.

The two scores are not comparable: SEO is the share of checks passed, UX starts at 100 and loses points for each finding.

## Where to see it
`/ux-audit` and `/seo-audit` show the latest result, the open recommendations and every past run, read live from the two tabs
(`lib/audits/history.ts`, read-only). A failure alert opens the page of the audit that failed. The findings are in English. The
UX Agent's evidence and screenshots are not kept by the monthly run; start an audit in the UX Agent itself to see them.

## No duplicates
Each row's Notes end with a key such as `Key: seo:thin_content` or `Key: ux:WA_MISSING`. **Do not remove it.** An issue is
added only when:

- no row has its key (or, if the key was removed, the same Area and Change), or
- every row that has it is `Implemented` or `Measured`, meaning the issue came back.

Rows with any other status, even one the team made up, stop the issue from being added again. An open row covers the
issue for the whole website: new pages with the same issue show in Audit Runs, not as a new row.

To run a month again, delete its rows from Audit Runs, then run the job.

## Failures
- Every attempt that reaches the OS has a `SyncLog` row (`SEO_AUDIT` or `UX_AUDIT`). A failure also alerts the admin (bell
  and phone).
- A row that stays `PARTIAL` with no `completedAt` means the job was cut off. No alert is sent for that; the next retry runs
  normally.
- If the UX job cannot reach the OS at all, or its secret is wrong, only GitHub shows the failed run.
- `MessageClaim` rows stop two runs, or two writes to the Sheet, at the same time. They expire after 15 minutes.

## Setup
1. Share the Implementation Log Sheet with the OS service account (`GCP_SERVICE_ACCOUNT_EMAIL`) as **Editor**.
2. For UX: set `UX_AUDIT_SECRET` (at least 16 characters, 32 or more recommended) to the same value in Vercel (Production)
   and in the GitHub repo's Actions secrets. The GitHub repo also needs `GROQ_API_KEY`. GitHub never gets `CRON_SECRET`.

`IMPLEMENTATION_LOG_SHEET_ID`, `GCP_*`, `CRON_SECRET` and `GEMINI_API_KEY` are already used by the OS.
