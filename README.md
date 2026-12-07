# MSYK Membership Management System

A comprehensive membership management platform built with React Router 7, TypeScript, and Prisma, designed to manage makerspace memberships, workshops, equipment bookings, and volunteer coordination.

This is the single source of truth for the project — setup, user documentation, architecture, database schema, route map, and development patterns. Both humans and agentic coding tools should read this file before making changes.

## Table of Contents

- [Local Development Setup](#local-development-setup)
- [Browser Testing (Playwright MCP)](#browser-testing-playwright-mcp)
- [Environment Variables & Configuration](#environment-variables--configuration)
- [User Documentation](#user-documentation)
- [Architecture Overview](#architecture-overview)
- [Core System Concepts](#core-system-concepts)
- [System Architecture & Database Schema](#system-architecture--database-schema)
- [Components Architecture](#components-architecture)
- [Backend Models & Data Layer](#backend-models--data-layer)
- [Development Patterns](#development-patterns)
- [Testing Strategy](#testing-strategy)
- [Complete Route Map](#complete-route-map)
- [Common Tasks](#common-tasks)
- [Further Documentation](#further-documentation)

## Local Development Setup

### Prerequisites

**Minimum Requirements:**
- Node.js 20+
- React 18+
- React DOM 18+

**Recommended (Latest as of 2025):**
- Node.js 22
- React 19
- React DOM 19
- npm 11
- PostgreSQL 17 with pgAdmin 4

### Installation & Setup

1. **Clone the repository**
   ```bash
   git clone <repository-url>
   cd mysk-membership
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Database configuration**

   Copy `.env.example` to `.env` and fill it in (`cp .env.example .env`). It lists every variable with placeholders only. See [Environment Variables & Configuration](#environment-variables--configuration) for what each one does.

   For Stripe: visit the [Stripe dashboard](https://dashboard.stripe.com) to get API keys. Use `sk_live_`/`pk_live_` for production and `sk_test_`/`pk_test_` for development.

4. **Database migration**
   ```bash
   npx prisma generate --schema prisma/schema.prisma
   npx prisma migrate dev
   ```

   Production applies migrations with `npx prisma migrate deploy`, never `migrate dev`. `20261111005403_payment_fulfillment_and_session_version` (`User.sessionVersion`, `PaymentFulfillment`, `EquipmentCheckout`) must be deployed before the code that uses it. `20261206222922_add_query_indexes` adds indexes only (see [Indexes](#key-features--relationships)); the code runs without it, just slower on a production-sized database. `20261206230512_user_workshop_added_by_admin` adds the nullable `UserWorkshop.addedByAdminId` and must be deployed before the admin attendance code runs, since View Users and the users table select it.

5. **Start development server**
   ```bash
   npm run dev
   ```

   The application will be available at `http://localhost:5173`

### Development Commands

**Running the application:**
```bash
npm run dev              # Start development server (client + server concurrently)
npm run dev:client       # Start React Router dev client only
npm run dev:server       # Start server only
npm run build            # Production build
npm start                # Run production server
npm run typecheck        # Type check and generate React Router types
npm test                 # Run Jest tests
```

**Database operations:**
```bash
# Generate Prisma client (required after schema changes)
npx prisma generate --schema prisma/schema.prisma

# Create and apply migrations
npx prisma migrate dev

# Seed database with test data (requires NODE_ENV=development)
npx tsx seed.ts

# Open Prisma Studio (visual database manager)
npx prisma studio
```

### Browser Testing (Playwright MCP)

`.mcp.json` at the repo root registers the [`@playwright/mcp`](https://www.npmjs.com/package/@playwright/mcp) server, which gives agentic coding tools (Claude Code and anything else that reads `.mcp.json`) a real Chromium browser for verifying changes against the running app.

```jsonc
// .mcp.json — project-scoped, committed, shared with the team
{
  "mcpServers": {
    "playwright": {
      "type": "stdio",
      "command": "npx",
      "args": ["@playwright/mcp@latest"],
      "env": {}
    }
  }
}
```

To use it:

```bash
npm run dev            # nothing auto-starts the app; the MCP server only drives the browser
npx tsx seed.ts        # seeded accounts, if the flow needs a login (NODE_ENV=development)
npx playwright install chromium   # one-time, only if the browser binary is missing
```

Then browse `http://localhost:5173`. This is for **interactive verification** — clicking through a flow, checking what a page renders, reading console errors. Automated regression tests belong in `tests/` under Jest; see [Testing Strategy](#testing-strategy).

#### Test accounts

`npx tsx seed.ts` creates six users covering every role level. All of them share the password `password`:

| Email | Password | Role level | How the level is earned |
|-------|----------|-----------|--------------------------|
| `testuser1@gmail.com` | `password` | 1 — **Admin** (`roleUserId: 2`) | Admin role; no orientation or membership |
| `testuser2@gmail.com` | `password` | 1 | Registered only |
| `testuser3@gmail.com` | `password` | 1 | Registered only |
| `testuser4@gmail.com` | `password` | 2 | Passed a past General Orientation |
| `testuser5@gmail.com` | `password` | 3 | Orientation + active **Makerspace Member** membership |
| `testuser6@gmail.com` | `password` | 4 | Orientation + active **Drop-In 10 Pass** (`needAdminPermission`) + `allowLevel4` |

Use `testuser1` for admin flows, `testuser2`/`testuser3` for a plain registered user, and `testuser4`–`testuser6` for anything gated on role level — equipment booking windows, level 3 scheduling restrictions, level 4 door access.

None of these levels are written directly. The seed creates the rows that *earn* them — a `UserWorkshop` with `result: "passed"` on an orientation, a `UserMembership` with status `active`, the `allowLevel4` flag — and then derives `roleLevel` from those rows using the same rules as `startRoleLevelSyncCron()`. That cron re-derives the level every 15 seconds, so **editing `roleLevel` by hand does not stick**; change the underlying rows instead.

#### Paying in a browser test (Stripe test card)

Any flow that reaches checkout needs a card. With **test** Stripe keys (`sk_test_`/`pk_test_`) use Stripe's standard test card:

| Field | Value |
|-------|-------|
| Card number | `4242 4242 4242 4242` |
| Expiry | any future date (e.g. `08/29`) |
| CVC | any 3 digits |
| Name, email, billing address, postal code | any non-empty test values |

Only the card number is significant — every other field just has to be filled in. Never enter a real card, and never do this against live keys.

Two things follow from where the card is stored:

- **`QuickCheckout` only renders when the user has a saved payment method.** Without one, the payment page falls back to the standard Stripe form and the quick-checkout path is simply not on screen — which reads like a missing feature but is not. `getSavedPaymentMethod()` reads the separate `UserPaymentInformation` row and returns `null` unless both `stripeCustomerId` and `stripePaymentMethodId` are set on it
- **`npx tsx seed.ts` wipes it.** The seed calls `prisma.user.deleteMany()`, and `UserPaymentInformation` has `onDelete: Cascade` on its `user` relation, so saved cards go with the user rows. The seed creates no replacement

To put a card back on an account, log in as that user and go to **`/user/profile/paymentinformation` → Add Payment Method**, then fill the fields above. After that, `/dashboard/payment/...` and the equipment booking page both show the Quick Checkout block.

The server writes page snapshots and console logs into `.playwright-mcp/` at the repo root as you drive it. That directory is gitignored — it is session scratch, not something to commit.

## Environment Variables & Configuration

`.env.example` at the repo root lists every variable below with placeholders. Copy it to `.env`; never commit `.env`.

### Required Environment Variables

```env
DATABASE_URL="postgresql://USER:PASSWORD@HOST:PORT/DATABASE?schema=SCHEMA"
SESSION_SECRET=          # Signs the session cookie and keys its password-hash fingerprint (session expiry: 3 hours)
STRIPE_SECRET_KEY=       # Stripe secret key (sk_live_... or sk_test_...)
STRIPE_PUBLIC_KEY=       # Stripe publishable key (pk_live_... or pk_test_...)
BASE_URL=                # Application base URL (dev: http://localhost:5173)
WAIVER_ENCRYPTION_KEY=   # AES key for waiver PDF encryption
JWT_SECRET=              # Secret for password reset JWT tokens (1-hour expiry)

MAILGUN_API_KEY=         # Mailgun API key
MAILGUN_DOMAIN=          # Mailgun sending domain
MAILGUN_FROM_EMAIL=      # "From" email address
NODE_ENV=                # "development" locally; production sends email normally, and so does an unset value
```

`docker-compose` also reads `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` to create the database container.

### Development Email Guard

```env
EMAIL_DEV_REDIRECT=      # Development only. Every email goes to this address instead
```

The internal `sendMail()` helper in `app/utils/email.server.ts` (every email goes through it) checks this on every send. When `EMAIL_DEV_REDIRECT` is set, every email is delivered to that address with the subject prefixed `[DEV for <real recipient>] `. When it is unset and `NODE_ENV=development`, nothing is sent at all and the suppressed send is logged. In production, or with `NODE_ENV` unset (as the billing cron may run), mail is sent normally. The guard exists because a local `.env` can point at the live Mailgun domain. **Never set `EMAIL_DEV_REDIRECT` in production**, or every member's mail goes to one inbox. `tests/setup/env.ts` blanks it for jest so a developer's `.env` cannot reroute test mail.

### Optional Integration Variables

```env
# Google Calendar Integration
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_OAUTH_REDIRECT_URI=   # OAuth callback URL
GOOGLE_OAUTH_ENCRYPTION_KEY= # AES key for storing OAuth refresh token (min 32 chars)

# Brivo Door Access Control (first five required for Brivo to activate)
BRIVO_CLIENT_ID=             # Brivo OAuth2 client ID
BRIVO_CLIENT_SECRET=         # Brivo OAuth2 client secret
BRIVO_USERNAME=              # Brivo account username (for password grant)
BRIVO_PASSWORD=              # Brivo account password (for password grant)
BRIVO_API_KEY=               # Brivo API key (sent as api-key header)
BRIVO_BASE_URL=              # Optional; Brivo API host (normalized, then /v1/api appended; default: https://api.brivo.com/v1/api)
BRIVO_AUTH_BASE_URL=         # Optional; Brivo OAuth base URL (default: https://auth.brivo.com)
BRIVO_WEBHOOK_SECRET=        # Optional; HMAC secret for webhook signature verification
BRIVO_ACCESS_GROUP_LEVEL4=   # Optional; comma-separated Brivo group IDs (fallback if not set in AdminSettings)
```

Missing any of the five required Brivo variables disables the integration gracefully (warnings logged, no errors thrown).

### Stripe Environment Notes

- Live keys (`sk_live_`/`pk_live_`) for production; test keys (`sk_test_`/`pk_test_`) for development
- After switching Stripe keys, all `stripeProductId` values in the DB must be cleared and re-synced via Admin Settings → Stripe Integrations → Clear & Re-sync. The `stripe_gst_tax_rate_id` admin setting is also account-specific and is re-resolved automatically on the next membership checkout

## User Documentation

### For Unregistered Users (Guests)

**Public Website Access:**
- View public pages: Home, About, Programming, Spaces & Services, Get Involved
- Access information about workshops, equipment, and membership plans
- View event calendar and past workshops
- Contact information and staff details

**Registration Process:**
1. Navigate to `/register` to create an account
2. Fill in personal information, emergency contacts, and consent forms
3. Complete required consent agreements (media, data privacy, community guidelines, operations policy)
4. Optionally sign a digital waiver (PDF generated and encrypted on-server)
5. On success, redirected to `/login?registered=true` — a green confirmation banner appears on the login page

### For Registered Users (Members)

**Dashboard Access:**
After login, users are redirected to role-appropriate dashboards:
- Regular users: `/dashboard/user`
- Admins: `/dashboard/admin`

**Core Features:**

**Workshop Management:**
- Browse available workshops and orientations in `/dashboard/workshops`
- Register for workshops with automatic prerequisite checking
- View workshop details, pricing variations, and capacity information
- Handle multi-day workshops with connected occurrences
- Cancel registrations within the allowed timeframe
- Access workshop history and completion status in `/dashboard/myworkshops`

**Equipment Booking System:**
- View all available equipment in `/dashboard/equipments`
- Book equipment slots through time-based booking grid in `/dashboard/equipmentbooking/:id`
- Check equipment prerequisites and completion status
- View personal equipment bookings in `/dashboard/myequipments`
- Role-based access restrictions for Level 3 and Level 4 users

**Membership Management:**
- View and manage membership plans in `/dashboard/memberships`
- Upgrade, downgrade, or cancel memberships
- Automated billing with Stripe integration (monthly, quarterly, semiannual, or yearly cycles)
- Toggle auto-renew on/off from the Profile page (requires saved payment method)
- Membership status tracking and next billing date display
- Sign membership agreement forms (PDF generated and downloadable)

**Profile & Volunteer System:**
- Manage personal profile information in `/dashboard/profile`
- Update avatar, phone, emergency contacts
- Log volunteer hours with approval workflow in `/dashboard/volunteer`
- Track volunteer status and activity history
- Update payment information at `/user/profile/paymentinformation`
- Download signed waiver and membership agreement PDFs

**Payment Integration:**
- Secure payment processing through Stripe
- Saved payment methods for recurring charges and quick checkout
- GST calculation included in all payments
- Payment success confirmations at `/dashboard/payment/success`

### For Administrators

**Extended Dashboard Features:**

**User Management:**
- View all registered users in Admin Settings → User Settings (`/dashboard/admin/settings?tab=users`). The old `/dashboard/admin/users` page is gone and its URL redirects there
- The users table shows each member's phone number, emergency contact name, phone and email, **Orientation History** and **Waiver**. Orientation History lists passed orientation sessions with their dates, and **View all (n)** opens every attempt with its result (Passed, Failed, Cancelled, Registered or Pending result); a multi-day series is one entry. Waiver links to **View waiver**, which opens the signed PDF in a new tab, or reads "No waiver on file"
- Orientation History tags an entry recorded by an admin with **Added by admin**, and each cell ends with a **Record a workshop** link. It opens the shared `AddAttendeesDialog` for that member: pick a workshop (orientations are listed first), then one of its sessions. Only sessions attendance can be recorded on are offered (see **Add attendees** below)
- Modify user roles and permission levels (`allowLevel4` flag)
- Track volunteer status across all users
- Revoke or unrevoke membership access with custom messages
- View Brivo sync status and retry failed syncs

**Workshop Administration:**
- Create new workshops in `/dashboard/addworkshop`
- Edit existing workshops in `/dashboard/editworkshop/:workshopId`
- Offer workshops again with new occurrence scheduling in `/dashboard/workshops/offer/:id`
- Manage workshop pricing variations in `/dashboard/workshops/pricevariations/:workshopId`
- View registrations per workshop at `/dashboard/admin/workshop/:workshopId/users` with:
  - **Session picker:** the page loads one session at a time, chosen with `?occurrence=<id>` (any occurrence id of a multi-day series selects the whole series) or `?occurrence=all` for every session. With no valid parameter it opens on the session that most recently started, else the next upcoming one, and cancelled sessions only when nothing else exists. Sessions are built by `groupOccurrencesIntoSessions()` in `app/utils/workshop-sessions.ts` (client-safe), which treats a single-day occurrence as one session and a `connectId` series as one session, and labels each with its distinct registered users
  - **Result filter** — show only passed / failed / pending / cancelled registrations
  - **Date filter** — show only users who attended on a specific occurrence date (useful for bulk-passing an orientation session)
  - **Sort** — by last name, first name, registration date, or occurrence date(s); ascending or descending
  - Multi-day workshops show a collapsible row with per-day results; all filters work across both single-day and multi-day workshops
  - **Cancel Registration** — kebab menu (⋮) per row lets admins cancel any individual user's registration; works for all workshop types (single-day, multi-day, with/without price variations); sends a distinct admin-cancellation email to the user; creates a `WorkshopCancelledRegistration` audit record with `cancelledByAdmin: true` (always shows as "Yes" in Cancelled Events tab). Cancel and Move submit through a `useFetcher`, so a refusal reaches the page: Cancel shows a red banner (an already cancelled registration says so, and the list refreshes), Move keeps its dialog open with the server's reason. A success shows a green confirmation ("Registration cancelled. A cancellation email was sent to the member." or "Moved to <date>. The member was emailed.")
  - **Add attendees:** records people who attended the selected session without registering (a group orientation, say). The button shows only when one session is selected, not under All sessions, and is disabled with a hint for a session whose last day is still in the future or that has any day cancelled. The dialog searches users by name or email, then shows a review step before anything is written. See [Admin-Recorded Attendance](#admin-recorded-attendance) for the rules. Rows it created carry an **Added by admin** tag next to the first name, and their row menu shows **Remove (added by mistake)** instead of Cancel Registration
  - **Move Registration** — move a user from one occurrence of the workshop to another (`moveUserWorkshopRegistration()`, `actionType: "moveRegistration"`). The move is rejected unless the target occurrence belongs to the same workshop, has status `active`, is single-day (`connectId` is null), is not already booked by that user, and has capacity — including capacity on the user's existing price variation. The registration keeps its price variation, and `sendAdminWorkshopMoveEmail` notifies the user of the old and new dates
- Mark registrations passed/failed/pending. On the per-workshop page the result dropdown and **Pass All** post to that page's own action through a `useFetcher` (`actionType` `updateResults` or `passAll`), which keeps only ids belonging to this workshop (and, for Pass All, only `pending` rows) and calls `updateMultipleRegistrations()`; a failure shows a red banner and resets the dropdowns. The `/dashboard/admin` action (`routes/dashboard/admindashboardlayout.tsx`) still handles `updateRegistrationResult`, `passAll` and `updateMultipleResults`, though no page posts those three actions to it any more (a workshop card's Delete still posts there). Either way, changing an orientation result re-derives the member's role level with `recomputeUserRoleLevel()` (see [RBAC](#role-based-access-control-rbac))
- **All registrations** (`/dashboard/admin/workshop/users`, `alluserworkshop.tsx`, linked as **View all registrations** on View Users): every registration across all workshops, filtered, sorted and paged on the server, 50 per page (`getRegistrationsPage()`, filters parsed by the client-safe `app/utils/registration-filters.ts` and kept in the URL). Filters: workshop type, result, first/last name (every word must match), workshop name, and a session date range on the business calendar. Sort defaults to newest session first. Each workshop name links to that session's View Users. Result changes save in place through the page's own action (`actionType` `updateResult`). **Pass All** shows how many pending rows match the filters and passes only those, on every page: the server re-reads the filters and finds them with `getPendingRegistrationIds()`, so failed and cancelled rows are never changed. Both go through `updateMultipleRegistrations()`, so orientation levels are recomputed
- Cancel workshop occurrences and price variations

**Equipment Administration:**
- Add new equipment in `/dashboard/addequipment`
- Edit equipment details and availability in `/dashboard/equipment/edit/:id`
- Configure equipment prerequisites and booking restrictions
- Monitor equipment bookings in `/dashboard/allequipmentbooking` (**All bookings** on `/dashboard/equipments`, shown to admins only). A dated table of bookings, one row per booked half hour: date, time, machine, who booked it (name and email, or "Reserved for workshop: <name>" for a workshop's slots) and status (Booked, Reserved or Cancelled). It is paged on the server, 50 per page, earliest slot first (`getEquipmentBookingsPage()`, filters parsed by the client-safe `app/utils/equipment-booking-filters.ts` and kept in the URL). It opens on today through the next 14 days on the business calendar; the filters are a From/to date range, one machine, and **Show cancelled** (cancelled bookings are hidden by default). **Back to the next 14 days** clears them. Free slots are not listed
- Enable or disable a machine from the **Machines** section at the top of the same page (`toggleEquipmentAvailability()`)
- Duplicate equipment items

**System Configuration (`/dashboard/admin/settings`):**
- GST percentage for all payments
- Workshop and equipment visibility windows
- Google Calendar integration (connect/disconnect via OAuth)
- Brivo access group configuration
- Stripe Integrations — bulk sync all workshops, equipment, and membership plans to Stripe; Clear & Re-sync when switching Stripe environments
- Recurring membership discounts — see which members are on a discount, the coupon and its expiry, and end one early
- Planned closures and operational hours
- Volunteer hour approval workflow

**Reporting & Monitoring:**
- Access system reports in `/dashboard/admin/reports`
- View Winston server logs in `/dashboard/logs`
- Monitor issue reports and user feedback in `/dashboard/report`
- Access card management and logs in `/dashboard/accesslogs`

## Architecture Overview

### Technology Stack

**Backend:**
- React Router 7 (SSR) + Node.js
- TypeScript
- Prisma ORM + PostgreSQL
- Stripe — `stripe` v17 SDK, pinned to API version `2025-02-24.acacia` in every client instantiation
- Mailgun (transactional email, via `mailgun.js`)
- Winston (structured logging) → `logs/error.log` and `logs/all_logs.log`
- node-cron + setInterval (background jobs)
- Session-based authentication with signed cookies (3-hour expiry)

**Frontend:**
- React 19 + TypeScript
- Tailwind CSS + shadcn/ui (New York variant)
- React Hook Form + Zod
- FullCalendar (@fullcalendar/*)
- @tanstack/react-table

**External Integrations:**
- Stripe (payments + product catalog)
- Mailgun (email notifications)
- Google Calendar API (optional, workshop event sync)
- Brivo API (optional, door access control)
- Google OAuth (for Calendar integration)

### Project Structure

**Root Level:**
- `prisma/schema.prisma` — Database schema
- `package.json` — Dependencies and scripts
- `app/routes.ts` — Application routing configuration
- `seed.ts` — Database seed script
- `tests/`, `test-scripts/` — Jest tests and test-data scripts
- `scripts/reanchor-times.cjs` — production repair tool that re-anchors future session and slot times when the business timezone's rule changes (see [Business Timezone](#business-timezone))
- `scripts/role-level-dry-run.ts`: read-only health check of what the role level sync and occurrence status jobs would still change; zero on a healthy server (see [Cron Jobs](#cron-jobs))
- `.env.example` — every environment variable, with placeholders

**Application Structure:**
```
app/
├── routes/              # File-based routing (configured in app/routes.ts)
│   ├── _index.tsx
│   ├── home.tsx
│   ├── authentication/  # Login, register, password reset, logout
│   ├── about/           # About, board, staff, contact
│   ├── programming/     # Workshop calendar, events, special programs
│   ├── spaceandservices/# Spaces, equipment info, rentals, fabrication
│   ├── getinvolved/     # Volunteer, job opportunities
│   ├── api/             # Server-side API endpoints
│   ├── dashboard/       # Protected user/admin routes
│   └── brivo.callback.tsx       # Brivo webhook endpoint
│
├── models/              # Server-side business logic (*.server.ts)
│   ├── user.server.ts           # User management, role sync cron
│   ├── role-level.server.ts     # recomputeUserRoleLevel(): one user's level, saved and door-synced
│   ├── admin-attendees.server.ts # Admin-recorded attendance: preview, add, remove
│   ├── workshop.server.ts       # Workshop lifecycle, registration, occurrence status cron
│   ├── equipment.server.ts      # Equipment booking and management
│   ├── membership.server.ts     # Membership plans, billing cron, revocation
│   ├── payment.server.ts        # Stripe integration, checkout, refunds
│   ├── profile.server.ts        # User profiles, volunteer hours
│   ├── admin.server.ts          # Admin settings, Google Calendar config, planned closures
│   ├── access_card.server.ts    # Access card management
│   ├── accessLog.server.ts      # Access log tracking
│   └── issue.server.ts          # Issue reporting with screenshot uploads
│
├── services/            # External service integrations (*.server.ts)
│   ├── brivo.server.ts               # Brivo API client
│   ├── access-control-sync.server.ts # Door access sync logic
│   ├── stripe-sync.server.ts         # Stripe Product sync
│   └── stripe-discounts.server.ts    # Recurring membership discounts, GST tax rate, renewal invoices
│
├── utils/               # Utilities and helpers
│   ├── session.server.ts        # Auth, session management, register, login, waiver
│   ├── db.server.ts             # Prisma client instance (singleton)
│   ├── email.server.ts          # All transactional emails via Mailgun
│   ├── googleCalendar.server.ts # Google Calendar OAuth + event CRUD
│   ├── singleton.server.ts      # Server singleton pattern helper
│   ├── occurrences.ts           # Workshop occurrence date rules (shared by the date editors, not server-only)
│   ├── business-time.ts         # Business-clock date helpers (client-safe; see Business Timezone)
│   ├── business-time-equipment.ts # Equipment grid day/time keys on the business clock (client-safe)
│   ├── equipment-booking-filters.ts # URL filters for the all equipment bookings page (client-safe)
│   ├── equipment-booking-rules.ts # Level 3 hours, planned closures, level 4 window (shared by grid and server)
│   ├── membership-rules.ts      # Billing-cycle pricing and the needAdminPermission gate
│   ├── orientation-history.ts   # buildOrientationHistory() for the admin users table (client-safe)
│   ├── registration-cutoff.ts   # isPastRegistrationCutoff()
│   ├── registration-filters.ts  # URL filters for the all registrations page (client-safe)
│   ├── role-level-rules.ts      # deriveRoleLevel() + ROLE_LEVEL_USER_SELECT, the one role level rule
│   └── workshop-sessions.ts     # Session grouping for the View Users picker, canRecordAttendance() (client-safe)
│
├── layouts/             # Shared layout components
│   └── MainLayout.tsx
│
├── components/          # UI components (see Components Architecture)
│   ├── data-table.tsx   # Generic TanStack Table wrapper
│   └── ui/
│       └── Dashboard/   # Dashboard-specific components
│
├── schemas/             # Zod validation schemas
│   ├── registrationSchema.tsx
│   ├── loginSchema.tsx
│   ├── resetPasswordSchema.tsx
│   ├── workshopFormSchema.tsx
│   ├── workshopOfferAgainSchema.tsx
│   ├── equipmentFormSchema.tsx
│   ├── membershipPlanFormSchema.tsx
│   ├── membershipAgreementSchema.tsx
│   └── bookingFormSchema.tsx
│
├── config/              # Application configuration
│   ├── access-control.ts  # DOOR_PERMISSION_ID, getBrivoGroupsForRole, requiresDoorPermission
│   └── timezone.ts        # BUSINESS_TIME_ZONE
│
├── hooks/
│   └── use-mobile.tsx   # Viewport breakpoint hook used by the sidebar
│
├── lib/
│   └── utils.ts         # `cn()` class-name helper (shadcn convention)
│
└── logging/
    └── logger.ts          # Winston logger instance (logs/error.log, logs/all_logs.log)

prisma/
└── schema.prisma        # Database schema and models
```

### Routing Convention

React Router 7 uses file-based routing configured in `app/routes.ts`. Routes export `loader` functions for data fetching and `action` functions for mutations. Both `~` and `@` aliases point to the `app/` directory (configured in `vite.config.ts` and `tsconfig.json`).

`vite.config.ts` also sets `optimizeDeps.entries` to `["app/**/*.{ts,tsx}"]`. Vite's default dependency scan only follows what the entry HTML reaches, so packages imported solely by routes nobody had visited yet were discovered mid-session — Vite then re-bundled them and forced a page reload, which surfaces in the console as a misleading "Invalid hook call / more than one copy of React" error. Scanning every app file at startup finds them in one pass. If that error ever appears, clear `node_modules/.vite` and restart before treating it as a real defect.

### Server-Side Code Convention

All server-side code uses the `*.server.ts` naming convention. These files:
- Execute only on the server (never bundled to client)
- Handle database operations via Prisma
- Implement business logic and data validation
- Manage external service integrations (Stripe, email, Google Calendar, Brivo)

## Core System Concepts

### Role-Based Access Control (RBAC)

- **Roles:** User (roleUserId: 1) and Admin (roleUserId: 2)
- **Role Levels:** Dynamically calculated based on user's membership and workshop completion status:
  - **Level 1**: Registered user only (no orientation completed)
  - **Level 2**: Registered + completed orientation (no active membership)
  - **Level 3**: Registered + completed orientation + active membership
  - **Level 4**: Registered + completed orientation + active membership with `needAdminPermission` plan + admin-granted `allowLevel4` flag
  - All conditions are strict AND chains — e.g. active membership without orientation = Level 1, not Level 3
- **Special Flag:** `allowLevel4` — Boolean flag that must be explicitly granted by admin for Level 4 access
- **Access Requirements:** Most equipment requires Level 3+, some require Level 4 with the flag
- Role checks are enforced in loaders/actions and at the model layer
- **One rule, in one place:** `deriveRoleLevel()` and `ROLE_LEVEL_USER_SELECT` in `app/utils/role-level-rules.ts`. The select loads passed orientations (case-insensitive `result` and workshop `type`) and memberships whose status is in `ROLE_LEVEL_MEMBERSHIP_STATUSES` (`active`, `ending`, `cancelled`); `inactive` and `revoked` rows never count. The sync cron, `recomputeUserRoleLevel()` and `scripts/role-level-dry-run.ts` all use it, so they cannot disagree
- **Role Level Sync Cron:** `startRoleLevelSyncCron()` in `app/models/user.server.ts` — runs every 15 seconds (`*/15 * * * * *`). It loads every user in one batched read with `ROLE_LEVEL_USER_SELECT`, then writes per user, updating and re-syncing door access only for those whose level actually drifted
- **Per-user recompute:** `recomputeUserRoleLevel(userId)` in `app/models/role-level.server.ts` re-derives one user's level, saves it and calls `syncUserDoorAccess()` only when it changed, returning `{ userId, previousLevel, level }` (or `null` for a missing user). `updateRegistrationResult()` and `updateMultipleRegistrations()` call it for every user whose orientation result changed, and `addAdminAttendees()` / `removeAdminAddedRegistrations()` for every user they touch. Before this they had their own copy of the rule: any `UserMembership` row at all, even an `inactive` one, counted for level 3, level 4 was never derived (a level 4 member could be written back down to 3), and Brivo was never synced
- **Recompute at the point of change:** code that changes what a level depends on calls `recomputeUserRoleLevel()` itself, so the new level (and door access) applies at once instead of at the next 15-second sync

### Cron Jobs

Three background jobs are started from `entry.server.ts` (the server process, run by `npm run dev:server`). They start automatically when the server starts:

| Job | Function | Schedule | File |
|-----|----------|----------|------|
| Role level sync | `startRoleLevelSyncCron()` | Every 15 seconds (node-cron `*/15 * * * * *`) | `app/models/user.server.ts` |
| Membership billing | `startMonthlyMembershipCheck()` | Daily at midnight business time (node-cron `0 0 * * *` with `{ timezone: BUSINESS_TIME_ZONE }`) | `app/models/membership.server.ts` |
| Workshop status update | `startWorkshopOccurrenceStatusUpdate()` | Every 1 second (setInterval) | `app/models/workshop.server.ts` |

The workshop status job runs immediately on startup and then every 1 second, keeping `WorkshopOccurrence.status` up-to-date as time passes.

**Production starts the jobs from `start.sh`, not `entry.server.ts`.** Its server-only start script (`start.sh`, on the production host and not in this repo) runs one background `node --import tsx --eval` that imports `membership.server.ts`, `workshop.server.ts` and `user.server.ts` and starts all three jobs, then `exec npm run start`. All three run in production. A `ps` listing cuts that multi-line `--eval` off after the first import, so it can look as if only billing runs; read `start.sh` instead. Actions that change what a role level depends on still call `recomputeUserRoleLevel()` so the change applies at once (see [RBAC](#role-based-access-control-rbac)).

To check that the jobs are doing their work, run `scripts/role-level-dry-run.ts`. It is read-only, and on a healthy server every count is zero: it lists every user whose stored `roleLevel` differs from what `deriveRoleLevel()` gives (grouped by move, e.g. `1 -> 2`), how many would gain or lose Brivo door access as a result, and how many sessions are still `active` after they started. Add `--csv` for one line per changed user. From the production host:

```bash
sudo docker compose exec web mkdir -p /app/scripts   # the image has no scripts/ folder
sudo docker compose cp scripts/role-level-dry-run.ts web:/app/scripts/role-level-dry-run.ts
sudo docker compose exec web npx tsx scripts/role-level-dry-run.ts
```

All three jobs are covered by tests, along with the startup wiring itself: `tests/models/user.rolelevel.test.ts`, `tests/models/membership.cron.test.ts`, `tests/models/workshop.occurrence-status.test.ts`, and `tests/entry.server.test.ts`. The specs replace `node-cron` with a recorder and drive `setInterval` with fake timers, so nothing waits on real time — see [tests/README.md](./tests/README.md#background-jobs).

### Business Timezone

Every instant is stored in UTC, and everything a person reads or types is a wall clock time on one fixed **business clock**, whatever zone the server, an admin's laptop or a member's phone is set to.

- **The zone:** `BUSINESS_TIME_ZONE = "Etc/GMT+6"` in `app/config/timezone.ts`. The POSIX sign is inverted, so `+6` means UTC-6. NWT stopped changing clocks on 2026-11-01 and keeps UTC-6 all year. A fixed offset is used instead of `America/Yellowknife` on purpose: a named zone is only right on devices with current tz data, and stale tz data is what shifted every November 2026 session by an hour
- **The helpers:** `app/utils/business-time.ts` is client-safe and is the only place date maths on the host clock is allowed. It exports `getWallClock`, `fromWallClock`, `parseBusinessDateTime`, `parseBusinessDate`, `toBusinessDateInput`, `toBusinessTimeInput`, `toBusinessDateTimeInput`, `toBusinessIsoString`, `startOfBusinessDay`, `addBusinessDays`, `addBusinessMonths`, `withBusinessTime`, `isSameBusinessDay`, `toWallClockMirror`, `formatBusinessDateTime`, `formatBusinessDate`, `formatBusinessTime`, and the FullCalendar bridge `offsetMinutesForWallArray` / `wallArrayForTimestamp`. `app/utils/business-time-equipment.ts` builds the equipment grid's `"Thu 12"` / `"HH:mm"` keys on the same clock for both server and browser
- **The guard:** `tests/utils/business-time.guard.test.ts` fails the suite on any host-clock call in `app/` (`toLocale*String()`, `.getHours()`-style getters and setters, `.getTimezoneOffset()`, `new Date(y, m, d)`, `Date.parse`, `new Date(e.target.value)`, `toISOString().split(...)`). `business-time.ts` and `age.ts` are exempt; any other line that genuinely means the host clock opts out with a trailing `// host-clock-ok: <reason>`
- **Where it shows:** every page, form and email formats and parses through the helpers. Google Calendar events are sent as RFC 3339 with the `-06:00` offset (`buildEventResource()`), the `/home` FullCalendar runs on `businessTimeZonePlugin` (`app/components/ui/Home/businessTimeZonePlugin.ts`), and the membership billing cron fires at midnight business time
- **`startDatePST` / `endDatePST`:** these `WorkshopOccurrence` columns hold the wall clock the admin typed, as a Date whose UTC fields read the business time (`toWallClockMirror()`). Add Workshop, Edit Workshop and Offer Again derive them on the server rather than trusting the browser. They exist so future rows can be re-anchored, and are not instants
- **If NWT's rules change again,** change `BUSINESS_TIME_ZONE` **and** re-anchor existing future rows in the same deploy, or every stored session moves by the difference. `scripts/reanchor-times.cjs` reads each future `WorkshopOccurrence` (start, end and the PST mirrors) and `EquipmentSlot` on the old rule's clock and re-stores the same wall time on the new rule's clock. `--from` / `--to` take an IANA zone, a fixed zone, or `legacy-mountain-dst` (Canada's Mountain rules before NWT dropped DST, written out in the script rather than read from tz data). It is a dry run by default; `--apply` needs the `--ids` and `--slot-ids` the dry run printed, writes in one transaction, and records the `AdminSettings` marker `tz_reanchor:<from>:<to>:<since>` so the same re-anchor cannot be applied twice. In production, from `/srv/www/my.makerspaceyk.com`:
  ```bash
  sudo docker compose exec -T web node - --from=legacy-mountain-dst --to=Etc/GMT+6 --since=2026-11-01 < scripts/reanchor-times.cjs
  ```

### Workshop System Architecture

**Workshop Offer Pattern:** Workshops use an `offerId` on `WorkshopOccurrence` to group occurrences:
- Each workshop can have multiple "offers" (sets of scheduled occurrences)
- Users see only the latest active offer when browsing
- Historical data is preserved across offers
- Use `offerWorkshopAgain()` to create new offers without losing registration history

**Workshop Types:**
- **Workshop**: Regular training sessions
- **Orientation**: Prerequisite training for equipment access (affects role level calculation)

**Prerequisites:** Workshops can require completion of other workshops via the `WorkshopPrerequisite` table. Always validate prerequisites before allowing registration.

**Multi-day Workshops:** Connected via shared `connectId` on `WorkshopOccurrence`. All occurrences must be registered together as a single unit.

**Occurrence Date Editing:** Add Workshop, Edit Workshop, and Offer Again all enter dates through `OccurrenceRow` and `RepetitionScheduleInputs`, and all share the helpers in `app/utils/occurrences.ts`. The rules hold for every workshop kind — `workshop` and `orientation`, single-day and multi-day, with or without price variations:

- **Start and end are independent.** Editing a start never derives an end from it. An earlier version added two hours to the start on every start edit, which silently collapsed sessions the admin had given a different duration — see the note in `CLAUDE.md`
- **The list re-sorts on every edit** via `sortOccurrencesByStart()`, which sinks not-yet-filled rows to the bottom. A plain `a - b` comparator returns NaN against a row holding `new Date("")`, which V8 reads as "equal" and treats as a wall, leaving the array partially sorted
- **An end at or before its start is flagged in the row** by `isEndBeforeStart()` and rejected on submit by both `workshopFormSchema` and `workshopOfferAgainSchema` with "End date must be later than start date". Moving a session to a different day therefore takes two edits — the start, then the end — with the red flag catching a forgotten second edit
- **The end fields are disabled until a start is set.** Once it is, the end time picker falls back to the start's day, so choosing a time fills the end date without inventing a duration
- **A row with registrations is fully locked** (`disabled`), and `updateOccurrence` early-returns, so no date on it can change

**Registration Rules:**
- **Cutoff Time**: `Workshop.registrationCutoff`, in minutes before start (schema default 60); `0` or null means no cutoff. Set per-workshop from Admin Settings via `updateWorkshopCutoff()`. Enforced in the UI in `workshopdetails.tsx`, and server-side by `isPastRegistrationCutoff()` (`app/utils/registration-cutoff.ts`) in **every purchase path**: all four workshop branches of the `payment.tsx` loader (single occurrence, single + variation, multi-day, multi-day + variation), and `resolveWorkshopPurchase()` in `payment.server.ts`, which both Stripe Checkout and quick checkout go through before charging. `paymentsuccess.tsx` does not re-check it. `tests/routes/dashboard/payment.cutoff.test.ts` covers every loader shape
- **Capacity**: Tracked per occurrence or across multi-day series
- **Price Variations**: `WorkshopPriceVariation` records with individual capacity limits
- **Cancellation Policy**: Refund eligible if cancelled at least 48 hours before the workshop start time (eligibility checked in Cancelled Events tab in Admin Settings). The policy text is hardcoded in `app/routes/dashboard/workshopdetails.tsx` — the `Workshop.cancellationPolicy` DB field exists but is no longer rendered in the UI

### Admin-Recorded Attendance

Admins can record people who attended a session they never registered for, such as a group orientation. Two entry points share `AddAttendeesDialog` and `/api/admin/attendees`: **Add attendees** on the View Users page (the session is fixed, the admin picks people) and **Record a workshop** in the Orientation History cell of Admin Settings → User Settings (the person is fixed, the admin picks a workshop and session). The rules live in `app/models/admin-attendees.server.ts`:

- **Which sessions qualify:** `canRecordAttendance()` in `app/utils/workshop-sessions.ts` allows a session none of whose days is cancelled (`anyDayCancelled`) and whose last day is today or earlier on the business calendar, so nobody is passed before attending every day. A same-day session qualifies even before it starts. The page and the server apply the same rule, so the button is never enabled for a session the server would refuse
- **Every day of a series:** a multi-day session is recorded on each of its occurrences
- **New rows** are written with `result` `passed`, no `paymentIntentId`, no price variation, and `addedByAdminId` set to the admin's id
- **Existing rows** on the session (`pending`, `cancelled` or `failed`) are switched to `passed`, keep their payment, and are not marked admin-added. Someone already passed on every day is left unchanged
- **Warnings, not refusals:** going over capacity, having already passed this workshop on another date, and missing prerequisites are shown on the review step but do not block the add
- **No email** is sent, and at most 200 people can be added at a time
- **Role levels** are recomputed with `recomputeUserRoleLevel()` for everyone changed, so the new level applies at once rather than at the next 15-second sync
- **Removing:** `removeAdminAddedRegistrations()` deletes only admin-added rows of that workshop and recomputes the levels. If any requested row is a member's own registration it refuses the whole request, so those still go through Cancel Registration and its refund flow
- **The API** (`routes/api/admin-attendees.tsx`) is admin-only and returns 403 otherwise. GET `?q=` searches users once the query has at least 2 characters: every word must match a first name, last name or email (case-insensitive), at most 20 results. POST takes `intent` `preview`, `add` or `remove`. A refused request returns `{ error }` with the model's `AttendanceError` message; any other failure returns a generic "Something went wrong. Nothing was changed."

### Google Calendar Integration (Optional)

When an admin connects their Google Calendar account via OAuth, workshop occurrences are automatically created as calendar events. Events are updated or deleted when occurrences change.

- Workshop create/edit/delete automatically creates/updates/deletes Google Calendar events
- `googleEventId` stored on `WorkshopOccurrence` to track the linked event
- OAuth flow via `/api/google-calendar/connect` → callback → disconnect; admin connects via Admin Settings → Integrations tab
- The calendar list is fetched lazily: the Admin Settings loader no longer calls Google, and the Integrations tab loads `/api/google-calendar/calendars` (admin-only, 401 otherwise) through a fetcher the first time it opens while Google is connected. The route returns `{ calendars: [{ id, summary }] }`, an empty list when Google is not connected, or an empty list plus `error` when Google fails. The calendar `<select>` renders only once the list arrives, because its `defaultValue` applies on mount and an empty list would show and save no calendar
- Refresh token stored AES-encrypted in `AdminSettings` (`google_oauth_refresh_token_enc`)
- Event times are sent as RFC 3339 with the business offset (`2026-11-14T10:30:00-06:00`, via `toBusinessIsoString()`), so the event lands at the same instant whatever zone the server runs in. The `google_calendar_timezone` setting is still sent as the event's `timeZone`
- Requires: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `GOOGLE_OAUTH_ENCRYPTION_KEY`

### Equipment Booking System

- **Time-based slots:** 30-minute intervals stored in `EquipmentSlot`
- **Prerequisites:** Equipment access requires completed workshop prerequisites (via `EquipmentPrerequisite`)
- **Role restrictions:** Most equipment requires Level 3+, some require Level 4 with `allowLevel4` flag
- **Booking Features:**
  - Bulk booking support (multiple slots in one transaction)
  - Real-time availability checking
  - Payment via Stripe Checkout or saved card
- **Server-side booking flow:** the grid posts the selected `"<start>|<end>"` slot strings (`slotTimes`). `prepareEquipmentBooking()` refuses anything that is not exactly one half-hour grid cell, a repeated slot, a past slot, a slot beyond the `equipment_visible_registrable_days` window, unavailable equipment (admins excepted), a member below level 3 who is not an admin, missing prerequisites, a level-rule violation, a taken slot, or a breach of the daily or sliding 7-day limit, then prices it as `equipment.price` x slots. Free equipment is booked at once. Paid slots are held in an `EquipmentCheckout` row (`createEquipmentCheckout()`); the Stripe session or quick-checkout PaymentIntent carries only its id, and `fulfilEquipmentCheckout()` books exactly those slots for their owner once payment is verified, marking the row `fulfilledAt` so it never books twice. `EquipmentBookingError` carries the member-facing refusal message
- **Booking rules shared with the grid:** `app/utils/equipment-booking-rules.ts` decides both which grid cells are greyed out and what the server accepts. Level 3 is limited to the weekly `level3_start_end_hours` and blocked during `planned_closures`; level 4 is blocked during the one `level4_unavaliable_hours` window (which may wrap overnight; `0`/`0` means none), and closures do not apply to it. `assertEquipmentSlotsAllowed()` enforces them before checkout and again in `bookEquipment()` / `bookEquipmentBulkByTimes()`. Messages quote 12-hour times ("between 9 AM and 5 PM")
- **Slot limits on the server:** `assertEquipmentSlotLimits()` applies `max_number_equipment_slots_per_day` and `max_number_equipment_slots_per_week` the way the grid counts them: this member's live bookings of this equipment inside the booking window plus the new slots, bucketed by business day, with a sliding 7-day period
- **Cancellation Policy:** Eligible for refund if cancelled 2+ days before slot start
  - Partial refunds supported (cancel selected slots from bulk booking)
  - Cancellation record created in `EquipmentCancelledBooking`
- **Conflict detection:** Check availability across all active workshop offers to prevent double-booking
- **Workshop integration:** Equipment can be bulk-booked during workshop registration (`bookedFor: "workshop"`)
- **Schedule restrictions:** Role level-specific time restrictions via `getLevel3ScheduleRestrictions()` and `getLevel4UnavailableHours()` in equipment model, combined per level by `loadEquipmentBookingRules()`
- **Admin bookings table:** `/dashboard/allequipmentbooking` lists `EquipmentBooking` rows whose slot starts inside a date window (default today through 14 days ahead on the business calendar, the last day inclusive), optionally for one machine and with cancelled bookings, 50 per page. `getEquipmentBookingsPage(filters)` counts and pages in the database with a narrow `select` (the user's name and email only); it replaced `getAllEquipmentWithBookings()`, which loaded every slot ever created, free ones included
- **Bounded slot loading:** `getEquipmentSlotsWithStatus()` reads `equipment_visible_registrable_days` once per call and loads only slots whose `startTime` falls inside the visible grid (from today's business midnight to the end of the last visible day), rather than every slot ever created. `getAllEquipment()` counts total and booked slots with one `equipmentSlot.groupBy` instead of loading the slot rows

### Membership System

- **Plans:** Defined in `MembershipPlan` with JSON-stored features; `needAdminPermission` flag for Level 4 plans
- **Deleting a plan is refused once anyone has held it.** Deleting a `MembershipPlan` cascades to every `UserMembership` and `UserMembershipForm` on it, erasing billing history and signed agreements. `deleteMembershipPlan()` therefore counts distinct members across both tables with `getMembershipPlanMemberCount()` (past `inactive` memberships and agreement-only rows included) and throws `MembershipPlanInUseError` when the count is above zero; the memberships page shows its message under the card ("Edit the plan instead"). The card's Delete button is now `type="button"` and posts `confirmationDelete: "confirmed"` only after the browser confirm; it used to be a submit button, so Cancel on the confirm still deleted the plan. The action also checks the confirmation before deleting, where it used to check it after
- **Billing Cycles:** Monthly, quarterly (3 months), semiannually (6 months), yearly (stored in `UserMembership.billingCycle`)
- **Auto-Renew:** Configurable per subscription (defaults to `true` for backward compatibility)
  - When `autoRenew=true`: Membership auto-renews with saved payment method at term end
  - When `autoRenew=false`: Membership expires at term end without charging, status set to "inactive"
  - Toggle on Profile page allows members to enable/disable auto-renew on an active membership (requires payment method)
  - Removing a payment method automatically sets `autoRenew=false` on all active memberships
  - UI treats `autoRenew` as `false` when no payment method is on file, regardless of DB value
- **Membership Agreement Forms:** `UserMembershipForm` tracks signed agreements (encrypted AES signature); status mirrors subscription lifecycle (`pending → active → cancelled/ending/inactive`); downloadable as PDFs
- **Automated Processing:** Daily cron job at midnight (`0 0 * * *`) via `startMonthlyMembershipCheck()` processes due memberships
  - Payment reminders sent 24 hours before charge (only for auto-renew enabled, `autoRenew=true`), quoting the discounted amount as of the charge date
  - Missing payment method sets membership to "inactive" and sends notification
  - Renewals are charged as **Stripe Invoices**, not bare PaymentIntents (see Recurring Membership Discounts below)
- **Changes:** Support upgrade/downgrade with prorated billing (monthly→monthly only)
  - **Upgrade**: Prorated charge, immediate activation, old membership marked "ending". The prorated fee is computed on the server from the member's own active monthly plan; the no-payment upgrade route (`/dashboard/payment/upgrade`) refuses a cheaper plan and refuses when a fee is due
  - **Downgrade**: Scheduled at next payment date, old membership "ending", new "active" at transition. The new plan's monthly price must be lower than the current one
  - Either change ends any recurring discount via `endRecurringDiscountForUser()`
- **Ownership:** every change acts on the signed-in member's own membership. `getOwnedMembership(userId, membershipId, status)` throws `MembershipChangeError` for another member's membership or one in the wrong status (`active` for upgrade and downgrade, `cancelled` for resubscribe); `registerMembershipSubscription()` uses it too
- **Plan permission:** `assertPlanPermission()` (`app/utils/membership-rules.ts`) refuses a `needAdminPermission` plan unless the member is level 3+ with `allowLevel4`. It runs in `registerMembershipSubscription()` and in `resolveMembershipPurchase()` before any charge, and the payment page loader applies the same rule even with `?resubscribe=true`
- **Cycle pricing:** `getPlanPriceForCycle()` returns the plan's price for a cycle, or `null` when that cycle's column is empty. Checkout and the payment page refuse such a cycle rather than charging the monthly price
- **Cancellation:** Status "cancelled", access retained until `nextPaymentDate`, then deleted
- **Resubscription:** free, and keeps the cancelled membership's paid-through `nextPaymentDate` (it used to restart at now + one cycle, which gave away the gap). The resubscribe email quotes that saved date for every cycle, as "Next billing date" or, with auto-renew off, "Membership ends on"
- **Revocation (Admin):** Admin can globally ban users from all memberships with custom message
  - All memberships set to "revoked" status, user cannot resubscribe until admin unrevokes
  - `membershipStatus`, `membershipRevokedAt`, `membershipRevokedReason` stored on `User`
  - Revocation and unrevocation emails sent via `sendMembershipRevokedEmail` / `sendMembershipUnrevokedEmail`
- **Access Control:** Membership status affects role levels and equipment access

### Stripe Product Sync

Each workshop, membership plan, and equipment item is automatically linked to a named Stripe Product. This enables Stripe coupons to be restricted to specific items (e.g., "LASER20" only applies to the Laser Cutter workshop).

- **Schema:** `stripeProductId String?` on `Workshop`, `MembershipPlan`, and `Equipment` models
- **Service:** `app/services/stripe-sync.server.ts`
  - `syncWorkshopToStripe(id)` — creates or updates Stripe Product for a workshop
  - `syncMembershipPlanToStripe(id)` — creates or updates Stripe Product for a membership plan
  - `syncEquipmentToStripe(id)` — creates or updates Stripe Product for equipment
  - `archiveStripeProduct(stripeProductId)` — marks Stripe Product inactive (used on delete; items are archived, not deleted)
  - `bulkSyncToStripe(clearExisting = false)` — syncs all three categories in one pass; `clearExisting: true` backs the Clear & Re-sync action
- **Auto-Sync Hooks:** Create, update, and duplicate call the sync non-blocking (`.catch()`) in the workshop, membership, and equipment models. Delete instead `await`s `archiveStripeProduct()` before removing the row — that call swallows its own errors, so a Stripe outage still cannot block the delete
- **Checkout:** `createCheckoutSession()` in `payment.server.ts` uses `price_data.product` when `stripeProductId` exists, falling back to inline `price_data.product_data` if not set
- **Admin API:** `POST /api/stripe-sync` with actions: `bulkSync`, `clearAndResync`, `getSyncStatus`, `getDiscountStatus`, `endDiscount`, `listDiscountMembers`, `applyDiscount`, `getResyncImpact` (all admin-only)
- **Admin UI:** Admin Settings → "Stripe Integrations" tab — Sync All, Clear & Re-sync buttons with status display
- **Metadata:** Each Stripe Product has `{ portal_type: "workshop"|"membership"|"equipment", portal_id: "N" }` for dashboard identification
- **Environment note:** `stripeProductId` values are Stripe account-specific. Switching between test/live keys requires a Clear & Re-sync
- A point-in-time write-up of the original implementation is kept in [docs/implementations/](./docs/implementations/); this section is the maintained description

### Recurring Membership Discounts

A Stripe promotion code entered at membership checkout applies to every later renewal, not just the first payment. Memberships are **not** Stripe Subscriptions: the portal still owns `nextPaymentDate`, `billingCycle`, and upgrade/downgrade. Only the charge mechanism changed.

- **Why invoices:** a bare PaymentIntent carries no discount object, so a coupon could only ever apply to the checkout session that created it. Renewals are now raised as Stripe Invoices, which do carry discounts
- **Where the coupon lives:** on the **Stripe Customer** (`customers.update({ coupon })`). Customer discounts apply to invoices only, so a membership coupon cannot leak into workshop or equipment checkout
- **Schema:** `UserMembership.stripeCouponId` and `UserMembership.discountEndsAt` mirror the Stripe discount for display; Stripe remains authoritative
- **Service:** `app/services/stripe-discounts.server.ts`
  - `getOrCreateGstTaxRate(percentage)` — resolves or creates the GST tax rate, storing its id in the `stripe_gst_tax_rate_id` admin setting
  - `getCheckoutSessionCouponId(sessionId)` — reads the coupon from a completed session, resolving a typed promotion code to its coupon
  - `resolveDiscountCode(code)` — resolves an admin-typed promotion code (or a bare coupon id) to the coupon behind it, reporting the products it is limited to and any promotion-code restrictions. Always reads the coupon with `expand: ["applies_to"]`, because a plain retrieve omits that field entirely and every scoped coupon would otherwise read as unscoped
  - `getCouponDetails(couponIds)` — reads several coupons at once, deduplicated, returning product scope, amount, duration and the human-facing promotion codes pointing at each. One Stripe call per distinct coupon rather than per member; a coupon that cannot be read is omitted, so callers treat missing as unknown rather than as unscoped
  - `applyMembershipDiscount(customerId, couponId, userMembershipId?, promotionCodeId?)` — pins the coupon to the customer and mirrors it locally. Passing `promotionCodeId` redeems the promotion code instead of the bare coupon, which is what makes Stripe enforce the limits set on the code
  - `clearMembershipDiscount(customerId, userMembershipIds)` — removes the discount and clears the mirrored columns
  - `getCustomerDiscount(customerId)` — the member's active discount as Stripe sees it
  - `previewMembershipCharge({ customerId, baseAmount, gstPercentage, chargeOn })` — what the next renewal will cost, for reminder emails
  - `chargeMembershipViaInvoice({ ... })` — raises, finalizes, and pays a renewal invoice
- **GST as a tax rate:** membership checkout and renewals both send the **base** price with GST attached as a Stripe tax rate, never folded into `unit_amount`. Stripe applies discounts before tax, so GST lands on the discounted amount and signup matches renewal
- **Product on the invoice line:** the plan's `stripeProductId` is set on the renewal invoice item. Without it, a coupon restricted with "Apply to specific products" is ignored on renewals and silently stops after the first payment
- **Applying one to an existing member:** Admin Settings → Stripe Integrations → **Apply a discount to a member** takes an active member and a Stripe promotion code, and pins it the same way checkout would. `listDiscountEligibleMembers()` fills the picker (status `active` only, the one state the billing cron charges again) and `applyRecurringDiscountToMember(userId, code)` does the work. It takes effect from the member's next renewal; nothing already paid is refunded
- **What it refuses, before touching Stripe:** a code Stripe does not know, a coupon Stripe reports as no longer valid, a promotion code carrying a `minimum_amount` or `first_time_transaction` restriction (Stripe will not attach those to a Customer at all), and a coupon limited to products that do not include the member's plan. That last one matters most: Stripe ignores a product-scoped coupon on an invoice line for a different product, charging full price while reporting success, so the check refuses rather than letting it apply silently
- **When a discount ends:** a discount never outlives the membership it was granted for. Two separate rules drive this:
  - **The plan changed:** upgrade or downgrade ends it unconditionally (`endRecurringDiscountForUser()`), because the discount was granted for the old plan
  - **The membership ended:** every exit calls `endDiscountForEndedMembership()`, which ends it *unless a membership the member still holds can actually use the coupon*. Surviving a membership is not enough on its own: an unscoped coupon covers anything they keep, but one scoped to the plan that just ended is dormant against everything else, discounting nothing, invisible in the admin list, and liable to spring back if they rejoin the old plan. A coupon Stripe cannot be read for is left alone, because destroying a working discount is the worse mistake. The guard matters because the coupon lives on the Stripe customer, and an `ending` row beside an `active` row is the normal shape right after an upgrade
- **Every exit is covered**, because they do not all pass through `inactive`: the three cron branches (auto-renew off, no usable card, `ending`/`cancelled` reaching term), **cancelling after the cycle has ended** (which deletes the row outright rather than retiring it), and **an admin revoke** (which sets `revoked` and is never undone, since `unrevokeUserMembershipByAdmin()` restores only the user-level block, not the membership rows). Cancelling *mid-term* deliberately keeps the discount, because they are still a member until the term ends
- An admin can also end one manually with **End** in Admin Settings → Stripe Integrations, and Stripe ends it on the coupon's own expiry
- **Clear & Re-sync destroys product-scoped discounts, so it asks first.** `bulkSyncToStripe(true)` gives every plan a *new* Stripe Product, and a coupon's `applies_to.products` is fixed at creation and cannot be re-pointed, so any coupon limited to specific products can never apply again. Before running, the button calls `listProductScopedDiscounts()` and shows exactly who is affected, with a CSV worklist carrying step-by-step restore instructions. On confirm, `clearOrphanedScopedDiscounts()` ends those discounts and writes the full list to `logs/all_logs.log` at `info` level, so the record survives even if the download is never taken. The post-run panel offers the CSV again, now naming each plan's **new** product id to scope the replacement coupon to
- **Unscoped coupons are unaffected** by a re-sync and are deliberately left alone: with no product limit they match whatever the renewal invoice carries. Since customer discounts apply to invoices only, and membership renewals are the only invoices this app raises, an unscoped coupon cannot leak into workshop or equipment sales either. Scope a coupon only when the discount should apply to some plans and not others
- **Coupon duration:** `duration_in_months` counts calendar months from redemption and the expiry boundary is exclusive, so discounted payments = `ceil(coupon months / cycle months)`. A coupon whose duration equals the billing cycle discounts exactly one payment. See [tests/README.md](./tests/README.md) for the verified table and `test-scripts/test-coupon-durations.ts` to check any combination

### Volunteer Management

- **Time Logging:** `VolunteerTimetable` with approval workflow (pending → approved/denied → resolved)
- **Fields:** `isResubmission` flag for resubmitted entries; `previousStatus` tracks prior state
- **Overlap Detection:** `checkVolunteerHourOverlap()` prevents duplicate time entries for the same period
- **Resubmission:** Denied entries can be modified and resubmitted
- **Volunteer Periods:** `Volunteer` model tracks volunteer start/end dates; `updateUserVolunteerStatus()` manages active periods

### Payment Integration

- **Stripe:** Primary payment processor (API version: `2025-02-24.acacia`)
- **Two checkout methods**, both started by `POST /dashboard/paymentprocess` (`routes/api/paymentprocess.tsx`), which passes the session user's id to `createCheckoutSession(request, userId)`. `payment.tsx` has no action:
  - **Stripe Checkout Session** (`createCheckoutSession`): Full hosted payment flow with card input; GST and billing cycle price applied server-side
  - **Quick Checkout** (`quickCheckout(userId, data)`): One-click purchases using saved payment method via `PaymentIntent`, chosen when the body sets `useSavedCard`. It fulfils the purchase on the server before reporting success, and if fulfilment fails after the charge it says the card was charged and asks the member to contact support
- **The server decides who pays and how much.** Any `userId` or price in the request body is ignored. `resolveWorkshopPurchase()` prices a workshop from the workshop or its price variation (which must belong to that workshop) and refuses a cancelled, ended, or full session or one past its registration cutoff. `resolveMembershipPurchase()` prices a membership from the chosen billing cycle, refuses a revoked member, a cycle with no price, or a plan needing admin permission, and computes an upgrade's proration from the member's own active monthly membership. Equipment is `equipment.price` x the slots held in its `EquipmentCheckout`. A purchase is free only when the server's price is zero
- **The success page verifies before it fulfils.** `/dashboard/payment/success` requires a login (signed-out visitors go to `/login?redirect=...`). For a Checkout Session it requires `payment_status: "paid"`, or `"no_payment_required"` on a `complete` session (a 100%-off promotion code), and `metadata.userId` equal to the signed-in user. It then claims the session id with `claimPaymentFulfillment()` (a `PaymentFulfillment` row, unique on `stripeRef`) before registering, subscribing or booking, so a reload only shows the confirmation. If fulfilment fails, `releasePaymentFulfillment()` drops the claim so a reload retries. Quick checkout claims its PaymentIntent id the same way. Quick checkout, free registration, downgrade and resubscribe have already completed on the server when the browser lands on the success page, which only confirms them
- **Payment Methods:** Stored via Stripe customer IDs; card tokenized via `stripe.tokens.create`; saved in `UserPaymentInformation`
- **Payment Types:**
  - Workshop registration (single or multi-day), with optional price variation
  - Equipment booking (single slot or bulk)
  - Membership subscription (new, upgrade proration, resubscription, downgrade)
- **GST Handling:**
  - Dynamic GST percentage from admin settings (`gst_percentage`, default: 5%)
  - **Memberships:** GST is attached as a Stripe **tax rate** (`getOrCreateGstTaxRate()`), so `unit_amount` is the base price and GST is charged on the post-discount amount
  - **Workshops and equipment:** GST is still folded into `unit_amount`
  - GST metadata stored in Stripe payment intents (`original_amount`, `gst_amount`, `gst_percentage`)
  - Membership emails itemise base, discount (when present), GST, and total
- **Refunds:** `refundWorkshopRegistration`, `refundEquipmentBooking`, `refundMembershipSubscription` in `payment.server.ts`. Renewal invoices expose a `payment_intent`, which is stored on `UserMembership.paymentIntentId`, so membership refunds are unaffected by the move to invoices
- **Coupon Restrictions:** Enabled by Stripe Product Sync — Stripe coupons can be restricted to specific portal items once linked to a Stripe Product
- **Saved cards:** `getSavedPaymentMethod()` returns `null` unless **both** `stripeCustomerId` and `stripePaymentMethodId` are set. A `UserPaymentInformation` row can exist with only a customer id (created by `getOrCreateStripeCustomer()`), which is not a usable card

### Brivo Access Control Integration (Optional)

**Two Separate Door Access Systems:**
- **Brivo** — controls the physical door lock. Automatically provisioned/revoked for Level 4 members based on membership + role level via `syncUserDoorAccess()`
- **ESP32 + local fobs** — used for equipment sign-in/out logging. Fobs assigned at orientation; `accessCard.permissions` are **admin-managed only** and are **never auto-modified** by any sync trigger

**Brivo Access Requirements:**
- Active membership subscription (`UserMembership.status = "active"`)
- Membership status not `"revoked"` (`User.membershipStatus`)
- Role level ≥ 4 (`requiresDoorPermission(roleLevel)` in `app/config/access-control.ts`)
- Configured Brivo access groups (`brivo_access_group_level4` in AdminSettings)

**Automatic Sync Triggers — `syncUserDoorAccess()` is called when:**
- New membership subscription registered (`registerMembershipSubscription()`)
- Membership plan deleted (`deleteMembershipPlan()`), which resyncs every affected member, though a plan anyone has held can no longer be deleted, so in practice there is no one to resync
- An orientation result changes the role level (`recomputeUserRoleLevel()`, from `updateRegistrationResult()` / `updateMultipleRegistrations()`)
- An admin records or removes attendance (`recomputeUserRoleLevel()`, from `addAdminAttendees()` / `removeAdminAddedRegistrations()`)
- Membership cancelled (`cancelMembership()`)
- User role level updated (`updateUserRole()`)
- User `allowLevel4` flag updated (`updateUserAllowLevel()`)
- Admin revokes membership (`revokeUserMembershipByAdmin()`)
- Admin unrevokes membership (`unrevokeUserMembershipByAdmin()`)
- Automated billing cron updates role levels (`startMonthlyMembershipCheck()`)
- Role level sync cron corrects incorrect levels (`startRoleLevelSyncCron()`)
- Membership refund processed (`refundMembershipSubscription()`)

**Integration Features:**
- Brivo person record creation/updates (firstName, lastName, email, phone)
- Access group assignment based on role level
- Mobile pass credential generation and invitation email via Brivo
- Automatic access revocation on membership changes
- Webhook-based access event logging (enter/exit/denied) via `/brivo/callback`

**Error Handling:**
- Sync errors stored in `User.brivoSyncError` field
- Admin can retry sync from Admin Settings UI
- Graceful degradation when Brivo not configured (warnings logged, no errors thrown)
- Webhook signature verification via HMAC SHA256 (`BRIVO_WEBHOOK_SECRET`)

**Required Brivo Env Vars (all must be set for Brivo to be enabled; missing any disables integration gracefully):**
`BRIVO_CLIENT_ID`, `BRIVO_CLIENT_SECRET`, `BRIVO_USERNAME`, `BRIVO_PASSWORD`, `BRIVO_API_KEY`
Optional: `BRIVO_BASE_URL` (default: `https://api.brivo.com/v1/api` — any host you supply is normalized and `/v1/api` appended), `BRIVO_AUTH_BASE_URL` (default: `https://auth.brivo.com`), `BRIVO_WEBHOOK_SECRET`, `BRIVO_ACCESS_GROUP_LEVEL4`

**Key Files:**
- `app/services/brivo.server.ts` — Brivo API client (OAuth, person management, groups, mobile passes)
- `app/services/access-control-sync.server.ts` — Sync logic; `syncUserDoorAccess()`
- `app/config/access-control.ts` — `DOOR_PERMISSION_ID = 0`, `requiresDoorPermission()`, `getBrivoGroupsForRole()`
- `app/routes/brivo.callback.tsx` — Webhook endpoint for access events
- `app/models/access_card.server.ts` — Card management: `getAccessCardByUUID`, `getAccessCardByEmail`, `getAccessCardByBrivoCredentialId`, `updateAccessCard`

See [docs/apidocs.brivo.com_.2025-11-25T01_49_47.688Z.md](./docs/apidocs.brivo.com_.2025-11-25T01_49_47.688Z.md) for the Brivo API reference.

## System Architecture & Database Schema

### Core Models

#### User Management
- **User**: Central user entity — personal info, emergency contacts, `sessionVersion` (Int, default 0; bumped by Sign Out to invalidate every cookie), `guardianName` (nullable; only populated for accounts that registered aged 14 to 17), four consent booleans (`mediaConsent`, `dataPrivacy`, `communityGuidelines`, `operationsPolicy`), `roleLevel`, `allowLevel4`, `avatarUrl`, encrypted `waiverSignature`, revocation fields (`membershipStatus` — `"active"`/`"revoked"`, `membershipRevokedAt`, `membershipRevokedReason`), and Brivo sync fields (`brivoPersonId`, `brivoLastSyncedAt`, `brivoSyncError`)
- **RoleUser**: Role definitions — User (id: 1) and Admin (id: 2)
- **UserPaymentInformation**: Stripe customer and payment method storage

#### Membership System
- **MembershipPlan**: Subscription plans — `title`, `description`, four price columns (`price` monthly, plus nullable `price3Months`, `price6Months`, `priceYearly`), `feature` (Json, singular), `needAdminPermission` flag, `stripeProductId`
- **UserMembership**: A member's subscription — `status`, `autoRenew`, `billingCycle`, `nextPaymentDate`, `paymentIntentId`, plus `stripeCouponId` and `discountEndsAt` mirroring any recurring discount held on the Stripe Customer
- **UserMembershipForm**: Signed membership agreements — encrypted signature, status lifecycle

#### Workshop & Training System
- **Workshop**: Workshop definitions — pricing, capacity, type (workshop/orientation), registrationCutoff, `stripeProductId`
- **WorkshopOccurrence**: Scheduled instances — `startDate`/`endDate` plus nullable `startDatePST`/`endDatePST` (the typed business wall clock, not instants; see [Business Timezone](#business-timezone)), `status`, `connectId` (multi-day), `offerId` (default 1), `googleEventId`. Status values actually written by the app are `"active"` (default), `"past"` (set by the 1-second cron once `startDate` passes), and `"cancelled"` — the `// "open", "closed", "cancelled"` comment in `schema.prisma` is stale
- **UserWorkshop**: Enrollment records — `result` (`"passed"` default, `"failed"`, `"pending"`, `"cancelled"`), `date`, `paymentIntentId`, `priceVariationId`, `addedByAdminId` (nullable; the id of the admin who recorded the row through Add attendees, a plain `Int` with no relation so it survives that admin's account being removed)
- **WorkshopPrerequisite**: Prerequisite chains between workshops
- **WorkshopPriceVariation**: Alternative pricing tiers with individual capacity limits
- **WorkshopCancelledRegistration**: Cancellation audit trail — `registrationDate`, `cancellationDate`, `paymentIntentId`, `resolved`, `cancelledByAdmin`

#### Equipment Management
- **Equipment**: Equipment inventory — availability, `stripeProductId`
- **EquipmentSlot**: 30-minute time slots — `startTime`/`endTime`, `isAvailable`, `isBooked`, optional `workshopOccurrenceId`
- **EquipmentBooking**: Booking records — `status` (default `"pending"`), `bookedFor` (`"user"` or `"workshop"`), `paymentIntentId`, optional `workshopId`
- **EquipmentPrerequisite**: Workshop prerequisites required for equipment access
- **EquipmentCheckout**: Slots held between checkout and payment — `id` (cuid), `userId`, `equipmentId`, `slots` (JSON `[{ startTime, endTime }]`), `amount` (pre-GST, `equipment.price` x slots), `fulfilledAt`. Cascades on both user and equipment delete
- **EquipmentCancelledBooking**: Cancellation records — `totalSlotsBooked`, `slotsRefunded`, `totalPricePaid`, `priceToRefund`, `eligibleForRefund` (computed from the 2-day rule at cancellation time), `resolved`, and slot-level detail in JSON `cancelledSlotTimes`

#### Payments
- **PaymentFulfillment**: One row per Stripe payment that has been turned into a registration, membership or booking — `stripeRef` (unique; a Checkout Session `cs_...` or PaymentIntent `pi_...` id), `userId`, `kind` (`"workshop"`, `"membership"`, `"equipment"`). The unique `stripeRef` is what stops a reloaded success page fulfilling twice

#### Access Control
- **AccessCard**: Fob/card records — permissions (Int[]), `brivoCredentialId`, `brivoMobilePassId`; linked to user
- **AccessLog**: Event log — `accessCardId`, optional `userId`, `equipment` (equipment or door name), `state` (`"enter"`, `"exit"`, or `"denied"`), `createdAt`

#### Volunteer Management
- **Volunteer**: Volunteer period tracking — volunteerStart, volunteerEnd
- **VolunteerTimetable**: Time log entries — `startTime`, `endTime`, `description`, `status` (`"pending"` default, `"approved"`, `"denied"`, `"resolved"`), `isResubmission`, `previousStatus`

#### Administrative Tools
- **AdminSettings**: Key-value system configuration store
- **Issue**: User-reported issues — `title`, `description`, `status` (`"open"` default, `"in_progress"`, `"resolved"`), `priority` (default `"medium"`; the form field is named `severity`), `reportedById`
- **IssueScreenshot**: Screenshot attachments for issues (stored at `public/uploads/issues/`, max 5MB, max 5 per issue)

### Key Features & Relationships

**Role-Based Access Control:**
- Role levels 1-4 with strict AND chain requirements
- `allowLevel4` flag for admin-granted advanced access
- `startRoleLevelSyncCron()` corrects drift every 15 seconds; `recomputeUserRoleLevel()` corrects one user on demand

**Workshop Offer System:**
- `offerId` on `WorkshopOccurrence` groups scheduling rounds
- Users see only the latest active offer
- Historical data preserved across offers

**Cascade Deletions:**
- User deletion cascades to all bookings, memberships, volunteer records, access cards, logs, `PaymentFulfillment` records and held `EquipmentCheckout` rows

**Unique Constraints:**
- One registration per user per occurrence — `@@unique([userId, occurrenceId])` on `UserWorkshop`
- One payment information record per user — `@@unique` on `UserPaymentInformation.userId`
- One prerequisite edge per pair — `@@unique([workshopId, prerequisiteId])` on `WorkshopPrerequisite`, `@@unique([equipmentId, workshopPrerequisiteId])` on `EquipmentPrerequisite`
- One price variation name per workshop — `@@unique([workshopId, name])` on `WorkshopPriceVariation`
- `brivoPersonId` on `User`, and `brivoCredentialId` / `brivoMobilePassId` on `AccessCard`
- One fulfilment per Stripe payment — `@unique` on `PaymentFulfillment.stripeRef`
- **`EquipmentBooking` has no unique constraint on `slotId`.** The `@@unique([slotId])` line is deliberately commented out in the schema so that a cancelled booking and a new booking can coexist for the same slot. Double-booking is prevented in application code (`EquipmentSlot.isBooked` plus availability checks), not by the database

**Soft Deletion:**
- Some entities use status flags instead of hard deletes (memberships: "inactive", "ending", "cancelled", "revoked")

**Indexes:**
- Postgres does not index foreign keys on its own, so the hot ones are declared with `@@index` (migration `20261206222922_add_query_indexes`):
  - `WorkshopOccurrence`: `[workshopId, startDate]`, `[status]`
  - `EquipmentSlot`: `[equipmentId, startTime]`, `[workshopOccurrenceId]`
  - `EquipmentBooking`: `[slotId]`, `[userId]`, `[equipmentId]`
  - `UserWorkshop`: `[workshopId]`, `[occurrenceId]` (its `@@unique([userId, occurrenceId])` already covers lookups by user)
  - `UserMembership`: `[userId]`, `[membershipPlanId]`

### Database Relationships

- **One-to-Many**: User → UserMembership, User → UserWorkshop, User → EquipmentBooking, User → AccessCard
- **Many-to-Many**: Workshop ↔ Workshop (prerequisites via WorkshopPrerequisite), Equipment ↔ Workshop (via EquipmentPrerequisite)
- **Cascade Deletions**: User → bookings, memberships, volunteer records, access cards, logs
- **Unique Constraints**: Prevent duplicate workshop registrations, duplicate prerequisite edges, and duplicate price variation names. Equipment slot double-booking is enforced in application code, not by a DB constraint

### Prisma Query Patterns

- Use `include` to load relationships (avoid N+1 queries)
- Use `select` when only specific fields are needed
- **Never return a whole `User` row from a loader.** It carries the bcrypt hash and the encrypted waiver PDF (hundreds of KB each), and loader data is sent to the browser. `include: { user: true }` on registrations made the View Users page download about 50 MB in production. Select the fields the page shows, or use a narrow helper such as `getUserAccessSummary()`. When a page only needs to know a waiver exists, return a flag: the Admin Settings users table gets `hasWaiver` from `getUserIdsWithWaiver()`, which checks in SQL
- Count in the database (`_count`, `groupBy`) rather than loading rows to count them
- Transaction blocks for operations requiring atomicity
- Generated types provide compile-time safety

### AdminSettings Keys

Key-value configuration storage for system-wide settings:

| Key | Default | Description |
|-----|---------|-------------|
| `gst_percentage` | `"5"` | GST percentage for all payments |
| `workshop_visibility_days` | `"60"` | How far in advance workshops are visible |
| `equipment_visible_registrable_days` | `"7"` | Equipment booking window in days |
| `past_workshop_visibility` | `"180"` | Days of past workshop history to show |
| `google_calendar_id` | `""` | Selected Google Calendar ID |
| `google_calendar_timezone` | `"America/Yellowknife"` | `timeZone` sent on Google Calendar events. The event times themselves carry the business offset, so this does not move them |
| `google_oauth_refresh_token_enc` | `""` | AES-encrypted Google OAuth refresh token |
| `brivo_access_group_level4` | `""` | Comma-separated Brivo group IDs for Level 4 access (falls back to the `BRIVO_ACCESS_GROUP_LEVEL4` env var) |
| `planned_closures` | `""` | JSON array of planned closure periods (managed via `getPlannedClosures`/`updatePlannedClosures`) |
| `level3_start_end_hours` | `""` | JSON map of weekday → `{ start, end }` booking hours for Level 3 users. Empty falls back to 9–17 every day (`getLevel3ScheduleRestrictions()`) |
| `level4_unavaliable_hours` | *(unset)* | JSON `{ start, end }` window during which Level 4 users cannot book. Unset falls back to `{ start: 0, end: 0 }` — no restriction. **Note the misspelling `unavaliable` in the key** — it must be matched exactly (`getLevel4UnavailableHours()`) |
| `max_number_equipment_slots_per_day` | `"4"` | Maximum equipment slots a user may book in one day |
| `max_number_equipment_slots_per_week` | `"14"` | Maximum equipment slots a user may book in one week |
| `stripe_gst_tax_rate_id` | *(unset)* | Stripe Tax Rate id matching `gst_percentage`, used on membership checkout and renewal invoices. Created on first use by `getOrCreateGstTaxRate()`; Stripe tax rates are immutable, so changing GST creates a new one |
| `tz_reanchor:<from>:<to>:<since>` | *(unset)* | Marker written by `scripts/reanchor-times.cjs --apply` so the same re-anchor cannot be applied twice. One key per run, never read by the app |
| `minor_notification_email` | `"info@makerspaceyk.com"` | Address notified when a 14 to 17 year old registers. Read through `getMinorNotificationEmail()`, which falls back to the default when the key is unset or stored empty, so an emptied field cannot silently drop the notice. Editable in Admin Settings under Miscellaneous |

All values are stored as strings; helpers in `app/models/admin.server.ts` and `app/models/equipment.server.ts` parse them. Defaults listed above are the fallbacks supplied at each call site — a key may be absent from the table entirely.

## Components Architecture

### Component Organization

#### shadcn/ui Foundation

The project uses **shadcn/ui** configured with:
- **Style**: New York variant
- **Base Color**: Zinc
- **Icon Library**: Lucide React
- **CSS Variables**: Enabled for dynamic theming

**Core shadcn Components:** Form, Button, Badge, Textarea, Tabs, AlertDialog, Tooltip, Sidebar, Select, Checkbox, RadioGroup, Popover, Command, Dialog, DropdownMenu, ScrollArea, Sheet, Skeleton, Table, Pagination, Collapsible, Card, Alert, Input, Label, Separator

#### Custom Component Structure

```
app/components/
├── data-table.tsx          # Generic TanStack Table wrapper
└── ui/
    ├── Navbar.tsx
    ├── HeroSection.tsx
    ├── GridSection.tsx
    ├── layout.tsx
    ├── Iissues.tsx         # Issue reporting component
    ├── country-dropdown.tsx
    ├── button.tsx, form.tsx, table.tsx, …  # shadcn primitives live as flat files here,
    │                                       # not in a subdirectory (26 in total)
    ├── Dashboard/          # Dashboard-specific components
    │   │                           # every file here is PascalCase, named for the
    │   │                           # component it exports
    │   ├── AppSidebar.tsx          # User sidebar
    │   ├── AdminAppSidebar.tsx     # Admin sidebar
    │   ├── GuestAppSidebar.tsx     # Guest sidebar
    │   ├── ConfirmButton.tsx       # Action confirmation with loading state
    │   ├── DateTypeRadioGroup.tsx  # Single/multi-day/recurring selector
    │   ├── EquipmentBookingGrid.tsx # Time-slot booking grid (business-clock cells)
    │   ├── EquipmentCard.tsx       # Equipment item card
    │   ├── EquipmentList.tsx       # Equipment list component
    │   ├── GenericFormField.tsx    # Reusable form field with validation
    │   ├── MembershipCard.tsx      # Membership plan display card
    │   ├── MembershipPlanForm.tsx  # Membership plan create/edit form
    │   ├── MultiSelectField.tsx    # Multi-selection dropdown
    │   ├── OccurrenceRow.tsx       # Workshop occurrence row display
    │   ├── OccurrenceTabs.tsx      # Tabbed occurrence management
    │   ├── PrerequisitesField.tsx  # Workshop prerequisite selector
    │   ├── QuickCheckout.tsx       # Saved-card quick checkout
    │   ├── RepetitionScheduleInputs.tsx  # Recurring schedule inputs
    │   ├── ShadTable.tsx           # Styled table wrapper
    │   ├── TimeIntervalPicker.tsx  # Time range selector
    │   ├── WorkshopCard.tsx        # Workshop display card
    │   └── WorkshopList.tsx        # Workshop list component
    ├── About/              # About page sections
    ├── Home/               # Home page sections (hero, facilities, calendar, etc.);
    │                       # businessTimeZonePlugin.ts puts FullCalendar on the business clock
    ├── Programming/        # Programming/workshops public sections
    ├── Spaces and Services/# Space rental and equipment info sections
    ├── Get Involved/       # Volunteer and community sections
    ├── MakertoMarket/      # Maker to Market program sections
    └── MuralProject/       # Mural project page sections
```

### Dashboard Components

Files in `app/components/ui/Dashboard/` are **PascalCase and named for the component they export** (`AppSidebar.tsx` exports `AppSidebar`). The flat shadcn primitives in `app/components/ui/` keep their lowercase upstream filenames — note `Dashboard/AppSidebar.tsx` (this app's sidebar) is a different file from `ui/sidebar.tsx` (the shadcn primitives), and many routes import both.

**Layout & Navigation:**
- **AppSidebar** (`AppSidebar.tsx`): Main user navigation sidebar
- **AdminAppSidebar** (`AdminAppSidebar.tsx`): Enhanced admin sidebar
- **GuestAppSidebar** (`GuestAppSidebar.tsx`): Limited guest navigation

**Form & Input Components:**
- **GenericFormField**: Reusable form field wrapper with validation and error handling
- **DateTypeRadioGroup**: Workshop date type selector (single, multi-day)
- **MultiSelectField**: Multi-selection dropdown for equipment and prerequisites
- **PrerequisitesField**: Prerequisite workshop selector
- **RepetitionScheduleInputs**: First-occurrence start/end plus interval and count, used to append a weekly or monthly series. The end fields stay disabled until a start is set, and an end at or before the start blocks the append
- **TimeIntervalPicker**: Time range picker for schedule inputs, in 15-minute steps. Disabled until its `date` prop is set, which is how the date editors gate the end time

**Workshop Components:**
- **WorkshopList** (`WorkshopList.tsx`): Workshop list — supports user and admin views
- **WorkshopCard** (`WorkshopCard.tsx`): Individual workshop display
- **OccurrenceRow**: One editable occurrence — start date/time and end date/time. Shared by Add Workshop, Edit Workshop, and Offer Again, so the date rules below hold on all three. Flags an end at or before the start in red, disables the end fields until a start is set, and locks the whole row when the occurrence has registrations
- **OccurrenceTabs**: Tabbed interface for occurrence management
- **ConfirmButton**: Action confirmation with loading state
- **AddAttendeesDialog** (`AddAttendeesDialog.tsx`): Records attendance through `/api/admin/attendees`, with a review step before anything is written. Given a `session` (View Users) the admin searches for people; given a `user` and `workshops` (Admin Settings users table) the admin picks a workshop and one of its sessions, filtered with `canRecordAttendance()`

**Equipment Components:**
- **EquipmentBookingGrid** (`EquipmentBookingGrid.tsx`): Time-slot grid for equipment reservations. Cells are business wall times (`createEquipmentCellResolver()`), so "Thu 12" at "10:00" is 10:00 business time on any device. It greys out cells with the same `equipment-booking-rules.ts` the server enforces, and posts the selected slots as `slotTimes`
- **EquipmentCard** (`EquipmentCard.tsx`): Equipment item display
- **EquipmentList** (`EquipmentList.tsx`): Equipment listing component

**Payment Components:**
- **QuickCheckout** (`QuickCheckout.tsx`): One-click payment with saved card. Sends only what is being bought (no user id or price); the server decides who pays and how much

**Data Display:**
- **ShadTable**: Styled table wrapper
- **DataTable** (`data-table.tsx`): Generic TanStack Table with sorting/filtering

## Backend Models & Data Layer

### Model Organization

All models are in `app/models/` (*.server.ts). Some API logic is also in `app/routes/api/`.

### Core Model Functions

#### User Management (`user.server.ts`)
- `getUserById()`
- `getAllUsersWithVolunteerStatus()`: the Admin Settings users table. A narrow `select` (never the waiver or password) that adds emergency contact fields, volunteer status, `hasRevocableMembership`, `hasWaiver`, and `orientationHistory` built by `buildOrientationHistory()` from the user's orientation registrations (workshop `type` `orientation`, case-insensitive). It selects `addedByAdminId` so an entry can carry the **Added by admin** tag
- `getUserIdsWithWaiver()`: the `Set` of user ids holding a real signed waiver, decided in SQL (`$queryRaw`) from the first 64 characters of `User.waiverSignature` so no encrypted PDF is loaded. A null, empty or `Placeholder` value does not count
- `getUserAccessSummary(userId)`: only `id`, `roleLevel`, `allowLevel4`, `membershipStatus`, `membershipRevokedReason`, `membershipRevokedAt`; what `memberships.tsx` and `membershipdetails.tsx` use instead of `getUserById()`, which sent the password hash and waiver PDF to the browser
- `updateUserRole()`, `updateUserAllowLevel()`
- `makeUserAdmin()`, `removeUserAdmin()`, `countAdmins()`, `getRoleIdByName()`
- `savePaymentMethod()`, `getSavedPaymentMethod()`, `deletePaymentMethod()`, `chargePaymentMethod()`
- `getOrCreateStripeCustomer()`
- `updateUserVolunteerStatus()`, `getUserVolunteerHistory()`, `getUserCurrentVolunteerStatus()`
- **`startRoleLevelSyncCron()`** — every 15 seconds, corrects all user role levels in batch (see [Cron Jobs](#cron-jobs))

#### Role Level (`role-level.server.ts`)
- `recomputeUserRoleLevel(userId)`: re-derives one user's level with `deriveRoleLevel()`, saves it and syncs door access only when it changed

#### Admin Attendance (`admin-attendees.server.ts`)
- `previewAdminAttendees(occurrenceId, userIds, now?)`: what adding these users would do, writing nothing. Returns the session, `capacity` (`limit`, `current`, `after`) and per attendee an `outcome` (`new`, `pendingToPassed`, `cancelledToPassed`, `failedToPassed`, `alreadyPassed`), `passedElsewhereOn` and `missingPrerequisites`
- `addAdminAttendees(adminId, occurrenceId, userIds, now?)`: records each user as passed on every day of the session in one transaction, then calls `recomputeUserRoleLevel()` for each user it changed. Returns `{ recorded, alreadyPassed, preview }`
- `removeAdminAddedRegistrations(workshopId, registrationIds)`: deletes admin-added rows of that workshop and recomputes each user's level
- `AttendanceError`: thrown for a refused request; its message is safe to show the admin

#### Workshop Management (`workshop.server.ts`)
- `getWorkshops()` (registration counts per occurrence come from a `_count` of non-cancelled `userWorkshops`, not loaded rows), `getWorkshopById()`, `getWorkshopWithPriceVariations()`
- `getWorkshopSummary(workshopId)`: `id`, `name`, `type`, `capacity`, `price` only, for titling a page or checking a workshop exists without loading its occurrences
- `addWorkshop()`, `updateWorkshop()`, `updateWorkshopWithOccurrences()`, `deleteWorkshop()`
- `duplicateWorkshop()`, `offerWorkshopAgain()`
- `registerForWorkshop()`, `registerUserForAllOccurrences()`
- `cancelUserWorkshopRegistration()`, `cancelMultiDayWorkshopRegistration()`
- `cancelWorkshopOccurrence()`, `cancelWorkshopPriceVariation()`
- `getUserWorkshops()`, `getUserWorkshopRegistrations()`, `getUserWorkshopsWithOccurrences()`
- `getUserWorkshopsWithRegistrationDetails()`
- `checkWorkshopCapacity()`, `checkMultiDayWorkshopCapacity()`
- `getUserCompletedPrerequisites()`, `getUserCompletedOrientations()`
- `getAllWorkshopCancellations()`, `getWorkshopCancellationsByStatus()`, `createWorkshopCancellation()`, `updateWorkshopCancellationResolved()`
- `moveUserWorkshopRegistration()` — admin move between occurrences of the same workshop
- `updateRegistrationResult()`, `updateMultipleRegistrations()` — mark pass/fail, single and bulk; for an orientation, call `recomputeUserRoleLevel()` for each affected user
- `getWorkshopOccurrence()`, `getWorkshopOccurrencesByConnectId()`, `getActiveOccurrencesForWorkshop()`, `duplicateOccurrence()`
- `getWorkshopOccurrencesByConnectIds(series)`: batch form of `getWorkshopOccurrencesByConnectId()`: one query for many `{ workshopId, connectId }` pairs, returned as a `Map` keyed `` `${workshopId}:${connectId}` ``. Admin Settings uses it for multi-day cancellations instead of one query per row
- `getWorkshopSessionInputs(workshopId)`: every occurrence plus `{ occurrenceId, userId }` for non-cancelled registrations, the input `groupOccurrencesIntoSessions()` needs
- `getActiveOccurrenceIdsByUser(workshopId, userIds)`: each user's non-cancelled occurrence ids in the workshop, across every session, so the View Users move dialog never offers one the user already holds
- `getWorkshopRegistrationCounts()`, `getMultiDayWorkshopRegistrationCounts()`, `getMultiDayWorkshopUserCount()`, `getMaxRegistrationCountsPerWorkshopPriceVariation()`
- `getRegistrationsPage(filters)` (one page of 50 plus `total` and `pendingCount`), `buildRegistrationWhere(filters)`, `getPendingRegistrationIds(filters)` for the all-registrations page
- `getAllRegistrations()` (every registration ever; no longer used by a page), `checkUserRegistration()`, `getUserWorkshopRegistrationInfo()`, `getWorkshopPriceVariation()`
- `getUserWorkshopRegistrationsByWorkshopId(workshopId, { occurrenceIds? })`: the View Users rows, with a narrow `select` (user `id`, names and email only, never the waiver or password) that includes `addedByAdminId` for the Added by admin tag and the remove action. `occurrenceIds` limits it to one session; an empty array returns no rows, and omitting it returns every session
- `updateWorkshopOccurrenceStatuses()` — flips `active` occurrences to `past` once `startDate` has passed
- **`startWorkshopOccurrenceStatusUpdate()`** — runs immediately on startup, then every 1 second via `setInterval`

#### Equipment Management (`equipment.server.ts`)
- `getAvailableEquipment()`, `getAvailableEquipmentForAdmin()`, `getAllEquipment()`, `getEquipmentById()`
- `addEquipment()`, `updateEquipment()`, `deleteEquipment()`, `duplicateEquipment()`
- `bookEquipment(userId, ...)`, `bookEquipmentBulkByTimes(userId, ...)`, `bulkBookEquipment()` — the first two take the member's id, not a `Request`, and re-check the level rules and slot limits before writing
- `prepareEquipmentBooking()` — validates and prices a slot selection on the server; `createEquipmentCheckout()` holds it, `fulfilEquipmentCheckout()` books it once after payment
- `loadEquipmentBookingRules()`, `assertEquipmentSlotsAllowed()`, `assertEquipmentSlotLimits()` — the level rules and daily/7-day limits, enforced before checkout and at booking
- `EquipmentBookingError` — exported error class whose message is safe to show the member
- `cancelEquipmentBooking()`, `approveEquipmentBooking()`
- `getUserBookedEquipments()`, `getAllEquipmentWithBookings()` (every slot with its bookings; no longer used by a page)
- `getEquipmentBookingsPage(filters)` (one page of 50 bookings in a date window plus `total`, `page`, `pageCount`), `getEquipmentAvailabilityList()` (each machine's id, name and availability) for the all equipment bookings page
- `getEquipmentSlotsWithStatus()`, `createEquipmentSlot()`, `createEquipmentSlotsForOccurrence()`
- `toggleEquipmentAvailability()`, `setSlotAvailability()`
- `hasUserCompletedEquipmentPrerequisites()`, `getUserCompletedEquipmentPrerequisites()`
- `createEquipmentCancellation()`, `getAllEquipmentCancellations()`, `getCancelledEquipmentBookings()`, `getEquipmentCancellationsByStatus()`, `updateEquipmentCancellationResolved()`
- `checkSlotAvailability()`, `getAvailableSlots()`, `getAvailableEquipmentSlotsForWorkshopRange()`, `createEquipmentSlotForWorkshop()`
- `getEquipmentByName()`, `getBookingEmailDetails()`
- `getLevel3ScheduleRestrictions()`, `getLevel4UnavailableHours()`

#### Profile & Volunteer Management (`profile.server.ts`)
- `getProfileDetails()` — comprehensive profile with membership and payment info. Returns flags rather than documents: `hasDownloadableWaiver` (a waiver exists and is not a placeholder) and, per membership form, `hasAgreement`. The encrypted PDFs stay on the server and are fetched only by the download routes
- `checkActiveVolunteerStatus()`, `getVolunteerHours()`, `getAllVolunteerHours()`
- `logVolunteerHours()`, `checkVolunteerHourOverlap()`
- `updateVolunteerHourStatus()`, `getRecentVolunteerHourActions()`
- `updateUserAvatar()`, `updateUserPhone()`, `updateEmergencyContact()`

#### Membership Management (`membership.server.ts`)
- `getMembershipPlans()`, `getMembershipPlan()`, `getMembershipPlanById()`
- `addMembershipPlan()`, `updateMembershipPlan()`, `deleteMembershipPlan()`; the last throws `MembershipPlanInUseError` (exported, carries `memberCount`) when anyone has held the plan
- `getMembershipPlanMemberCount(planId)`: distinct users across `UserMembership` and `UserMembershipForm` rows on the plan, any status
- `registerMembershipSubscription()`, `registerMembershipSubscriptionWithForm()`
- `cancelMembership()`, `updateMembershipAutoRenew()`
- `getUserMemberships()`, `getUserActiveMembership()`, `getUserActiveOrCancelledMemberships()`
- `createMembershipForm()`, `activateMembershipForm()`, `updateMembershipFormStatus()`
- `getUserMembershipForm()`, `invalidateExistingMembershipForms()`
- `decryptMembershipAgreement()`
- `revokeUserMembershipByAdmin()`, `unrevokeUserMembershipByAdmin()`
- `calculateProratedUpgradeAmount()`, `getAccessHours()`, `getCancelledMembership()`
- `getOwnedMembership(userId, membershipId, status)` — the member's own membership in the given status, with its plan; throws `MembershipChangeError` otherwise
- Re-exports `MembershipChangeError`, `assertPlanPermission`, `getPlanPriceForCycle` and the `BillingCycle` type from `app/utils/membership-rules.ts`
- `endRecurringDiscountForUser()` — removes a member's recurring discount in Stripe and clears the mirrored columns; called on upgrade, downgrade, an admin revoke, and the admin **End** action
- `endDiscountForEndedMembership(userId, endedMembershipId)` — the membership-ended rule: ends the discount unless a membership the member still holds can actually use the coupon. An unscoped coupon survives, one scoped to the plan that just ended does not, and a coupon Stripe cannot be read for is left alone
- `applyRecurringDiscountToMember(userId, code, membershipId?)` — the mirror image: gives an existing active member a recurring discount from an admin-typed promotion code. Validates everything before touching Stripe, so a refusal leaves nothing half-applied; returns a typed `reason` and a message ready to show an admin. Pass `membershipId` when the member holds more than one active membership, so the product check runs against the plan the admin actually chose
- `listDiscountEligibleMembers()` — active members with plan, billing cycle, next payment date, current coupon, and whether they have a saved card; fills the admin picker, one row per active membership
- `listProductScopedDiscounts()` — members whose product-scoped coupon a Clear & Re-sync would destroy, with the coupon's terms and promotion code; unscoped coupons are excluded because they survive
- `clearOrphanedScopedDiscounts(affected)` — ends those discounts and logs the worklist to `logs/all_logs.log` first, so the record survives even if the download is never taken
- `MEMBERSHIP_REVOKED_ERROR` — exported error constant thrown when a revoked user attempts to subscribe
- **`startMonthlyMembershipCheck()`** — daily at midnight business time (`0 0 * * *`, `{ timezone: BUSINESS_TIME_ZONE }`)

#### Administrative Controls (`admin.server.ts`)
- `getAdminSetting()`, `updateAdminSetting()`
- `getWorkshopVisibilityDays()`, `getEquipmentVisibilityDays()`, `getPastWorkshopVisibility()`
- `updateWorkshopCutoff()`
- `getGoogleCalendarConfig()`, `clearGoogleCalendarAuth()`
- `getPlannedClosures()`, `updatePlannedClosures()`
- `getMinorNotificationEmail()` — staff recipient for the under-18 registration notice

#### Payment Processing (`payment.server.ts`)
- `createPaymentIntentWithSavedCard()` — saved card quick checkout
- `quickCheckout(userId, data)` — one-click purchase for workshops, equipment, memberships; prices and fulfils on the server
- `createCheckoutSession(request, userId)` — Stripe hosted checkout session, or quick checkout when the body sets `useSavedCard`
- `resolveWorkshopPurchase()`, `resolveMembershipPurchase()` — load and price a purchase from the database, refusing what the payment page refuses
- `claimPaymentFulfillment()`, `releasePaymentFulfillment()` — record a Stripe payment as fulfilled exactly once, or drop the claim so a retry can run
- `createOrUpdatePaymentMethod()` — payment method management
- `deletePaymentMethod()`
- `refundWorkshopRegistration()`, `refundEquipmentBooking()`, `refundMembershipSubscription()`

#### Access Card & Log Management
- `access_card.server.ts`: `getAccessCardByUUID()`, `getAccessCardByEmail()`, `getAccessCardByBrivoCredentialId()`, `getUserIdByAccessCard()`, `hasPermissionForType()`, `updateAccessCard()`
- `accessLog.server.ts`: `logAccessEvent()`, `getAccessLogs()`

#### Issue Reporting (`issue.server.ts`)
- `createIssue()` — with screenshot upload (PNG/JPEG, max 5MB each, max 5 per issue)
- `getIssues()`, `updateIssueStatus()`
- Screenshots saved to `public/uploads/issues/` with random UUID filenames

## Development Patterns

### Mobile Responsiveness

**Every UI change must work at phone width.** This is a requirement of the change, not a follow-up ticket. The app is used on phones in the space, so a layout that only holds together on a desktop viewport is unfinished.

- Use the Tailwind responsive prefixes already used throughout the codebase (`sm:`, `md:`, `lg:`) rather than fixed pixel widths
- Wide content — tables, booking grids, admin lists — scrolls inside its own `overflow-x-auto` container; the page body must never scroll sideways
- Keep tap targets and form controls usable at small sizes; stack columns instead of shrinking them past legibility
- **Verify it.** Resize to a mobile viewport in the Playwright MCP browser and look at the page. Responsive classes are easy to write and easy to get wrong

### Code Comments

Comment where it helps, but keep comments short. A comment must earn its line: clear, concise, relevant, and saying something the code does not already say. One sentence explaining *why* beats a paragraph restating *what*.

- **Do not stack runs of single-line comments** over consecutive statements. A wall of `// do X` / `// then do Y` above every line is noise, and it goes stale the moment the code moves
- Do not narrate obvious code (`// loop through the users`)
- Do not leave commentary about the edit itself (`// changed this to fix the bug`) — that belongs in the commit message
- Do explain non-obvious constraints, workarounds, and rules that live outside the file (a Stripe API quirk, a misspelled `AdminSettings` key, a deliberately disabled sync)
- Match the comment density of the file you are editing

### Form Handling

```typescript
// Pattern: React Hook Form + Zod
const form = useForm<FormValues>({
  resolver: zodResolver(formSchema),
  defaultValues: { ... }
});
```

### Authentication Flow

1. Session stored in a signed cookie named `RJ_session` via `createCookieSessionStorage` (3-hour `maxAge`, `sameSite: "lax"`, `secure` only in production)
2. The session holds four values, set by `createUserSession(userId, redirectTo)`: `userId`, `loginTime`, `sessionVersion` (copied from `User.sessionVersion`), and `pwf`, an HMAC-SHA256 of the user's bcrypt hash keyed with `SESSION_SECRET`. The password itself never enters the cookie. `login()` no longer returns it either
3. There is **no** `requireAuth()` helper. Routes call `getRoleUser(request)` (used by ~42 route files), `getUser(request)`, or `getUserId(request)` in their loader/action and issue their own `redirect()` when the result is null or the role is wrong
4. `getUserId()` returns `null` unless every check passes. Rejecting a cookie has no side effects, so one bad cookie never signs the user out elsewhere:
   - `userId`, `pwf` and a numeric `sessionVersion` are present
   - `loginTime` is within the last 3 hours (`SESSION_DURATION_MS = 3 * 60 * 60 * 1000`)
   - the user still exists and `pwf` matches a fresh fingerprint of the stored hash (compared with `crypto.timingSafeEqual`). A password change alters the hash, which invalidates every existing session
   - `sessionVersion` equals `User.sessionVersion`
5. **Sign Out signs the member out on every device.** The Sign Out buttons POST to `/logout`, whose action calls `logout()`: for a valid session it increments `User.sessionVersion`, so every copy of the cookie stops working, then destroys the cookie and redirects to `/login`. A GET to `/logout` only redirects to `/login`, so a link on another site cannot sign anyone out
6. Full user data is loaded in loaders rather than stored in the session
7. Role checks happen at route level and in business logic
8. All email lookups (login, password reset, access card provisioning) use case-insensitive matching (`mode: "insensitive"` in Prisma); new registrations store emails as lowercase

### Registration Flow

On successful registration, the action redirects to `/login?registered=true`. The login page reads the `?registered=true` param and displays a green "Registration successful!" banner. There is no "stay on register page" behavior.

**Minimum age is 14.** It was 18 until the board relaxed it. The age bands are:

| Age | Can register online | Extra requirement |
|-----|--------------------|-------------------|
| Under 14 | No | Blocking notice on the form; the submit button is disabled |
| 14 to 17 | Yes | Must name a legal guardian on the form, and come in-person with that guardian to sign an additional waiver |
| 18+ | Yes | None |

A 14 to 17 year old is a normal Level 1 account with no functional restrictions, and signs the same digital waiver as everyone else. The in-person guardian waiver is a paper process tracked on a front desk list, not in the portal.

Four pieces make this work:

- **`app/utils/age.ts`** owns the arithmetic: `calculateAge()`, `requiresGuardian()` (14 to 17), `isTooYoungToRegister()` (under 14). It is a plain `.ts`, not `.server.ts`, because the register form imports it to decide which notice to show while the user picks a birthday. It parses `YYYY-MM-DD` by component rather than through `new Date(string)`, which parses a bare date as UTC midnight and, read back with local getters, reports the previous day anywhere west of Greenwich. A birthday shifted a day earlier reads as already passed, so in Yellowknife a 13 year old was admitted the day before turning 14
- **`User.guardianName`** (`String?`) stores the name. The register form only renders the field for 14 to 17, and the schema drops any stale value submitted outside that band, so an adult account can never carry one. Admins see it as a "Legal Guardian" column in Admin Settings → User Settings
- **`sendMinorRegistrationNotificationEmail()`** emails staff the registrant's name, age, email and guardian name so they can be added to the front desk list. The recipient comes from the `minor_notification_email` admin setting, defaulting to `info@makerspaceyk.com`, and is editable in Admin Settings under Miscellaneous. Like the welcome email it is best-effort: a Mailgun failure is logged, never surfaced to the registrant, and never fails the registration
- **`app/utils/registration-restore.ts`** repairs the form after a rejected submit. A server error posts the whole page, wiping the component state that gates the two consent checkboxes and the signature pad behind "have you opened the PDF yet?". The boxes came back ticked but **disabled**, and a disabled control is never serialised into FormData, so the resubmit dropped `communityGuidelines` and `operationsPolicy` and the server rejected it for agreements the page was visibly showing as agreed. `documentViewsFromSavedValues()` re-derives those gates from the restored values, and `splitDateOfBirth()` in `age.ts` puts the birthday back into the three Month/Day/Year selects, which kept their own empty state before

### Waiver Generation

- Template PDF in `public/documents/msyk-waiver-template.pdf`
- User signatures overlaid using pdf-lib (PNG image embedded on page 2)
- Final document encrypted with AES before storage using `WAIVER_ENCRYPTION_KEY`
- Decryption happens on-demand for downloads via `/dashboard/profile/download-waiver`
- Admins open any member's waiver from Admin Settings → User Settings → **View waiver**, served by `/dashboard/admin/users/:userId/waiver` (`routes/dashboard/adminuserwaiver.tsx`). It decrypts with `decryptWaiver()` and returns the PDF inline with `Cache-Control: private, no-store`, logging which admin viewed whose waiver. A non-admin gets 403; an unknown user, a non-numeric id, or a missing, empty or `Placeholder` waiver gets 404; a waiver that cannot be decrypted gets 500

### Membership Agreement Forms

- Signature captured and encrypted similarly to waivers; stored in `UserMembershipForm.agreementSignature`
- `decryptMembershipAgreement()` decrypts on-demand for downloads via `/dashboard/profile/download-membership-agreement/:formId`

### Logging

```typescript
import { logger } from "~/logging/logger";
logger.info("Operation successful", { userId, context });
logger.error("Operation failed", { error, userId, context });
```
- Log level is `info` in production and `debug` in development
- `logs/error.log` receives `error` level only; `logs/all_logs.log` receives everything at or above the active level
- In development a Console transport is added as well, in Winston's `simple` format
- File output is structured JSON with timestamps and error stacks (`winston.format.errors({ stack: true })`)

### Email Integration

**Email Provider:** Mailgun — requires `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_FROM_EMAIL`

**Development guard:** the internal `sendMail()` helper reroutes every email to `EMAIL_DEV_REDIRECT` when it is set, and sends nothing when it is unset and `NODE_ENV=development`. See [Development Email Guard](#development-email-guard).

**Times in emails** are formatted on the business clock (`formatBusinessDateTime()` / `formatBusinessDate()`), never the server's zone.

**All transactional emails in `app/utils/email.server.ts`:**

| Function | Trigger |
|----------|---------|
| `sendRegistrationConfirmationEmail` | New user registration |
| `sendMinorRegistrationNotificationEmail` | A 14 to 17 year old registers. Goes to staff at `minor_notification_email`, never to the registrant |
| `sendResetEmail` | Password reset request |
| `sendWorkshopConfirmationEmail` | Workshop registration (with ICS attachment) |
| `sendWorkshopCancellationEmail` | Workshop registration cancelled by user |
| `sendAdminWorkshopCancellationEmail` | Workshop registration cancelled by admin (distinct wording: "cancelled by an administrator") |
| `sendAdminWorkshopMoveEmail` | Admin moved a registration to a different occurrence (shows old and new dates) |
| `sendWorkshopPriceVariationCancellationEmail` | Price variation cancelled (single) |
| `sendWorkshopPriceVariationCancellationEmailMultiDay` | Price variation cancelled (multi-day) |
| `sendWorkshopOccurrenceCancellationEmail` | Occurrence cancelled by admin (single) |
| `sendWorkshopOccurrenceCancellationEmailMultiDay` | Occurrence cancelled by admin (multi-day) |
| `sendEquipmentConfirmationEmail` | Single equipment slot booked |
| `sendEquipmentBulkConfirmationEmail` | Multiple equipment slots booked |
| `sendEquipmentCancellationEmail` | Equipment booking cancelled |
| `sendMembershipConfirmationEmail` | New membership subscription (includes auto-renew status, GST breakdown) |
| `sendMembershipPaymentReminderEmail` | 24h before auto-renew charge (`autoRenew=true` only) |
| `sendMembershipPaymentSuccessEmail` | Successful recurring membership charge |
| `sendMembershipDowngradeEmail` | Membership downgrade scheduled |
| `sendMembershipCancellationEmail` | Membership cancelled |
| `sendMembershipResubscribeEmail` | Membership resubscribed (includes auto-renew status, and quotes the saved `nextPaymentDate` for every cycle: "Next billing date", or "Membership ends on" with auto-renew off) |
| `sendMembershipEndedNoPaymentMethodEmail` | Membership expired — no payment method on file |
| `sendMembershipRevokedEmail` | Admin revokes user membership (includes custom reason) |
| `sendMembershipUnrevokedEmail` | Admin unrevokes user membership |

`app/utils/email.server.ts` also exports `checkPaymentMethodStatus`, a helper used to decide whether payment-method reminder copy is included in membership emails.

**Email Features:**
- HTML and plain text versions for all emails
- ICS calendar attachments for workshop registration confirmation
- Google Calendar event links in workshop emails

### Security & Authorization

#### Role-Based Access Control
- Admin functions verified at route loader/action level. The `/dashboard/equipments` action (equipment changes) returns 401 to non-admins, and the Offer Again loader (`/dashboard/workshops/offer/:id`) returns 403, and `/api/admin/attendees` returns 403 to non-admins on both GET and POST. The `/dashboard/admin` loader checks the role before running any query, and no longer loads `getAllRegistrations()`, which the page never used
- Role level and `allowLevel4` flag checked before equipment/feature access
- Data isolation: users can only access their own data
- **Loader payloads carry no one else's rows.** Loader data is serialised to the browser, so: the public workshop details loader strips each occurrence's `userWorkshops` (it reports the signed-in member's own registration per occurrence instead), the payment page loader strips `workshop.occurrences` (they carried other members' payment ids), the membership pages read `getUserAccessSummary()`, and the profile loader returns document flags instead of the encrypted PDFs

#### Input Sanitization
- Prisma parameterized queries prevent SQL injection
- Zod schema validation on all form inputs
- File upload validation: MIME type, extension, and size checks

#### Cryptography
- `bcryptjs` for password hashing (note: `bcrypt` is also a dependency but the auth path uses `bcryptjs`)
- HMAC-SHA256 (Node `crypto`, keyed with `SESSION_SECRET`) for the session's password-hash fingerprint
- AES via crypto-js for waiver and membership agreement PDF encryption
- JWT (jsonwebtoken) for password reset tokens (1-hour expiry)
- HMAC SHA256 for Brivo webhook signature verification

## Testing Strategy

### Before you start: ask

Before implementing anything non-trivial, ask the maintainer your clarifying questions — and say so explicitly:

> Ask me any clarifying questions and anything you need from me to do this. We are a team.

Raise anything that would change what gets built: ambiguous scope, two defensible designs, a missing product decision, an unclear edge case, credentials or access you do not have. Then get on with the parts that do not depend on the answer. A question up front is cheap; an assumption that turns out wrong costs the whole implementation.

### Required workflow for every implementation

**Implement → test → verify end to end.** All three steps, every time — finishing the code is not finishing the change.

Which middle step applies depends on what you touched:

#### New functionality

| Step | Action | Command |
|------|--------|---------|
| 1 | Implement the feature | — |
| 2 | **Add** test files under `tests/` and make them pass | `npx jest --testPathPatterns "<name>"` |
| 3 | **Verify end to end** in a real browser via the Playwright MCP server | `npm run dev`, then drive the flow |
| 4 | Confirm nothing else broke | `npm test` |
| 5 | Confirm types still hold | `npm run typecheck` |

#### Change to existing functionality

Assume you are here whenever you edit an existing function, route, query, or schema field. The existing tests encode the *old* behaviour, so some of them are now wrong.

| Step | Action | Command |
|------|--------|---------|
| 1 | Implement the change | — |
| 2 | **Update every affected test.** Run the suite to see what broke, and grep `tests/` for the symbols you touched — a test can be stale without failing | `npm test`, then `grep -rn "<symbol>" tests/` |
| 3 | **Verify end to end** — the changed behaviour *and* that the surrounding flow still works | `npm run dev`, then drive the flow |
| 4 | Confirm nothing else broke | `npm test` |
| 5 | Confirm types still hold | `npm run typecheck` |

**Most changes are the second kind.** When unsure, treat it as the second kind.

The suite is currently **fully green — 94 suites, 1251 tests** — and every server module is covered. That baseline is what makes step 4 meaningful: a failure after your change is a regression you introduced, not background noise. Do not commit on a red suite without saying so explicitly.

Suites run in jest's `node` environment by default. A component test opts into a DOM by declaring `@jest-environment jest-fixed-jsdom` in a docblock at the top of the file, and must mock the route's `*.server.ts` import; see [tests/README.md](./tests/README.md#component-tests) for the three things that catch people out.

**Rules:**

- **Step 3 is not optional.** A passing unit test says the function behaves; only the browser says the feature works
- **Never edit a test purely to make it pass.** Work out whether the test or the code is wrong, state which, and fix that one. Several assertions in this repo were stale rather than the code being broken — and one was masking a real defect
- **A suite that reports `0 total` is broken, not passing.** Five equipment suites silently ran zero tests because a Stripe client was constructed at import time with no key. Everything looked green while nothing was checked
- **A bug fix should carry a test that would have caught it**
- **Cover the guard, not just the happy path.** Capacity limits, role-level gates, refund windows, upload validation, and "already cancelled" states are where the real defects live
- **Ask when testing needs something you do not have.** A test or a browser walkthrough often needs input only the maintainer can give — a Stripe test card, a Brivo sandbox credential, a role level 3/4 account, a seeded record, an admin setting flipped, or simply a ruling on what the correct behaviour is. Ask for it. Skipping the step, faking the data, or weakening the assertion to make it pass is worse than being blocked out loud

### Layout and conventions

- Jest with ts-jest; Testing Library for component tests; MSW available for mocking external APIs
- Run everything with `npm test`, or one area with `npx jest --testPathPatterns "workshop"`
- **Specs** mirror the source tree: `tests/models/`, `tests/services/`, `tests/utils/`, `tests/schemas/`, `tests/config/`, `tests/components/`, `tests/routes/authentication/`, `tests/routes/dashboard/`, `tests/routes/api/`, and `tests/scripts/` for `scripts/`
- **Per-domain mocks** live in `tests/fixtures/<domain>/setup.ts` and are imported for their side effects on the *first line* of a spec, before the module under test:
  ```ts
  import "tests/fixtures/equipment/setup";
  ```
  That ordering matters — several modules construct a Stripe client or read `SESSION_SECRET` at import time, so the mocks have to be registered first
- **Shared Prisma mock** is `tests/helpers/db.mock.ts`. Add a model or method there when a new query needs one, rather than re-mocking per suite
- **Shared helpers** are in `tests/helpers/test-utils.ts` (`clearAllMocks`, `createMockRequest`)
- A fixture must match the shape the query actually returns — including `include`d relations. A fixture missing a relation produces a `Cannot read properties of undefined` failure that looks like an app bug but is not

**[tests/README.md](./tests/README.md) is the full reference** for the folder — layout, fixture conventions, the import-ordering rule, and the failure modes that have actually bitten here. Read it before adding or changing a test

**Model tests** (`tests/models/`):
`access.card-log`, `admin-attendees`, `admin.settings`, `equipment.basic`, `equipment.booking`, `equipment.bookings-page`, `equipment.cancellation`, `equipment.checkout`, `equipment.settings`, `equipment.slots`, `issue.server`, `membership.cron`, `membership.discount-apply`, `membership.discount-lifecycle`, `membership.ownership`, `membership.plan-delete`, `membership.resync-impact`, `membership.server`, `payment.checkout`, `payment.gst`, `payment.membership-gst`, `payment.quickcheckout`, `payment.refunds`, `profile.details`, `profile.volunteer`, `role-level.server`, `user.access-summary`, `user.admin-list`, `user.payment-method`, `user.rolelevel`, `workshop.basic`, `workshop.cancellation`, `workshop.capacity`, `workshop.move`, `workshop.occurrence-status`, `workshop.registration`, `workshop.registrations-page`, `workshop.view-users`

**Service tests** (`tests/services/`):
`access-control-sync.server`, `brivo.server`, `stripe-discounts.server`, `stripe-sync.server`

**Util and config tests** (`tests/utils/`, `tests/config/`):
`age`, `business-time`, `business-time-equipment`, `business-time.guard`, `email.business-time`, `email.dev-guard`, `email.membership-discount`, `email.membership-resubscribe`, `email.minor-registration`, `equipment-booking-filters`, `equipment-booking-rules`, `googleCalendar.event-time`, `occurrences`, `orientation-history`, `registration-filters`, `registration-restore`, `role-level-rules`, `session.register-minor`, `session.server`, `workshop-sessions`, and `config/access-control`. `business-time.test.ts` and `business-time-equipment.test.ts` run their checks in child processes under several real `TZ` values (`tests/helpers/business-time*-snapshot.ts`), because jest workers ignore a `process.env.TZ` change

**Component tests** (jsdom):
`tests/components/EquipmentBookingGrid.component.test.tsx` (grid cells on the business clock), `tests/routes/authentication/register.component.test.tsx`

**Script tests:**
`tests/scripts/reanchor-times.test.ts` — the `legacy-mountain-dst` rule, the production re-anchor, a future rule change, and argument parsing

**Schema tests** (`tests/schemas/`):
`registration-age-guardian.test.ts`, the 14+ registration gate and the guardian name required for 14 to 17 year olds; `workshop-occurrence-dates.test.ts` — the "end must be later than start" rule in both `workshopFormSchema` and `workshopOfferAgainSchema`, across every `type` × multi-day × price-variations combination

**Boot wiring test:**
`tests/entry.server.test.ts` — asserts `entry.server.ts` starts all three background jobs, and starts each one only once per process

**Route tests** (`tests/routes/`):
`dashboard/addequipment`, `dashboard/addworkshop`, `dashboard/admindashboard.auth`, `dashboard/adminuserwaiver`, `dashboard/allequipmentbooking`, `dashboard/alluserworkshop`, `dashboard/equipmentbooking.rules`, `dashboard/equipments.auth`, `dashboard/memberships.plan-delete`, `dashboard/payment.cutoff`, `dashboard/payment.loader-rules`, `dashboard/paymentsuccess.discount`, `dashboard/paymentsuccess.verify`, `dashboard/profile.volunteer-hours`, `dashboard/userworkshop`, `dashboard/workshopdetails.payload`, `dashboard/workshopofferagain.auth`, `api/admin-attendees`, `api/google-calendar.calendars`, `api/payment-membership-changes`, `api/paymentprocess`, `api/paymentresubscribe`, `api/stripe-sync`, `authentication/logout`, and `routes-config.test.ts` (purchases still route through `paymentprocess` and the success page)

**Support:**
- `tests/helpers/db.mock.ts`, `tests/helpers/test-utils.ts`
- Fixtures in `tests/fixtures/` — `equipment/`, `membership/`, `payment/`, `session/`, `user/`, `workshop/`. The workshop fixture mocks `stripe-sync.server`, which otherwise sent live requests to the Stripe test account from every workshop suite, and `access-control-sync.server`, because a result change now recomputes the role level and syncs Brivo
- `tests/setup/env.ts` blanks `EMAIL_DEV_REDIRECT` for every suite

**Seed data:**
- `seed.ts` provides consistent test data; **requires `NODE_ENV=development`** — it logs `Seed aborted` and exits immediately otherwise. Occurrence dates are relative to `now` (e.g. `addDays(now, 7)`) so workshops always appear upcoming regardless of when the seed runs. It truncates and reseeds `RoleUser`, restarting the sequence so `User` = 1 and `Admin` = 2
- It creates six users, `testuser1@gmail.com` through `testuser6@gmail.com` (password `password`), covering every role level — see [Test accounts](#test-accounts). Levels 2, 3, and 4 come from real seeded rows (a passed orientation, an active membership, `allowLevel4`), and the seed derives `roleLevel` from them with the same rules as `startRoleLevelSyncCron()` rather than assigning it

**Additional scripts** (`test-scripts/`, run with `npx tsx`):
- `seed-orientation-registrations.ts` — populates any workshop with 20 test users across 5 past sessions with varied results (passed/failed/pending/cancelled) and optional price variations; supports multi-day via `--days=N`. Run: `npx tsx test-scripts/seed-orientation-registrations.ts [workshopId|name] [--days=N]`
- `test-refunds.ts` — exercises refund paths against Stripe
- `test-waiver-decrypt.ts` — decrypts a stored waiver to verify `WAIVER_ENCRYPTION_KEY` round-trips
- `coordinate-finder.ts` — helper for positioning text and signatures on the waiver PDF template
- `test-membership-renewal.ts` — charges one membership renewal on demand, so a recurring discount can be checked without waiting for the midnight cron. Does not advance `nextPaymentDate`, so it is safe to re-run. Run: `npx tsx test-scripts/test-membership-renewal.ts <email>`
- `test-coupon-durations.ts` — drives Stripe test clocks through six renewals to show how a coupon duration behaves against a billing cycle. Requires an `sk_test_` key. Run: `npx tsx test-scripts/test-coupon-durations.ts <cycle> <once|N|forever>`
- `generate-bench-data.ts`: fills a **separate** local benchmark database with production-scale data (on top of `seed.ts`: extra members each carrying a large waiver, two years of weekly past sessions with registrations, and 90 days past plus 14 days future of equipment slots) so page load times and payload sizes can be measured before and after a change. Refuses to run unless `NODE_ENV=development` and the database name in `DATABASE_URL` contains `bench`. Sizes come from `BENCH_USERS` (1500), `BENCH_WAIVER_KB` (350), `BENCH_WEEKS` (104) and `BENCH_REGS_PER_SESSION` (10). Point `DATABASE_URL` at e.g. `msyk_bench`, run `npx prisma migrate deploy`, then `NODE_ENV=development npx tsx seed.ts` and `NODE_ENV=development npx tsx test-scripts/generate-bench-data.ts`

## Complete Route Map

### Public Routes
| Path | File |
|------|------|
| `/` | `routes/_index.tsx` |
| `/home` | `routes/home.tsx` |
| `/about` | `routes/about/about.tsx` |
| `/board` | `routes/about/board.tsx` |
| `/staff` | `routes/about/staff.tsx` |
| `/contact` | `routes/about/contact.tsx` |
| `/programming` | `routes/programming/programming.tsx` |
| `/workshopregistration` | `routes/programming/workshopregistration.tsx` |
| `/pastworkshops` | `routes/programming/pastworkshops.tsx` |
| `/makertomarket` | `routes/programming/makertomarket.tsx` |
| `/muralproject` | `routes/programming/muralproject.tsx` |
| `/dontfakeit` | `routes/programming/dontfakeit.tsx` |
| `/makermarket2024` | `routes/programming/makermarket2024.tsx` |
| `/spaces` | `routes/spaceandservices/spaces.tsx` |
| `/SpaceRental` | `routes/spaceandservices/SpaceRental.tsx` |
| `/SpacesEquipment` | `routes/spaceandservices/SpacesEquipment.tsx` |
| `/resourcetoolbox` | `routes/spaceandservices/resourcetoolbox.tsx` |
| `/fabricationservices` | `routes/spaceandservices/fabricationservices.tsx` |
| `/get-involved` | `routes/getinvolved/getinvolved.tsx` |
| `/volunteer` | `routes/getinvolved/volunteer.tsx` |
| `/jobopportunities` | `routes/getinvolved/jobopportunities.tsx` |

### Authentication Routes
| Path | File |
|------|------|
| `/register` | `routes/authentication/register.tsx` |
| `/login` | `routes/authentication/login.tsx` |
| `/logout` | `routes/authentication/logout.tsx` |
| `/passwordReset` | `routes/authentication/passwordReset.tsx` |

### Dashboard Routes (Protected)
| Path | File |
|------|------|
| `/dashboard` | `routes/dashboard/dashboardlayout.tsx` |
| `/dashboard/user` | `routes/dashboard/userdashboardlayout.tsx` |
| `/dashboard/admin` | `routes/dashboard/admindashboardlayout.tsx` |
| `/dashboard/workshops` | `routes/dashboard/workshops.tsx` |
| `/dashboard/workshops/:id` | `routes/dashboard/workshopdetails.tsx` |
| `/dashboard/workshops/pricevariations/:workshopId` | `routes/dashboard/workshoppricingvariation.tsx` |
| `/dashboard/workshops/offer/:id` | `routes/dashboard/workshopofferagain.tsx` |
| `/dashboard/addworkshop` | `routes/dashboard/addworkshop.tsx` |
| `/dashboard/editworkshop/:workshopId` | `routes/dashboard/editworkshop.tsx` |
| `/dashboard/myworkshops` | `routes/dashboard/myworkshops.tsx` |
| `/dashboard/equipments` | `routes/dashboard/equipments.tsx` |
| `/dashboard/equipments/:id` | `routes/dashboard/equipmentdetails.tsx` |
| `/dashboard/equipmentbooking/:id` | `routes/dashboard/equipmentbooking.tsx` |
| `/dashboard/equipment/edit/:id` | `routes/dashboard/equipmentsedit.tsx` |
| `/dashboard/addequipment` | `routes/dashboard/addequipment.tsx` |
| `/dashboard/myequipments` | `routes/dashboard/myequipments.tsx` |
| `/dashboard/memberships` | `routes/dashboard/memberships.tsx` |
| `/dashboard/memberships/:membershipId` | `routes/dashboard/membershipdetails.tsx` |
| `/dashboard/addmembershipplan` | `routes/dashboard/addmembershipplan.tsx` |
| `/dashboard/editmembershipplan/:planId` | `routes/dashboard/editmembershipplan.tsx` |
| `/dashboard/profile` | `routes/dashboard/profile.tsx` |
| `/dashboard/volunteer` | `routes/dashboard/volunteer.tsx` |
| `/dashboard/events` | `routes/dashboard/events.tsx` |
| `/dashboard/report` | `routes/dashboard/issue.tsx` |
| `/dashboard/logs` | `routes/dashboard/serverlogs.tsx` |
| `/dashboard/accesslogs` | `routes/dashboard/accesslogs.tsx` |
| `/dashboard/accessusage` | `routes/dashboard/accessusage.tsx` |
| `/dashboard/admin/users` | `routes/dashboard/adminusers.redirect.tsx` (redirects to `/dashboard/admin/settings?tab=users`) |
| `/dashboard/admin/users/:userId/waiver` | `routes/dashboard/adminuserwaiver.tsx` (admin only, signed waiver PDF inline) |
| `/dashboard/admin/workshop/users` | `routes/dashboard/alluserworkshop.tsx` |
| `/dashboard/admin/workshop/:workshopId/users` | `routes/dashboard/userworkshop.tsx` — loader (`?occurrence=<id>` or `all`) + action; action handles `updateResults`, `passAll`, `adminCancelRegistration`, `moveRegistration` |
| `/dashboard/allequipmentbooking` | `routes/dashboard/allequipmentbooking.tsx` (admin only; loader reads `?from`, `to`, `equipment`, `cancelled=1`, `page`; action toggles a machine's availability) |
| `/dashboard/admin/settings` | `routes/dashboard/adminsettings.tsx` |
| `/dashboard/admin/reports` | `routes/dashboard/adminreports.tsx` |

### Payment Routes
| Path | File |
|------|------|
| `dashboard/payment/:workshopId/:occurrenceId` | `routes/dashboard/payment.tsx` |
| `dashboard/payment/:workshopId/:occurrenceId/:variationId` | `routes/dashboard/payment.tsx` |
| `dashboard/payment/:workshopId/connect/:connectId` | `routes/dashboard/payment.tsx` |
| `dashboard/payment/:workshopId/connect/:connectId/:variationId` | `routes/dashboard/payment.tsx` |
| `dashboard/payment/:membershipPlanId` | `routes/dashboard/payment.tsx` |
| `dashboard/payment/success` | `routes/dashboard/paymentsuccess.tsx` |
| `dashboard/payment/downgrade` | `routes/api/paymentdowngrade.tsx` |
| `dashboard/payment/upgrade` | `routes/api/paymentupgrade.tsx` |
| `dashboard/payment/resubscribe` | `routes/api/paymentresubscribe.tsx` |
| `dashboard/paymentprocess` | `routes/api/paymentprocess.tsx` |

### API Routes
| Path | File |
|------|------|
| `/dashboard/equipment/delete/:id` | `routes/api/equipmentsdelete.tsx` |
| `/dashboard/profile/download-waiver` | `routes/api/download-waiver.tsx` |
| `/dashboard/profile/download-membership-agreement/:formId` | `routes/api/download-membership-agreement.tsx` |
| `/user/profile/paymentinformation` | `routes/dashboard/paymentinformation.tsx` |
| `/access` | `routes/api/access.tsx` (ESP32 access card API) |
| `/api/google-calendar/connect` | `routes/api/google-calendar.connect.tsx` |
| `/api/google-calendar/callback` | `routes/api/google-calendar.callback.tsx` |
| `/api/google-calendar/disconnect` | `routes/api/google-calendar.disconnect.tsx` |
| `/api/google-calendar/calendars` | `routes/api/google-calendar.calendars.tsx` (admin-only; lists calendars for the Integrations tab) |
| `/api/admin/attendees` | `routes/api/admin-attendees.tsx` (admin-only, 403 otherwise; GET `?q=` searches users, POST `intent` `preview`, `add` or `remove`) |
| `/api/brivo/status` | `routes/api/brivo.status.tsx` |
| `/api/brivo/provisioning` | `routes/api/brivo.provisioning.tsx` |
| `/api/stripe-sync` | `routes/api/stripe-sync.tsx` |
| `/brivo/callback` | `routes/brivo.callback.tsx` (webhook) |

## Common Tasks

### Adding a New Route
1. Create file in `app/routes/` following file-based routing conventions
2. Register the route in `app/routes.ts`
3. Export `loader` for data fetching (server-side)
4. Export `action` for mutations (server-side)
5. Implement component with TypeScript types

### Creating Database Changes
1. Modify `prisma/schema.prisma`
2. Run `npx prisma migrate dev --name descriptive_name`
3. Run `npx prisma generate` to update types
4. Update `seed.ts` if needed for new test data
5. In production, apply it with `npx prisma migrate deploy` before the code that depends on it runs

### Adding Business Logic
1. Add functions to appropriate model file in `app/models/`
2. Export typed functions with error handling
3. Use Prisma client from `app/utils/db.server.ts`
4. Call from route loaders/actions

### Workshop Prerequisite Chains
When creating workshops that require others:
1. Create the workshop first
2. Add entries to `WorkshopPrerequisite` linking `prerequisiteId → workshopId`
3. Validation automatically prevents registration without completed prerequisites
4. Equipment prerequisites work similarly via `EquipmentPrerequisite`

### Working with Stripe Products
When adding a new purchasable entity type:
1. Add `stripeProductId String?` to the Prisma model
2. Add a sync function to `app/services/stripe-sync.server.ts`
3. Call sync non-blocking from model create/update/delete functions
4. Update checkout logic in `payment.server.ts` to use `price_data.product` when available
5. Add to the bulk sync endpoint in `routes/api/stripe-sync.tsx`

## Further Documentation

**Maintained docs** — kept in sync with the code:

- **[MSYK-OVERVIEW.md](./MSYK-OVERVIEW.md)** — Detailed functional overview covering all core features (authentication, workshops, equipment, memberships, volunteers, payments), business logic, end-to-end workflows, and test plan
- **[CLAUDE.md](./CLAUDE.md)** — Quick-reference guidance and critical gotchas for agentic coding tools
- **[tests/README.md](./tests/README.md)** — The test suite: layout, fixture conventions, the import-ordering rule, and the failure modes that have actually bitten here
- **[.claude/README.md](./.claude/README.md)** — The repo's Claude Code slash commands and when to use each

**Supporting material** — lives in [docs/](./docs/) because the repo root is reserved for the three primary docs above. Being in `docs/` says nothing about how useful a file is; several are the best source for what they cover:

- **[docs/README.md](./docs/README.md)** — Index of the folder, with a table of every file and whether it is maintained. Start here
- **[docs/apidocs.brivo.com_.2025-11-25T01_49_47.688Z.md](./docs/apidocs.brivo.com_.2025-11-25T01_49_47.688Z.md)** — Vendor snapshot of the Brivo API reference. The authoritative description of the endpoints `app/services/brivo.server.ts` calls — read it before changing the door access integration. Never edited
- **[docs/implementations/](./docs/implementations/)** — Point-in-time write-ups of individual implementations (a feature, a migration, an integration), each written once when the work landed. Deliberately *not* updated as the code evolves, so treat them as historical records rather than a description of current behavior. See [docs/implementations/README.md](./docs/implementations/README.md)
