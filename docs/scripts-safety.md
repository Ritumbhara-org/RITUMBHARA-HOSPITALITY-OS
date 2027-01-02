# Running scripts safely

Every script that deletes, overwrites or sends goes through `scripts/lib/guard.ts`. Two exceptions: `hostex-map.ts` links rooms to Hostex listings and has its own dry run, and `test-whatsapp.ts` sends one test message to the number in `TEST_WHATSAPP_PHONE`.

| | What you type |
|---|---|
| See what it would do | Nothing extra. A dry run is the default |
| Run it on a local database | `--apply --confirm=<name>` |
| Run it on a remote database | Only `reconcile-stays`, `seed-unit-guides` and `seed-team`: also `--database=<last 4 characters of the project ref> --backup-verified`. Get the owner's approval first |

Scripts that wipe data or message guests in bulk never run on a remote database. No flag changes that.

`check-db.ts` only counts.

## Private data

Entry details, staff numbers and guest data are never committed. Scripts read them from the git-ignored folder `private/`; the formats are in `scripts/examples/`. To change one unit or one person, use the Units or Team page. `tests/repo-private-values.test.ts` fails when such a value is added to the code.
