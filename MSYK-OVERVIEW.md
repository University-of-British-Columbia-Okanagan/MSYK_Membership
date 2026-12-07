# MSYK Membership

## Overview

The MSYK Membership Management System is a comprehensive platform for managing makerspace operations, including member subscriptions, workshop registrations, equipment bookings, volunteer coordination, and administrative controls.

### Key Roles & Access Levels

**User Roles:**
- **User**: Standard member role (default)
- **Admin**: Administrative privileges with full system access

**Access Levels (Role Levels 1-4):**
- **Level 1**: Registered user only (no orientation completed)
- **Level 2**: Registered + completed orientation (no active membership)
- **Level 3**: Registered + completed orientation + active membership
- **Level 4**: Registered + completed orientation + active membership with `needAdminPermission` plan + `allowLevel4` flag
- All conditions are strict AND chains — e.g. active membership without orientation = Level 1, not Level 3

**Special Permissions:**
- `allowLevel4`: Boolean flag enabling Level 4 access for advanced equipment (requires membership plan with `needAdminPermission`)

### Technology Stack

- **Frontend**: React Router 7 (SSR), React 19, TypeScript 5.7, Tailwind CSS
- **Backend**: Node.js with React Router 7 server-side rendering (`@react-router/serve` in production, `tsx entry.server.ts` for the cron process in development) — Express is not a direct dependency
- **Database**: PostgreSQL with Prisma ORM 6
- **External Services**: 
  - Stripe (payment processing)
  - Mailgun (email notifications)
  - Google Calendar API (optional, for workshop events)
  - Brivo API (access control system for door access)
- **Testing**: Jest with Testing Library, MSW for external API mocking

### Background Jobs

Three jobs start automatically from `entry.server.ts` (the process run by `npm run dev:server`):

| Job | Function | Schedule | File |
|-----|----------|----------|------|
| Role level sync | `startRoleLevelSyncCron()` | Every 15 seconds (node-cron `*/15 * * * * *`) | `app/models/user.server.ts` |
| Membership billing | `startMonthlyMembershipCheck()` | Daily at midnight business time (node-cron `0 0 * * *` with `{ timezone: BUSINESS_TIME_ZONE }`) | `app/models/membership.server.ts` |
| Workshop occurrence status | `startWorkshopOccurrenceStatusUpdate()` | Immediately on startup, then every 1 second (`setInterval`) | `app/models/workshop.server.ts` |

The occurrence status job flips occurrences from `active` to `past` once their `startDate` has passed.

**Production starts all three jobs from its own start script.** It does not run `entry.server.ts`; its server-only `start.sh` imports the three model files in one background process and starts each job, then starts the web server. Every action that changes an orientation result also recomputes that member's level at once (`recomputeUserRoleLevel()`), so it does not wait up to 15 seconds for the sync. `scripts/role-level-dry-run.ts` is a read-only health check of what the two correcting jobs would still change; on a healthy server it reports nothing.

### Business Timezone

Every time a person reads or types is on one fixed business clock, UTC-6 all year (`BUSINESS_TIME_ZONE = "Etc/GMT+6"` in `app/config/timezone.ts`), whatever zone the server or the viewer's device uses. NWT stopped changing clocks on 2026-11-01, and devices with stale tz data had shifted every November 2026 session by an hour. Pages, forms, emails, the equipment grid, the `/home` calendar and Google Calendar events all go through `app/utils/business-time.ts`, and `tests/utils/business-time.guard.test.ts` fails on any host-clock date call in `app/`. If NWT's rules change again, `BUSINESS_TIME_ZONE` must change and existing future sessions must be re-anchored with `scripts/reanchor-times.cjs` in the same deploy. README.md → Business Timezone has the details.

---

## Core Functional Areas

### 1. Authentication & Session Management

**Features:**
- Email/password login with session cookie storage
- Session validation on protected routes
- Automatic session invalidation on password change or tampering
- Secure cookie-based session management (3-hour expiry for security on shared/public computers). The cookie holds `userId`, `loginTime`, `sessionVersion` and a fingerprint of the password hash, never the password
- Sign Out (a POST to `/logout`) signs the member out on every device by bumping `User.sessionVersion`; a GET to `/logout` only redirects to the login page
- Case-insensitive email lookups — login, password reset, and access card provisioning all match emails regardless of capitalisation; new registrations are stored lowercase

**Key Files:**
- `app/utils/session.server.ts` - Session creation, validation, logout
- `app/routes/authentication/login.tsx` - Login form and action
- `app/routes/authentication/logout.tsx` - Logout handler

### 2. Registration & Waiver Management

**Features:**
- User registration with comprehensive profile data
- Required consent agreements (media, data privacy, community guidelines, operations policy)
- Emergency contact information collection
- Digital waiver signature capture and encrypted PDF generation
- Automated registration confirmation email
- Mobile-friendly date of birth entry via three separate Month / Day / Year dropdowns (replaces `<input type="date">` which renders poorly on mobile)

**Waiver Process:**
- Signature captured as base64 image
- PDF template populated with user name, signature, and date
- Encrypted with AES encryption (key: `WAIVER_ENCRYPTION_KEY`)
- Stored in database as encrypted string

**Key Files:**
- `app/utils/session.server.ts` - `register()` (exported); `generateSignedWaiver()` (internal helper called by `register()`); `decryptWaiver()` (re-exported)
- `app/schemas/registrationSchema.tsx` - Validation schema
- `app/routes/authentication/register.tsx` - Registration form

### 3. Password Reset

**Features:**
- JWT-based password reset token generation
- 1-hour token expiration
- Email delivery via Mailgun
- Secure token validation before password update

**Key Files:**
- `app/utils/email.server.ts` - `sendResetEmail()` (exported); `generateResetToken()` (internal helper it calls)
- `app/routes/authentication/passwordReset.tsx` - Reset form and validation

### 4. Membership Management

**Subscription Features:**
- Multiple membership plans with flexible pricing
- Billing cycles: monthly, quarterly (3 months), semiannually (6 months), yearly
- Optional auto-renew toggle for all billing cycles (requires saved payment method)
- Role level management tied to membership status
- Membership agreement PDF generation and signing

**Subscription Lifecycle:**
- **New Subscription**: Creates active membership with `nextPaymentDate` based on billing cycle
- **Upgrade** (monthly→monthly only): Prorated charge, immediate activation, old membership marked "ending"
- **Downgrade**: Scheduled at next payment date, old membership "ending", new "active" at transition
- **Cancellation**: 
  - Before cycle end: Status "cancelled", access retained until `nextPaymentDate`
  - After cycle end: Deleted, role level recalculated
- **Resubscription**: Reactivates the member's own cancelled membership without payment, keeping its paid-through `nextPaymentDate`
- **Ownership and permission**: every change acts on the signed-in member's own membership (`getOwnedMembership()`), and a `needAdminPermission` plan needs level 3+ with `allowLevel4` on every path, resubscribe included

**Automated Billing:**
- Daily cron job at midnight business time (`0 0 * * *`) via `startMonthlyMembershipCheck()` processes due memberships
- Auto-renew controlled by `autoRenew` flag (defaults to `true` for backward compatibility)
- When `autoRenew=true`: Membership auto-renews with saved payment method at term end
- When `autoRenew=false`: Membership expires at term end without charging, status set to "inactive"
- Payment reminders sent 24 hours before charge (only for `autoRenew=true` memberships)
- Missing payment method sets membership to "inactive" and sends notification
- Auto-renew can be toggled on/off from the Profile page while a membership is active (requires saved payment method)
- Removing a payment method automatically sets `autoRenew=false` on all active memberships
- UI always treats `autoRenew` as `false` when no payment method is on file, regardless of DB value

**Role Level Impact:**
- Level 3: Membership on file (standard plan) + completed orientation
- Level 4: Membership on file + `needAdminPermission` plan + `allowLevel4` flag + completed orientation
- Level 2: No membership on file, but completed orientation(s)
- Level 1: No membership and no orientation

**"Membership on file" means status `active`, `ending`, or `cancelled`** — the shared rule in `app/utils/role-level-rules.ts` (used by `startRoleLevelSyncCron()` and `recomputeUserRoleLevel()`) treats all three as still granting access, which is what keeps a cancelled member at Level 3 until their term actually lapses. Only when the daily billing cron flips the record to `inactive` (or it is deleted) does the user drop to Level 2/1. Brivo door access is stricter and uses `status === "active"` alone, so a cancelled Level 4 member keeps portal access but loses the physical door immediately.

**Deleting a Membership Plan (Admin):**
- Refused once anyone has held the plan, in any status, or signed an agreement form for it, because deletion cascades to those `UserMembership` and `UserMembershipForm` rows and would erase billing history and signed agreements
- The admin sees the reason under the plan card ("...Edit the plan instead."), raised as `MembershipPlanInUseError` by `deleteMembershipPlan()` after `getMembershipPlanMemberCount()`
- Cancelling the browser confirm now really cancels: the Delete button was a submit button, so the form posted (and the plan was deleted) whichever choice was made. The action also checks the confirmation before deleting rather than after

**Membership Revocation (Admin Action):**
- Admin can revoke a user's membership access globally (ban status)
- Revocation sets all active/ending/cancelled memberships to "revoked" status
- Admin provides custom message when revoking
- Revoked users cannot subscribe to any new memberships
- Revoked users' role level recalculated based on orientation completion
- Email notification sent to user with revocation reason and timestamp
- User can only re-subscribe after admin explicitly unrevokes them
- Unrevocation clears ban status but does not reactivate past memberships
- Historical memberships remain marked as "revoked"

**Key Files:**
- `app/models/membership.server.ts` - Subscription lifecycle, billing, role management, revocation
- `app/models/payment.server.ts` - Payment processing, proration calculation
- `app/routes/dashboard/memberships.tsx` - Membership management UI
- `app/routes/dashboard/adminsettings.tsx` - Admin revocation controls

### 5. Workshop Management

**Workshop Types:**
- **Workshop**: Regular training sessions
- **Orientation**: Prerequisite training for equipment access

**Features:**
- Single-session and multi-day workshop support
- Price variations (e.g., student, early bird, standard)
- Prerequisite chain management
- Capacity tracking and registration limits
- Registration cutoff (default: 60 minutes before start)
- Google Calendar integration (optional, creates events when connected)

**Scheduling occurrences (Add Workshop, Edit Workshop, Offer Again):**
- All three pages enter dates through the same components (`OccurrenceRow`, `RepetitionScheduleInputs`) and share `app/utils/occurrences.ts`, so the rules below apply to every workshop kind — `workshop` and `orientation`, single-day and multi-day, with or without price variations
- **Start and end are set independently.** Editing a start never changes the end. Moving a session to a different day is therefore two edits, the start then the end
- The list re-sorts by start date after every edit; rows still being filled in sink to the bottom
- An end at or before its start is flagged in the row in red and rejected on submit with "End date must be later than start date"
- The end date and time fields stay disabled until a start is set. Once it is, picking an end time adopts the start's day, so the admin's chosen duration is never overridden by a default
- A row whose occurrence has registrations is locked entirely and cannot be edited
- **Append weekly / monthly dates** generates occurrences from the first-occurrence start and end, preserving that duration across every repetition; the append is refused if the template's end is not after its start

**Registration Process:**
- Prerequisite validation before registration
- Capacity check (single occurrence or multi-day series)
- Registration cutoff, capacity, cancelled or ended sessions, and the price (a price variation must belong to the workshop) are all checked on the server by `resolveWorkshopPurchase()` before any charge
- Payment via Stripe Checkout or saved card
- Automatic registration confirmation email with ICS attachment
- Multi-day workshops linked via `connectId`

**Cancellation (user-initiated):**
- Refund eligible if cancelled at least 48 hours before the workshop start time (checked in Admin Settings → Cancelled Events tab)
- Registration marked as `"cancelled"` in DB; audit record created in `WorkshopCancelledRegistration` with `cancelledByAdmin: false`
- Stripe refund processed separately (not automatic on cancellation)
- Cancellation confirmation email sent (`sendWorkshopCancellationEmail`)

**Admin — Workshop Registrations Page (`/dashboard/admin/workshop/:workshopId/users`):**
- Lists the users registered for one session of a workshop or orientation at a time
- **Session picker**: chooses the session (`?occurrence=<id>`; any day of a multi-day series selects the series) or **All sessions** (`?occurrence=all`). Each option shows the date, the day count for a series, the number of distinct registered users, and whether it was cancelled. Opening the page with no choice lands on the session that most recently started (so today's orientation is the default once it begins), else the next upcoming one; cancelled sessions are picked only when nothing else exists. A workshop with no sessions says so instead of showing the picker
- **Result filter**: show only passed / failed / pending / cancelled registrations
- **Date filter**: filter by occurrence date — e.g. select a date to see everyone who attended an orientation session that day, then use "Pass All" to pass the whole cohort
- **Sort**: last name (A–Z), first name (A–Z), registration date, or occurrence date(s); direction toggleable
- Multi-day workshops group all days per user into one expandable row; per-day results shown on expand; all filters operate on the group's effective result (e.g. a user is "passed" only when all days pass)
- Works identically for orientation and regular workshop types, single-day and multi-day, with or without price variations
- **Cancel Registration** (kebab menu ⋮ per row): admin can cancel any individual user's registration regardless of result state (pending/passed/failed); multi-day cancels all sessions together; sends `sendAdminWorkshopCancellationEmail` to the user; creates `WorkshopCancelledRegistration` record with `cancelledByAdmin: true` (always shows as refund-eligible in Cancelled Events). Cancel and Move submit through a `useFetcher`, so a refusal reaches the page: Cancel shows a red banner (an already cancelled registration says so, and the list refreshes), Move keeps its dialog open with the server's reason. A success shows a green confirmation ("Registration cancelled. A cancellation email was sent to the member." or "Moved to <date>. The member was emailed.")
- **Add attendees**: records people who attended the selected session without registering (see Workflow 10B). Shown only when one session is selected, not under All sessions; disabled with a hint ("Attendance can be recorded from this session's last day onward." or "Attendance cannot be recorded on a cancelled session.") until the session qualifies
- **Added by admin** tag: shown next to the first name of a row an admin recorded. Its kebab menu offers **Remove (added by mistake)** instead of Cancel Registration, which deletes the rows without an email or a `WorkshopCancelledRegistration` record
- **Move Registration** (`actionType: "moveRegistration"` → `moveUserWorkshopRegistration()`): admin moves a user from one occurrence of the workshop to another. Rejected unless the target occurrence belongs to the same workshop, has status `active`, is single-day (`connectId` is null), is not already actively booked by that user, and has remaining capacity — including capacity on the price variation the user originally chose. The registration retains its price variation, and `sendAdminWorkshopMoveEmail` notifies the user of the old and new dates
- **Mark results**: the per-row result dropdown and **Pass All** post to this page's own action (`actionType` `updateResults` / `passAll`) and refresh in place rather than reloading. The action only touches registrations belonging to this workshop, Pass All only `pending` ones, and both go through `updateMultipleRegistrations()`. A failed save shows a red banner and puts every dropdown back to its saved value. For an orientation, each affected member's role level is recomputed with the shared rule and their Brivo door access synced when it changes.
- **All registrations** (`/dashboard/admin/workshop/users`, `alluserworkshop.tsx`, linked as **View all registrations** on View Users): every registration across all workshops, filtered, sorted and paged on the server, 50 per page (`getRegistrationsPage()`, filters parsed by the client-safe `app/utils/registration-filters.ts` and kept in the URL). Filters: workshop type, result, first/last name (every word must match), workshop name, and a session date range on the business calendar. Sort defaults to newest session first. Each workshop name links to that session's View Users. Result changes save in place through the page's own action (`actionType` `updateResult`). **Pass All** shows how many pending rows match the filters and passes only those, on every page: the server re-reads the filters and finds them with `getPendingRegistrationIds()`, so failed and cancelled rows are never changed. Both go through `updateMultipleRegistrations()`, so orientation levels are recomputed

**Key Files:**
- `app/utils/occurrences.ts` - `setOccurrenceDateField()`, `sortOccurrencesByStart()`, `isEndBeforeStart()` — the occurrence date rules, shared by all three date editors
- `app/components/ui/Dashboard/OccurrenceRow.tsx` - One editable occurrence row, including the end-before-start warning and the disabled-until-start gating
- `app/models/workshop.server.ts` - Workshop CRUD, occurrence management, registration; `cancelUserWorkshopRegistration` and `cancelMultiDayWorkshopRegistration` accept optional `cancelledByAdmin` param (default `false`)
- `app/models/payment.server.ts` - Workshop payment and refund processing
- `app/routes/dashboard/workshops.tsx` - Workshop browsing and registration
- `app/routes/dashboard/userworkshop.tsx` - Per-workshop registrations list with the session picker, result/date filters, sort, result marking, and admin cancel and move actions
- `app/utils/workshop-sessions.ts` - `groupOccurrencesIntoSessions()`, `pickDefaultSession()`, `resolveSelectedSession()` for the session picker, and `canRecordAttendance()` (client-safe)
- `app/routes/dashboard/alluserworkshop.tsx` - All registrations across every workshop, paged and filtered on the server, with in-place result changes and pending-only Pass All
- `app/utils/registration-filters.ts` - `parseRegistrationFilters()` and `registrationFiltersToParams()`, the all registrations URL filters (client-safe)
- `app/models/admin-attendees.server.ts` - `previewAdminAttendees()`, `addAdminAttendees()`, `removeAdminAddedRegistrations()` for admin-recorded attendance
- `app/components/ui/Dashboard/AddAttendeesDialog.tsx` - The Add attendees / Record a workshop dialog, shared by View Users and the Admin Settings users table

### 6. Equipment Booking System

**Features:**
- Time-slot based booking (30-minute intervals)
- Role-based restrictions (Level 3+ required for most equipment)
- Prerequisite workshop validation
- Bulk booking support (multiple slots in one transaction)
- Equipment-workshop integration (equipment can be booked during workshop registration)
- Real-time availability checking

**Booking Process:**
- Slot grid displays available time slots on the business clock
- Prerequisites checked before booking allowed
- Multiple slots can be selected and booked together
- The server validates and prices the selection (`prepareEquipmentBooking()`): each slot one half-hour grid cell, not past, inside the booking window, free, within the member's level rules, and within the daily and 7-day slot limits
- Paid slots are held in an `EquipmentCheckout` row and booked on the server only after payment is verified; free equipment is booked at once
- Payment via Stripe Checkout or saved card
- Confirmation email sent with booking details

**Level Rules (shared by the grid and the server, `app/utils/equipment-booking-rules.ts`):**
- Level 3: weekly allowed hours (`level3_start_end_hours`) and planned closures
- Level 4: one daily restricted window (`level4_unavaliable_hours`); planned closures do not apply
- Enforced before checkout and again when the booking is written

**Cancellation & Refunds:**
- Cancellation eligible for refund if 2+ days before slot start
- Partial refunds supported (cancel selected slots from bulk booking)
- Stripe refund processed
- Slots freed for rebooking
- Cancellation record created in `EquipmentCancelledBooking`

**Admin: All Equipment Bookings (`/dashboard/allequipmentbooking`):**
- Admin only (403 otherwise); reached from the **All bookings** button on `/dashboard/equipments`, which only admins see
- A dated table with one row per booking: date, time, machine, who booked it (name and email, or "Reserved for workshop: <name>" for a workshop's slots) and status (Booked, Reserved or Cancelled). Free slots are not listed
- Opens on today through the next 14 days on the business calendar. Filters: a From/to date range (the last day inclusive), one machine, and **Show cancelled** (cancelled bookings are hidden by default). **Back to the next 14 days** returns to the default view. Filters live in the URL (`?from`, `to`, `equipment`, `cancelled=1`, `page`) and any change returns to page 1
- Paged on the server, 50 per page, earliest slot first (`getEquipmentBookingsPage()`); a page number past the end shows the last page
- **Machines** section at the top: each machine's availability with an Enable or Disable button (`toggleEquipmentAvailability()`, unchanged)

**Key Files:**
- `app/models/equipment.server.ts` - Equipment CRUD, booking, prerequisites; `getEquipmentBookingsPage()` and `getEquipmentAvailabilityList()` for the admin bookings table
- `app/models/payment.server.ts` - Equipment payment and refund processing
- `app/routes/dashboard/allequipmentbooking.tsx` - Admin all equipment bookings table and machine Enable/Disable
- `app/utils/equipment-booking-filters.ts` - `parseEquipmentBookingFilters()`, `equipmentBookingFiltersToParams()` and `defaultBookingWindow()` (client-safe)
- `app/routes/dashboard/equipmentbooking.tsx` - Booking interface (route `/dashboard/equipmentbooking/:id`)

### 7. Payment Processing

**Payment Methods:**
- **Stripe Checkout Session**: Full payment flow with card input; billing cycle price (monthly/quarterly/semiannual/yearly) applied server-side
- **Quick Checkout**: Saved payment method for one-click purchases; the purchase is fulfilled on the server before the browser is told it succeeded

**Purchase Security:**
- The buyer is always the signed-in member; a `userId` in the request body is ignored
- Every price comes from the database: workshop or its own price variation, the plan's price for the chosen billing cycle (a cycle with no price is refused rather than charged the monthly price), equipment price x the server-held slots
- The success page requires a login, a paid Checkout Session (or a completed one a 100%-off promotion code made free), and a session paid by the signed-in member. It fulfils each Stripe payment once, recorded in `PaymentFulfillment`, so a reload never registers, subscribes or books twice
- Payment method storage (Stripe Customer + Payment Method)

**GST Handling:**
- Dynamic GST percentage from admin settings (default: 5%)
- GST calculated and included in all payment amounts
- GST metadata stored in Stripe payment intents
- Receipt includes GST breakdown
- Membership confirmation emails show GST-inclusive price with breakdown (e.g. `$136.50 (Includes $6.50 GST)`)

**Payment Types:**
- Workshop registration (single or multi-day)
- Equipment booking (single or bulk)
- Membership subscription (new, upgrade, resubscription)
- Membership upgrade proration (monthly→monthly only)

**Key Files:**
- `app/models/payment.server.ts` - Payment intent creation, checkout sessions, refunds
- `app/routes/api/paymentprocess.tsx` - Checkout endpoint (`POST /dashboard/paymentprocess`): Stripe Checkout Session, or quick checkout when `useSavedCard` is set, for the session user
- `app/routes/api/paymentupgrade.tsx`, `app/routes/api/paymentdowngrade.tsx`, `app/routes/api/paymentresubscribe.tsx` - Membership change endpoints
- `app/routes/dashboard/paymentsuccess.tsx` - Payment success handler (route `/dashboard/payment/success`); verifies the payment and fulfils it once
- `app/utils/membership-rules.ts`, `app/utils/registration-cutoff.ts` - Billing-cycle pricing, the admin-permission gate, and the registration cutoff

### 8. Email Notifications

**Transactional Emails (via Mailgun — all in `app/utils/email.server.ts`):**
- Registration confirmation (`sendRegistrationConfirmationEmail`)
- Password reset link (`sendResetEmail`) — JWT token, 1-hour expiration
- Workshop registration confirmation (`sendWorkshopConfirmationEmail`) — with ICS calendar attachment
- Workshop cancellation confirmation — user-initiated (`sendWorkshopCancellationEmail`)
- Workshop cancellation notification — admin-initiated (`sendAdminWorkshopCancellationEmail`; distinct subject and wording: "cancelled by an administrator")
- Workshop registration moved by admin (`sendAdminWorkshopMoveEmail`) — shows the old and new occurrence dates
- Workshop price variation cancelled — single (`sendWorkshopPriceVariationCancellationEmail`)
- Workshop price variation cancelled — multi-day (`sendWorkshopPriceVariationCancellationEmailMultiDay`)
- Workshop occurrence cancelled by admin — single (`sendWorkshopOccurrenceCancellationEmail`)
- Workshop occurrence cancelled by admin — multi-day (`sendWorkshopOccurrenceCancellationEmailMultiDay`)
- Equipment booking confirmation — single slot (`sendEquipmentConfirmationEmail`)
- Equipment booking confirmation — bulk (`sendEquipmentBulkConfirmationEmail`)
- Equipment booking cancellation (`sendEquipmentCancellationEmail`)
- Membership subscription confirmation (`sendMembershipConfirmationEmail`) — includes auto-renew status, GST breakdown
- Membership payment reminder 24h before charge (`sendMembershipPaymentReminderEmail`) — `autoRenew=true` only
- Membership payment success (`sendMembershipPaymentSuccessEmail`) — recurring charge confirmation
- Membership downgrade notification (`sendMembershipDowngradeEmail`)
- Membership cancellation confirmation (`sendMembershipCancellationEmail`)
- Membership resubscription confirmation (`sendMembershipResubscribeEmail`) — includes auto-renew status
- Membership ended — no payment method (`sendMembershipEndedNoPaymentMethodEmail`)
- Membership revoked by admin (`sendMembershipRevokedEmail`) — includes custom revocation reason
- Membership unrevoked by admin (`sendMembershipUnrevokedEmail`)

**Email Features:**
- HTML and plain text versions for all emails
- Dates and times shown on the business clock
- Development guard: `EMAIL_DEV_REDIRECT` reroutes every email to one address (subject prefixed `[DEV for <to>] `); with it unset, `NODE_ENV=development` sends nothing. Never set it in production
- ICS calendar attachments for workshop registration confirmation
- Google Calendar event links for multi-day workshops
- Custom messages for admin-triggered emails (revocation reason)

**Key Files:**
- `app/utils/email.server.ts` - All email composition and sending

### 9. Admin Settings

**Configurable Settings (stored in `AdminSettings` key-value table):**
- GST percentage (key: `gst_percentage`, default: `"5"`)
- Workshop visibility days (key: `workshop_visibility_days`, default: `"60"`)
- Equipment visibility days (key: `equipment_visible_registrable_days`, default: `"7"`) — note the key name, it is not `equipment_visibility_days`
- Past workshop history days (key: `past_workshop_visibility`, default: `"180"`)
- Google Calendar ID (key: `google_calendar_id`)
- Google Calendar timezone (key: `google_calendar_timezone`, default: `"America/Yellowknife"`) — sent as the event's `timeZone`; the event times themselves carry the business `-06:00` offset
- Google OAuth refresh token — AES-encrypted (key: `google_oauth_refresh_token_enc`)
- Brivo access group for Level 4 members (key: `brivo_access_group_level4`) — comma-separated group IDs; falls back to the `BRIVO_ACCESS_GROUP_LEVEL4` env var
- Planned closures (key: `planned_closures`) — JSON array, managed via `getPlannedClosures()` / `updatePlannedClosures()`
- Level 3 booking hours (key: `level3_start_end_hours`) — JSON map of weekday → `{ start, end }`; empty falls back to 9–17 every day
- Level 4 unavailable hours (key: `level4_unavaliable_hours`) — JSON `{ start, end }`; unset falls back to `{ start: 0, end: 0 }` (no restriction). **The key is misspelled in the code and must be matched exactly**
- Max equipment slots per day (key: `max_number_equipment_slots_per_day`, default: `"4"`)
- Max equipment slots per week (key: `max_number_equipment_slots_per_week`, default: `"14"`)
- Re-anchor markers (key: `tz_reanchor:<from>:<to>:<since>`) — written by `scripts/reanchor-times.cjs --apply`, never read by the app

**Admin Settings Tabs** (the `TabsTrigger` values in `app/routes/dashboard/adminsettings.tsx`, in order):
- **Workshop Settings** — workshop visibility days, past workshop visibility, per-workshop registration cutoffs
- **User Settings** — user table with admin/role level/membership/door access filters, role level and `allowLevel4` controls, admin status, membership revoke/unrevoke, Brivo sync status and retry
- **Volunteer Settings** — volunteer status management, volunteer hour approval, recently managed actions
- **Equipment Settings** — equipment visibility days, Level 3 booking hours, Level 4 unavailable hours, max slots per day/week
- **Planned Closures** — add and remove closure periods
- **Cancelled Events** — workshop and equipment cancellations, refund eligibility, resolved toggle
- **Miscellaneous Settings** — GST/HST percentage, and the under-18 registration notice address (`minor_notification_email`)
- **Integrations** — Google Calendar (connect/disconnect via OAuth, select calendar, timezone) **and** Brivo (access group, webhook subscription create/delete, integration status)
- **Security & Access** — access token generation, access card lookup by UUID or email, card permissions
- **Stripe Products** — bulk sync all workshops/membership plans/equipment to Stripe; "Clear & Re-sync" for environment switching; sync count display per category
- **Other Settings** — placeholder

Note there is no separate "General", "Google Calendar", or "Brivo" tab — GST lives under Miscellaneous Settings, and Google Calendar and Brivo are both cards inside Integrations.

**Stripe Products Tab (Implemented):**
- Links each item to a Stripe Product via `stripeProductId` — enables coupon restrictions to specific items
- "Sync All to Stripe" — creates Stripe Products for all unlinked items (safe to run multiple times)
- "Clear & Re-sync" — clears all `stripeProductId` values and re-creates Products (required when switching Stripe test/live environments). It first shows which members would lose a product-scoped discount, and ends those discounts when confirmed
- Auto-sync hooks run non-blocking from model create/update/delete functions
- API endpoint: `POST /api/stripe-sync` (see the Recurring Membership Discounts section for the full action list)

**Brivo Configuration:**
- Brivo access group for Level 4 members (`brivo_access_group_level4`) — Comma-separated list of group IDs
- Webhook subscription management (create/delete event subscriptions)
- User sync status display and retry functionality
- Integration status indicator (shows if Brivo credentials are configured)

**User Management Table (Admin Settings → User Settings tab, `/dashboard/admin/settings?tab=users`):**
- The old All Users page (`/dashboard/admin/users`) was removed; its URL redirects here. Its **Legal Guardian** column moved across: it shows the name given at registration by a 14 to 17 year old, and a dash for everyone else, as the front desk's fallback if the notification email is lost
- Lists all registered users with columns: First Name, Last Name, Email, Phone Number, Legal Guardian, Emergency Contact Name, Emergency Contact Phone, Emergency Contact Email, Orientation History, Waiver, Role Level, Admin Status, Membership, Door Access
- Rows come from `getAllUsersWithVolunteerStatus()`, which selects only the fields shown and never the waiver or password
- **Orientation History**: the user's passed orientation sessions with their dates ("None" if there are none). **View all (n)** opens a popover listing every orientation session the user registered for, newest first, with its result: Passed, Failed, Cancelled, Registered (pending and not started yet) or Pending result (pending and already started). A multi-day series is one entry with a date range; cancelled days are ignored unless every day is cancelled, then any failed day fails it and all passed passes it. Built by `buildOrientationHistory()` in `app/utils/orientation-history.ts` (client-safe). An entry an admin recorded carries an **Added by admin** tag (from `UserWorkshop.addedByAdminId`). Each cell ends with a **Record a workshop** link that opens the attendance dialog for that member: choose a workshop or orientation (orientations listed first), then one of its sessions; only sessions attendance can be recorded on are listed (see Workflow 10B)
- **Waiver**: **View waiver** opens the member's signed waiver PDF in a new tab via `/dashboard/admin/users/:userId/waiver`, or "No waiver on file" when there is none. Presence comes from `getUserIdsWithWaiver()`, which checks the start of `User.waiverSignature` in SQL so no PDF is loaded for the table. The viewer is admin only (403 otherwise), returns 404 for an unknown user or a missing or placeholder waiver and 500 if the waiver cannot be decrypted, is never cached (`Cache-Control: private, no-store`), and logs every view
- **Admin Status filter**: show only Admins or non-admins
- **Role Level filter**: filter to users at specific role level(s) (1, 2, 3, or 4); each option shows the live count of users at that level
- **Membership filter**: filter by paid subscription status — three mutually exclusive categories:
  - `"Active Subscription"` — access not revoked AND has at least one `UserMembership` record with status `active`, `ending`, or `cancelled`
  - `"No Subscription"` — access not revoked AND no active membership record on file (registered but never subscribed)
  - `"Access Revoked"` — `membershipStatus === "revoked"` (admin manually revoked, regardless of subscription records)
- **Door Access filter**: filter by Brivo provisioning status (Disabled, Provisioned, Checking, Registered, Pending Sync, Sync Error)
- **Name/email search**: global search across first name, last name, and email
- **Role Level column**: sortable ascending/descending by clicking the column header
- All active filters are ANDed — a user must satisfy every selected filter to appear

**Admin Functions:**
- User management (role assignment, `allowLevel4` flag, membership revocation/unrevocation)
- Workshop CRUD operations
- Equipment CRUD operations
- Membership plan management
- System configuration updates
- Issue tracking and resolution

**Key Files:**
- `app/models/admin.server.ts` — `getAdminSetting`, `updateAdminSetting`, `getWorkshopVisibilityDays`, `getEquipmentVisibilityDays`, `getPastWorkshopVisibility`, `updateWorkshopCutoff`, `getGoogleCalendarConfig`, `clearGoogleCalendarAuth`, `getPlannedClosures`, `updatePlannedClosures`
- `app/routes/dashboard/adminsettings.tsx` — Admin settings UI (tabbed)
- `app/routes/api/stripe-sync.tsx` — Stripe Product sync API endpoint

### 10. Access Cards & Logs (Optional)

**Features:**
- Access card UID storage and linking to users
- Access log tracking (equipment/door entries and exits)
- Permission-based access control

**Admin — Access Provisioning search:**
- Admins can search for an access card by **Card UUID** or by **User Email**
- Email search uses `getAccessCardByEmail()` (case-insensitive) and returns all cards linked to that user
- If a user has **one card**, it loads directly into the card details view
- If a user has **multiple cards**, a picker list is shown (card UUID + last-updated timestamp); selecting one loads its full details
- Single-card path and UUID path share the same card details/edit UI

**Key Files:**
- `app/models/access_card.server.ts` - Card management (`getAccessCardByUUID`, `getAccessCardByEmail`, `getAccessCardByBrivoCredentialId`, `getUserIdByAccessCard`, `hasPermissionForType`, `updateAccessCard`)
- `app/models/accessLog.server.ts` - Log tracking (`logAccessEvent`, `getAccessLogs`)
- `app/routes/brivo.callback.tsx` - Access system webhook

### 11. Brivo Access Control Integration

**Features:**
- Brivo person record creation/updates for eligible users
- Access group assignment based on role level
- Mobile pass credential generation
- Automatic Brivo access revocation when user no longer qualifies (active membership + roleLevel >= 4 + not revoked)
- Webhook-based access event logging (enter/exit/denied)

**Important: Two Separate Systems**
- **Brivo** — controls the actual physical door lock. Sync is gated by: active membership, non-revoked status, and roleLevel >= 4.
- **ESP32 + local access cards** — used for sign-in/out logging and equipment access. Every user receives a fob at orientation; the fob is permanent once assigned. Local `accessCard.permissions` are **admin-managed only** and are never auto-modified by `syncUserDoorAccess()`.

**Brivo Access Requirements (for Brivo sync only):**
- Active membership subscription
- Membership status not "revoked"
- Role level 4 (requiresDoorPermission)
- Configured Brivo access groups (admin setting: `brivo_access_group_level4`)

**Integration Points:**
The `syncUserDoorAccess()` function is automatically called when:
- New membership subscription is registered (`registerMembershipSubscription()`)
- A membership plan is deleted (`deleteMembershipPlan()`), which resyncs every affected member, although a plan anyone has held can no longer be deleted
- An orientation result change moves a member's role level (`recomputeUserRoleLevel()`, called by `updateRegistrationResult()` and `updateMultipleRegistrations()`)
- An admin records or removes attendance (`recomputeUserRoleLevel()`, called by `addAdminAttendees()` and `removeAdminAddedRegistrations()`)
- Membership is cancelled (`cancelMembership()`)
- User role level is updated (`updateUserRole()`)
- User `allowLevel4` flag is updated (`updateUserAllowLevel()`)
- Admin revokes membership (`revokeUserMembershipByAdmin()`)
- Admin unrevokes membership (`unrevokeUserMembershipByAdmin()`)
- Automated billing cron updates role levels (`startMonthlyMembershipCheck()`)
- Role level sync cron corrects any incorrect levels every 15 seconds (`startRoleLevelSyncCron()`)
- Membership refund is processed (`refundMembershipSubscription()`)

**Error Handling:**
- Sync errors stored in `brivoSyncError` field on User table
- Admin can retry sync from admin settings UI
- Graceful degradation when Brivo not configured (warnings logged, no errors thrown)
- Webhook signature verification failures return 401 status

**Key Files:**
- `app/services/brivo.server.ts` - Brivo API client (OAuth, person management, groups, mobile passes)
- `app/services/access-control-sync.server.ts` - Door access synchronization logic
- `app/config/access-control.ts` - `DOOR_PERMISSION_ID = 0`, `requiresDoorPermission()`, `getBrivoGroupsForRole()`
- `app/routes/brivo.callback.tsx` - Webhook endpoint for access events
- `app/models/access_card.server.ts` - `getAccessCardByUUID`, `getAccessCardByEmail`, `getAccessCardByBrivoCredentialId`, `updateAccessCard`

### 12. Stripe Product Sync

**Purpose:** Automatically links every Workshop, MembershipPlan, and Equipment to a named Stripe Product, enabling Stripe coupons to be restricted to specific portal items.

**Features:**
- `stripeProductId String?` field on `Workshop`, `MembershipPlan`, and `Equipment` models
- Auto-sync on create/update: `syncWorkshopToStripe()`, `syncMembershipPlanToStripe()`, `syncEquipmentToStripe()`
- Auto-archive on delete: `archiveStripeProduct()` — Stripe Products cannot be hard-deleted if prior payments exist
- Bulk sync for existing data: `bulkSyncToStripe()` — safe to run multiple times (skips already-synced items)
- Checkout sessions reference `price_data.product` when `stripeProductId` is set; fallback to `price_data.product_data` inline if not
- Each Stripe Product carries metadata: `{ portal_type: "workshop"|"membership"|"equipment", portal_id: "N" }`

**Admin UI (Admin Settings → Stripe Integrations tab):**
- Sync All to Stripe button with per-category success counts
- Clear & Re-sync button — clears all `stripeProductId` values and re-syncs (required when switching Stripe environments)
- Integration status display

**Key Files:**
- `app/services/stripe-sync.server.ts` — All Stripe sync/archive logic
- `app/routes/api/stripe-sync.tsx` — API endpoint with `bulkSync`, `clearAndResync`, `getSyncStatus`, `getDiscountStatus`, `endDiscount`, `listDiscountMembers`, `applyDiscount`, `getResyncImpact` actions
- `app/routes/dashboard/adminsettings.tsx` — Admin Settings Stripe Integrations tab

---

### 13. Recurring Membership Discounts

**Purpose:** A Stripe promotion code entered at membership checkout applies to every subsequent renewal, not only the first payment.

Memberships are **not** Stripe Subscriptions. The portal still owns `nextPaymentDate`, `billingCycle`, and upgrade/downgrade; only the charge mechanism changed.

**How it works:**
- Renewals are raised as Stripe **Invoices** rather than bare PaymentIntents, because only an invoice carries a discount
- The coupon is pinned to the member's **Stripe Customer**, which applies to invoices only — it cannot leak into workshop or equipment checkout
- `UserMembership.stripeCouponId` and `discountEndsAt` mirror the Stripe discount for display; Stripe remains authoritative
- GST is attached as a Stripe **tax rate** on both checkout and renewals, so a discount reduces the base and GST is charged on the reduced amount
- The plan's `stripeProductId` is set on the renewal invoice line, so coupons restricted to specific products keep applying after the first payment

**Giving one to an existing member:** Admin Settings → Stripe Integrations → **Apply a discount to a member** takes an active member and a Stripe promotion code and pins it the same way checkout would, from their next renewal onward. Nothing already paid is refunded. The code is redeemed as a **promotion code** rather than a bare coupon, so any limit set on the code (max redemptions, expiry) is enforced by Stripe. Everything is checked before Stripe is touched, so a refusal leaves nothing half-applied. It refuses: a code Stripe does not know, a coupon Stripe reports as invalid, a promotion code carrying a `minimum_amount` or `first_time_transaction` restriction (Stripe will not attach those to a Customer at all), a plan that was never synced, and a coupon limited to products that do not cover the member's plan.

**A discount ends when:**
- The member upgrades or downgrades their plan, because the discount was granted for the old plan
- **Their membership ends**, by any route: lapsing for want of a saved card, auto-renew running out, a cancellation reaching its term, cancelling after the term has already passed (which deletes the row outright), or an admin revoke. The discount is kept only if a membership they still hold can actually use the coupon, so an unscoped coupon survives while one scoped to the plan that just ended does not
- An admin clicks **End** in Admin Settings → Stripe Integrations
- Stripe reaches the coupon's expiry date
- Cancelling **mid-term** does not end it immediately: they remain a member until the term runs out, and the cron ends it then

**Coupon duration:** `duration_in_months` counts calendar months from redemption, and the expiry boundary is exclusive, so discounted payments = `ceil(coupon months / cycle months)`. A coupon whose duration equals the billing cycle discounts exactly one payment.

**Admin UI (Admin Settings → Stripe Integrations tab):**
- GST tax rate status
- **Apply a discount to a member:** a searchable picker of active members showing each one's plan, billing cycle and renewal date, plus warnings when they have no saved card or are already on a coupon. The picker lists one row per active membership and the chosen membership is what the product check runs against
- Table of members currently on a recurring discount, with coupon id and expiry, and an **End** action per member. Discounts Stripe has already expired are filtered out
- **Clear & Re-sync** opens a preflight naming every member whose product-scoped coupon it would destroy, with a CSV worklist carrying step-by-step restore instructions. Confirming ends those discounts and writes the list to `logs/all_logs.log`, and the result panel offers the CSV again with each plan's new Stripe product id

**Clear & Re-sync and product-scoped coupons:** `bulkSyncToStripe(true)` gives every plan a *new* Stripe Product, and a coupon's `applies_to.products` is fixed at creation, so a product-scoped coupon can never apply again afterwards. It cannot be re-pointed, and re-attaching a replacement would recompute the discount's end date, so there is no safe automated migration. Unscoped coupons are unaffected and are deliberately left alone. Because customer discounts apply to invoices only, and membership renewals are the only invoices the app raises, scoping buys no safety here: scope a coupon only to limit it to particular plans.

**Key Files:**
- `app/services/stripe-discounts.server.ts` — tax rate resolution, coupon capture, `resolveDiscountCode()`, `getCouponDetails()`, apply/clear, charge preview, renewal invoices
- `app/models/membership.server.ts` — `endRecurringDiscountForUser()`, `endDiscountForEndedMembership()`, `applyRecurringDiscountToMember()`, `listDiscountEligibleMembers()`, `listProductScopedDiscounts()`, `clearOrphanedScopedDiscounts()`, and the billing cron's invoice charge
- `app/routes/dashboard/paymentsuccess.tsx` — captures the checkout coupon onto the Stripe Customer
- `test-scripts/test-coupon-durations.ts` — verifies any duration × billing cycle combination against real Stripe test clocks
- `test-scripts/test-membership-renewal.ts` — drives a renewal on demand without waiting for the cron

---

## End-to-End Workflows

### Workflow 1: User Registration & Login

1. User navigates to `/register`
2. Fills registration form:
   - Personal information (name, email, phone, DOB)
   - Legal guardian's name, shown and required only when the DOB puts them at 14 to 17
   - Emergency contact details
   - Consent agreements (media, data privacy, community guidelines, operations policy)
   - Digital waiver signature (optional)
3. System validates data via Zod schema
4. Password hashed with bcrypt
5. Waiver PDF generated and encrypted (if signature provided)
6. User record created in database
7. Registration confirmation email sent
8. If the user is 14 to 17, staff are emailed the name, age and guardian name at the `minor_notification_email` address (default `info@makerspaceyk.com`) so the maker can be added to the front desk list for the in-person guardian waiver
9. User redirected to `/login?registered=true`
10. Login page displays green "Registration successful!" confirmation banner
11. User enters email and password
12. Session cookie `RJ_session` created holding `userId`, `loginTime`, `sessionVersion`, and `pwf` (an HMAC-SHA256 fingerprint of the stored password hash). The password never enters the cookie. On every subsequent request `getUserId()` re-reads the user and requires the fingerprint and `sessionVersion` to still match, so a password change, or Sign Out on any device, invalidates every existing session
13. User redirected to `/dashboard/user` (or `/dashboard/admin` if admin role)

**Validation Points:**
- Email uniqueness check
- Password strength requirements
- Required consent agreements
- Emergency contact information

### Workflow 2: Password Reset

1. User navigates to `/login` and clicks "Forgot Password"
2. Enters email address
3. System generates JWT token (1-hour expiration)
4. Reset email sent with tokenized link
5. User clicks link, navigates to `/passwordReset?token=...`
6. System validates token (expiration, signature)
7. User enters new password
8. Password hashed and updated in database
9. User redirected to login

**Validation Points:**
- Token expiration check
- Token signature verification
- Password strength requirements

### Workflow 3: Membership Purchase

**New Membership:**
1. User browses membership plans in `/dashboard/memberships`
2. Selects plan and billing cycle (monthly/quarterly/semiannually/yearly)
3. Reviews plan details and pricing
4. Selects auto-renew preference (enabled by default if payment method exists, disabled if no payment method)
5. Clicks "Subscribe"
6. If payment method not saved: Redirected to Stripe Checkout
7. If payment method saved: Quick checkout via saved card
8. Payment processed with GST
9. Membership subscription created with `nextPaymentDate` based on cycle and `autoRenew` flag
10. Membership agreement form created (status: "pending")
11. User signs membership agreement
12. Form status updated to "active" and linked to subscription
13. User role level updated (Level 3 or Level 4 based on plan)
14. Confirmation email sent with plan details and next billing date

**Key Dates:**
- `date`: Subscription start date (now)
- `nextPaymentDate`: Calculated based on billing cycle
  - Monthly: +1 month
  - Quarterly: +3 months
  - Semiannually: +6 months
  - Yearly: +1 year

### Workflow 4: Membership Upgrade (Monthly→Monthly)

1. User has active monthly membership
2. User selects higher-tier membership plan
3. System calculates prorated upgrade amount:
   - Remaining days in current cycle × (new price - old price) / total cycle days
4. User confirms upgrade
5. Payment processed for proration amount (with GST), computed on the server from the member's own active monthly membership
6. Old membership status updated to "ending"
7. New membership created with status "active"
8. Old membership's `nextPaymentDate` preserved for new membership
9. Old membership form status updated to "ending"
10. New membership form status updated to "active"
11. User role level updated if needed
12. Upgrade confirmation email sent

**Note:** Only monthly→monthly upgrades are supported. Other cycle changes require cancellation and new subscription.

### Workflow 5: Membership Downgrade

1. User has active membership
2. User selects lower-tier membership plan (its monthly price must be lower than the current plan's; both must be monthly)
3. System schedules downgrade at next payment date
4. Old membership status updated to "ending"
5. Old membership form status updated to "ending"
6. New membership created with status "active"
7. New membership's `date` set to old membership's `nextPaymentDate`
8. New membership's `nextPaymentDate` calculated from transition date
9. New membership form status updated to "active"
10. User retains current plan benefits until transition date
11. Downgrade confirmation email sent

**Note:** No payment required for downgrade. Transition occurs at next billing cycle.

### Workflow 6: Membership Cancellation

**Cancellation Before Cycle End:**
1. User cancels membership from dashboard
2. System checks if `now < nextPaymentDate`
3. Membership status updated to "cancelled"
4. Membership form status updated to "cancelled"
5. User retains access until `nextPaymentDate`
6. Role level unchanged (remains Level 3/4 until cycle ends)
7. Cancellation confirmation email sent

**Cancellation After Cycle End:**
1. User cancels membership from dashboard
2. System checks if `now >= nextPaymentDate`
3. Membership record deleted
4. Membership form status updated to "inactive"
5. Role level recalculated:
   - If orientation completed: Level 2
   - Otherwise: Level 1
6. Cancellation confirmation email sent

### Workflow 7: Membership Resubscription

1. User has cancelled membership (not expired)
2. User selects same or different plan
3. System loads the cancelled membership, refusing one that is not the member's own, not `cancelled`, or for a different plan
4. The `needAdminPermission` gate is applied, as for any purchase
5. Cancelled membership status updated to "active"
6. `nextPaymentDate` is kept at the date already paid up to (it is not moved to now + one cycle)
7. Membership form status updated to "active"
8. User role level restored (Level 3 or Level 4)
9. Resubscription confirmation email sent, quoting the saved date for every billing cycle ("Next billing date", or "Membership ends on" with auto-renew off)

**Note:** No payment required if resubscribing to same plan. Payment required if different plan (treated as new subscription).

### Workflow 7B: Membership Revocation (Admin)

1. Admin navigates to user management in admin settings
2. Admin selects user and clicks "Revoke Membership"
3. Revocation dialog opens with required custom message field
4. Admin enters revocation reason/message (required)
5. Admin confirms revocation
6. System sets user's `membershipStatus` to "revoked"
7. System records `membershipRevokedAt` timestamp and `membershipRevokedReason` message
8. All active/ending/cancelled memberships for user set to "revoked" status
9. All membership forms updated to "inactive"
10. User role level recalculated (Level 2 if orientation completed, else Level 1)
11. Membership revocation email sent to user with reason and timestamp
12. User is blocked from subscribing to new memberships (ban check on subscription flows)

**Note:** Revocation is permanent until admin explicitly unrevokes. Historical memberships remain "revoked".

### Workflow 7C: Membership Unrevocation (Admin)

1. Admin navigates to user management
2. Admin selects revoked user and clicks "Unrevoke Membership"
3. Admin confirms unrevocation
4. System clears user's `membershipStatus` (set to null/"active")
5. System clears `membershipRevokedAt` and `membershipRevokedReason` fields
6. Historical "revoked" memberships remain unchanged (not retroactively reactivated)
7. User role level remains at current level (Level 1 or 2)
8. Membership unrevocation email sent to user
9. User can now subscribe to new memberships

**Note:** Unrevocation removes ban but does not reactivate past memberships.

### Workflow 8: Workshop Registration (Single Occurrence)

1. User browses workshops in `/dashboard/workshops`
2. Selects workshop
3. System checks prerequisites:
   - If prerequisites exist, verifies user completed required workshops
   - Blocks registration if prerequisites not met
4. User selects occurrence (if multiple available)
5. User selects price variation (if applicable)
6. System checks capacity:
   - Verifies available spots in occurrence
7. User proceeds to payment
8. Payment processed (Stripe Checkout or saved card)
9. Registration created in `UserWorkshop` table
10. Payment intent ID stored in registration
11. Confirmation email sent with:
    - Workshop details
    - Date and time
    - Location
    - Pricing information
    - ICS calendar attachment
    - Google Calendar link
12. User redirected to `/dashboard/myworkshops`

### Workflow 9: Workshop Registration (Multi-Day Series)

1. User browses workshops
2. Selects multi-day workshop (has `connectId`)
3. System checks prerequisites for all occurrences
4. User reviews all sessions in series
5. User selects price variation (if applicable)
6. System checks capacity across all occurrences
7. Payment processed (single payment for entire series)
8. Multiple registrations created (one per occurrence) with same `connectId`
9. Single payment intent ID stored in all registrations
10. Confirmation email sent with:
    - All session dates and times
    - Multi-event ICS calendar attachment
    - Per-session Google Calendar links
11. User redirected to `/dashboard/myworkshops`

### Workflow 10: Workshop Cancellation & Refund

Cancellation and refund are two separate steps. Cancelling never calls Stripe and never deletes anything — it flags the registration and queues it for an admin.

**Step 1 — user cancels** (`cancelUserWorkshopRegistration()` / `cancelMultiDayWorkshopRegistration()`):
1. User cancels from `/dashboard/myworkshops` or the workshop details page
2. `UserWorkshop.result` is set to `"cancelled"` — the row is **not** deleted
3. A `WorkshopCancelledRegistration` audit record is created, carrying the original `registrationDate`, the `cancellationDate`, the `paymentIntentId`, and `cancelledByAdmin: false`
4. Cancellation confirmation email sent (`sendWorkshopCancellationEmail`)

**Step 2 — admin refunds** (`refundWorkshopRegistration()`, separate action):
1. Admin reviews the row in Admin Settings → Cancelled Events, where refund eligibility is displayed (cancelled at least 48 hours before the workshop start; for multi-day, before the earliest session)
2. Stripe refund created against the stored payment intent
3. **Only on a successful refund** are the `UserWorkshop` rows deleted

**Note:** Multi-day cancellation marks every occurrence in the series cancelled but creates a single audit record, since the whole series shares one payment intent.

### Workflow 10B: Admin Records Attendance

For people who attended a session they never registered for, such as a group orientation. Nothing is charged and no email is sent.

1. Admin starts from either **Add attendees** on View Users (session fixed; search people by name or email, at least 2 characters, every word must match) or **Record a workshop** in the Orientation History cell of Admin Settings → User Settings (person fixed; pick a workshop, then a session)
2. The session must qualify (`canRecordAttendance()`): no day of it cancelled, and its last day today or earlier on the business calendar. A same-day session qualifies before it starts. The page and the server apply the same rule
3. **Review** calls `/api/admin/attendees` with `intent` `preview` (`previewAdminAttendees()`), which writes nothing and shows per person what will happen: recorded as passed, a pending, cancelled or failed registration switched to passed, or already passed (no change). It warns, without blocking, when the session would go over capacity, the person already passed this workshop on another date, or they have not passed a prerequisite
4. **Confirm and record** posts `intent` `add` (`addAdminAttendees()`). In one transaction, every day of the session gets a row: new rows are `result` `passed` with no payment, no price variation and `addedByAdminId` set to the admin; existing rows are switched to `passed`, keep their payment and are not marked admin-added. At most 200 people per request
5. Each changed member's role level is recomputed with `recomputeUserRoleLevel()`, which syncs Brivo when the level changes, so the new level applies at once rather than at the next 15-second sync
6. To undo a mistake, the row menu's **Remove (added by mistake)** posts `intent` `remove` (`removeAdminAddedRegistrations()`), which deletes only admin-added rows of that workshop and recomputes the levels. If any requested row is a member's own registration the whole request is refused

### Workflow 11: Equipment Booking (Single Slot)

1. User browses equipment in `/dashboard/equipments`
2. Clicks "Book Equipment" for selected item
3. System checks role level (Level 3+ required)
4. System checks prerequisites:
   - Verifies user completed required orientation workshops
5. User navigates to booking grid (`/dashboard/equipmentbooking/:id`)
6. User selects available time slot
7. System validates and prices the slot on the server (`prepareEquipmentBooking()`), and holds it in an `EquipmentCheckout` row
8. Payment processed (Stripe Checkout or saved card)
9. After payment is verified, `fulfilEquipmentCheckout()` books the held slot; the slot is marked as booked (`isBooked: true`)
10. Booking record created in `EquipmentBooking`
11. Payment intent ID stored in booking
12. Confirmation email sent with booking details
13. User redirected to `/dashboard/myequipments`

### Workflow 12: Equipment Booking (Multiple Slots / Bulk)

1. User navigates to equipment booking grid
2. User selects multiple time slots
3. System validates every slot on the server, including the daily and 7-day slot limits, and holds them in an `EquipmentCheckout` row
4. System calculates total price (price per slot × slot count + GST) from the held slots
5. Payment processed for total amount; the held slots are then booked on the server
6. Multiple booking records created (one per slot)
7. All bookings share same payment intent ID
8. All slots marked as booked
9. Bulk confirmation email sent with all slot times
10. User redirected to `/dashboard/myequipments`

### Workflow 13: Equipment Cancellation & Refund

As with workshops, cancellation and refund are two separate steps. Cancelling never calls Stripe and never deletes the booking.

**Step 1 — user cancels** (`cancelEquipmentBooking()`):
1. User cancels from `/dashboard/myequipments`
2. The slot is freed (`isBooked: false`) so someone else can take it
3. An `EquipmentCancelledBooking` record is created via `createEquipmentCancellation()`, storing `totalSlotsBooked`, `slotsRefunded`, `totalPricePaid`, the proportional `priceToRefund`, the slot times as JSON, and `eligibleForRefund` — computed once at cancellation time as "the earliest cancelled slot starts more than 2 days from now"
4. `EquipmentBooking.status` is set to `"cancelled"` — the row is **not** deleted
5. Cancellation confirmation email sent (`sendEquipmentCancellationEmail`)

**Step 2 — admin refunds** (`refundEquipmentBooking()`, separate action):
1. Admin reviews the row in Admin Settings → Cancelled Events and sees the stored `eligibleForRefund` flag and `priceToRefund`
2. Stripe refund created against the shared payment intent
3. **Only on a successful refund** are the slots freed and the `EquipmentBooking` rows deleted

**Partial Cancellation:**
- User can cancel individual slots from a bulk booking
- Refund calculated proportionally (original total price ÷ original slot count × slots cancelled), with the original totals carried forward from the first cancellation record so repeated partial cancellations stay consistent
- Remaining slots remain booked

### Workflow 14: Automated Membership Billing (Cron Job)

**Daily Process (runs at midnight business time):**
1. System queries memberships with `nextPaymentDate <= now` and status "active", "ending", or "cancelled"
2. For each due membership:
   - **If status "active" and `autoRenew=false`:**
     - Set membership status to "inactive"
     - Set form status to "inactive"
     - Skip charging (membership expires at term end)
   - **If status "active" and `autoRenew=true`:**
     - Select the base price for the billing cycle (`price`, `price3Months`, `price6Months`, `priceYearly`, falling back to `price` when the cycle price is null)
     - Retrieve saved payment method
     - If payment method exists:
       - Raise a Stripe **Invoice** with the base amount, the plan's `stripeProductId`, and GST as a tax rate, then finalize and pay it with the saved card
       - Any recurring discount on the Stripe Customer is applied by Stripe, before tax
       - Update `nextPaymentDate` based on billing cycle (monthly: +1 month, quarterly: +3 months, semiannually: +6 months, yearly: +1 year)
       - Store the invoice's payment intent ID, and re-mirror `stripeCouponId` / `discountEndsAt` from Stripe
     - If no payment method:
       - Set membership status to "inactive"
       - Set form status to "inactive"
       - Send "membership ended" email
   - **If status "ending" or "cancelled":**
     - Set status to "inactive"
     - Set form status to "inactive"
3. Update user role levels based on membership status
4. Send payment reminders for memberships due within 24 hours (only for `autoRenew=true` and `status="active"`), quoting the discounted total as of the charge date

**Role Level Updates:**
- If active membership exists and plan has `needAdminPermission` and user has `allowLevel4`: Level 4
- If active membership exists (standard plan): Level 3
- If no active membership but orientation completed: Level 2
- If no orientation completed: Level 1
- A separate role level sync cron (`startRoleLevelSyncCron()`) runs every 15 seconds to catch and correct any drift (in production too, started by `start.sh`; see Background Jobs)

### Workflow 15: Google Calendar Integration (Optional)

**Initial Setup:**
1. Admin navigates to Google Calendar settings
2. Clicks "Connect Google Calendar"
3. Redirected to Google OAuth consent screen
4. Admin grants calendar access
5. Refresh token received and encrypted
6. Token stored in `AdminSettings` (key: `google_oauth_refresh_token_enc`)
7. Admin selects target calendar from dropdown. The list is fetched from Google when the Integrations tab opens (`/api/google-calendar/calendars`, admin-only), so the rest of Admin Settings does not wait on Google; "Loading calendars from Google..." shows until it arrives, and a Google failure shows an error under the dropdown
8. Calendar ID stored in `AdminSettings` (key: `google_calendar_id`)

**Event Creation:**
1. Admin creates workshop occurrence
2. System checks if Google Calendar connected
3. If connected:
   - Creates Google Calendar event with workshop details, its times sent as RFC 3339 with the business `-06:00` offset
   - Stores `googleEventId` in `WorkshopOccurrence`
4. Event appears in selected calendar

**Event Updates:**
1. Admin updates workshop occurrence
2. System checks if `googleEventId` exists
3. If exists:
   - Updates Google Calendar event
4. Event updated in calendar

**Event Deletion:**
1. Admin deletes workshop occurrence
2. System checks if `googleEventId` exists
3. If exists:
   - Deletes Google Calendar event
4. Event removed from calendar

**Key Files:**
- `app/utils/googleCalendar.server.ts` - OAuth, event CRUD
- `app/models/admin.server.ts` - Settings storage

### Workflow 16: Brivo Door Access Provisioning

1. User subscribes to membership plan with `needAdminPermission` flag
2. User has `allowLevel4` flag set to true
3. User role level updated to 4
4. `syncUserDoorAccess()` called automatically
5. System checks (Brivo only): active membership + roleLevel >= 4 + not revoked
6. Brivo person record created/updated (firstName, lastName, email, phone)
7. User assigned to Brivo access groups (from `brivo_access_group_level4` setting)
8. Mobile pass credential created and invitation sent to user email
9. `brivoPersonId` and `brivoMobilePassId` stored in database
10. Sync timestamp and status recorded

**Note:** Local ESP32 access card permissions (fob) are NOT modified by this workflow. Fobs are assigned at orientation and managed manually by admins.

**Validation Points (Brivo only):**
- Active membership must exist
- User must not have revoked membership status
- Role level must be 4 or higher
- Brivo access groups must be configured in admin settings

### Workflow 17: Brivo Door Access Revocation

1. User cancels membership OR admin revokes membership
2. Membership status changes or role level drops below 4
3. `syncUserDoorAccess()` called automatically
4. System determines user no longer qualifies for Brivo door access
5. User removed from all Brivo access groups
6. Mobile pass revoked in Brivo
7. `brivoMobilePassId` cleared from access cards
8. Sync timestamp updated

**Note:** Only Brivo access is revoked automatically. Local ESP32 fob permissions are admin-managed and are never auto-revoked by any sync trigger.

### Workflow 18: Brivo Access Event Webhook

1. User uses Brivo credential (mobile pass or physical card) at door/equipment
2. Brivo system sends webhook POST to `/brivo/callback`
3. Webhook signature verified (HMAC SHA256) if `BRIVO_WEBHOOK_SECRET` configured
4. Event payload parsed (securityAction, credentials, eventData)
5. Access card identified by `brivoCredentialId` or `brivoMobilePassId`
6. Event state resolved: "enter", "exit", or "denied"
7. Equipment/door name extracted from event
8. Access event logged to `AccessLog` table
9. Response sent to Brivo

**Webhook Security:**
- Signature verification using HMAC SHA256
- Returns 401 if signature missing or invalid
- Returns 400 if payload cannot be parsed
- Unknown credentials are logged and ignored (returns 200)

### Workflow 19: Stripe Product Sync

**Purpose:** Links each Workshop, MembershipPlan, and Equipment to a named Stripe Product, enabling Stripe coupons to be restricted to specific items.

**Auto-Sync on Create/Update:**
1. Admin creates or updates a workshop, membership plan, or equipment item
2. Model function calls the corresponding sync function non-blocking (`.catch()`)
3. If item has no `stripeProductId` → new Stripe Product created, ID saved to DB
4. If item already has `stripeProductId` → existing Stripe Product name/description updated
5. Checkout sessions use `price_data.product` when `stripeProductId` is set

**Auto-Archive on Delete:**
1. Admin deletes a workshop, membership plan, or equipment item
2. Model function calls `archiveStripeProduct(stripeProductId)` non-blocking
3. Stripe Product marked `active: false` (archived, not deleted — Stripe cannot delete products with payment history)

**Bulk Sync (for Existing Data):**
1. Admin navigates to Admin Settings → Stripe Integrations tab
2. Clicks "Sync All to Stripe"
3. `POST /api/stripe-sync` called with action `bulkSync`
4. System loops through all workshops, membership plans, and equipment
5. Creates Stripe Products for any items with `stripeProductId = null`
6. Skips items already synced (idempotent — safe to run multiple times)
7. Returns counts: workshops synced, plans synced, equipment synced

**Clear & Re-sync (Environment Switch):**
1. Admin switches Stripe keys in `.env` (e.g. test → live)
2. All stored `stripeProductId` values are now invalid for the new account
3. Admin clicks "Clear & Re-sync" in Admin Settings → Stripe Integrations tab
4. `POST /api/stripe-sync` called with action `clearAndResync`
5. All `stripeProductId` values in DB cleared to `null`
6. Full bulk sync runs against the new Stripe account
7. New Product IDs stored

**Key Files:**
- `app/services/stripe-sync.server.ts` — `syncWorkshopToStripe`, `syncMembershipPlanToStripe`, `syncEquipmentToStripe`, `archiveStripeProduct`, `bulkSyncToStripe`
- `app/routes/api/stripe-sync.tsx` — API endpoint with `bulkSync`, `clearAndResync`, `getSyncStatus`, `getDiscountStatus`, `endDiscount`, `listDiscountMembers`, `applyDiscount`, `getResyncImpact` actions
- `app/routes/dashboard/adminsettings.tsx` — Stripe Integrations tab UI

**Known Limitations:**
- Per-variation coupon targeting not supported (all price variations share one Stripe Product)
- Quick checkout (saved card / PaymentIntent path) does not support Stripe promotion codes — Stripe limitation
- `stripeProductId` values are Stripe account-specific; must Clear & Re-sync when switching environments

---

## Test Plan

### Development Workflow

**Before implementing: ask.** Every non-trivial change starts with clarifying questions to the maintainer — *"ask me any clarifying questions and anything you need from me to do this, we are a team."* Ambiguous scope, two defensible designs, an unclear edge case, or credentials the implementer does not have all get settled up front, not discovered halfway through.

Every implementation then follows **implement → test → verify end to end**. The middle step depends on what changed:

**New functionality**
1. Implement the feature
2. Add test files under `tests/` and make them pass
3. Verify end to end in a real browser via the Playwright MCP server
4. `npm test` — the suite must stay fully green (**94 suites / 1251 tests**)
5. `npm run typecheck`

**Change to existing functionality** — assume this whenever an existing function, route, query, or schema field is edited, since the existing tests encode the old behaviour
1. Implement the change
2. Update every affected test file — run the suite to see what broke, and grep `tests/` for the symbols touched, since a test can be stale without failing
3. Verify end to end in a browser — the changed behaviour *and* the surrounding flow
4. `npm test` fully green
5. `npm run typecheck`

Step 3 is not optional: a green unit test says the function behaves, only the browser says the feature works. A test is never edited purely to make it pass — establish whether the test or the code is wrong first, and say which.

**Every UI change must be verified at mobile width as well as desktop.** Responsiveness is part of the change, not a follow-up.

**Ask for whatever testing needs.** A test card, a Brivo sandbox credential, a role level 3/4 account, a record seeded into a particular state, or a ruling on the correct behaviour — ask the maintainer rather than skipping the verification, faking the data, or weakening the assertion.

**Browser test accounts** — created by `npx tsx seed.ts` (`NODE_ENV=development`), all with the password `password`:

| Email | Password | Role level | How the level is earned |
|-------|----------|-----------|--------------------------|
| `testuser1@gmail.com` | `password` | 1 — **Admin** (`roleUserId: 2`) | Admin role; no orientation or membership |
| `testuser2@gmail.com` | `password` | 1 | Registered only |
| `testuser3@gmail.com` | `password` | 1 | Registered only |
| `testuser4@gmail.com` | `password` | 2 | Passed a past General Orientation |
| `testuser5@gmail.com` | `password` | 3 | Orientation + active **Makerspace Member** membership |
| `testuser6@gmail.com` | `password` | 4 | Orientation + active **Drop-In 10 Pass** (`needAdminPermission`) + `allowLevel4` |

None of these levels are written directly. The seed creates the rows that *earn* them — a `UserWorkshop` with `result: "passed"` on an orientation, a `UserMembership` with status `active`, the `allowLevel4` flag — and then derives `roleLevel` from those rows using the same rules as `startRoleLevelSyncCron()`. That cron re-derives the level every 15 seconds, so **editing `roleLevel` by hand does not stick**; change the underlying rows instead.

See [CLAUDE.md](./CLAUDE.md) for the full rules and [tests/README.md](./tests/README.md) for layout and conventions.

### Test Strategy

**Testing Framework:**
- **Jest** for unit and integration tests
- **Testing Library** for React component testing
- **MSW (Mock Service Worker)** for external API mocking

**Test Focus Areas (all now covered):**
- Model functions — workshop, equipment, membership, payment, user, profile, admin, access card, access log, issue
- Services — Stripe Product sync, Brivo door access sync, Brivo client configuration
- Auth and session — login, session expiry, password-change invalidation, Sign Out on every device, email case-insensitivity
- Purchase security — session-user identity, server pricing, success-page verification and once-only fulfilment, server-held equipment slots, membership ownership
- Business timezone — the helpers under several real host zones, emails, Google Calendar event times, the equipment grid, and a guard against host-clock calls in `app/`
- Access control — role-level AND chain, door permission gating
- Route actions and loaders
- Payment processing — GST calculation, refunds, payment method removal
- Database operations

**Reference:** [tests/README.md](./tests/README.md) documents the folder — layout, fixture conventions, and the failure modes that have bitten here.

**Test Data:**
- Fixtures in `tests/fixtures/**` for consistent test data
- Seed script (`seed.ts`) for database setup
- Mock database helpers in `tests/helpers/db.mock.ts`

**Execution:**
```bash
npm test
```

**Environment Requirements:**
- Test database (separate from development)
- Mock Stripe API keys
- Mock Mailgun credentials
- Mock Google OAuth credentials (for calendar tests)

---

## Acceptance Criteria & Test Cases

The acceptance criteria are organized into three categories:
- **Covered by Jest Tests**: Tests that have been implemented and are running
- **Need Jest Tests**: Test cases that need to be written
- **Manual Testing**: Acceptance criteria for QA to test manually in the application

---

### Covered by Jest Tests

| AC Number | Test Case | Description | Test File |
|-----------|-----------|-------------|-----------|
| AC46 | Membership Revocation | Admin revokes user membership; all active/ending/cancelled memberships set to "revoked"; membership forms set to "inactive"; user's `membershipStatus` set to "revoked"; role level recalculated; email sent | `tests/models/membership.server.test.ts` |
| AC47 | Membership Unrevocation | Admin unrevokes user; `membershipStatus` cleared; `membershipRevokedAt` and `membershipRevokedReason` cleared; historical memberships remain "revoked"; email sent | `tests/models/membership.server.test.ts` |
| AC48 | Revoked User Subscription Guard | Revoked user attempts to subscribe to new membership; registration blocked with `MEMBERSHIP_REVOKED_ERROR`; no membership created | `tests/models/membership.server.test.ts` |
| AC13 | New Monthly Membership | Payment processed with GST; membership created with status "active"; `nextPaymentDate` set to 1 month from now; user role level updated; membership form created | `tests/models/membership.server.test.ts` |
| AC14 | Membership Upgrade (Monthly→Monthly) | Proration calculated; payment processed; old membership status "ending"; new membership "active"; `nextPaymentDate` preserved; role level updated | `tests/models/membership.server.test.ts` |
| AC15 | Membership Downgrade | Old membership "ending"; new membership "active"; new membership's `date` = old membership's `nextPaymentDate`; no payment required | `tests/models/membership.server.test.ts` |
| AC16 | Membership Cancellation (Before Cycle End) | Membership status "cancelled"; membership form "cancelled"; user retains access until `nextPaymentDate`; role level unchanged | `tests/models/membership.server.test.ts` |
| AC17 | Membership Cancellation (After Cycle End) | Membership record deleted; membership form "inactive"; user role level recalculated (Level 2 if orientation completed, else Level 1) | `tests/models/membership.server.test.ts` |
| AC18 | Membership Resubscription | Cancelled membership status "active"; `nextPaymentDate` kept at the paid-through date; membership form "active"; role level restored | `tests/models/membership.server.test.ts` |
| AC19 | Automated Membership Billing (Cron) | Registered daily at midnight (`0 0 * * *`); finds memberships with `nextPaymentDate <= now`; charges every billing cycle via a Stripe invoice using the saved payment method; sets memberships without a saved card to "inactive"; updates role levels; sends payment reminders; swallows database errors so the job survives to the next night | `tests/models/membership.cron.test.ts` |
| AC20 | Membership Payment Reminder | Membership due within 24 hours; payment reminder email sent with plan title, next payment date, amount due, payment method reminder; the amount is the discounted total priced as of the charge date | `tests/models/membership.cron.test.ts` |
| - | Billing Cycles | Every cycle (monthly, quarterly, semiannually, yearly) reads its own price with fallback to `price` when the cycle price is null, advances `nextPaymentDate` by the right interval, and carries the plan's `stripeProductId` on the invoice line | `tests/models/membership.cron.test.ts` |
| - | Recurring Discount Capture | A promotion code on the completed checkout session is pinned to the member's Stripe customer after the subscription exists; a Stripe failure there does not cost the member the membership they just paid for | `tests/routes/dashboard/paymentsuccess.discount.test.ts` |
| - | Recurring Discount Service | GST tax rate resolution and reuse, coupon extraction from a session including a typed promotion code, apply and clear, charge preview, and renewal invoices carrying the product and tax rate | `tests/services/stripe-discounts.server.test.ts` |
| - | Recurring Discount Ends on Plan Change | Upgrade and downgrade both clear the Stripe discount and the mirrored columns; a brand-new subscription does not | `tests/models/membership.server.test.ts` |
| - | Stripe Integrations Admin Endpoint | Every action is admin-only; the discount listing filters out discounts Stripe has already expired while keeping `forever` ones; ending a discount requires a `userId` and surfaces Stripe failures | `tests/routes/api/stripe-sync.test.ts` |
| - | Apply a Discount to a Member | Refuses an unknown code, an invalid coupon, a promotion code carrying restrictions Stripe will not evaluate on a Customer, a plan never synced to Stripe, and a coupon whose products do not cover the selected membership's plan; every refusal leaves Stripe untouched. Applies across all four billing cycles, redeems the promotion code rather than the bare coupon, reports the renewal the discount first applies to, and uses the membership the admin selected rather than picking one | `tests/models/membership.discount-apply.test.ts` |
| - | Discount Does Not Outlive Its Membership | Every exit ends the discount: the three cron branches, cancelling after the term has passed (which deletes the row), and an admin revoke. It is kept only when a surviving active membership can actually use the coupon, so an unscoped coupon survives and one scoped to the ended plan does not; an unreadable coupon is left alone | `tests/models/membership.discount-lifecycle.test.ts` |
| - | Clear and Re-sync Discount Impact | Lists only product-scoped coupons, since unscoped ones survive a re-sync; treats a coupon Stripe cannot read as unknown rather than safe; deduplicates the coupon lookup across members sharing a code; logs the worklist before clearing anything | `tests/models/membership.resync-impact.test.ts` |
| - | Membership Checkout GST | Membership checkout sends the base price with GST as a Stripe tax rate rather than folded into `unit_amount`, allows promotion codes, and carries the plan's Stripe Product | `tests/models/payment.membership-gst.test.ts` |
| AC3 | Session Invalidation | Password changed; the session's hash fingerprint no longer matches; `getUserId()` returns null | `tests/utils/session.server.test.ts` |
| AC4 | Tampered Session Cookie | A tampered fingerprint, a stale `sessionVersion`, an old-format cookie carrying the raw password, a missing field, or a session past 3 hours is rejected, without signing the user out elsewhere | `tests/utils/session.server.test.ts` |
| - | Sign Out Everywhere | POST `/logout` bumps `sessionVersion` once and destroys the cookie, a copy of the old cookie stops working, and GET `/logout` signs nobody out | `tests/utils/session.server.test.ts`, `tests/routes/authentication/logout.test.ts` |
| - | Checkout Identity and Pricing | The session user pays and is recorded in the metadata whatever the body says; workshop, variation, multi-day, membership cycle, proration and equipment prices all come from the server; a variation from another workshop, a cycle with no price, someone else's membership, and a plan needing admin permission are refused | `tests/models/payment.checkout.test.ts`, `tests/models/payment.quickcheckout.test.ts`, `tests/routes/api/paymentprocess.test.ts` |
| - | Payment Success Verification | Signed-out visitors go to login; an unpaid or still-open session, or one paid by another account, fulfils nothing; a 100%-off session fulfils; each session is fulfilled once and a failure releases the claim for a retry | `tests/routes/dashboard/paymentsuccess.verify.test.ts`, `tests/models/payment.quickcheckout.test.ts` |
| - | Server-Held Equipment Checkout | Slots are validated (one grid cell, no repeats, not past, inside the window, level, prerequisites, availability, daily and 7-day limits), priced as price x slots, held, and booked once for their owner after payment | `tests/models/equipment.checkout.test.ts`, `tests/routes/dashboard/equipmentbooking.rules.test.ts` |
| - | Equipment Booking Rules | Level 3 hours and closed days, planned closures, the level 4 window including overnight wrap, judged on the business clock, with 12-hour messages | `tests/utils/equipment-booking-rules.test.ts`, `tests/components/EquipmentBookingGrid.component.test.tsx` |
| - | Membership Ownership | Upgrade, downgrade and resubscribe act only on the signed-in member's own membership in the right status; downgrade must be cheaper, the free upgrade route refuses a cheaper plan; `needAdminPermission` holds on resubscribe | `tests/models/membership.ownership.test.ts`, `tests/routes/api/payment-membership-changes.test.ts`, `tests/routes/dashboard/payment.loader-rules.test.ts` |
| - | Resubscribe Keeps the Paid Term | Resubscribing keeps `nextPaymentDate`; the email quotes that date for every cycle | `tests/models/membership.server.test.ts`, `tests/routes/api/paymentresubscribe.test.ts`, `tests/utils/email.membership-resubscribe.test.ts` |
| - | Admin-Only Routes | The equipments action refuses non-admins with 401, and the Offer Again loader with 403 | `tests/routes/dashboard/equipments.auth.test.ts`, `tests/routes/dashboard/workshopofferagain.auth.test.ts` |
| - | Business Clock | Helpers, grid keys, emails, Google Calendar times and volunteer hours read and write UTC-6 wall time whatever the host zone; no host-clock date call exists in `app/` | `tests/utils/business-time*.test.ts`, `tests/utils/email.business-time.test.ts`, `tests/utils/googleCalendar.event-time.test.ts`, `tests/routes/dashboard/profile.volunteer-hours.test.ts` |
| - | Timezone Re-anchor Script | The `legacy-mountain-dst` rule, the production re-anchor, a future rule change, dry run by default, `--apply` refused without reviewed ids | `tests/scripts/reanchor-times.test.ts` |
| - | Email Dev Guard | `EMAIL_DEV_REDIRECT` reroutes with a tagged subject; development without it sends nothing; production sends normally | `tests/utils/email.dev-guard.test.ts` |
| AC8 | Missing Required Fields | Zod schema validation fails; field-specific error messages displayed; no user record created. Also covers the guardian name being required for 14 to 17 and stripped for every other age | `tests/schemas/registration-age-guardian.test.ts` |
| - | Age Arithmetic | Whole-year ages across both boundaries, leap days, malformed and non-existent calendar dates, future dates, and the timezone case where a UTC-parsed birthday used to admit a 13 year old a day early | `tests/utils/age.test.ts` |
| - | Under-18 Staff Notice | Recipient resolved from `minor_notification_email` and never the registrant, the subject and every body fact, HTML escaping of crafted names, a missing guardian name, and a Mailgun failure propagating to the caller | `tests/utils/email.minor-registration.test.ts` |
| - | Registering a Minor | `register()` refuses under 14 and a 14 to 17 year old with no guardian, stores and trims `guardianName` for the band and nulls it otherwise, notifies staff at both edges of 14 to 17 but not at 18, and completes the registration even when either email fails | `tests/utils/session.register-minor.test.ts` |
| - | Register Form Age Gate | Both boundaries drive the notice, the guardian field and the submit button; a typed guardian name is dropped when the birthday moves out of the band and is not resurrected on re-entry | `tests/routes/authentication/register.component.test.tsx` |
| - | Register Form Error Restore | After a rejected submit the birthday returns to all three dropdowns, the guardian field and notice survive, and the consent gates reopen so the consents are serialised again | `tests/routes/authentication/register.component.test.tsx`, `tests/utils/registration-restore.test.ts` |
| - | Membership Email Amounts | Reminder and payment-success emails itemise base, discount, and GST, with GST derived from the discounted base rather than the gap between list price and total | `tests/utils/email.membership-discount.test.ts` |
| - | Saved Payment Method Guard | `getSavedPaymentMethod()` returns `null` for a `UserPaymentInformation` row holding only a customer id, so Quick Checkout and the profile page do not render a card with blank digits | `tests/models/user.payment-method.test.ts` |
| AC21 | Workshop Prerequisites | System checks user completed required workshops; registration blocked if prerequisites not met | `tests/models/workshop.registration.test.ts` |
| AC22 | Workshop Capacity | System checks available spots; registration blocked if capacity exceeded | `tests/models/workshop.capacity.test.ts` |
| AC23 | Single Occurrence Registration | User registers for single workshop occurrence; registration created in `UserWorkshop` | `tests/models/workshop.registration.test.ts` |
| AC24 | Multi-Day Workshop Registration | Multiple registrations created (one per occurrence); all share same payment intent ID | `tests/models/workshop.registration.test.ts` |
| - | Workshop Basic Operations | Workshop CRUD operations, occurrence management, duplication and offering | `tests/models/workshop.basic.test.ts` |
| - | Workshop Cancellation | Workshop cancellation logic and registration removal | `tests/models/workshop.cancellation.test.ts` |
| - | Occurrence Date Field Editing | Setting a start never derives an end from it (the removed auto-2h rule); each edit returns new objects rather than mutating the array held in state; other rows and the occurrence's own unrelated fields are untouched; an out-of-range index is a no-op | `tests/utils/occurrences.test.ts` |
| - | Occurrence Sorting | Sorts chronologically and sinks not-yet-filled rows (`new Date("")`) to the bottom, so an invalid date cannot act as a sort barrier that leaves the array partially sorted; never mutates its input | `tests/utils/occurrences.test.ts` |
| - | Occurrence End-Before-Start Detection | True when an end is before or equal to its start, false while either side is unfilled — drives the red row warning | `tests/utils/occurrences.test.ts` |
| - | Occurrence Date Range Validation | `endDate > startDate` enforced by both `workshopFormSchema` and `workshopOfferAgainSchema` with the same message and field path, for every `type` × multi-day × price-variations combination; rejects the whole list when any one session is inverted | `tests/schemas/workshop-occurrence-dates.test.ts` |
| AC28 | Equipment Prerequisites | System checks user completed required workshops; booking blocked if prerequisites not met | `tests/models/equipment.basic.test.ts` |
| AC29 | Equipment Slot Availability | System validates slot not already booked; slot marked as booked (`isBooked: true`) | `tests/models/equipment.booking.test.ts` |
| AC30 | Equipment Bulk Booking | Multiple booking records created; all bookings share same payment intent ID; all slots marked as booked | `tests/models/equipment.booking.test.ts` |
| AC31 | Equipment Refund Eligibility | System checks cancellation date vs slot start time; eligible if 2+ days before; cancellation record created | `tests/models/equipment.cancellation.test.ts` |
| AC33 | Equipment Partial Cancellation | User cancels individual slots from bulk booking; remaining slots remain booked | `tests/models/equipment.cancellation.test.ts` |
| AC35 | Quick Checkout (Saved Card) | Charges the signed-in member's own saved card (`off_session: true`) at the server's price; equipment slots are held, booked and recorded server-side before success is reported; a member with no saved card is told to use the regular checkout | `tests/models/payment.quickcheckout.test.ts` |
| AC36 | Stripe Checkout Session | Session created for the signed-in member at the server's price, never a price or user id from the request; metadata carries the item ids and GST info; the success page fulfils it once, only when paid and only for that member | `tests/models/payment.checkout.test.ts`, `tests/routes/dashboard/paymentsuccess.verify.test.ts` |
| - | Equipment Basic Operations | Equipment CRUD operations, slot management, settings | `tests/models/equipment.basic.test.ts`, `tests/models/equipment.slots.test.ts`, `tests/models/equipment.settings.test.ts` |
| - | Admin Workshop Creation | Admin creates new workshop; workshop form validation | `tests/routes/dashboard/addworkshop.test.ts` |
| - | Admin Equipment Creation | Admin creates new equipment; equipment form validation | `tests/routes/dashboard/addequipment.test.ts` |
| - | Workshop Registration Cutoff (server-side) | All four workshop URL shapes accepted by the `payment.tsx` loader — single occurrence, single + variation, multi-day, multi-day + variation — redirect away once `Workshop.registrationCutoff` has passed, and still load while registration is open; a cutoff of `0` means no restriction | `tests/routes/dashboard/payment.cutoff.test.ts` |
| - | Role Level Sync (Cron) | Registered every 15 seconds (`*/15 * * * * *`); recomputes `roleLevel` from passed orientations, memberships in active/ending/cancelled, the plan's `needAdminPermission`, and `allowLevel4`; promotes and demotes, resyncs door access on every correction, writes nothing when the stored level is already right, and swallows database errors | `tests/models/user.rolelevel.test.ts` |
| - | Workshop Occurrence Status (Interval) | One pass at startup, then every second (`setInterval`, 1000 ms); flips `active` occurrences whose `startDate` has passed to `past`, leaves upcoming ones and an occurrence starting exactly now alone, and rethrows database failures rather than swallowing them | `tests/models/workshop.occurrence-status.test.ts` |
| - | Shared Role Level Rule | `deriveRoleLevel()` across the AND chain; `ROLE_LEVEL_USER_SELECT` counts only passed orientations (case-insensitive) and memberships in `active`, `ending` or `cancelled`, and never selects the waiver or password | `tests/utils/role-level-rules.test.ts` |
| - | Role Level Recompute | `recomputeUserRoleLevel()` loads with the shared select, saves a changed level and syncs door access, writes nothing when the level is right, returns null for a missing user; orientation result changes call it for each affected user | `tests/models/role-level.server.test.ts`, `tests/models/workshop.registration.test.ts` |
| - | View Users Sessions | Occurrences grouped into sessions (a series is one), distinct registered users counted, cancelled only when every day is; the default is the most recently started session, else the next upcoming, cancelled last; `?occurrence=` resolves any day of a series and falls back for an unknown id | `tests/utils/workshop-sessions.test.ts`, `tests/routes/dashboard/userworkshop.test.ts` |
| - | Admin-Recorded Attendance | Only sessions with no day cancelled and whose last day is today or earlier on the business calendar qualify (judged on the business clock, not UTC); a series needs its last day; 1 to 200 people; pending, cancelled and failed rows switch to passed without being marked admin-added, new rows are passed and admin-added, a series is recorded on every day, someone passed on every day is left alone; capacity, earlier passes and missing prerequisites only warn; levels recomputed; remove deletes only admin-added rows and refuses a member's own | `tests/models/admin-attendees.test.ts`, `tests/utils/workshop-sessions.test.ts` |
| - | Admin Attendees API | Anonymous and non-admin users get 403 on search and changes; search needs 2 characters, matches every word against names and email, 20 results; preview and add use the signed-in admin's id; a refused request returns the model's message and any other failure a safe generic one | `tests/routes/api/admin-attendees.test.ts` |
| - | View Users Results Action | Only this workshop's registrations are updated; Pass All touches `pending` rows only; malformed ids and non-admins are refused; a failed update is reported; Cancel and Move report refusals and success | `tests/routes/dashboard/userworkshop.test.ts` |
| - | All Registrations | Filters parsed from the URL with safe defaults; every name word must match; session dates bounded on the business calendar; 50 per page, clamped to the last page; Pass All passes only `pending` rows matching the filters, found on the server; results save in place; non-admins refused | `tests/utils/registration-filters.test.ts`, `tests/models/workshop.registrations-page.test.ts`, `tests/routes/dashboard/alluserworkshop.test.ts` |
| - | All Equipment Bookings | Default window is today to 14 days ahead on the business calendar; bad values fall back; cancelled bookings hidden unless asked; machine filter; 50 per page; no whole user row selected; Enable/Disable unchanged; non-admins refused | `tests/utils/equipment-booking-filters.test.ts`, `tests/models/equipment.bookings-page.test.ts`, `tests/routes/dashboard/allequipmentbooking.test.ts` |
| - | Narrow Payloads | View Users queries select no waiver or password and can be limited to one session; membership pages read only the access summary; the profile returns document flags; the public workshop page and the payment page carry no other members' registrations; the admin dashboard loader no longer loads every registration | `tests/models/workshop.view-users.test.ts`, `tests/models/user.access-summary.test.ts`, `tests/models/profile.details.test.ts`, `tests/routes/dashboard/workshopdetails.payload.test.ts`, `tests/routes/dashboard/payment.cutoff.test.ts`, `tests/routes/dashboard/admindashboard.auth.test.ts` |
| - | Membership Plan Deletion Guard | A plan nobody has held deletes; any membership (inactive included) or signed agreement blocks it with nothing deleted; members are counted once across both; the action checks confirmation first and explains the refusal | `tests/models/membership.plan-delete.test.ts`, `tests/routes/dashboard/memberships.plan-delete.test.ts` |
| - | Google Calendar List | The calendar list route returns id and summary, an empty list when Google is not connected, and an explanation instead of an error when Google fails | `tests/routes/api/google-calendar.calendars.test.ts` |
| - | Bounded Equipment Queries | `getAllEquipment()` counts slots in the database; `getEquipmentSlotsWithStatus()` loads only slots in the visible window from today's business midnight and reads the visibility setting once | `tests/models/equipment.basic.test.ts`, `tests/models/equipment.slots.test.ts` |
| - | Admin Users Table | `getAllUsersWithVolunteerStatus()` selects emergency contacts and only orientation registrations, never the waiver or password, and adds `hasWaiver` and the grouped `orientationHistory`; `getUserIdsWithWaiver()` decides in SQL from the start of the column | `tests/models/user.admin-list.test.ts` |
| - | Orientation History | One entry per session with a series collapsed to one; failed beats passed, cancelled only when every day is; pending is Registered before the start and Pending result after; newest first | `tests/utils/orientation-history.test.ts` |
| - | Admin Waiver Viewer | Non-admins get 403 before any waiver is read; the PDF is served inline, uncached, with a safe filename and the view logged; no, empty or placeholder waiver, an unknown user and a non-numeric id get 404; a decryption failure gets 500; `/dashboard/admin/users` redirects to `?tab=users` | `tests/routes/dashboard/adminuserwaiver.test.ts` |
| - | Background Job Startup | `entry.server.ts` starts all three jobs — membership billing, occurrence status, role level sync — and starts each exactly once per process; a repeat import hits the module cache instead of registering duplicate jobs | `tests/entry.server.test.ts` |

---

### Need Jest Tests

These tests are **not yet written**. The "Recommended Test File" column names where each test *should* live — those files do not exist on disk yet, and their absence is expected. Do not treat them as broken references.

| AC Number | Test Case | Description | Recommended Test File |
|-----------|-----------|-------------|----------------------|
| AC1 | Valid Login | Login action redirects to the appropriate dashboard. Cookie contents (`userId`, `loginTime`, `sessionVersion`, `pwf`) and the 3-hour expiry are already covered in `tests/utils/session.server.test.ts`; the role-based redirect in `login.tsx` is not | `tests/routes/authentication/login.test.ts` |
| AC2 | Invalid Credentials | Error message displayed; no session created; user remains on login page | `tests/utils/session.server.test.ts` or `tests/models/user.server.test.ts` |
| AC5 | Valid Registration | User record created; password hashed with bcrypt; registration confirmation email sent; user redirected to login | `tests/utils/session.server.test.ts` |
| AC6 | Waiver Signature | PDF template loaded; user name, signature, and date added; PDF encrypted with AES; encrypted PDF stored in `User.waiverSignature` | `tests/utils/session.server.test.ts` |
| AC7 | Duplicate Email | Validation error displayed; no user record created; registration form shows error message | `tests/utils/session.server.test.ts` |
| AC9 | Password Reset Request | JWT token generated (1-hour expiration); reset email sent with tokenized link | `tests/utils/email.server.test.ts` |
| AC10 | Password Reset Token Validation | Token validated (expiration, signature); password reset form displayed; user can enter new password | `tests/routes/authentication/passwordReset.test.ts` |
| AC11 | Expired Reset Token | Token validation fails; error message displayed; user redirected to password reset request page | `tests/routes/authentication/passwordReset.test.ts` |
| AC12 | Invalid Reset Token | Token validation fails; error message displayed; user redirected to password reset request page | `tests/routes/authentication/passwordReset.test.ts` |
| AC25 | Workshop Price Variation | Selected variation price applied to payment; variation name and description included in confirmation email | `tests/models/workshop.server.test.ts` or `tests/models/payment.server.test.ts` |
| AC26 | Workshop Refund | System finds registration(s) with payment intent ID; Stripe refund processed; registration record(s) deleted; cancellation confirmation email sent | `tests/models/payment.server.test.ts` |
| AC27 | Equipment Role Level Restriction | Equipment requires Level 3+ access; user with Level 2 attempts booking; booking blocked; error message displayed | `tests/models/equipment.server.test.ts` |
| AC32 | Equipment Refund | Stripe refund processed; slot(s) marked as available; booking record(s) deleted; cancellation confirmation email sent | `tests/models/payment.server.test.ts` |
| AC34 | GST Calculation | GST percentage retrieved from admin settings; GST amount calculated; total amount includes GST; GST metadata stored in Stripe payment intent | `tests/models/payment.server.test.ts` |
| AC37 | Payment Method Storage | Stripe customer created; payment method attached; payment method set as default; details stored in `UserPaymentInformation` | `tests/models/payment.server.test.ts` |
| AC38 | Workshop Confirmation Email | Email sent with workshop name, date/time, location, pricing, ICS attachment, Google Calendar links | `tests/utils/email.server.test.ts` |
| AC39 | Equipment Confirmation Email | Email sent with equipment name, time slot(s), price | `tests/utils/email.server.test.ts` |
| AC40 | Membership Confirmation Email | Email sent with plan title, description, price, billing cycle, next billing date, features, access hours, auto-renew status, payment method reminder | `tests/utils/email.server.test.ts` |
| AC41 | Membership Payment Reminder Email | Email sent with plan title, next payment date, amount due, payment method reminder | `tests/utils/email.server.test.ts` |
| AC42 | GST Percentage Setting | Setting stored in `AdminSettings`; GST applied to all future payments; GST metadata included in payment intents | `tests/models/admin.server.test.ts` |
| AC43 | Workshop Visibility Days | Setting stored in `AdminSettings`; workshops only visible if within visibility window; past workshops hidden | `tests/models/admin.server.test.ts` |
| AC44 | Equipment Visibility Days | Setting stored in `AdminSettings`; equipment slots only visible if within visibility window | `tests/models/admin.server.test.ts` |
| AC45 | Google Calendar Connection | OAuth flow completed; refresh token encrypted with AES; encrypted token stored; calendar ID stored; system can create/update/delete events | `tests/utils/googleCalendar.server.test.ts` |
| AC49 | Brivo Door Access Provisioning | User with Level 4 role and active membership gets Brivo person created, assigned to groups, mobile pass generated | `tests/services/access-control-sync.server.test.ts` |
| AC50 | Brivo Door Access Revocation | User loses Level 4 access; Brivo groups revoked, mobile pass cancelled; local fob permissions unchanged (admin-managed) | `tests/services/access-control-sync.server.test.ts` |
| AC51 | Brivo Webhook Signature Verification | Webhook with valid/invalid signature handled correctly | `tests/routes/brivo.callback.test.ts` |
| AC52 | Brivo Access Event Logging | Access events (enter/exit/denied) logged correctly with card ID and user ID | `tests/routes/brivo.callback.test.ts` |

---

### Manual Testing and Testing Overview

The following acceptance criteria should be manually tested by QA in the application to verify end-to-end user workflows and UI behavior:

| AC Number | Test Case | Manual Testing Steps | Expected Results | Jest Test File | Last Manually Tested |
|-----------|-----------|----------------------|------------------|----------------|----------------------|
| AC1 | Valid **Login** | Navigate to `/login`; enter valid email and password | Session cookie created; redirect to appropriate dashboard (user/admin); session expires after 3 hours of inactivity | `N/A` | `11/09/2025`
| AC2 | **Login** Invalid Credentials | Navigate to `/login`; enter incorrect email or password | Error message displayed; no session created; user remains on login page | `N/A` | `11/09/2025`
| AC3 | **Session** Invalidation | Login as user; change password externally (via admin or database); attempt to access protected route | Automatic logout; redirect to login page | `N/A` | `11/09/2025`
| AC4 | Tampered **Session** Cookie | Login as user; modify session cookie in browser dev tools; attempt to access protected route | Automatic logout; redirect to login page | `N/A` | `11/09/2025`
| AC5 | **Register** Valid Registration | Navigate to `/register`; fill all required fields with valid data; provide all required consents; submit form | User record created; registration confirmation email received; redirect to login page | `N/A` | `11/09/2025`
| ---- | **Register** Age Input | Navigate to `/register` and input a DOB under 14, then 14 to 17, then 18+ | Under 14 is blocked and the submit button stays disabled; 14 to 17 shows the guardian notice, requires a guardian name, and registers; 18+ registers with no guardian field | `tests/schemas/registration-age-guardian.test.ts` | `28/08/2026`
| ---- | **Register** Agreements | Navigate to `/register` and have to check the boxes to agree and read agreements | If unchecked, then register should not complete | `N/A` | `11/09/2025`
| AC6 | **Register** Waiver Signature | During registration, provide digital waiver signature; complete registration | Waiver PDF can be downloaded (admin view); waiver contains user name, signature, and date; waiver is encrypted in database | `N/A` | `11/09/2025`
| AC7 | **Register** Duplicate Email | Attempt registration with existing email | Validation error displayed; no duplicate user record created; error message shows on form | `N/A` | `11/09/2025`
| ---- | **Register** Welcome Email | Register account successfully | You should see a welcome email after you have registered | `N/A` | `11/17/2025`
| AC8 | **Register** Missing Required Fields | Attempt registration with missing required fields | Field-specific error messages displayed; no user record created; form highlights missing fields | `N/A` | `11/09/2025`
| AC9 | **Password Reset** Request | Navigate to login page; click "Forgot Password"; enter valid email address | Reset email received; email contains tokenized link; link expires in 1 hour | `N/A` | `11/09/2025`
| AC10 | **Password Reset** Token Validation | Click reset link from email; enter new password; submit form | Password reset form displayed; password updated; redirect to login page | `N/A` | `N/A`
| AC11 | **Password Reset** Expired Token | Request password reset; wait more than 1 hour; click reset link from email | Error message displayed; redirect to password reset request page | `N/A` | `N/A`
| AC12 | **Password Reset** Invalid Token | Modify reset token in URL; attempt to access password reset page | Error message displayed; redirect to password reset request page | `N/A` | `N/A`
| ---- | Showcase Membership Details in **Profile** | Subscribe/Cancel/End Membership | Shows details of membership if subscribed with status active, shows details of membership if cancelled with status cancelled, shows no details of membership with status inactive. Membership Details box shows: Status, Plan, Billing Cycle, Auto-Renewal (interactive toggle when payment method on file, read-only "Off" when no payment method), 24/7 Vetting Completed, Volunteer Status. Toggling auto-renew off shows amber warning that membership will expire at end of billing period. When auto-renew is off with payment method, shows amber notice with option to re-enable via toggle. When no payment method, shows grey note to add one. Payment Information box shows: Membership Auto-Renewal Date (when auto-renew on + has payment method) or Subscription Expires (when auto-renew off or no payment method) | `N/A` | `11/09/2025`
| ---- | Add Payment Information in **Profile** | Add payment method | Shows payment information of card if added. When no payment method on file, prompt reads "Add a payment method to enable membership auto-renewal" | `N/A` | `11/09/2025`
| ---- | Payment Method Validation in **Profile** | Validate all fields when inputting the payment method | If all fields validated, add the payment method | `N/A` | `11/09/2025`
| ---- | Update Payment Method in **Profile** | Update payment method by pressing update payment button and by removing the current one and adding one | Able to remove current payment method and add a new one if you want | `N/A` | `11/09/2025`
| ---- | Orientation History in **Profile** | Register for an orientation and pass | Should show all orientations a person has registered for and passes with the price variation and workshop type? | `N/A` | `TODO/TOFIX`
| ---- | **Volunteer:** Log Hours | Log volunteer hours | Logs hours successfully if end time after start time, volunteer hours not for future dates, volunteer hours does not end in the future, volunteer session not longer than 24 hours, time period does not overlap with existing volunteer hours | `N/A` | `11/09/2025`
| ---- | **Volunteer:** Log Hours Field Validation | Input fields required for volunteer validation | Should log successfully if all required fields filled | `N/A` | `11/09/2025`
| ---- | **Volunteer:** Recent Hours and Filter | Look at recent hours after logging and the filters | Should show all successfully logged hours with proper filtering| `N/A` | `TODO/TOFIX`
| ---- | **Volunteer:** Accessing Volunteer Hours Section | Check in profile page if Volunteer Hours section is accessible or not | Should show that it is accessible if the admin has allowed them to be a volunteer | `N/A` | `11/17/2025`
| ---- | **Volunteer:** Waiver and Hold Harmless Agreement Document Download | Register for an account and go to profile page to see the document | Should show that the document download button is there and is a valid document with valid date, name, and signature | `N/A` | `11/17/2025`
| ---- | **Memberships:** Route UI Showcase for Users and Guests | Go to /dashboard/memberships | No add membership button and cannot access dashboard/addmembershipplan route. No edit or delete membership buttons in each membership card and cannot access dashboard/editmembershipplan/:id through UI and URL | `N/A` | `11/25/2025`
| ---- | **Memberships:** Route UI Showcase for Admins | Go to /dashboard/memberships | Has add membership button and can access dashboard/addmembershipplan route. Has edit or delete membership buttons in each membership card and can access dashboard/editmembershipplan/:id through UI and URL | `N/A` | `11/25/2025`
| ---- | **Memberships:** Membership Card Billing Options | Go to /dashboard/memberships | In the membership card, if there is only a monthly membership option, then there will be no "Multiple Billing Options Available" card but if there is more than one membership billing option, then that card should show | `N/A` | `11/25/2025`
| ---- | **Memberships:** Membership Switching | Go to /dashboard/memberships | If a person is currently actively subscribed to a membership that is in monthly billing option, then you can switch to a membership that is monthly that is the same price | `N/A` | `11/25/2025`
| ---- | **Memberships:** Add Membership Required Fields | Go to /dashboard/addmembershipplan | When adding a membership, you should not be able to create one without the required fields (Title, Description, Monthly Price, Features) | `N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Add Membership Multiple Billing Options | Go to /dashboard/addmembershipplan | When adding a membership, you should be able add multiple billing options by switching it on and being able to add the 3 types of billing options and being able to omit it if you do not want to offer it | `N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Add Membership Require Admin Permission | Go to /dashboard/addmembershipplan | When adding a membership, you should choose to make it so that this membership needs admin permission or not (allowLevel4) | `N/A` | `11/25/2025`
| ---- | **Memberships:** Subscribing to memberships that need or do not need admin permission | Go to /dashboard/memberships | When trying to subscribe to a membership, as a level 1 or 2 user, you can only subscribe to memberships that do not require admin permission. If you do not have a completed orientation, then subscribing to a membership will still put you at level 1. You can only subscribe to memberships that need admin permission if you are level 3 and have the allowLevel4 by the admin | `N/A` | `11/25/2025`
| ---- | **Memberships:** Edit Membership Required Fields | Go to /dashboard/editmembershippplan:/id | When editing a membership, changing any required field into within its proper domain will change properly. If any required field is empty, it should show the error (Title, Description, Monthly Price, Features) | `N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Edit Membership Monthly Price Multiple Billing Options | Go to /dashboard/editmembershippplan:/id | When editing a membership, you cannot change the monthly price. If the admin has added billing options from the add membership step, they cannot change the price of the prices in the Multiple Billing Options or uncheck it. They also cannot uncheck the require admin permission button | `N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Edit Membership Require Admin Permission | Go to /dashboard/editmembershippplan:/id  | When editing a membership, if the require admin permission is already checked, they uncheck it | `N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Delete Membership | Go to /dashboard/memberships | You can delete a membership and only admins can do it | `N/A` | `11/25/2025`
| ---- | **Memberships:** Upgrade and Downgrade Logic For All Membership Billing Options | Go to /dashboard/memberships and /dashboard/memberships/:id | You can only upgrade or downgrade a membership if you are currently subscribed to a membership that is monthly. In the membership details page, there is UI that is shown that you cannot upgrade or downgrade when subscribing for the first time | `N/A` | `11/27/2025`
| ---- | **Memberships:** Membership Agreements | Go to /dashboard/memberships/:id | When subscribing to a membership, the agreement can be set to pending in the backend if payment is not completed or failed and user does not have to resign agreement again unless they choose to |`N/A` | `11/27/2025`
| ---- | **Memberships:** Multiple Billing Option Date and nextPaymentDate Backend Check | Go to database | When subscribing to a membership, the billing option they choose determines the frequency of the next payment date (date should be the date of when they purchased and the nextPaymentDate should a month later if monthly billing option, a year later if yearly billing option, etc.) |`N/A` | `11/27/2025`
| ---- | **Memberships:** Multiple Billing Option Charging with Payment Method | Go to database and cron | When it is time to pay, it should charge depending on the user's membership billing option. Monthly: Should charge every month and update nextPaymentDate (works). Quarterly: Should charge every 3 months (does not work). Semi-annually: Should charge every 6 months (does not work). Yearly: Should charge every year (does not work) |`N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Multiple Billing Option Charging without Payment Method and Membership Inactive Email | Go to database and cron | When it is time to pay, it should just turn the membership inactive since they do not have a payment method and send them an email that their membership is inactive. Monthly: Works for setting inactive and email. Quarterly: Does set it as inactive but does not send inactive email. Semi-annually: Does set it as inactive but does not send inactive email. Yearly: Does set it as inactive but does not send inactive email |`N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Multiple Billing Option Charging Payment Reminder without payment method | Go to database and cron | When it is time to pay, users should get an email if do not have a payment method. It sends an email regarding the amount due and when it will be charged. The email should be sent 24 hrs before their membership ends. Monthly: Works. Quarterly: Does not work. Semi-annually: Does not work. Yearly: Does not work |`N/A` | `TODO/TOFIX`
| ---- | **Memberships:** Cancel Membership Multiple Billing Option with Cancellation Email | Go to database and cron and memberships route | Users can cancel their membership if they have an active one. It will work with or without a payment method. It will send them a cancellation email. When it is time to pay, set membership to inactive without charging. Monthly: Works. Quarterly: Works. Semi-Annually: Works. Yearly: Works. |`N/A` | `11/27/2025`
| ---- | **Memberships:** Resubscribe Membership Multiple Billing Option with Resubscription Email | Go to database and cron and memberships route | Users can resubscribe to their cancelled membership. It will send them a resubscription email. When it is time to pay, they will be charged |`N/A` | `11/27/2025`
| AC13 | New Monthly **Membership** | Browse membership plans in `/dashboard/memberships`; select monthly plan and subscribe; complete payment; sign membership agreement | Membership created with status "active"; `nextPaymentDate` set correctly; role level updated (Level 3 or 4); confirmation email received; membership agreement form status "pending" then "active" |
| AC14 | **Membership** Upgrade (Monthly→Monthly) | Have active monthly membership; select higher-tier monthly plan; verify proration amount; complete payment | Old membership status "ending"; new membership status "active"; new `nextPaymentDate` equals old `nextPaymentDate`; upgrade confirmation email received |
| AC15 | **Membership** Downgrade | Have active membership; select lower-tier plan | No payment required; old membership status "ending"; new membership scheduled at next payment date; downgrade confirmation email received; user retains current benefits until transition |
| AC16 | **Membership** Cancellation (Before Cycle End) | Cancel membership before `nextPaymentDate` | Membership status "cancelled"; user retains access until `nextPaymentDate`; role level unchanged; cancellation confirmation email received |
| AC17 | **Membership** Cancellation (After Cycle End) | Cancel membership after `nextPaymentDate` | Membership record deleted; role level recalculated (Level 2 if orientation completed, else Level 1); cancellation confirmation email received |
| AC18 | **Membership** Resubscription | Have cancelled membership (not expired); resubscribe to same or different plan | Cancelled membership reactivated; `nextPaymentDate` unchanged from before the cancellation; role level restored; resubscription confirmation email received, quoting that date |
| AC19 | **Membership** Automated Monthly Billing (Cron) | Set membership `nextPaymentDate` to past date; trigger cron job (or wait for scheduled run) | Monthly **Membership** charged with saved payment method; `nextPaymentDate` updated to next month; payment intent ID stored; non-monthly memberships set to "inactive"; role levels updated correctly; payment reminders sent |
| AC20 | **Membership** Payment Reminder | Set membership `nextPaymentDate` to within 24 hours; trigger cron job (or wait for scheduled run) | Payment reminder email sent; email includes all required information |
| ---- | **Workshop:** Active Workshops, Orientations, Past Events | Go to /dashboard/workshops route and see the avaliable workshops | Workshops should be categorized as active workshops, orientations, or past events properly. Past events are determined if all days in the workshop have past while active ones have at least one date in the future | `NA` | `11/17/2025`
| ---- | **Workshop:** Add Workshop Button | Go to /dashboard/workshops and click Add Workshop (should show up) and type the URL as a admin and user | Workshops can only be added by admins and no one else | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Edit Workshop Button | Go to /dashboard/workshops and click Edit Workshop (should show up) on a card and type the URL as a admin and user | Workshops can only be edited by admins and no one else | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Delete Workshop Button | Go to /dashboard/workshops and click Delete Workshop (should show up) on a card | Workshops can only be deleted by admins and no one else | `NA` | `11/17/2025`
| ---- | **Workshop Details:** Single Occurrence Workshop Dates | Go to workshop details | All dates created by workshop should show up and register individually | `NA` | `11/17/2025`
| ---- | **Workshop Details:** Multi-day Workshop Dates | Go to workshop details | All dates created by workshop should show up and register together | `NA` | `11/17/2025`
| ---- | **Workshop Details:** Single Occurrence Registration Cutoff | Go to workshop details, then try pasting `/dashboard/payment/:workshopId/:occurrenceId` and `/dashboard/payment/:workshopId/:occurrenceId/:variationId` for a date inside the cutoff window | Dates within the cutoff window do not allow registration, and typing either URL redirects to the role dashboard. Covered by `tests/routes/dashboard/payment.cutoff.test.ts` | `tests/routes/dashboard/payment.cutoff.test.ts` | `08/23/2026`
| ---- | **Workshop Details:** Multi-day Occurrence Registration Cutoff | Go to workshop details, then try pasting `/dashboard/payment/:workshopId/connect/:connectId` and the `/:variationId` form | When the first date of the series is inside the cutoff window, registration is refused and both URLs redirect. Covered by `tests/routes/dashboard/payment.cutoff.test.ts`; not re-driven in a browser since the fix | `tests/routes/dashboard/payment.cutoff.test.ts` | `TODO/TOFIX`
| ---- | **Workshop Details:** Single Occurrence Active Dates | Go to workshop details | All dates that are in the future and greater than the cut off date should be active (allowed for users to register) | `NA` | `11/17/2025`
| ---- | **Workshop Details:** Multi-day Occurrence Active Dates | Go to workshop details | The first workshop date in the multi-day workshop that ius in the future and greater than the cut off date should be active (allowed for users to register) | `NA` | `11/17/2025`
| ---- | **Workshop Details:** Single Occurrence Past Dates | Go to workshop details | All dates that are in the past and should not be registerable, even when putting in the URL | `NA` | `11/17/2025`
| ---- | **Workshop Details:** Multi-day Occurrence Past Dates | Go to workshop details | The first date in the multi day workshop if is in the past should not be registerable, even when putting in the URL| `NA` | `11/17/2025`
| ---- | **Workshop Details:** Single Occurrence Cancelled Dates | Go to workshop details | All dates that are cancelled and should not be registerable, even when putting in the URL | `NA` | `11/17/2025`
| ---- | **Workshop Details:** Multi-day Occurrence Cancelled Dates | Go to workshop details | When multi-day workshop is cancelled, users cannot register for the workshop, even when putting in the URL | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Cancel Single Occurrence | Go to edit workshop | If users registered > 0 in that occurrence, then that occurrence can only be cancelled and moved to cancelled tab and status set to cancelled in database | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Delete Single Occurrence Occurrence | Go to edit workshop | If no user registered in that occurrence, then that occurrence can only be deleted | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Cancel Multi-day Occurrence | Go to edit workshop | If users registered > 0 in the multi-day workshop, then all the occurrences can only be cancelled and moved to cancelled tab and status set to cancelled in database and you may not add new dates for multi-day workshop | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Delete Multi-day Occurrence | Go to edit workshop | If no users registered in the multi-day workshop, then all the occurrences can only be deleted and you may add new dates to change the dates for multi-day workshop | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Add Workshop Dates Multi-day | Go to edit workshop | If no users registered in the multi-day workshop, then you can add occurrences to the multi-day workshop. If users registered, then you cannot add dates anymore in multi-day workshop | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Add Workshop Dates Single Occurrence | Go to edit workshop | If no users registered or has users registered in the single occurrence workshop, then you can add occurrences to the regular workshop | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Edit Workshop Date Multi-day | Go to edit workshop | If users registered in the multi-day workshop, then you cannot edit any of the occurrences | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop Edit Workshop Date Single Occurrence | Go to edit workshop | If users registered in single occurrence workshop (regular workshop), then you cannot edit that occurrence in which has a user registered | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Edit Workshop to 0 Occurrences for both Multi-day and Single Occurrence | Go to edit workshop| If a admin deletes all workshop dates (and there are none in the past or cancelled tabs), then that workshop should not be able to update until a proper date is added | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Admin Add Workshop Required Fields | Go to add workshop | When admin wants to create a workshop, everything that is necessary should be required and fail to create a workshop if those fields not provided (name, price, location, capacity, description, at least one occurrence) | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop Price Field | Go to add workshop | If not price variation not selected, price cannot be less than 0. If price variation selected, price input is -1 but price determined off variation price | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop Workshop Type | Go to add workshop | If workshop type is orientation, the workshop will have type orientation in the backend. If workshop type is workshop, the workshop will have type workshop in the backend, | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop Workshop Image | Go to add workshop | Admins can choose to add an image to a workshop. If added, it should howcase in the workshop card | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add/Edit Workshop Workshop Image Size | Go to add/edit workshop | Admins can choose to add an image to a workshop. If added, it should be maximum 5 MB | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Admin Add/Edit Workshop Workshop Append Weekly Dates | Go to add/edit workshop | You can append weekly dates when selecting the append weekly dates button | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add/Edit Workshop Workshop Append Monthly Dates | Go to add/edit workshop | You can append monthly dates when selecting the append monthly dates button | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop User Equipment Booking Conflicts | Go to add workshop | When adding a workshop date and selecting an equipment, it should cause an error creating a workshop when the workshop times are overlapped with a user, across all equipments selected | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop Workshop Equipment Booking Conflicts | Go to add workshop | When adding a workshop date and selecting an equipment, it should cause an error creating a workshop when the workshop times are overlapped with another equipment booking caused by a workshop, across all equipments selected | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add/Edit Workshop Workshop Time Equipment Booking | Go to add/edit workshop | When adding workshop dates, the equipment booking should be by that workshop for all dates across all equipments selected | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add/Edit Workshop Equipment Booking Timing UI | Go to add/edit workshop | When selecting equpments, it should show the grid for all equipments selected and all the current booking for each equipment respectively | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop Add and Remove Equipment Booking | Go to add workshop | You should be able to select any equipment and be able to remove equipments selected for the workshop | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add/Edit Workshop Equipment Booking Legend | Go to add/edit workshop | The legend for the equipment viewer should correspond to the correct type of booking that is showcased in the equipment avaliability grid | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add/Edit Workshop Equipment Booking Visibility Days | Go to add/edit workshop | The visibility days for the equipment booking should reflect in the grid and shows corresponding avaliable booking times for the respective equipment | `NA` | `11/17/2025`
| ---- | **Workshop:** Workshop Card Show More | Go to dashboard of respective user role | If the description of a workshop is long enough (299 characters), it should show a Show More button that redirects them to the workshop details page | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop Add Avaliable Equipments | Go to add workshop | When trying to add equipments for the workshop, the equipment must be set as avaliable | `NA` | `11/17/2025`
| ---- | **Workshop:** Admin Add Workshop Add Price Variation Required Fields | Go to add workshop and add price variation | When trying to add price variation, errors will show up and not allow to create workshop  | `NA` | `11/18/2025`
| ---- | **Workshop:** Admin Add Workshop Delete Price Variation Required Fields | Go to add workshop and add price variation | When trying to delete price variation, you are able to do so, with price variation fields populated or not | `NA` | `11/18/2025`
| ---- | **Workshop:** Admin Add Workshop Disable Price Variation Required Fields | Go to add workshop and add/disable price variation | When trying to create a workshop, you may uncheck or check the Add Workshop Price Variations checkbox to enable price variations for this workshop or not | `NA` | `11/18/2025`
| ---- | **Workshop:** Admin Workshop Main Price Field When Selectin Price Variations | Go to add/edit workshop and add/disable price variation | When checking Add Workshop Price Variations, the main price field should be -1 in the frontend and backend and non-zero if unchecked | `NA` | `11/18/2025`
| ---- | **Workshop:** Admin Add Workshop Price Variation Sum of All Pricing Option Capacities | Go to add workshop and add/disable price variation | When checking Add Workshop Price Variations and adding price variations: sum of all pricing option capacities cannot exceed the total workshop capacity | `NA` | `11/18/2025`
| ---- | **Workshop:** Workshop Price Variation Standard Selection | Go to add/edit workshop | When adding price variations, the first variation added should be the standard selection in the workshop details | `NA` | `11/18/2025`
| ---- | **Workshop:** Admin Edit Workshop Edit Required Fields | Go to edit workshop | When editing the workshop, editing required fields will change the workshop fields properly. Deleting any required fields and not filling in required information should throw an error | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Admin Edit Workshop Workshop Image | Go to edit workshop | When editing the workshop, if an image was added, the image should show up there. The image should also to be able to be replaced and removed | `NA` | `11/19/2025`
| ---- | **Workshop:** Workshop Card Image | Go to dashboard | When a workshop is added that has a workshop image, it should show that image, otherwise it will show the default image | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Multi-day Workshop Checkbox | Go to edit workshop | When an admin adds a workshop that is multi-day and an admin wants to edit it, they cannot uncheck it to make it not multi-day anymore. When an admin adds a workshop that is not multi-day and an admin wants to edit it, they cannot heck it to make it multi-day | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Delete Price Variation | Go to edit workshop | You can only delete a price variation if  one is registered in it and that deleted price variation should not show up in workshop details | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Add Price Variation | Go to edit workshop | You can add a price variation in edit workshop and that added price variation should not show up in workshop details | `NA` | `11/19/2025`
| ---- | **Workshop:** Workshop Card Price | Go to dashboard | If a workshop is not a price variation, there should showcase a single price. If it has a price variation, the price should show in format: "$lowestPriceVariation-$highestPriceVariation" | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Cancel Price Variation | Go to edit workshop | You can only cancel a price variation if a user is registered in it and it should show up as cancelled in the workshop details and it should also show up in the Price Variations in the edit workshop route of the cancelled price variations done by the admin | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Price Variation User Registration Count for Regular and Multi-day Workshop | Go to edit workshop | In a workshop price variation, when a user registers for it, it should up the correct number of users. This case should be considered for regular and multi-day workshops | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Cancelled Price Variation Registration Email | Go to edit workshop | When an admin cancels a price variation, you need to send an email to all the people registered in that variation to notify them | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Admin Edit Workshop Cancelled Price Variation Registration Into Workshop Cancelled Events | Go to edit workshop | When an admin cancels a price variation, you need to put all these users who got cancelled in Workshop Cancelled Events to process refunds | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Admin Edit Workshop Price Variation Prices | Go to edit workshop | In a workshop price variation, the prices cannot be modified, whenever there are users registered or not | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Price Variation Required Fields | Go to edit workshop | Changing any value of required fields for price variation should reflect in the price variation details shown in workshop details | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Prerequisites | Go to edit workshop | If no prereqs added, then it should not show. If prereqs were added, it should show up. You are not able to modify anything related to prereqs | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Remove Equipment | Go to edit workshop | You may remove equipments that have been booked because of the workshop time(s) and that should free up those time slots once removed | `NA` | `TODO/TOFIX`
| ---- | **Workshop:** Admin Edit Workshop Add Equipment | Go to edit workshop | You may add equipments that will be booked because of the workshop times and the equipments added will book those time slots if avaliable | `NA` | `11/19/2025`
| ---- | **Workshop:** Admin Edit Workshop Equipment Conflict Check | Go to edit workshop | Anytime you add a equipment to be reserved by the workshop time(s), it will check properly if it will conflict with any bookings made by users or other workshops | `NA` | `TODO/TOFIX`
| ---- | **Workshop Details:** Workshop Single Occurrence Registration With No Price Variation | Go workshop details | When a user registers for a regular workshop for a particular date, it should say "Registered" in green. A ⋮ icon (the 3 vertical dots) appears in the top-right corner of the date card — clicking it shows a "Cancel Registration" option with a two-step confirmation. If they cancel, it should show up in Cancelled Events tab in admin settings with proper fields (Price Variation as NA) | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop Single Occurrence Registration With Price Variation | Go workshop details | When a user registers for a regular workshop for a particular date, it should say "Registered" in green — hovering over the badge shows the selected pricing option name and price. A ⋮ icon (the 3 vertical dots) appears in the top-right corner of the date card for cancellation. If they cancel their registration, it should show up in Cancelled Events tab in admin settings with proper fields (Price Variation as not NA) | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop Multi-day Registration With No Price Variation | Go workshop details | When a user registers for a multi-day workshop, it should say "Registered (Entire Workshop)" in green. A ⋮ icon (the 3 vertical dots) appears next to the registration count in the dates section header — clicking it shows a "Cancel Entire Workshop Registration" option with a two-step confirmation. If they cancel their registration, it should show up in Cancelled Events tab in admin settings with proper fields (Price Variation as NA and Workshop Time(s) says Multi-Day Workshop Connect ID: # where # a number and Multi-Day Workshop links you to the workshop details for the multi-day workshop) | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop Multi-day Registration With Price Variation | Go workshop details | When a user registers for a multi-day workshop, it should say "Registered (Entire Workshop)" in green — hovering over the badge shows the selected pricing option and price. A ⋮ icon (the 3 vertical dots) appears next to the registration count in the dates section header for cancellation. If they cancel their registration, it should show up in Cancelled Events tab in admin settings with proper fields (Price Variation as not NA and Workshop Time(s) says Multi-Day Workshop Connect ID: # where # a number and Multi-Day Workshop links you to the workshop details for the multi-day workshop) | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop Cancelled Badge on Single Occurrence Registration With No Price Variation | Go workshop details | When a user cancels their workshop registration, a "Registration Cancelled" badge appears. Clicking it shows a "Register Again" option | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop Cancelled Badge on Multi-day Registration With No Price Variation | Go workshop details | When a user cancels their multi-day workshop registration, a "Registration Cancelled (Entire Workshop)" badge appears. Clicking it shows a "Register Again" option | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop Cancelled Badge on Single Occurrence Registration With Price Variation | Go workshop details | When a user cancels their workshop registration, a "Registration Cancelled" badge appears. Clicking it shows a "Register Again" option. Hovering also shows the pricing option name and price | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop Cancelled Badge on Multi-day Registration With Price Variation | Go workshop details | When a user cancels their multi-day workshop registration, a "Registration Cancelled (Entire Workshop)" badge appears. Clicking it shows a "Register Again" option. Hovering also shows the pricing option name and price | `NA` | `11/19/2025`
| ---- | **Workshop:** Registering for a workshop again after cancelling their registration | Go workshop details and register again after you have cancelled a registration | When a user cancels a workshop registration and then registers again, it should be under a new Stripe Payment ID and if this registration is cancelled, the cancelled event should show that new Stripe Payment ID. Works for and should test for: Workshop Single Occurrence Registration With No Price Variation, Workshop Single Occurrence Registration With Price Variation, Workshop Multi-day Registration With No Price Variation, Workshop Multi-day Registration With Price Variation | `NA` | `11/19/2025`
| ---- | **Admin Settings:** Workshop Cancelled Events | Go admin settings and cancelled events tab | Workshops that have been cancelled by the user should show up with the correct fields: Regular workshop with no price variation, | `NA` | `11/19/2025`
| ---- | **Admin Settings:** Workshop Cancelled Events Eligible for Refund | Go admin settings and cancelled events tab | A cancellation is eligible for a full refund if the cancellation date is at least 48 hours before the workshop start time (for multi-day: before the earliest session). The UI always allows cancellation regardless of timing; refund eligibility is shown in the Cancelled Events tab | `NA` | `11/19/2025`
| ---- | **Admin Settings:** Workshop Cancelled Events Resolved and Unresolved | Go admin settings and cancelled events tab | Workshop Cancelled Events that are resolved should go to the Resolved Workshop Cancelled Events and unresolved should go to Workshop Cancelled Events. These events should move depending on the Resolved checkbox | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop of type Workshop View Users | Go to workshop details | In a workshop of type workshop, the View Users should just show all users registered for that workshop (after choosing All sessions in the Session dropdown) and their result (should auto default to passed; can also be cancelled) | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Workshop of type Orientation View Users | Go to workshop details | In a workshop of type orientation, the View Users should just show all users registered for that workshop (after choosing All sessions in the Session dropdown) and their result, it should be by default pending and admins can change users to passed individually or pass all | `NA` | `11/19/2025`
| ---- | **Workshop Details:** View Users Add Attendees | Open View Users on a past or same-day session, click Add attendees, search two people, Review, then Confirm and record | Both are listed as passed with an Added by admin tag; a pending or failed registration of theirs becomes passed without the tag; a future session, or one with any day cancelled, shows the button disabled with a hint; under All sessions the button is hidden; over capacity, an earlier pass or a missing prerequisite shows an amber warning but still records; no email is sent | `tests/models/admin-attendees.test.ts` | `Not yet`
| ---- | **Workshop Details:** View Users Remove Admin-Added Attendee | On a row tagged Added by admin, open the kebab menu and choose Remove (added by mistake) | The row disappears and the member's role level is recomputed; rows a member registered for themselves still show Cancel Registration instead | `tests/models/admin-attendees.test.ts` | `Not yet`
| ---- | **Workshop Details:** Duplicate Workshop | Go to workshop details | When duplicating the workshop, it can only duplicate if the workshop is Multi-day and it copies absoutely everything except Workshop Dates | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Offer Again Workshop | Go to workshop details | Offer again only works for regular workshop. Offering a new workshop offering will not show any past dates from the past offering and in the edit workshop page, it will show the new offer number and adding any more dates in that edit workshop page will be of that new offer. In the workshop details page, it will still show any active days in the past offering. In the offer again page, it will the Most Recent Workshop Dates (Reference) section should show all dates from the most recent offering | `NA` | `11/19/2025`
| ---- | **Workshop Details:** Regular Workshop and Multi-day Workshop with and without Price Variations UI | Go to workshop details | The UI for workshop details should reflect if it is dependent on if it is a regular workshop or multi-day workshop and if it has or does not have a workshop price variation | `NA` | `11/19/2025`
| AC21 | **Workshop** Prerequisites | Create workshop with prerequisites; attempt registration without completing prerequisites; complete prerequisite workshop; attempt registration again | Registration blocked initially; error message displayed; registration allowed after completing prerequisites |
| ---- | **Workshop**: Admin Add Workshop Active Prerequisites | Go to add workshop | Workshops can only have prerequisites that are ACTIVE workshops of type orientation | `NA` | `11/17/2025`
| ---- | **Workshops:** Route UI Showcase for Users and Guests (/dashboard/workshops) | Go to workshop card view | No add workshop button and cannot access dashboard/addworkshop route. No edit or delete workshop buttons and cannot access those routes on the workshop card or through URL. Can see default workshop picture unless otherwise has an image | `NA` | `11/19/2025`
| ---- | **Workshop:** Route UI Showcase for Admins (/dashboard/workshops or /dashboard/admin) | Go to workshop card view | Can access add workshop button and can access dashboard/addworkshop route. Has edit or delete add workshop buttons on each workshop card. Can see default workshop picture unless otherwise has an image | `NA` | `11/19/2025`
| AC22 | **Workshop** Capacity | Create workshop with capacity limit (e.g., 10 spots); register 10 users; attempt registration as 11th user | Registration blocked; capacity error message displayed |
| AC23 | **Workshop** Single Occurrence Registration | Browse workshops in `/dashboard/workshops`; select workshop with single occurrence; complete registration and payment | Registration created in `UserWorkshop`; confirmation email received with workshop details, date/time, ICS attachment, Google Calendar link; redirect to `/dashboard/myworkshops` |
| AC24 | Multi-Day **Workshop** Registration | Browse workshops; select multi-day workshop (has `connectId`); review all sessions; complete registration and payment (single payment) | Multiple registrations created (one per occurrence); all registrations share same payment intent ID; confirmation email received with all session dates/times, multi-event ICS attachment, per-session Google Calendar links |
| AC25 | **Workshop** Price Variation | Create workshop with price variations (e.g., student, early bird); select price variation during registration; complete registration | Selected variation price applied to payment; variation name and description included in confirmation email |
| AC26 | **Workshop** Refund | Register for workshop; cancel workshop registration from `/dashboard/myworkshops` | Stripe refund processed; registration record deleted; cancellation confirmation email received; refund appears in Stripe dashboard |
| ---- | **Workshop** Edit Dates — start edit leaves other sessions alone | Open a multi-day workshop whose sessions are longer than 2 hours (seed: "Workshop — Multi-Day", 10:00–14:00); change the first row's start date to a day after the others; then change the start time on whichever row is now at the top | The list re-sorts and the edited session moves; every session the admin did not touch keeps its original start and end; the touched row keeps its end time so the duration changes only by what the admin actually edited; no session is silently reduced to 2 hours | `tests/utils/occurrences.test.ts` | `26/08/2026`
| ---- | **Workshop** Edit Dates — moving a session to another day | Change only a row's start date | End date and time are unchanged, so the end now sits before the start; the row is outlined red with "This session ends before it starts"; correcting the end date clears the warning and preserves the original duration | `tests/utils/occurrences.test.ts` | `26/08/2026`
| ---- | **Workshop** Edit Dates — new row gating | Click "+ Add Date"; then set the new row's start date; then pick an end time without touching the end date | End date and end time are disabled until a start is set; once set they become editable and no end is filled in automatically; picking an end time fills the end date with the start's day at the chosen time | `NA` | `26/08/2026`
| ---- | **Workshop** Edit Dates — append weekly/monthly preserves duration | Pick "Append weekly dates"; set the first occurrence to a span longer than 2 hours; change the start date; correct the end; set repetitions to 3 and append | Changing the start leaves the end time alone (flagged red if it now precedes the start); the appended sessions all carry the template's duration, not 2 hours; appending is refused while the template's end is not after its start | `NA` | `26/08/2026`
| ---- | **Workshop** Edit Dates — save blocked on an inverted range | Leave a row with its end before its start and submit on Add Workshop, Edit Workshop, and Offer Again | Submit is blocked on all three pages with "End date must be later than start date"; nothing is written to the database | `tests/schemas/workshop-occurrence-dates.test.ts` | `26/08/2026`
| ---- | **Workshop** Edit Dates — every workshop kind | Repeat the start-date edit on each of: workshop and orientation, single-day and multi-day, with and without price variations (seed workshops #7–#14 by name) | The end never moves on its own in any of the eight combinations; a row whose occurrence has registrations is locked entirely and cannot be edited at all | `tests/schemas/workshop-occurrence-dates.test.ts` | `26/08/2026`
| ---- | **Workshop** Edit Dates — mobile | Narrow the browser to a phone-width viewport on any workshop date editor | Each row stacks so start date/time sit on one line and end date/time below; the page does not scroll sideways; the red outlines and warning text stay readable | `NA` | `26/08/2026`
| AC27 | **Equipment** Role Level Restriction | Login as Level 2 user; attempt to book equipment requiring Level 3+; upgrade to Level 3 (via membership); attempt booking again | Booking blocked initially; error message displayed; booking allowed after upgrade |
| AC28 | **Equipment** Prerequisites | Create equipment with prerequisite workshops; attempt booking without completing prerequisites; complete prerequisite workshop; attempt booking again | Booking blocked initially; error message displayed; booking allowed after completing prerequisites |
| AC29 | **Equipment** Slot Availability | Navigate to equipment booking grid; select available time slot; complete booking and payment; attempt to book same slot as another user | Booking created; slot marked as booked; booking blocked for same slot (slot unavailable) |
| AC30 | **Equipment** Bulk Booking | Navigate to equipment booking grid; select multiple time slots; verify total price; complete payment for total amount | Total price calculated (price per slot × slot count + GST); multiple booking records created; all bookings share same payment intent ID; all slots marked as booked; bulk confirmation email received with all slot times |
| AC31 | **Equipment** Refund Eligibility | Book equipment slot more than 2 days in advance; cancel booking; book equipment slot less than 2 days in advance; cancel booking | Cancellation record created with `eligibleForRefund: true` for first case; `eligibleForRefund: false` for second case |
| AC32 | **Equipment** Refund | Book eligible equipment slot; cancel booking | Stripe refund processed; slot marked as available; booking record deleted; cancellation confirmation email received |
| AC33 | **Equipment** Partial Cancellation | Book multiple equipment slots in bulk; cancel individual slots from bulk booking | Refund calculated proportionally; remaining slots remain booked; cancellation record created for cancelled slots only |
| ---- | **Equipments:** Route UI Showcase for Users and Guests | Go to the equipment card view | No add equipment button and cannot access dashboard/addequipments route. No edit or delete equipment buttons. Unable to access unavaliable equipments with proper UI. Can see default equipment picture unless otherwise has an image | `NA` | `11/25/2025`
| ---- | **Equipments:** Route UI Showcase for Admins | Go to the equipment card view | Can access equipment button and can access dashboard/addequipments route. Has edit or delete equipment buttons on each equipment card. Has unavaliable equipments UI but can still go to the equpment details route by press on the View Equipment (Admin) button. Can see default equipment picture unless otherwise has an image | `NA` | `11/25/2025`
| ---- | **Equipments:** Equipment Details and Equipment Booking Routing for Unavaliable Equipment | Go to equipment details and equipment booking page | ~~If equipment unavaliable, users and guests should not be able to access dashboard/equipmentbooking/:id or dashboard/equipments/:id (even by typing URL)~~ |  `NA` | `TODO/TOFIX`
| ---- | **Equipments:** Add Equipment Required Fields | Go to add equipment | When trying to create equipments, all required fields need to be filled within its proper domain (Has name, has price >= 0, has description, has an avaliability). Otherwise, show form errrors |  `NA` | `TODO/TOFIX`
| ---- | **Equipments:** Add/Edit Equipment Equipment Image | Go to add/edit equipment | When trying to upload an image > 5 MB, it should throw an error that the file is too big and throw in error |  `NA` | `TODO/TOFIX`
| ---- | **Equipments:** Add Equipment Workshop Prerequisites | Go to add equipment | You are only able to add ACTIVE orientations as a prereq for booking the equipment |  `NA` | `111/25/2025`
| ---- | **Equipment Details:** Equipment Workshop Prerequisites | Go to equipment details | If the user has not completed the workshop prereqs, they should not be able to book that equipment |  `NA` | `11/25/2025`
| ---- | **Equipments:** Edit Equipment Required Fields | Go to edit equipment | When trying to edit the required fields of an equipment, editing it into a changed value will update the equipment. If a required field is edited into empty, update equipment should not work |  `NA` | `TODO/TOFIX`
| ---- | **Equipments:** Edit Equipment Equipment Image | Go to edit equipment | You are able to add/edit/remove images in Equipments |  `NA` | `11/25/2025`
| ---- | **Equipments:** Edit Equipment Equipment Workshop Prerequisities | Go to edit equipment | You should be able to modify the ACTIVE orientations that are already in place in the equipment from Add Equipment |  `NA` | `TODO/TOFIX`
| AC34 | GST Calculation | Make payment for workshop, equipment, or membership; check Stripe dashboard | GST percentage retrieved from admin settings; GST amount calculated correctly; total amount includes GST; GST metadata stored in Stripe payment intent |
| AC35 | **Quick Checkout** (Saved Card) | Have saved payment method; select "Use Saved Card" option during checkout; complete quick checkout | Payment processed automatically; no redirect to Stripe Checkout; payment successful |
| AC36 | **Stripe Checkout Session** | Do not have saved payment method (or choose new payment); initiate checkout; complete payment on Stripe | Redirect to Stripe Checkout; redirect to success page; payment successful; session metadata correct |
| AC37 | **Profile:** Payment Method Storage | Add payment method during checkout; complete payment; view payment information in dashboard | Stripe customer created; payment method attached to customer; payment method set as default; payment method details stored in `UserPaymentInformation`; card details displayed correctly |
| AC38 | **Workshop** Confirmation Email | Register for workshop | Confirmation email received; email contains workshop name, date/time, location, pricing, ICS calendar attachment (downloadable), Google Calendar links (clickable) |
| AC39 | **Equipment** Confirmation Email | Book equipment | Confirmation email received; email contains equipment name, time slot(s), price |  `NA` | `11/25/2025`
| AC40 | **Membership** Confirmation Email | Subscribe to membership | Confirmation email received; email contains plan title, description, price (with GST breakdown), billing cycle, next billing date (for monthly), features list, access hours, payment method reminder (if needed) |
| AC41 | **Membership** Payment Reminder Email | Set membership due for charge within 24 hours; trigger cron job or wait for scheduled run | Payment reminder email received; email contains plan title, next payment date, amount due (with GST), payment method reminder (if needed) | `NA` | `11/25/2025`
| AC42 | **GST** Percentage Setting | Login as admin; navigate to admin settings; update GST percentage; save settings; make a payment | New GST percentage applied; GST metadata in Stripe payment intent |
| AC43 | **Workshop** Visibility Days | Login as admin; set workshop visibility days (e.g., 30 days); create workshop with occurrence beyond visibility window; login as user; create workshop with occurrence within visibility window | Workshop not visible if beyond window; workshop visible if within window |
| AC44 | Equipment Visibility Days | Login as admin; set equipment visibility days (e.g., 14 days); create equipment slots beyond visibility window; login as user; create equipment slots within visibility window | Slots not visible in booking grid if beyond window; slots visible if within window |
| AC45 | Google Calendar Connection | Login as admin; navigate to Google Calendar settings; click "Connect Google Calendar"; complete OAuth flow; select target calendar; create/update/delete workshop occurrence | Event created in Google Calendar; event updated in Google Calendar; event deleted from Google Calendar |
| AC46 | Membership Revocation (Admin) | Login as admin; navigate to user management; select user and click "Revoke Membership"; enter custom revocation message; confirm revocation | Revocation alert shown on user's memberships page; user receives revocation email with reason and timestamp; all user memberships show "revoked" status; revocation reason and date visible in admin user list |
| AC47 | Revoked User Subscription Block | Login as revoked user; navigate to memberships page | Prominent alert displayed at top explaining membership access revoked; subscribe buttons on all membership cards disabled with tooltip; redirect to memberships page if attempting to access membership details or payment |
| AC48 | Membership Unrevocation (Admin) | Login as admin; navigate to user management; select revoked user and click "Unrevoke Membership"; confirm unrevocation | Unrevocation alert shown; user receives unrevocation email; user can now subscribe to new memberships; no historical memberships are retroactively reactivated |
| AC49 | **Brivo** Door Access Provisioning (Level 4 member) | Login as admin; ensure user has active membership with `needAdminPermission` plan; set user's `allowLevel4` flag to true; verify user role level is 4; check Brivo integration is configured; navigate to admin settings and verify user's Brivo sync status | User's `brivoPersonId` populated in database; user assigned to Brivo access groups (check Brivo dashboard); mobile pass invitation sent to user email; `brivoMobilePassId` stored in access card; `brivoLastSyncedAt` timestamp recorded (note: local ESP32 card `permissions` are **not** touched — the door-permission sync is deliberately disabled); sync status shows "Provisioned" in admin settings | `N/A` | `11/29/2025` |
| AC50 | **Brivo** Door Access Revocation (membership cancellation) | Have Level 4 user with active membership and Brivo access provisioned; cancel user's membership; check admin settings for user's Brivo sync status; verify in Brivo dashboard | User removed from Brivo access groups (check Brivo dashboard); mobile pass revoked in Brivo; `brivoMobilePassId` cleared from access cards (local ESP32 card `permissions` are left untouched — they are admin-managed); `brivoLastSyncedAt` timestamp updated; sync status updated in admin settings | `N/A` | `11/29/2025` |
| AC51 | **Brivo** Webhook Event Processing | Configure Brivo webhook subscription pointing to `/brivo/callback`; set `BRIVO_WEBHOOK_SECRET` environment variable; use Brivo credential (mobile pass or card) at door/equipment; check application logs; query `AccessLog` table | Webhook request received and signature verified; access event logged in `AccessLog` table with correct card ID, user ID, equipment name, and state (enter/exit/denied); response sent to Brivo with status "ok"; no errors in application logs | `N/A` | `N/A` |
| AC52 | **Brivo** Admin Configuration | Login as admin; navigate to admin settings; scroll to "Brivo Access Control" section; verify integration status; select Brivo access group from dropdown; save settings; create/delete webhook subscription | Integration status shows "✓ Brivo API Connected" if credentials configured; access group dropdown populated with available Brivo groups; selected group ID saved to `brivo_access_group_level4` setting; webhook subscription created/deleted successfully; webhook URL shows `/brivo/callback` | `N/A` | `11/29/2025` |
| AC53 | **Brivo** Sync Error Handling | Configure Brivo with invalid credentials or simulate API failure; attempt to provision user with Level 4 access; check admin settings for user's sync status; click "Retry Sync" button | Sync error message stored in `brivoSyncError` field; error badge displayed in admin user list; error details shown in sync status dialog; retry button triggers new sync attempt; if retry succeeds, error cleared and status updated | `N/A` | `11/29/2025` |
| AC54 | **Brivo** Access Event Logging | Use Brivo credential at door; check access logs in admin settings or database; verify event details | Access event appears in `AccessLog` table with: correct `accessCardId`, `userId` (if card linked), `equipment` name (door or equipment name), `state` (enter/exit/denied), `createdAt` timestamp; event visible in access logs UI if implemented | `N/A` | `N/A` |
| AC44 | **Equipment** Bookings Visibility Days | Login as admin; set equipment visibility days (e.g., 14 days); create equipment slots beyond visibility window; login as user; create equipment slots within visibility window | Slots not visible in booking grid if beyond window; slots visible if within window | `NA` | `11/25/2025`
| AC45 | **Google Calendar** Connection | Login as admin; navigate to Google Calendar settings; click "Connect Google Calendar"; complete OAuth flow; select target calendar; create/update/delete workshop occurrence | Event created in Google Calendar; event updated in Google Calendar; event deleted from Google Calendar |
| AC46 | **Membership** Revocation (Admin) | Login as admin; navigate to user management; select user and click "Revoke Membership"; enter custom revocation message; confirm revocation | Revocation alert shown on user's memberships page; user receives revocation email with reason and timestamp; all user memberships show "revoked" status; revocation reason and date visible in admin user list | `NA` | `11/25/2025`
| AC47 | **Membership** Revoked User Subscription Block | Login as revoked user; navigate to memberships page | Prominent alert displayed at top explaining membership access revoked; subscribe buttons on all membership cards disabled with tooltip; redirect to memberships page if attempting to access membership details or payment | `NA` | `11/25/2025`
| AC48 | **Membership** Unrevocation (Admin) | Login as admin; navigate to user management; select revoked user and click "Unrevoke Membership"; confirm unrevocation | Unrevocation alert shown; user receives unrevocation email; user can now subscribe to new memberships; no historical memberships are retroactively reactivated | `NA` | `11/25/2025`
| ---- | **Events:** Regular Workshop/Orientation No Price Variation Occurrence Showcase in Google Calendar | Go to /dashboard/events | Occurrences of regular workshop with no price variation should show up the events Google Calendar. It should say the Name, Location, Description, Price, Type, Capacity, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Multi-day Workshop/Orientation No Price Variation Occurrence Showcase in Google Calendar | Go to /dashboard/events | Occurrences of multi-day workshop with no price variation should show up the events Google Calendar. It should say the Name, Location, Description, Price, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Regular Workshop/Orientation With Price Variation Occurrence Showcase in Google Calendar | Go to /dashboard/events | Occurrences of regular workshop with price variation should show up the events Google Calendar. It should say the Name, Location, Description, Pricing Options, Type, Capacity, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Multi-day Workshop/Orientation With Price Variation Occurrence Showcase in Google Calendar | Go to /dashboard/events | Occurrences of multi-day workshop with price variation should show up the events Google Calendar. It should say the Name, Location, Description, Pricing Options, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Edit Regular Workshop/Orientation No Price Variation Required Fields Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin has edited the required fields (name, price, location, capacity, description) of a regular workshop with no price variation, the occurrences in the Google Calendar should show the edited Name, Location, Description, Price, Type, Capacity, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Edit Multi-day Workshop/Orientation No Price Variation Required Fields Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin has edited the required fields (name, price, location, capacity, description) of a multi-day workshop with no price variation, the occurrences in the Google Calendar should show the edited Name, Location, Description, Price, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Edit Regular Workshop/Orientation With Price Variation Required Fields Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin has edited the required fields (name, variation name/capacity/description, location, capacity, description) of a regular workshop with price variation, the occurrences in the Google Calendar should show the edited Name, Location, Description, Pricing Options, Type, Capacity, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Edit Multi-day Workshop/Orientation With Price Variation Required Fields Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin has edited the required fields (name, variation name/capacity/description, location, capacity, description) of a regular workshop with price variation, the occurrences in the Google Calendar should show the edited Name, Location, Description, Pricing Options, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Add Occurrence to Regular Workshop/Orientation No Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin adds an occurrence, that new occurrence should show up on the calender with Name, Location, Description, Price, Type, Capacity, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Delete Occurrence to Regular Workshop/Orientation No Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin deletes an occurrence, that deleted occurrence should not show up anymore | `NA` | `11/27/2025`
| ---- | **Events:** Add Occurrence to Multi-day Workshop/Orientation No Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin adds an occurrence, that new occurrence should show up on the calender with Name, Location, Description, Price, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `TODO/TOFIX`
| ---- | **Events:** Delete All Occurrences to Multi-day Workshop/Orientation No Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin deletes all occurrences, the deleted occurrences should not show up anymore (if no one has registered since you cannot add dates anymore if a user has registered) but you must add at least one occurrence or more and those occurrence added will show on the calendar with Name, Location, Description, Price, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `TODO/TOFIX`
| ---- | **Events:** Add Occurrence to Regular Workshop/Orientation With Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin adds an occurrence, that new occurrence should show up on the calendar with Name, Location, Description, Pricing Options, Type, Capacity, Register Link (in localhost or prod website) | `NA` | `11/27/2025`
| ---- | **Events:** Delete Occurrence to Regular Workshop/Orientation With Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin deletes an occurrence, that deleted occurrence should not show up anymore | `NA` | `11/27/2025`
| ---- | **Events:** Add Occurrence to Multi-day Workshop/Orientation With Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin adds an occurrence, that new occurrence should show up on the calender with Name, Location, Description, Pricing Options, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `TODO/TOFIX`
| ---- | **Events:** Delete All Occurrences to Multi-day Workshop/Orientation With Price Variation; Occurrence Showcase in Google Calendar | Go to edit workshop and then /dashboard/events | When admin deletes all occurrences, the deleted occurrences should not show up anymore (if no one has registered since you cannot add dates anymore if a user has registered) but you must add at least one occurrence or more and those occurrence added will show on the calendar with Name, Location, Description, Pricing Options, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website) | `NA` | `TODO/TOFIX`
| ---- | **Admin Settings:** Workshop Past Workshop Visibility | Go to admin settings | Workshops that have ALL days past the N days, where N is the value of Past Workshop Visibility will not show in the workshop past events. If at least one of the workshops are not past the N days, then it will show | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Workshop Registration Cutoffs | Go to admin settings | Be able to set the registration cutoff for workshops. For regular workshop, it is based on the individual date. For multi-day workshops, it is based on the first date in the multi-day set | `NA` | `12/05/2025`
| ---- | **Admin Settings:** User Managment Filters | Go to admin settings | Be able to filter users by admin status, role level, membership, and door access; membership options are "Active Subscription" (allowed + has active membership record), "No Subscription" (allowed + no membership record), and "Access Revoked" (revoked by admin); role level filter shows counts per level (1–4); all filters are ANDed | `NA` | `06/01/2026`
| ---- | **Admin Settings:** User Management Role Level Sort | Go to admin settings | The Role Level column should be sortable ascending/descending by clicking the column header | `NA` | `06/01/2026`
| ---- | **Admin Settings:** User Managment Filter by First or Last Name | Go to admin settings | Be able to filter users by first or last name | `NA` | `12/05/2025`
| ---- | **Admin Settings:** User Managment Filter by Toggle Columns View | Go to admin settings | Be able to toggle columns using Views | `NA` | `12/05/2025`
| ---- | **Admin Settings:** User Managment Allow Level 4 | Go to admin settings | Be able to allow level 4 for a user once they are level >= 3 | `NA` | `12/05/2025`
| ---- | **Admin Settings:** User Managment Revoke Level 4 | Go to admin settings | Be able to revoke level 4 for a user once they are level >= 3 | `NA` | `TODO/TOFIX`
| ---- | **Admin Settings:** User Managment Admin Status | Go to admin settings | Be able to make or remove admins | `NA` | `12/05/2025`
| ---- | **Admin Settings:** User Managment Membership Status | Go to admin settings | Be able to revoke a users membership and unrevoke them | `NA` | `12/05/2025`
| ---- | **Admin Settings:** User Management Record a Workshop | Go to admin settings, Users tab, click Record a workshop in a member's Orientation History cell | Orientations are listed first; only sessions whose last day is today or earlier and that have no day cancelled are offered; after Review and Confirm the entry appears in Orientation History with an Added by admin tag and the role level updates | `tests/models/admin-attendees.test.ts` | `Not yet`
| ---- | **Admin Settings:** Manage Al Volunteers | Go to admin settings | Be able to search a user by first or last name and give or revoke the user's volunteer status | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Manage Volunteer Hours Filters | Go to admin settings | Be able to fiter by user first name or last name, by status, and by filter from | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Manage Volunteer Hours Status Change | Go to admin settings | Admins can change a user's submitted volunteer hours' status | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Recently Managed Volunteer Actions Filters | Go to admin settings | Be able to fiter by user first name or last name, by status, and by filter from | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Recently Managed Volunteer Total Hours | Go to admin settings | It should show the total hours from what is currently shown in the table and differs dpeending on filter | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Recently Managed Volunteer Status History | Go to admin settings | When a user's status had some changes, you can see it in the status history column in the form of old status -> new status. If a user has an hour resubmission, then it is in the form of old status -> new status and the word Resubmission under it | `NA` | `12/05/2025`
| ---- | **Profile:** Denied Volunteer Hours | Go to profile route | When a user has at least one denied volunteer hour, that user should see a  "Notice About Denied Hours" and a checkbox called "This is a resubmission for denied hours". The denied volunteer hour can be overlapped with another volunteer hour entry that is marked as a resubmission | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Recently Managed Volunteer Status Denied Volunteer Hours | Go to admin settings | When a user submits a resubmission volunteer hour entry, the admin can check "Show resubmissions and denied hours only" which overrides the status history but filters by any denied volunteer hours and volunteer hours that are resubmission. You can tell it is a resubmission becasue the status will show the status dropdown and the word resubmission. Once checked, the admin can resolve the denied hours and choose a status for the resubmited hours | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Equipment Settings Daily Equipment Booking Limits | Go to admin settings | Users can only book a certain number of slots per day as set by the admin setting | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Equipment Settings Weekly Equipment Booking Limits | Go to admin settings | Users can only book a certain number of slots per day as set by the admin setting | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Equipment Settings Slot Limits | Go to admin settings | When editing the Daily Equipment Booking Limits or Weekly Equipment Booking Limits, the other should be disabled respectively and the logic of "Weekly limit cannot be less than daily limit" should also be working | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Equipment Settings Level 3 User Booking Hours | Go to admin settings | Admins should be able to configure when level 3 users can book equipment on each day of the week by the start hour and end hour and the closed checkbox. The equipment grid should reflect the settings of these set by the admin. The dynamic time range should be set from the earliest start hour and latest end hour. Only level 3 is affected but level 4 can still freely book regardless of the settings set | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Equipment Settings Level 4 User Booking Hours | Go to admin settings | Admins should be able to configure when level 4 users cannot book equipment (applies to all days) depending on the Unavailable Start Hour (24h) and Unavailable End Hour (24h). The equipment grid should reflect the settings of these set by the admin. The dynamic time range should be set from the earliest start hour and latest end hour. The equipment grid should reflect the settings of these set by the admin | `NA` | `12/05/2025`
| ---- | **Admin Settings:** Planned Closures for Level 3 and Level 4 Users | Go to admin settings | Admins should be able to add a planned closure and also delete one. Level 3 users cannot book during the planned closure but level 4 is able to continue booking during that time period | `NA` | `12/05/2025`
| ---- | **Admin Reports:** Workshop Reports | Go to admin reports | Admins should be able to search workshops by name and see information on the number of active sessions and past sessions. Active Workshop Dates section shoud show all active workshops and their occurrences. Past Workshop Dates should show all past workshops and their occurrences. Download CSV on both the active and past tabs should give the admin csv of the information in the table UI but now in a CSV format | `NA` | `12/05/2025`
| ---- | **Admin Reports:** Volunteer Reports | Go to admin reports | Admins should filter users by first name or last name, by status, and the from date and to date. This page should show all users with their volunteer entry date and time, hours, and status and their total hours dependign on the filters set. The Download CSV will basically give the information in the table UI into a CSV and the Download Total Hours CSV will give a csv with the info of user name, email, total hours, period start, period end. Both these CSV buttons are filter dependent | `NA` | `12/05/2025`
| ---- | **Report Issue:** Submit Issue | Go to reports | Users (admins and registered users, not guests) should be able to report any issues they would like to using the report feature. The issue title and description are required and the user should be notified through feedback if this is not provided | `NA` | `TODO/TOFIX`
| ---- | **Admin Settings:** Reported Issues | Go to admin reports | Admins be able to see reported issues and can filter by all, title or reporter ID, and newest first. They should be able to see the issue and be able to change the status for them | `NA` | `12/05/2025`
| ---- | **Server Logs** | Go to server logs | Admins (not guests or registered users) be able to see the server logs here and be able to search the logs, filter by info, warn or error, and also filter by start and end date | `NA` | `12/05/2025`
| ---- | **User:** My Workshops | Go to /dasboard/myworkshops | Users should be able to see all the workshops they are registered with the time and date | `NA` | `12/03/2025`
| ---- | **User:** My Workshops Cancel Registration | Go to /dasboard/myworkshops | If a user cancels their workshop registration, it should disappear from the page. It will only come back if they register again since they are officially registered at that point | `NA` | `TODO/TOFIX`
| ---- | **User:** My Workshops View Workshop Button | Go to /dasboard/myworkshops | When users press the View Workshop button, it should go to the workshop details page of the workshop they registered for | `NA` | `TODO/TOFIX`
| ---- | **User:** My Equipments | Go to /dasboard/myequipments | Users should be able to see all the equipments they are booked with the time and date | `NA` | `12/03/2025`
| ---- | **User:** My Equipments Cancel Registration | Go to /dasboard/myequipments | If a user cancels their equipment booking, it should disappear from the page. It will only come back if they book again | `NA` | `12/03/2025`
| ---- | **User:** My Equipments View Equipment Button | Go to /dasboard/myequipments | When users press the View Equipment button, it should go to the equipment details page of the equipment they booked | `NA` | `12/03/2025`
| ---- | **All Users:** Accessing Membership Details and Membership Payment Routes | Go to /dasboard/memberships | When users goes to this page, they should not be able to go /dashboard/memberships/:membershipPlanID if they are currently actively subscribed to that membership, if that membership route is in a state where "You can change only after your old membership billing cycle ends." and if that membership is what where they do not have enough permission, such as them not having enough permissions to being able to subscribe to level 4 memberships/ This should be the same when typing in the url for the membership page (/dashboard/payment/:membershipPlanID). This should be the same for admins, registered users, and guests. It should redirect them to /dashboard/admin, /dashboard/user and /dashboard respectively | `NA` | `TODO/TOFIX`
| ---- | **Guests:** Workshops | Go to /dasboard/workshops | When guests go into this route, they need an account to register for workshops and they are prompted for "Account required". When guests go to /dashboard/payment/:workshopId/:occurrenceId, /dashboard/payment/:workshopId/:occurrenceId/:variationId, /dashboard/payment/:workshopId/connect/:connectId/:variationId, /dashboard/payment/:workshopId/connect/:connectId, they should be redirectd to /dashboard | `NA` | `TODO/TOFIX`
| ---- | **Guests:** Equipments | Go to /dasboard/equipments | When guests go into this route, they need an account to book equipments and they are prompted for "Account required". If an equipment is unavaliable, they should not be able to go to http://localhost:5173/dashboard/equipments/:equipmentID or http://localhost:5173/dashboard/equipmentbooking/:equipmentID. It should redirect to /dashboard if they do this | `NA` | `TODO/TOFIX`
| ---- | **Guests:** Memberships | Go to /dasboard/memberships | When guests go into this route, they need an account to subscribe toa. membership and they are prompted for "Account required". For guests, they shoud not be able to go into any route like  /dashboard/memberships/:membershipPlanID and /dashboard/payment/:membershipPlanID. It should redirect them to /dashboard | `NA` | `TODO/TOFIX`
| ---- | **Admin Settings:** Security and Access | Go to /dashboard/admin/settings | Select Security and Access tab and generate an Access Token for an equipment. Now, register a Card using UUID on the same page by entering user email and permissions for the equipment whose access token was generated. Finally, try hitting `curl -X POST https://my.makerspaceyk.com/access -F "accessCardId=CARD_UUID" -F "accessToken=ACCESS_TOKEN_HERE" -F "state=enter"`. Ensure you get a success message. Now, try revoking the permission from the card and try again. Expect a failure response. | `NA` | `01/16/2025` |
| ---- | **Access Logs** | Go to /dashboard/accesslogs | Try scanning a card and ensure valid information is logged. Try the filters and make sure they work correctly. Finally, click on the `View Usage Summary` button to check if the usage durations are logged correctly. | `NA` | `01/16/2025` |

---

### Bug Fix Priority

- **High**:
  - ~~In a multi day orientation, you still have to pass individual times even though it is multi day **[ARIQ WILL DO THIS]**~~
  - ~~Orientation History confusing on if workshop is single occurrence or multi day **[ARIQ WILL DO THIS]**~~
  - ~~Disable in edit workshop the ability to uncheck and check "Add Workshop Price Variation"~~
  - ~~Workshop that are in the register cut-off phase can still be accessed and registered by typing URL: http://localhost:5173/dashboard/payment/:workshopID/:workshopOccurrenceID for single occurrence and http://localhost:5173/dashboard/payment/:workshopID/connect/:connectID for multi-day workshops~~
    - The original fix covered only the two URL shapes named above. The price-variation form `/dashboard/payment/:workshopId/:occurrenceId/:variationId` was missed and stayed bypassable until it was fixed later. All four workshop branches of the `payment.tsx` loader now call `isPastRegistrationCutoff`, and `resolveWorkshopPurchase()` in `app/models/payment.server.ts` checks it again before any charge, so Stripe Checkout and Quick Checkout cannot bypass it either. `tests/routes/dashboard/payment.cutoff.test.ts` covers every shape so a future branch cannot silently skip it
  - ~~Need to notify users via email for users registered in a price variation if it has cancelled by the admin (need to handle for multi-day and regular workshops)~~
  - ~~People whos workshop registration in a price variation got cancelled should go into Workshop Cancelled Events to process refunds (need to handle for multi-day and regular workshops)~~
  - ~~When having a workshop that books equipments during its workshop occurrence times slots, editing the workshop and removing that equipment and pressing Update Workshop button, it does not remove the equipment from the workshop at all and in turn, does not free up the time slot (this for some reason only if you have a workshop for example with equipment Lazer Cutter and then you want to remove Lazer Cutter; the equipment will not be removed and so the slots do not free up. But if you have like Lazer Cutter and CNC Milling equipment and you remove CNC Milling, it will remove properly. Maybe it only does that if you are going from a workshop that books equipment to one that doesn't anymore after editing)~~
  - ~~Right now, users are eligible for refund if they refund 48 hours or more before the workshop start date (the individual times for regular workshops, and the first day in the multi-day workshop if it is multi-day). Make it so that they are eligible for refund if they cancelled within 48 hours of their registration instead~~
  - ~~When people used to have an membership but it is now inactive, sometimes, they cannot subscribe to another because it says "You can change only after your old membership billing cycle ends." An example of when this can happen is when it is Nov 21st for example but in the db in UserMembership, startDate is 2025-11-12 03:35:51.909 and nextPaymentDate is 2025-12-12 03:35:51.909 and it is status inactive~~
  - ~~Disable the ability to edit equipment prereqs after creating them (in edit equipment)~~
  - ~~If equipment unavaliable, users and guests should not be able to access dashboard/equipmentbooking/:id or dashboard/equipments/:id (even by typing URL)~~
  - ~~You should not be able to edit the workshop prereqs of an equipment in edit equipment. The workshop prereqs you add after adding an equipment should be final. Change this~~
  - ~~When it is time to charge the user for membership billing, monthly works, quartely billing option does not work (it turns it from active to inactive even when I have a payment method), semi-annually billing option does not work (it turns it from active to inactive even when I have a payment method), yearly billing option does not work (it turns it from active to inactive even when I have a payment method)~~
  - ~~When it is time to pay, users with memberships without Payment Method and Membership Inactive Email should just turn the membership inactive since they do not have a payment method from the crom and send them an email that their membership is inactive. Monthly: Works for setting inactive and email. Quarterly: Does set it as inactive but does not send inactive email. Semi-annually: Does set it as inactive but does not send inactive email. Yearly: Does set it as inactive but does not send inactive email~~
  - ~~When it is time to pay, users should get an email if do not have a payment method. It sends an email regarding the amount due and when it will be charged. The email should be sent 24 hrs before their membership ends. Monthly: Works. Quarterly: Does not work. Semi-annually: Does not work. Yearly: Does not work~~
  - ~~Guests are able to go to /dashboard/report when they should not be able to~~
  - ~~For guests and registered users, if an equipment is unavaliable, they should not be able to go to http://localhost:5173/dashboard/equipments/:equipmentID or http://localhost:5173/dashboard/equipmentbooking/:equipmentID. It should redirect to /dashboard or /dashboard/user respectively~~
  - ~~When users goes to this page, they should not be able to go /dashboard/memberships/:membershipPlanID if they are currently actively subscribed to that membership, if that membership route is in a state where "You can change only after your old membership billing cycle ends." and if that membership is what where they do not have enough permission, such as them not having enough permissions to being able to subscribe to level 4 memberships/ This should be the same when typing in the url for the membership page (/dashboard/payment/:membershipPlanID). This should be the same for admins, registered users, and guests. It should redirect them to /dashboard/admin, /dashboard/user and /dashboard respectively~~
  - ~~When users are registered in a workshop (multi day or regular workshop with or without price variations), and the admin cancels the occurrence (individual for regular workshop) and the entire occurrences in multi day since it is multi day, it currently does not show up on workshop cancelled events. Fix this~~ 
  - ~~Send email to users whos workshop occurrence(s) get cancelled~~
- **Medium**:
  - ~~When a admin deletes all workshop dates (and there are none in the past or cancelled tabs), then admin should not be able to update workshop until a date is added, but right now, it is able to do that and is stuck on "Updating..." when pressing Update Workshop. This is for single occurrence and multi-day workshops~~
  - ~~When editing the workshop, deleting any required fields (name, location, capacity, description, occurrences) and not filling in required information should throw an error but right now, the button is just stuck on loading~~
  - ~~In Workshops of type Workshop, in the View Users page for that workshop, the pass all button should only pass users of status pending (since some users can have status cancelled)~~
  - ~~In a multi-day workshop it says "Past" or not dependening on the first occurrence in the multi day workshop (which is intended). However, it will still show up in active workshops (because the multi day can have dates in the future which is probably the reason why it will be put in active workshop). Make this show in past events, even if the multi-day workshop has other dates in the future~~
  - ~~In /myequipments for users, equipment bookings in the past should not show up (right now they do, fix this)~~
  - ~~Have the ability to have Equipments that cost 0 dollars and register for them (do not need to use payment)~~
  - ~~Have the ability to register for workshops that cost 0 dollars (do not need to use payment)~~
  - ~~When you subscribe to a membership and then cancel, lets say that membership you cancelled was 50 dollars. If there is another membership that is 50 dollars, the button for the other membership would say resubscribe~~
  - ~~If a user has a membership and a payment method, currently no email is sent if it is the payment date for their membership, but they will still be charged~~
  - ~~When there is a level 4 user and there is the button "Revoke Level 4", if I press on that, the user will stay level 4 but the button just disappears, there is no "Allow Level 4" button (kinda broke the levels logic i cant lie)~~
  - ~~Right now, in volunteer, it is possible to have a 24 hour volunteer submission (so someone can put like 12/01/2025 9 am to 12/02/2025 9 am to make a 24 hour volunteer entry). Make this so this is not possible since the only possible times people can record are from 9 am to 11:45 PM. Volunteer entries should be the same day only~~
  - ~~Registered users and guests cannot access http://localhost:5173/dashboard/logs, they just see a white screen but make it so that it redirects to /dashboard/user or /dashboard respectively~~
  - ~~When a user registers for a workshop and they cancel, it should disappear from /dashboard/myworkshops unless they register again~~
  - ~~When guests go into this route (/dashboard/workshops), they need an account to register for workshops and they are prompted for "Account required". When guests go to /dashboard/payment/:workshopId/:occurrenceId, /dashboard/payment/:workshopId/:occurrenceId/:variationId, /dashboard/payment/:workshopId/connect/:connectId/:variationId, /dashboard/payment/:workshopId/connect/:connectId, they should be redirectd to /dashboard/workshops (right now, I think it shows a white screen)~~
  - ~~When guests go into this route (dashboard/memberships), they need an account to subscribe to a membership and they are prompted for "Account required". For guests, they shoud not be able to go into any route like /dashboard/memberships/:membershipPlanID and /dashboard/payment/:membershipPlanID. It should redirect them to /dashboard~~
- **Low**:
  - ~~When creating a price variation and it has errors of All pricing option prices must be unique and The sum of all pricing option capacities cannot exceed the total workshop capacity, in the price variation card, it shows as "All pricing option prices must be unique., The sum of all pricing option capacities cannot exceed the total workshop capacity". Fix the ".," shown in the UI~~
  - ~~Sometimes when you edit a workshop that has a workshop image with a new image, it will redirect back to the workshops and the new image is not shown until you refresh the page~~
  - ~~When editing a workshop with a total capacity of 10 and then price variation with capacity 2 and capacity 1 (3 capacity taken by the variations). Now, when you change the price variation with capacity 2 to capacity 10, it will be obviously 11 > 10 and when you press update workshop, the button will be stuck on "Updating..."~~
  - ~~Add a UI to go back to the workshop details aftet they go into the route when clicking View Users~~
  - ~~Sometimes when you edit a equipment that has a equipment image with a new image, it will redirect back to the equipments route and the new image is not shown until you refresh the page. This mostly happens when you edit the auto generated equipments from seed.ts (such as Laser Cutter) and then edit it to add an image~~
  - ~~No form errors shown in add equipment when required fields not filled and also when it is filled, (lets say we set price to -1), it does not show an error that says price should be >= 0~~
  - ~~In add/edit equipment, uploading a file greater than 5 MB should not be allowed. It does show this validation AFTER pressing the Add Equipment Button, it should show right after uploading the image (just like how it is in workshop images)~~
  - ~~If a required field is edited into empty, update equipment should not work. When doing this, it will show "There are some errors in your form. Please review the highlighted fields below." but it won't show the highlighted fields. Make it show the highlited fields for errors~~
  - ~~In the multiple billing options, it is possible to have a negative Save % shown in the /dashboard/memberships, if the save percentage is negative, do not even show it~~
  - ~~When adding a membership, the errors in the form do not show up and when you miss something, it resets all inputs. Fix this~~
  - ~~When adding multiple billing options, for some reason, when entering numbers, it keeps unselecting the add multiple billing options~~
  - ~~When editing the membership and you miss a required field, it does not update the membership but it does not currently show where the exact error is and which field was empty~~
  - ~~In the payment reminder email, it says something for example "Your membership plan "Test" will be charged on 11/28/2025, 5:36:37 PM." but we do not actually charge it at that time, in this case, it would be charged the next day at 11/29/2025 12 AM~~
  - ~~When resubscribing, there is no way for the user to know which membership billing option they are resubscribing to if the membership has multiple billing options~~
  - ~~In google calendar for multi day workshop, the capacity of each price variation is not shown~~
  - ~~When adding a occurrence to a multi day workshop with and without price variations, the new occurrence that is shown in Google Calendar does not have the That it is Part of a Multi-day Series note~~
  - ~~"When admin deletes all occurrences, the deleted occurrences should not show up anymore (if no one has registered since you cannot add dates anymore if a user has registered) but you must add at least one occurrence or more and those occurrence added will show on the calendar with Name, Location, Description, Price, Type, Capacity, That it is Part of a Multi-day Series, Register Link (in localhost or prod website)". The issue with this is when the admin adds the occurrence(s) after deleting them, the "That it is Part of a Multi-day Series" is not shown. This is an issue for multi day workshops with and without price variations~~
  - ~~In workshop reports, we should add UI that tells if this workshop is multi day or not or if they have price variation or not~~
  - ~~Users who registered for workshops (/dashboard/myworkshops) can see the registration time and date but there is no information if it is part of a multi day series or not with a price variation or not. Also, when someone has registered for a multi day workshop, the first date of the multiday series is the one that is shown, not the rest of the dates~~
  
---

### Beta Testing Bugs

#### 1. Registration & Orientation Flow

- ~~The "email us" links in text (e.g., cancel registration, "Email us") don't work.~~

- ~~On mobile, the date-of-birth picker is almost unusable for older birthdates (requires scrolling month-by-month from the current year).~~

- ~~Grammar issue:~~
  - ~~"Registration has past" → should be "Registration period has passed."~~

##### 2. Workshops & Calendar Experience

- Workshop descriptions include URLs (Thingiverse, Tinkercad, Prusa3D) that are not clickable.
  - NOTE: TBA, more information
  - FOR DEVELOPERS: Skip this

- ~~Calendar behavior issues:~~
  - ~~Clicking "More details" opens Google Calendar instead of a workshop detail page.~~

##### 3. Equipment Booking & Management

- ~~Clicking "Book Equipment" button redirects users back to the Workshops page (even if they have the proper orientations).~~
  - ~~NOTE: For users not admin~~

- ~~Admin-specific issue:~~
  - ~~Cancelled workshops do **not** remove the associated equipment booking slots in the equipment booking schedule.~~
    - ~~NOTE: This is when we cancelled the occurrence (regular, it is the individual times. multiday is the whole workshop)~~

- ~~Grammar & UI:~~
  - ~~"My Equipments" / "All Equipments" should be "My Equipment" / "All Equipment."~~
  - ~~"My Equipment" and "All Equipment" share the same icon, making them hard to distinguish.~~

##### 4. Membership Plans & Payments

- ~~Attempting to upgrade to a 24/7 membership if choosing a 3 month, 6 month or 1 year plan redirects users back to the Workshops page instead of processing payment page.~~

- ~~Grammar/UI~~
  - ~~For non-monthly subscriptions — Change "Every 3 Months" to 3 months so it is consistent with the 6 month and Yearly option.~~

##### 5. Volunteer Features

- ~~Volunteer Opportunities page issues:~~
  - ~~"Email us" opens a blank tab instead of an email draft.~~

- Grammar issue in volunteer description (sentence appears incomplete).
  - NOTE: TBA, more information
  - FOR DEVELOPERS: Skip this

- ~~Volunteer hours tracking:~~
  - ~~Requires both a start and end date, which is redundant since volunteer shifts typically occur on a single day. Maybe the end date box can be hidden?~~
    - The "End Date" date picker has been removed from the volunteer hours log form. Users now enter: Start Date, Start Time, End Time. The end date is automatically derived from the start date. Server-side same-day validation remains in place.
  - ~~If hours are denied, a permanent "denied hours" notice remains with no clear way to resolve or clear it.~~

- ~~Grammar/UI~~
  - ~~The tags for the volunteer opportunities look like buttons and people wanted to click them but couldn't. Maybe change to bullet points.~~
     - ~~NOTE: Change it to not look like buttons~~
  - ~~Once a volunteer is recognized by an admin (the admin clicks the checkbox) it is confusing that there is no change on the volunteer page.~~
    - ~~NOTE: Track volunter hours thing, add in profile~~
    - When the user's volunteer status is "active", the "Track Your Volunteer Hours" box on the Volunteer page now shows: "You are an active volunteer! Want to log your hours? Go to your Profile page and scroll down to the 'Volunteer Hours' section." with a direct link to the Profile page. Non-volunteers continue to see the original sign-up prompt.
    - The "You are an active volunteer!" line is styled with large bold text (`text-2xl font-extrabold`) to stand out visually; the supporting instructions below it are bumped to `text-lg` for improved readability.

##### 6. Profile & User Account Management

- ~~Users cannot edit profile details (e.g., address, phone, email changes).~~
  - ~~CHANGE: Phone number, password (just link it), emergency contact name phone email~~

- ~~No option to upload or change a profile photo.~~
- ~~Orientation history on the profile page displays full descriptions; a summary view (title, date/time, cost, completion status), or a lower character count for the description would be cleaner.~~
- ~~UI stuff~~
  - ~~Would be nice if users can see if they are "vetted" for tier 4 access~~
    - ~~ex. In membership details there could be an additional status line that says "24/7 Vetting Completed" (Yes/No)~~
    - ~~Would also be nice to have a status for Volunteers (Active, Inactive)~~
      - ~~NOTE: Add volunteer status if active or inactive~~
    - ~~If a users' membership is revoked, it isn't clear on the Membership Details (just shows up as Inactive)~~

##### 7. Navigation, Performance

- ~~Menu bar lag when switching between links.~~

---

### Findings and Notes

- **Start Date and Time and End Date and Time Filter Implementation**
  - When inputing start date and time and end date and time (in profile route for volunteer and also in admin settings volunteer and also in volunteer admin reports), it is inclusive by start date and time but NOT inclusive with the end date and time
     - If filter is on 2025-11-03 at 10:00 and 2025-11-05 at 10:00, it should show entries that all have a start date inside that bound
      - In Profile page, it is inclusive with the start date and time but not end date and time
      - In Manage Volunteer Hours, it is inclusive with the start date and time but not end date and time
      - In Recently Managed Volunteer Actions, it is inclusive with the start date and time but not end date and time
      - In Volunteer Reports, it is inclusive with the start date and time but not end date and time
- **Duplicate Worksohp Dates**
  - You are able to create duplicate workshop dates in the same workshop (applies in regular workshops and multi-day workshops)
- **Workshop Registration and Equipment Booking Cancellation and Registration**
  - People could technically spam register/book, cancel register/book, register/book, cancel register/book, etc. for workshop registration and equipment bookings
- **Reported Issues**
  - For reported issues, when you upload an image, there is no way to see an image (the screenshot of the bug given by the user when they make the report)
- **Eligible for Refund Cancelled Events**
  - **Workshops**: Full refunds are only available if canceled at least 48 hours before the workshop start time. The system calculates eligibility by checking `cancellationDate <= workshopStartDate - 48 hours` (for multi-day: uses the earliest session start date). The UI always allows cancellation at any time; refund eligibility is determined separately in Admin Settings → Cancelled Events. This applies to all workshop types (regular, multi-day, with or without price variations)
  - **Equipment**: Full refunds are only available if canceled at least 48 hours (2 days) before the earliest booked slot time. The system calculates eligibility by checking if the earliest slot's start time is more than 2 days in the future from the cancellation date
- **My Equipments Page**
  - The /dashboard/myequipments does not group equipments times together for timings under one payment. In the future, if they are grouped, users should still be able to cancel individual times even though multiple bookings can be under one payment (we can logic that handles this, refer to Admin Settings -> Cancelled Events)
- **Equipment Bookings**
  - Currently, there is no way to "directly" cancel a user's equipment booking (for level 3 and 4) compared to like workshops where admins can cancel date(s) and cancel price variations. However, equipments have many ways in disabling when users can book through planned closures and restricting bookings days and times, etc.
- **Membership Plans**
  - Admins are able to change the prices (monthly, quarterly, semi-annually, and yearly) and also remove requiring admin permission
  - When resubscribing, there is no way for the user to know which membership billing option they are resubscribing to if the membership has multiple billing options. They can only check this through their profile
- **Google Calender**:
 - When adding a multi-day workshop with price variations with google calender integration, in the events tab for that multi-day workshop, the dates do not show the capacity of each price variation

---

## Developer Pointers

### Key Files

**Models (Business Logic):**
- `app/models/membership.server.ts` - Membership lifecycle, billing, role management
- `app/models/workshop.server.ts` - Workshop CRUD, occurrence management, registration
- `app/models/equipment.server.ts` - Equipment CRUD, booking, prerequisites
- `app/models/payment.server.ts` - Payment processing, refunds, Stripe integration
- `app/models/user.server.ts` - User management, role assignment, `getUserAccessSummary()`
- `app/models/role-level.server.ts` - `recomputeUserRoleLevel()`: one user's level re-derived, saved, and door-synced on change
- `app/models/admin-attendees.server.ts` - Admin-recorded attendance: preview, add, and remove admin-added rows
- `app/models/profile.server.ts` - Profile data, volunteer tracking
- `app/models/admin.server.ts` - Admin settings management
- `app/models/access_card.server.ts` - Access card lookup and permission checks
- `app/models/accessLog.server.ts` - Access event logging and retrieval
- `app/models/issue.server.ts` - Issue reporting with screenshot uploads

**Services:**
- `app/services/brivo.server.ts` - Brivo API integration (OAuth, person management, groups, mobile passes); exports the `brivoClient` singleton
- `app/services/access-control-sync.server.ts` - Door access synchronization (`syncUserDoorAccess()`)
- `app/services/stripe-sync.server.ts` - Stripe Product sync and archive
- `app/services/stripe-discounts.server.ts` - Recurring membership discounts, GST tax rate, renewal invoices

**Utilities:**
- `app/utils/session.server.ts` - Authentication, session management, waiver generation
- `app/utils/business-time.ts`, `app/utils/business-time-equipment.ts` - Business-clock date helpers and equipment grid keys (client-safe)
- `app/utils/equipment-booking-rules.ts` - Level 3 hours, planned closures and the level 4 window, shared by the grid and the server
- `app/utils/membership-rules.ts`, `app/utils/registration-cutoff.ts` - Billing-cycle pricing, admin-permission gate, registration cutoff
- `app/utils/role-level-rules.ts` - `deriveRoleLevel()` and `ROLE_LEVEL_USER_SELECT`, the one definition of how a role level is earned
- `app/utils/workshop-sessions.ts` - Session grouping, default selection, and `canRecordAttendance()` for the View Users page (client-safe)
- `app/utils/orientation-history.ts` - `buildOrientationHistory()`, the per-user Orientation History in Admin Settings → User Settings (client-safe)
- `app/utils/registration-filters.ts`, `app/utils/equipment-booking-filters.ts` - URL filters for the all registrations and all equipment bookings admin pages (client-safe)
- `app/utils/email.server.ts` - Email composition and sending
- `app/utils/db.server.ts` - Database singleton instance
- `app/utils/googleCalendar.server.ts` - Google Calendar OAuth and event management
- `app/utils/singleton.server.ts` - Server singleton pattern helper

**Configuration and logging:**
- `app/config/access-control.ts` - Access control configuration (door permissions, Brivo groups)
- `app/config/timezone.ts` - `BUSINESS_TIME_ZONE`

**Scripts:**
- `scripts/reanchor-times.cjs` - Production repair tool: re-anchors future session and slot times when the business timezone's rule changes
- `scripts/role-level-dry-run.ts` - Read-only health check: the role level and door access changes, and stale `active` sessions, that the role sync and status jobs would still correct (zero on a healthy server)
- `test-scripts/generate-bench-data.ts` - Production-scale data for a separate local database whose name contains `bench`, for measuring page load and payload size
- `app/logging/logger.ts` - Winston logger (`logs/error.log`, `logs/all_logs.log`)

**Server entry:**
- `entry.server.ts` - Starts the three background jobs (role level sync, membership billing, workshop occurrence status). Production does not run it; its server-only `start.sh` starts the same three jobs

**Database:**
- `prisma/schema.prisma` - Database schema and model definitions

**Routes:**
- `app/routes/authentication/*` - Login, registration, password reset
- `app/routes/dashboard/*` - Protected user and admin interfaces
- `app/routes/api/*` - API endpoints for payments, webhooks, etc.
- `app/routes/brivo.callback.tsx` - Brivo webhook handler for access events

**Schemas (Validation):**
- `app/schemas/*.tsx` - Zod validation schemas for forms

### Development Commands

```bash
# Start development server (client + cron server concurrently)
npm run dev

# Start just one side
npm run dev:client
npm run dev:server

# Build for production
npm run build

# Start production server
npm start

# Run tests
npm test

# Type checking
npm run typecheck

# Database migrations
npx prisma migrate dev
npx prisma migrate deploy   # production

# Database seeding
npx tsx seed.ts

# Prisma Studio (database GUI)
npx prisma studio
```

### Test Helpers

**Test Utilities:**
- `tests/helpers/test-utils.ts` - Common test utilities
- `tests/helpers/db.mock.ts` - Mock database helpers

**Fixtures:**
- `tests/fixtures/workshop/*` - Workshop test data
- `tests/fixtures/equipment/*` - Equipment test data
- `tests/fixtures/membership/*` - Membership test data
- `tests/fixtures/session/*` - Session test data (`getUser`, `getRoleUser`)

### Testing External Services

**Stripe:**
- Use Stripe test API keys
- Mock Stripe API calls with MSW
- Test payment intents, refunds, and webhooks

**Mailgun:**
- Use Mailgun test domain
- Mock email sending with MSW
- Verify email composition and recipients

**Google Calendar:**
- Use test Google OAuth credentials
- Mock Google Calendar API calls with MSW
- Test event creation, updates, and deletion

**Brivo:**
- Use test Brivo API credentials
- Mock Brivo API calls with MSW
- Test person creation, group assignment, mobile pass generation
- Test webhook signature verification and event processing

---

## Appendix

### Environment Variables

**Required:**
- `DATABASE_URL` - PostgreSQL connection string
- `SESSION_SECRET` - Signs the session cookie and keys its password-hash fingerprint
- `STRIPE_SECRET_KEY` - Stripe API secret key
- `STRIPE_PUBLIC_KEY` - Stripe API public key
- `BASE_URL` - Application base URL (for email links)
- `WAIVER_ENCRYPTION_KEY` - AES encryption key for waiver PDFs

**Email (Mailgun):**
- `MAILGUN_API_KEY` - Mailgun API key
- `MAILGUN_DOMAIN` - Mailgun domain
- `MAILGUN_FROM_EMAIL` - Sender email address

**Development email guard:**
- `EMAIL_DEV_REDIRECT` - Development only: every email goes here instead. With it unset, `NODE_ENV=development` sends no email. Never set in production

**Password Reset:**
- `JWT_SECRET` - JWT signing secret for password reset tokens

`.env.example` lists every variable with placeholders.

**Google Calendar (Optional):**
- `GOOGLE_CLIENT_ID` - Google OAuth client ID
- `GOOGLE_CLIENT_SECRET` - Google OAuth client secret
- `GOOGLE_OAUTH_REDIRECT_URI` - OAuth redirect URI
- `GOOGLE_OAUTH_ENCRYPTION_KEY` - AES encryption key for refresh token (min 32 chars)

**Brivo Access Control (Optional):**
- `BRIVO_CLIENT_ID` - Brivo OAuth client ID
- `BRIVO_CLIENT_SECRET` - Brivo OAuth client secret
- `BRIVO_USERNAME` - Brivo API username
- `BRIVO_PASSWORD` - Brivo API password
- `BRIVO_API_KEY` - Brivo API key
- `BRIVO_BASE_URL` - Brivo API base URL (optional, defaults to https://api.brivo.com/v1/api)
- `BRIVO_AUTH_BASE_URL` - Brivo OAuth base URL (optional, defaults to https://auth.brivo.com)
- `BRIVO_ACCESS_GROUP_LEVEL4` - Comma-separated list of Brivo group IDs for Level 4 access
- `BRIVO_WEBHOOK_SECRET` - Secret for webhook signature verification (optional, but recommended for production)

### Error Handling Conventions

**Model Functions:**
- Throw descriptive errors for business logic failures
- Log errors with context (userId, operation, etc.)
- Return null/empty for "not found" cases (not errors)

**Route Actions:**
- Return JSON responses with error messages for API endpoints
- Redirect with error flash messages for form submissions
- Handle Stripe errors gracefully (payment requires authentication, etc.)

**Validation:**
- Use Zod schemas for all user input
- Return field-specific error messages
- Validate at route level before model calls

**External Services:**
- Graceful degradation (email failures don't block registration)
- Retry logic for transient failures
- Comprehensive error logging

### Related Documentation

- [README.md](./README.md) — setup, env vars, architecture, database schema, model function reference, complete route map
- [CLAUDE.md](./CLAUDE.md) — quick reference and critical gotchas

Supporting material lives in [docs/](./docs/) — the repo root is reserved for the three docs above. See [docs/README.md](./docs/README.md) for the full index:

- [docs/apidocs.brivo.com_.2025-11-25T01_49_47.688Z.md](./docs/apidocs.brivo.com_.2025-11-25T01_49_47.688Z.md) — vendor Brivo API reference snapshot; authoritative for the door access integration
- [docs/implementations/](./docs/implementations/) — point-in-time write-ups of individual implementations, written once when the work landed and not maintained afterwards; historical records rather than current behavior

---
