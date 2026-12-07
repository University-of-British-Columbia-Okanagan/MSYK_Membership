# tests/

Jest test suite for the MSYK Membership Management System.

**Current state: 94 suites, 1251 tests, all passing.** Every server module under `app/models/`, `app/services/`, `app/utils/session.server.ts`, and `app/config/` has coverage. That green baseline is what makes a failure meaningful — if the suite goes red after your change, you caused it.

```bash
npm test                                      # everything
npx jest --testPathPatterns "workshop"        # one area
npx jest --testPathPatterns "payment.gst"     # one file
npx jest --json                               # machine-readable, for checking per-suite counts
```

---

## The workflow this folder exists to support

Every implementation follows **implement → test → verify end to end**. Which middle step you take depends on what you changed:

| | New functionality | Change to existing functionality |
|---|---|---|
| 1 | Implement the feature | Implement the change |
| 2 | **Add** test files here and make them pass | **Update** the existing tests the change invalidated |
| 3 | Verify end to end with Playwright MCP | Verify end to end with Playwright MCP |
| 4 | `npm test` fully green | `npm test` fully green |
| 5 | `npm run typecheck` | `npm run typecheck` |

Most changes are the right-hand column. When in doubt, assume you are. Full rules live in [CLAUDE.md](../CLAUDE.md); the reader-facing version is in [README.md](../README.md#testing-strategy).

**Step 0 is asking.** Before implementing, put the clarifying questions to the maintainer — *"ask me any clarifying questions and anything you need from me to do this, we are a team"* runs in both directions. Scope, expected behaviour at the edges, which of two designs: settle it before writing the test that encodes it.

### Ask for what you need to test

Testing is where an agent most often gets quietly stuck, and where staying stuck does the most damage. If you cannot finish step 2 or step 3 without something only the maintainer can provide — **ask for it**:

- A Brivo sandbox credential or a Google OAuth test client (the Stripe test card is already documented below — you do not need to ask for that one)
- A user in a state the seed does not produce. The seed *does* cover role levels 1–4 (`testuser1`–`testuser6` below), so check that table first; the sync cron reverts a hand-edited `roleLevel` within 15s, so ask rather than patching the column
- A seeded workshop, membership, or booking in a specific state
- An admin setting flipped, or a `.env` value you do not have
- A ruling on what the correct behaviour actually *is*, when the existing test and the new code disagree

Asking costs one message. The alternatives — skipping the verification, faking the data, or softening the assertion until it passes — all ship a change nobody checked. Say what you are blocked on and what would unblock you.

---

## Component tests

Almost everything here runs in jest's `node` environment. Two components are the exception:
the register form, because its age gate, guardian field and post-error restore all live in
component state and are unreachable from a model test, and `EquipmentBookingGrid`
(`components/EquipmentBookingGrid.component.test.tsx`), whose cells must read as business
wall times whatever zone the test host is in.

A component test opts in with a docblock at the top of the file:

```ts
/**
 * @jest-environment jest-fixed-jsdom
 */
```

`jest-fixed-jsdom` rather than plain `jsdom`: React Router needs `TextEncoder` and the fetch
globals (`Request`, `Response`) at module load, and jsdom omits them. Two more gaps are
filled globally in `tests/setup/` and are inert under `node`.

Three things to know before writing another one:

- **Mock the `*.server.ts` import.** A route module imports its own loader and action, which
  drags in Prisma, bcrypt, pdf-lib and Mailgun. Stub the server module and test the component
- **Render through `createRoutesStub`** from react-router so `useLoaderData` resolves, then
  `await` the form appearing. The stub resolves its loader asynchronously, so a query on the
  first tick finds nothing
- **Pass `actionData` as a prop.** It cannot be produced by submitting the form: the register
  form posts natively via `formRef.current.submit()`, which jsdom does not implement. A prop
  is exactly how React Router delivers an action result anyway

## Layout

```
tests/
├── README.md                    # this file
├── entry.server.test.ts         # boot wiring: the three background jobs start, once each
├── components/                  # component tests (jsdom)
│   └── EquipmentBookingGrid.component.test.tsx  # grid cells, today and past on the business clock
├── config/                      # app/config/
│   └── access-control.test.ts
├── models/                      # app/models/
│   ├── access.card-log.test.ts      # access_card + accessLog
│   ├── admin-attendees.test.ts      # admin-recorded attendance: eligible sessions, outcomes, warnings, remove
│   ├── admin.settings.test.ts
│   ├── equipment.{basic,booking,cancellation,checkout,settings,slots}.test.ts
│   ├── equipment.bookings-page.test.ts  # all equipment bookings: date window, cancelled hidden, paging, narrow select
│   ├── issue.server.test.ts
│   ├── membership.{server,cron,discount-apply,discount-lifecycle,ownership,resync-impact}.test.ts
│   ├── membership.plan-delete.test.ts   # a plan anyone has held cannot be deleted
│   ├── payment.{checkout,gst,membership-gst,quickcheckout,refunds}.test.ts
│   ├── profile.{details,volunteer}.test.ts  # details: document flags, never the PDFs
│   ├── role-level.server.test.ts        # recomputeUserRoleLevel(): save and door-sync on change only
│   ├── user.{payment-method,rolelevel,access-summary}.test.ts
│   ├── user.admin-list.test.ts          # Admin Settings users table: no waiver or password, hasWaiver via SQL
│   ├── workshop.{basic,cancellation,capacity,move,occurrence-status,registration}.test.ts
│   ├── workshop.registrations-page.test.ts  # all registrations: where clause, paging, sort, pending ids
│   └── workshop.view-users.test.ts      # the narrow View Users queries, no waiver or password
├── services/                    # app/services/
│   ├── access-control-sync.server.test.ts
│   ├── brivo.server.test.ts
│   ├── stripe-discounts.server.test.ts
│   └── stripe-sync.server.test.ts
├── scripts/                     # scripts/
│   └── reanchor-times.test.ts       # the timezone re-anchor tool
├── schemas/                     # app/schemas/
│   ├── registration-age-guardian.test.ts  # 14+ gate and the 14-17 guardian name
│   └── workshop-occurrence-dates.test.ts  # end > start, across both workshop schemas
├── utils/                       # app/utils/
│   ├── age.test.ts                        # age boundaries, invalid dates, timezone drift
│   ├── business-time.test.ts              # the business-clock helpers, run under several real TZs
│   ├── business-time-equipment.test.ts    # grid keys, run under several real TZs
│   ├── business-time.guard.test.ts        # fails on any host-clock date call in app/
│   ├── email.business-time.test.ts        # email times on the business clock
│   ├── email.dev-guard.test.ts            # EMAIL_DEV_REDIRECT and development suppression
│   ├── email.membership-discount.test.ts
│   ├── email.membership-resubscribe.test.ts # the saved date, every cycle
│   ├── email.minor-registration.test.ts    # the under-18 staff notice
│   ├── equipment-booking-filters.test.ts  # all equipment bookings URL filters: 14-day default, bad values, round-trip
│   ├── equipment-booking-rules.test.ts    # level 3 hours, closures, level 4 window
│   ├── googleCalendar.event-time.test.ts  # RFC 3339 with the -06:00 offset
│   ├── occurrences.test.ts
│   ├── orientation-history.test.ts         # per-user orientation sessions, series collapsed, result labels
│   ├── registration-filters.test.ts        # all registrations URL filters: defaults, bad values, round-trip
│   ├── registration-restore.test.ts        # re-opening the document gates after a failed submit
│   ├── role-level-rules.test.ts            # deriveRoleLevel() and what ROLE_LEVEL_USER_SELECT counts
│   ├── session.register-minor.test.ts      # register() stores the guardian, notifies staff
│   ├── session.server.test.ts
│   └── workshop-sessions.test.ts           # session grouping, default pick, ?occurrence= resolution, canRecordAttendance()
├── setup/                       # jest setup, no tests
│   ├── dom-stubs.ts                 # ResizeObserver etc. that Radix needs; no-op under node
│   ├── env.ts                       # blanks EMAIL_DEV_REDIRECT so a developer's .env cannot reroute test mail
│   └── lucide-react-stub.js         # icons; the real package is ESM-only
├── routes/
│   ├── routes-config.test.ts        # purchases still route through paymentprocess and the success page
│   ├── authentication/
│   │   ├── logout.test.ts               # POST signs out everywhere, GET signs nobody out
│   │   └── register.component.test.tsx  # (jsdom) the age gate, guardian field and post-error restore
│   ├── api/
│   │   ├── admin-attendees.test.ts             # admin only, user search, preview/add/remove, safe errors
│   │   ├── google-calendar.calendars.test.ts   # calendar list, not connected, Google failure
│   │   ├── payment-membership-changes.test.ts  # upgrade/downgrade/resubscribe act on your own membership
│   │   ├── paymentprocess.test.ts
│   │   ├── paymentresubscribe.test.ts
│   │   └── stripe-sync.test.ts
│   └── dashboard/               # route loaders and actions
│       ├── addequipment.test.ts
│       ├── addworkshop.test.ts
│       ├── admindashboard.auth.test.ts       # no getAllRegistrations; still marks the admin's own registrations
│       ├── adminuserwaiver.test.ts           # admin-only waiver PDF; /dashboard/admin/users redirect
│       ├── equipmentbooking.rules.test.ts
│       ├── equipments.auth.test.ts
│       ├── memberships.plan-delete.test.ts   # confirmation first, in-use plans explained, non-admins refused
│       ├── payment.cutoff.test.ts            # also: the payload carries no workshop occurrences
│       ├── payment.loader-rules.test.ts
│       ├── paymentsuccess.discount.test.ts
│       ├── paymentsuccess.verify.test.ts
│       ├── profile.volunteer-hours.test.ts
│       ├── userworkshop.test.ts              # View Users: session picker, results, and cancel/move feedback
│       ├── alluserworkshop.test.ts           # all registrations: URL filters, in-place result, Pass All pending only
│       ├── allequipmentbooking.test.ts       # all equipment bookings: admin only, filtered page, Enable/Disable
│       ├── workshopdetails.payload.test.ts   # no other members' registrations on the public page
│       └── workshopofferagain.auth.test.ts
├── fixtures/                    # per-domain mock setup + sample data
│   ├── equipment/   {setup,equipments,addEquimentForm,getEquipmentSlotsWithStatus}.ts
│   ├── membership/  {setup,memberships}.ts
│   ├── payment/     setup.ts
│   ├── session/     {setup,getUser,getRoleUser,cookie}.ts
│   ├── user/        setup.ts
│   └── workshop/    {setup,workshops}.ts
└── helpers/
    ├── db.mock.ts               # shared Prisma client mock
    ├── test-utils.ts            # clearAllMocks, createMockRequest, …
    └── business-time{,-equipment}-snapshot.ts  # run as child processes under a real TZ
```

Specs mirror the source tree. A file with more than roughly 20 tests is split by concern (`equipment.booking` vs `equipment.slots`) rather than growing without bound.

`schemas/workshop-occurrence-dates.test.ts` is named for the rule rather than one source file, because it deliberately covers the same rule in **both** `workshopFormSchema` and `workshopOfferAgainSchema` — the offer schema was missing it, and asserting them together is what stops them drifting apart again. It also runs the rule across every `type` × multi-day × price-variations combination, so a future branch that skips the check for one workshop kind fails here.

---

## Background jobs

Three jobs run for the life of the server process, all started from `entry.server.ts`. Each has its own spec, and the wiring that starts them has one too. **Production does not start `entry.server.ts`**: its server-only start script runs the billing job alone, so the role sync and occurrence status jobs do not run there. Code that changes what a role level depends on must call `recomputeUserRoleLevel()` (`models/role-level.server.test.ts`), and a test for it should assert that call rather than lean on the cron:

| Job | Cadence | Started by | Spec |
|-----|---------|-----------|------|
| Role level sync | every 15s (`*/15 * * * * *`, node-cron) | `startRoleLevelSyncCron()` | `models/user.rolelevel.test.ts` |
| Membership billing | daily at midnight business time (`0 0 * * *`, node-cron, `{ timezone: "Etc/GMT+6" }`) | `startMonthlyMembershipCheck()` | `models/membership.cron.test.ts` |
| Occurrence status | every 1s (`setInterval`) | `startWorkshopOccurrenceStatusUpdate()` | `models/workshop.occurrence-status.test.ts` |
| — all three start at boot | once per process | `entry.server.ts` | `entry.server.test.ts` |

Testing them means never waiting on real time:

- **node-cron is mocked as a recorder.** `fixtures/user/setup.ts` and `fixtures/membership/setup.ts` replace `cron.schedule` with a mock that stores `{ expression, handler }`, so a spec asserts the expression and then calls the handler directly. Note the difference between the two fixtures: the membership recorder *invokes* the handler as it registers it (the spec awaits `job.execution`), while the user one does not (the spec calls `job.handler()` itself). The user fixture also mocks `db.$queryRaw`, resolving to `[]`, because `getAllUsersWithVolunteerStatus()` asks it for the users holding a waiver
- **`setInterval` uses fake timers.** The occurrence job takes no schedule argument, so the spec asserts `setInterval(fn, 1000)` and drives it with `jest.advanceTimersByTime`, counting `db.workshopOccurrence.findMany` calls as passes. `jest.clearAllTimers()` in `afterEach` stops the interval leaking into the next test
- **Assert the schedule, not just the work.** A job whose handler is correct but whose expression was changed to `0 0 * * *` from `*/15 * * * * *` is still broken
- **Failure behaviour differs on purpose, so test what each one actually does.** The role-level and membership jobs catch and log, because a throw would kill a job that has to survive until the next tick. `updateWorkshopOccurrenceStatuses()` rethrows

---

## Conventions

### Import the domain setup on the first line

```ts
import "tests/fixtures/equipment/setup";       // side-effect import, must come first
import { getEquipmentMocks } from "tests/fixtures/equipment/setup";
import { addEquipment } from "~/models/equipment.server";
```

**Ordering is load-bearing.** Several modules do work at import time — `payment.server`, `user.server`, and `stripe-sync.server` each construct a Stripe client from `STRIPE_SECRET_KEY`, and `session.server` throws if `SESSION_SECRET` is unset. If the mocks are not registered first, the suite fails to load and reports **zero tests while still looking green**. That is exactly how five equipment suites went unnoticed for months.

### Put mocks in a fixture, not the spec

Each `tests/fixtures/<domain>/setup.ts` registers the `jest.mock` calls for that domain and exports:

- `get<Domain>Mocks()` — typed handles to the mocks
- `reset<Domain>Mocks()` — restores default implementations, called from `beforeEach`

Add a new domain folder when you test a module that needs a mock shape none of the existing ones provide.

### Use the shared Prisma mock

`helpers/db.mock.ts` exports `createDbMock()`. When a new query needs a model or method that is not there yet, **add it there** rather than hand-rolling a mock in one spec — a missing method surfaces as `db.x.y is not a function` in whichever suite happens to hit it first.

### Fixtures must match the query, including relations

A fixture has to carry every relation the query `include`s. `cancelWorkshopOccurrence` includes the parent workshop and reads `.type` off it, so `createMockOccurrence` carries a `workshop` object. A fixture missing a relation produces `Cannot read properties of undefined`, which reads like an app bug and is not.

### Mock keyed helpers per key

`getAdminSetting(key, fallback)` returns different shapes per key — some callers `JSON.parse` the result. A blanket `mockResolvedValue("7")` makes `getLevel3ScheduleRestrictions()` return the number `7`, and indexing it by day name yields `undefined`. See `ADMIN_SETTING_TEST_DEFAULTS` in `fixtures/equipment/setup.ts`.

### Test the guard, not just the happy path

Where the defects actually are: capacity limits, role-level gates, refund windows, upload validation, `already cancelled` states, and "what happens when the third-party integration is not configured".

---

## Browser verification accounts

Step 3 needs a real login. `npx tsx seed.ts` (requires `NODE_ENV=development`) creates six users, all with the password `password`, one for every role level:

| Email | Password | Role level | How the level is earned |
|-------|----------|-----------|--------------------------|
| `testuser1@gmail.com` | `password` | 1 — **Admin** (`roleUserId: 2`) | Admin role; no orientation or membership |
| `testuser2@gmail.com` | `password` | 1 | Registered only |
| `testuser3@gmail.com` | `password` | 1 | Registered only |
| `testuser4@gmail.com` | `password` | 2 | Passed a past General Orientation |
| `testuser5@gmail.com` | `password` | 3 | Orientation + active **Makerspace Member** membership |
| `testuser6@gmail.com` | `password` | 4 | Orientation + active **Drop-In 10 Pass** (`needAdminPermission`) + `allowLevel4` |

Use `testuser1` for admin flows (settings, user management, workshop and equipment administration), `testuser2`/`testuser3` for a plain registered user — including the check that a non-admin is redirected away from admin routes — and `testuser4`–`testuser6` for anything gated on role level.

### Paying in a browser test (Stripe test card)

Step 3 flows that reach checkout need a card. On **test** Stripe keys, use Stripe's standard test card — `4242 4242 4242 4242`, any future expiry, any CVC, and any non-empty values for name, email, and billing address. Only the number matters. Never use a real card, and never run this against live keys.

Two gotchas that will otherwise cost you a debugging session:

- **`QuickCheckout` renders only when the user has a saved payment method.** With no card on file the payment page shows the ordinary Stripe form instead and the quick-checkout block is absent — that is the designed fallback, not a regression. `getSavedPaymentMethod()` reads the separate `UserPaymentInformation` row and returns `null` unless both `stripeCustomerId` and `stripePaymentMethodId` are set on it
- **`npx tsx seed.ts` deletes it.** The seed calls `prisma.user.deleteMany()`, and `UserPaymentInformation` cascades on its `user` relation, so saved cards go with the user rows. The seed creates no replacement

To restore one: log in as the user, go to **`/user/profile/paymentinformation` → Add Payment Method**, enter the card above. Quick Checkout then appears on `/dashboard/payment/...` and on the equipment booking page once slots are selected.

None of these levels are written directly. The seed creates the rows that *earn* them — a `UserWorkshop` with `result: "passed"` on an orientation, a `UserMembership` with status `active`, the `allowLevel4` flag — and then derives `roleLevel` from those rows using the same rules as `startRoleLevelSyncCron()`. That cron re-derives the level every 15 seconds, so **editing `roleLevel` by hand does not stick**; change the underlying rows instead.

---

## Membership discounts and billing cycles

Coverage here is deliberately split, because two different things are being tested.

**Jest covers our half.** `models/membership.cron.test.ts` has a `billing cycles` block that runs every cycle — `monthly`, `quarterly`, `semiannually`, `yearly` (there is no four-month option) — and asserts, per cycle:

- the right price is read (`price`, `price3Months`, `price6Months`, `priceYearly`), and that it falls back to `price` when the cycle price is null
- `nextPaymentDate` advances by the right interval
- the plan's `stripeProductId` rides on the invoice line — without it, a coupon restricted with *Apply to specific products* silently stops applying after the first payment
- a discount taken on a renewal is mirrored onto `UserMembership`
- the reminder email quotes the cycle price with the discount applied, priced as of the charge date

`services/stripe-discounts.server.test.ts` covers the service itself against the real Stripe response shapes, and `routes/api/stripe-sync.test.ts` covers the admin endpoint — the admin-only gate on every action, the discount listing (including that discounts Stripe has already expired are filtered out while `forever` ones are kept), and ending a discount.

Ending a discount is covered three ways, because there are three routes into it: `models/membership.server.test.ts` asserts the upgrade and downgrade paths clear it and that a brand-new subscription does not, and the route test covers the admin **End** button.

Applying one to an existing member has its own spec, `models/membership.discount-apply.test.ts`. Most of it is refusals, because that is where the value is: a code Stripe does not know, a coupon it no longer considers valid, a promotion code carrying restrictions Stripe will not attach to a Customer, a plan that was never synced, and above all a coupon scoped to products that do not include the member's plan. Every refusal asserts that `applyMembershipDiscount` was **not** called, because the point is that nothing is half-applied. The service spec covers `resolveDiscountCode`, including that it reads the coupon with `expand: ["applies_to"]` — a plain retrieve omits the field, so without the expand every scoped coupon reads as unscoped and the product guard silently passes everything.

The rest of the path has its own specs:

- `routes/dashboard/paymentsuccess.discount.test.ts` — the capture wiring. Pinning the checkout coupon to the member's Stripe customer is the step that makes the discount recur at all, and it is ordered *after* the subscription exists and wrapped so a Stripe failure cannot cost a member the membership they just paid for
- `models/payment.membership-gst.test.ts` — membership checkout sends the **base** price with GST as a Stripe tax rate, never folded into `unit_amount`; carries the plan's Product; and allows promotion codes
- `utils/email.membership-discount.test.ts` — the money quoted in the reminder and payment-success emails, including that GST is derived from the discounted base rather than the gap between list price and total

Each of these was mutation-tested when written: the code was deliberately broken, the expected specs failed, and the change was reverted. A test that cannot fail is not coverage.

**Jest deliberately does not cover coupon duration.** Whether a coupon discounts one payment, six, or all of them is *Stripe's* behaviour, not ours — our code never counts payments or expires anything. Asserting it against a mocked Stripe would only assert the mock. Verify it against real Stripe instead:

```bash
npx tsx test-scripts/test-coupon-durations.ts <cycle> <once|N|forever>
```

It drives Stripe test clocks through six real renewals and prints which are discounted. Verified results:

| Cycle | Coupon duration | Discounted payments |
|---|---|---|
| monthly | 3 months | 3 of 6 |
| quarterly | 1 month | 1 of 6 |
| quarterly | 3 months | **1 of 6** |
| semiannually | 6 months | **1 of 6** |
| semiannually | forever | 6 of 6 |

**`Multiple months` counts calendar months, not billing periods**, and the expiry boundary is **exclusive** — a renewal landing exactly on the expiry date is charged full price.

Those two facts give the rule:

> discounted payments = **ceil(coupon months / cycle months)**

So a coupon whose duration *equals* the billing cycle discounts exactly **one** payment — the signup — because the first renewal falls precisely on the expiry date and misses it. Quarterly + 3 months is one discounted payment, not two; semiannual + 6 months is one, not two. Only on a monthly plan do "months" and "payments" line up 1:1.

Run the script before promising a client a specific number of discounted payments.

To exercise a renewal against real Stripe without waiting for the midnight cron:

```bash
npx tsx test-scripts/test-membership-renewal.ts <email>
```

The member needs a saved card, or the cron marks the membership inactive instead of charging — that is by design, not a failure.

It charges the member's **active** membership. A member can also hold an `ending` row from an earlier upgrade or downgrade, which the cron never charges again, so picking the newest row would renew a plan they are not actually on. When a member has more than one row the script says which it chose.

---

## Things that bite

- **A suite reporting `0 total` is broken, not passing.** Check with `npx jest --json` and look for suites whose `assertionResults` array is empty
- **Never edit a test purely to make it pass.** Work out whether the test or the code is wrong, say which, and fix that one. Some assertions here were genuinely stale — one was masking a real defect
- **`clearAllMocks()` does not restore implementations**, only call history. Domain `reset*Mocks()` helpers re-apply defaults; call both in `beforeEach`
- **`console.error` in a passing test is noise, not failure.** Several model functions log and swallow by design; spy and restore rather than letting it clutter output
- **Time-dependent logic uses `jest.useFakeTimers()` + `setSystemTime`.** See `utils/session.server.test.ts` for the 3-hour session expiry boundary
- **Setting `process.env.TZ` inside a jest worker proves nothing.** The worker's zone is fixed at start, so `business-time.test.ts` and `business-time-equipment.test.ts` run `helpers/business-time*-snapshot.ts` as child processes with a real `TZ` and compare the output. Do the same for any new test whose point is "same answer in every zone"
- **The business-time guard fails on host-clock date calls in `app/`.** `utils/business-time.guard.test.ts` rejects `toLocale*String()`, `.getHours()`-style getters and setters, `new Date(y, m, d)` and the like. Use the helpers in `app/utils/business-time.ts`; a line that genuinely means the host clock ends with `// host-clock-ok: <reason>`
- **A fixture that skips a module's side effects can still leak them.** The workshop fixture mocks `stripe-sync.server` because the real sync used to send live requests to the Stripe test account from every workshop suite, logging after the suite had finished. It also mocks `access-control-sync.server`, since a result change now recomputes the role level and would otherwise reach the real Brivo sync
- **Payload tests assert what is absent.** `workshop.view-users`, `user.access-summary`, `user.admin-list`, `profile.details`, `workshopdetails.payload` and `payment.cutoff` check that a `select` or loader result never carries a waiver, a password hash or another member's registrations. When you narrow a query, assert the field is gone, not only that the page still has what it needs
- **`resetSessionMocks()` resets every `db` mock**, because `clearAllMocks` keeps implementations and a fake user row would otherwise leak between session tests

---

## What is not here

**End-to-end browser tests.** Step 3 of the workflow is done interactively through the Playwright MCP server (`.mcp.json`) — driving the running app, not an automated spec. A standing Playwright suite was scoped and deferred: it needs an isolated test database, Stripe Checkout stubbing, and a way to handle the 1-second occurrence cron and 48-hour refund windows. Roughly 4–6 days of work, revisit when there is a deploy pipeline to gate.

Until then, "verified" means someone drove it in a browser.
