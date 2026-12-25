# Database security (Supabase)

- The app talks to Postgres only through Prisma, as the `postgres` role (table owner, `BYPASSRLS`). It never uses
  supabase-js or the Supabase anon / service_role keys.
- The Supabase Data API roles (`anon`, `authenticated`) have no access to schema `public`: no `USAGE`, no table grants.
- Every table in `public` has Row Level Security enabled with no policies (deny all), as a second lock.
  See `prisma/sql/2026-12-10_enable_rls_public_tables.sql`.
- **New tables:** add `ALTER TABLE "<Table>" ENABLE ROW LEVEL SECURITY;` to the table's `prisma/sql` script, and do not
  grant anything to `anon` / `authenticated`. Only add RLS policies if a browser client is ever given direct access.
