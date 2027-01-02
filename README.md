# Ritumbhara Hospitality OS (V1 Sprint)

Ritumbhara Hospitality OS is a lightweight Hospitality Operations + Guest Engagement platform that sits on top of the Hostex channel manager
(Airbnb, Booking.com, Agoda and other OTAs; see `docs/hostex.md`). Intellistay was the previous PMS; its sync was
removed and its old booking IDs are kept on past reservations for reference.

It connects:
`PMS → Operations → Team → Guest → WhatsApp → Management`

## Tech Stack
- Next.js 14 (App Router) + TypeScript
- PostgreSQL + Prisma ORM
- Tailwind CSS + shadcn/ui
- Zod for validation
- NextAuth.js for auth
- Single monorepo — frontend + API routes together

## Setup Instructions

1. Clone the repository.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and fill in the values:
   ```bash
   cp .env.example .env
   ```
4. Create the tables in a **local** database. Never run this or the next step with a production address in `.env`:
   ```bash
   npx prisma db push
   ```
5. Add sample data. This empties the database first, so it only runs on a local one:
   ```bash
   npx prisma db seed -- --apply --confirm=seed
   ```
6. Run the development server:
   ```bash
   npm run dev
   ```

## Documentation
- [Architecture](docs/architecture.md)
- [Data Flow](docs/data-flow.md)
- [User Journeys](docs/journeys.md)
- [Scheduled automations](docs/automations.md)
- [Running scripts safely](docs/scripts-safety.md)

## Weekly Milestones
- **Week 1 (Day 1-7)**: V3 Foundation + UI/UX + SEO Automation
- **Week 2**: WhatsApp Integration & Core Workflows (Planned)
