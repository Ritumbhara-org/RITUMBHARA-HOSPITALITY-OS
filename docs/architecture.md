# Ritumbhara Hospitality OS - V3 Architecture

## System Objective
Ritumbhara Hospitality OS is a lightweight Hospitality Operations + Guest Engagement platform.
Bookings come from the Hostex channel manager (Airbnb, Booking.com, Agoda and other OTAs) and from bookings the team
enters by hand. See `docs/hostex.md`.

Intellistay was the previous PMS. Its sync was removed; `intellistayReservationId` / `intellistayGuestId` stay on past
records as read-only history.

## Data Flow

`Hostex` → `Hospitality OS` → `Operations / Guest / Team / WhatsApp`

1. **Inbound**: Hostex webhook (real time) plus the `/api/cron/hostex-sync` safety-net pull bring in reservations,
   guests and OTA guest messages.
2. **Operations Layer**: OS translates booking events into actionable workflows (e.g., checkout → housekeeping task).
3. **Communication Layer**: OS interfaces with WhatsApp API to send guest confirmations, pre-arrival details, and team task assignments.

## Module Boundaries

1. **Auth Module**: NextAuth.js based authentication for Team and Management.
2. **Dashboard Module**: Centralized view for Management to monitor arrivals, departures, unit status, and open tickets.
3. **Ticketing Engine**: Universal ticket creation (by guests or team) spanning maintenance, housekeeping, IT, etc. 
4. **Housekeeping Module**: Workflow engine for cleaning tasks based on unit status transitions.
5. **Guest Interface**: Self-service portal for guests to raise requests, order services, and communicate via WhatsApp.
6. **SEO Module**: AI-powered automation (via Anthropic API) for generating property-specific SEO metadata.

## North-Star Workflow
1. **BOOKING** made on an OTA or entered by the team (Hostex).
2. Synced to **HOSPITALITY OS**.
3. **GUEST CREATED / UPDATED** in the OS database.
4. Automated **WHATSAPP CONFIRMATION** sent.
5. **PRE-ARRIVAL** messaging initiated.
6. Guest **CHECK-IN** at property.
7. During the **GUEST STAY**, they or the team may raise an issue.
8. **TICKET CREATED** (with Category + Priority).
9. Ticket routed and **ASSIGNED** to a team member.
10. **TEAM WHATSAPP** notification sent.
11. Team member **ACCEPTS**, **STARTS**, and **RESOLVES** the ticket.
12. Management retains full **VISIBILITY** of the process.
13. **GUEST NOTIFIED** upon resolution.
14. Ticket goes to **CLOSE / REOPEN** state.

### Secondary Core Workflow (Checkout)
1. **CHECKOUT** detected (from PMS).
2. **HOUSEKEEPING TASK** created automatically.
3. **TEAM WHATSAPP** notification sent.
4. Housekeeper **ACCEPTS** and **STARTS** cleaning.
5. Post-clean, housekeeper takes **PHOTO**.
6. Task marked **COMPLETE**.
7. **UNIT = READY**.

---

## System Architecture Diagram

```mermaid
flowchart TD
    subgraph EXTERNAL["External Systems"]
        PMS["🏨 Hostex\n(Channel manager)"]
        WA["📱 WhatsApp Business API"]
    end

    subgraph APP["Ritumbhara Hospitality OS (Next.js)"]
        direction TB
        API["REST API Layer\n/api/*\n(Zod Validated)"]
        SA["Server Actions\n(Mutations)"]
        PAGES["Pages / UI\n(Dashboard, Reservations,\nGuests, Units, Operations)"]
        SEO["SEO Automation\n/api/seo"]
    end

    subgraph DB["Database Layer"]
        PG["🐘 PostgreSQL\n(Docker · Port 5433)"]
        ORM["Prisma ORM v5"]
    end

    subgraph MODELS["Core Models"]
        M1["Property"]
        M2["Unit"]
        M3["Guest"]
        M4["Reservation"]
        M5["Ticket"]
        M6["TeamMember"]
        M7["HousekeepingTask"]
        M8["Membership"]
        M9["WhatsAppMessage"]
    end

    PMS -->|"Webhook / Sync"| API
    API --> ORM
    SA --> ORM
    ORM --> PG
    PG --> MODELS
    PAGES --> SA
    PAGES --> API
    API --> WA
    SEO --> API
```

## Module Map

```mermaid
graph LR
    Dashboard --> Reservations
    Dashboard --> Operations
    Dashboard --> Units
    Reservations --> Guests
    Operations --> Tickets
    Tickets --> TeamMembers
    Guests --> Membership
    Units --> HousekeepingTasks
    HousekeepingTasks --> TeamMembers
```

