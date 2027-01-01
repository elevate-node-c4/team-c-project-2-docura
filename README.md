# DOCURA

Doctor appointment booking API (NestJS 11, PostgreSQL with Drizzle ORM, Redis). Sprint 1 covers
authentication and account access: guest browsing (AUTH-1), registration and email
verification (AUTH-2), sign in and sign out (AUTH-3), password recovery (AUTH-4) and the
guest-to-patient transition (AUTH-5).

## Running locally

You need Node.js 22 or newer, PostgreSQL and Redis. On Windows, Redis can run in WSL Ubuntu
(`sudo apt install redis-server`). Keep an Ubuntu window open while you work, because WSL stops
Redis when Ubuntu goes idle.

1. Install the dependencies:

   ```bash
   npm install
   ```

2. Create `config/.env.dev` (it is git-ignored). The app checks it at startup and refuses to
   start if a variable is missing or malformed; the error names the variable, never its value.

   | Variable | Example | Notes |
   | --- | --- | --- |
   | `PORT` | `5000` | Optional, defaults to 5000 |
   | `DATABASE_URL` | `postgresql://postgres:secret@localhost:5432/docura` | |
   | `REDIS_URL` | `redis://localhost:6379` | |
   | `JWT_ACCESS_SECRET` | 32+ random characters | Signs access tokens |
   | `JWT_ACCESS_TTL_SECONDS` | `900` | Access token lifetime (15 minutes) |
   | `JWT_REFRESH_TTL_DAYS` | `30` | Refresh token lifetime |
   | `CODE_HASH_SECRET` | 32+ random characters | HMAC key for the 4-digit codes |
   | `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | `smtp.gmail.com` / `465` / `true` | |
   | `SMTP_USER` / `SMTP_PASS` | your address / an app password | Optional for a local mail catcher |
   | `MAIL_FROM` | `DOCURA <you@example.com>` | |
   | `STRIPE_SECRET_KEY` | `sk_test_...` | Optional. Without it the app starts and card requests answer `503` (see BOOK-3) |
   | `STRIPE_WEBHOOK_SECRET` | `whsec_...` | Optional. Only for Stripe's webhook; checkout works without it (see BOOK-4) |
   | `ADMIN_API_KEY` | 32+ random characters | Optional. Without it the admin endpoints answer `503` (see BOOK-5) |
   | `HEALTH_DATA_SECRET` | 32+ random characters | Optional. Encrypts the medical questions. Without it Ask a Doctor answers `503` (see ENG-2). **Don't change it later:** old questions can't be read with another secret |

   Generate a secret with:

   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```

   Secrets shorter than 32 characters only log a warning in development, but stop the app when
   `NODE_ENV=production`.

3. Create the database (`CREATE DATABASE docura;`) and apply the migrations:

   ```bash
   npm run db:migrate
   ```

4. Start the API and check that it can reach PostgreSQL and Redis:

   ```bash
   npm run start:dev
   ```

   `GET http://localhost:5000/api/health` should return
   `{"status":"ok","database":"up","redis":"up"}`.

### Tests

```bash
npm test            # unit tests
npm run test:int    # integration tests
npm run test:e2e    # end-to-end tests
```

The end-to-end tests create a separate `docura_test` database on the server in `DATABASE_URL`,
apply the migrations, and drop it again. They never touch `docura`. Redis and email are faked, so
you don't need either running. The test files share that database, so they run one at a time
(`--runInBand`).

| Type | Where | What runs for real | What is faked |
|---|---|---|---|
| Unit | `src/**/*.spec.ts` | One class or function | Everything it depends on |
| Integration | `test/integration/*.int-spec.ts` | Services and repositories with PostgreSQL (`docura_test_integration`) | Nothing: there is no HTTP, Redis or email in these tests |
| End-to-end | `test/*.e2e-spec.ts` | The whole app over HTTP, with PostgreSQL (`docura_test`) | Redis and email |

The integration tests check what only a real database shows: row locks under
simultaneous requests, the "one live code" rule, expiry times set by PostgreSQL, and
cascading deletes. Their database has a different name, so they can run at the same time
as the end-to-end tests.

To try the Sprint 3 endpoints by hand, follow [docs/swagger-test-cases.md](docs/swagger-test-cases.md).

## API (Sprint 1)

Every route needs a **verified patient** unless it says otherwise (deny by default). The access
levels are, from lowest to highest:

- `@Public()`: anyone.
- `@GuestAllowed()`: guests (`X-Guest-Token`) and signed-in users.
- `@SignedIn()`: any signed-in user, verified or not.
- No decorator: a signed-in user whose email is verified.

Signed-in requests send `Authorization: Bearer <accessToken>`. The guard also checks that the
token's session is still active in PostgreSQL, so signing out and password resets take effect
immediately.

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public | Creates an unverified account, emails a 4-digit code and returns tokens. Registering again with an unverified email updates it and sends a fresh code |
| `POST` | `/api/auth/verify-email` | Public | Verifies the email with the code and returns the user, tokens and an optional `bookingResume`. Send `X-Guest-Token` to carry guest history over |
| `POST` | `/api/auth/resend-verification-code` | Public | Sends a new code; the old one stops working |
| `POST` | `/api/auth/sign-in` | Public | Email and password. 10 consecutive failures lock the account for 15 minutes |
| `POST` | `/api/auth/refresh` | Public | Swaps a refresh token for new tokens. Replaying a used refresh token ends the whole session |
| `POST` | `/api/auth/sign-out` | Signed in | Ends this device's session only |
| `POST` | `/api/auth/sign-out-all` | Signed in | Ends every session of the user |
| `POST` | `/api/auth/forgot-password` | Public | Emails a reset code. Unknown emails get the same answer and nothing is sent |
| `POST` | `/api/auth/resend-reset-code` | Public | "Resend Code" on the reset screen: a new code, at most 3 per code |
| `POST` | `/api/auth/verify-reset-otp` | Public | Checks the reset code and returns a `resetToken` valid for 10 minutes. Every failure is `RESET_CODE_INVALID` |
| `POST` | `/api/auth/reset-password` | Public | Sets the new password with the `resetToken`, ends every session and emails a security alert |
| `POST` | `/api/auth/guest` | Public | Starts a guest session and returns a guest token |
| `PUT` | `/api/auth/guest/booking-intent` | Guest allowed | Saves the doctor, clinic and time a guest picked |
| `GET` | `/api/auth/guest/history` | Guest allowed | Recent searches and AI conversations |
| `GET` | `/api/auth/guest/history/conversations/:id` | Guest allowed | One AI conversation |
| `POST` | `/api/auth/guest/claim` | Verified patient | Moves a guest's history into the account and returns the saved booking choice |
| `GET` | `/api/health` | Public | PostgreSQL and Redis status (`503` if either is down) |

Codes are 4 digits and valid for 3 minutes. Each code can be used once and only for its purpose:
a reset code cannot verify an email. A code dies after 5 wrong attempts. A new code can be
requested after 60 seconds, at most 3 times per code and 5 times per hour per email.

`forgot-password`, `resend-reset-code` and `verify-reset-otp` never answer in under 300 ms, and a wrong, expired, used or blocked
reset code gets one answer, `RESET_CODE_INVALID`, so neither the answer nor its timing shows
whether an email is registered. The 5-attempt limit still applies; it is just not announced.

### Errors

Every error has the same shape:

```json
{
  "statusCode": 400,
  "code": "VALIDATION_FAILED",
  "message": "Validation failed",
  "errors": [{ "field": "email", "message": "Invalid email address", "code": "invalid_format" }],
  "details": {}
}
```

`errors` (field problems) and `details` (for example `retryAfterSeconds` on a `429`) appear only
when relevant. The app should branch on `code`, not on `message`. Unexpected failures return
`500 INTERNAL_ERROR` without internal details; the server log has them, without SQL parameters
or secrets.

Every response carries an `X-Correlation-Id` header. Send your own (8 to 64 letters, digits or
dashes) to trace a request. Events and error logs carry the same id.

## Events

Services publish domain events after their database transaction commits. Consumers do the slow
work (email) separately, so a mail outage never fails or rolls back a registration.

| Event | Published when | Payload | Consumers |
| --- | --- | --- | --- |
| `user.registered` | A new account is created | `userId` | None yet |
| `auth.verification_code_issued` | Registration, resend and forgot-password | `userId`, `codeId`, `purpose`, `email`, `name`, `code`, `expiresAt` | `VerificationEmailConsumer` sends the verification or reset email, unless the code was replaced in the meantime |
| `user.email_verified` | An email is verified | `userId`, `verifiedAt` | None yet |
| `auth.signed_out` | One session ends | `sessionId` | None yet |
| `auth.signed_out_all` | Every session of a user ends | `userId`, `sessionsEnded` | None yet |
| `auth.refresh_token_reused` | A rotated refresh token is replayed and its session is revoked | `userId`, `sessionId` | None yet (security alert) |
| `user.password_changed` | A password reset completes and all sessions end | `userId`, `email`, `name`, `changedAt` | `VerificationEmailConsumer.passwordChanged` sends the security alert email |

Delivery uses the in-process `EventBus` (`src/common/events/event-bus.ts`):

- Each consumer is retried 4 times with exponential backoff (2, 4 and 8 seconds). After that the
  event is pushed to the Redis list `docura:v1:events:dead-letter` instead of being dropped.
- Consumers are idempotent: a consumer that handled an `eventId` skips it the next time.
- Events that must not be lost are saved in `outbox_events` first (see [BOOK-4](#sprint-3-checkout-and-payment-book-4)).
- Logs show the event name, `eventId` and `correlationId` only. Payloads hold emails and codes, so
  they are never logged.

The guest events are described under [Guest events](#guest-events), and the booking and payment
events under [BOOK-4](#sprint-3-checkout-and-payment-book-4), [BOOK-5](#sprint-3-my-bookings-and-prescriptions-book-5) and [ENG-2](#sprint-4-ask-a-doctor-eng-2).

## Redis keys

| Key | TTL | Purpose |
| --- | --- | --- |
| `docura:v1:ratelimit:otp:{purpose}:{email}:cooldown` | 60 s | Wait before another code |
| `docura:v1:ratelimit:otp:{purpose}:{email}:hourly` | 1 h | Codes sent this hour (max 5) |
| `docura:v1:ratelimit:otp:{purpose}:{email}:resends` | 1 h | Resends of the current code (max 3) |
| `docura:v1:auth:login:{email}:attempts` | 15 min | Consecutive failed sign-ins |
| `docura:v1:auth:login:{email}:lock` | 15 min | Lock after 10 failures |
| `docura:v1:quota:guest-ai:{deviceId}:{day}` | Until midnight UTC | Guest AI messages today (max 10) |
| `docura:v1:events:handled:{consumer}:{eventId}` | 7 days | Consumer idempotency |
| `docura:v1:events:dead-letter` | None (list) | Failed event deliveries, kept for a manual replay |

`{purpose}` is `email_verification` or `password_reset`. If Redis is down, rate limits and the
login lockout fail closed: the API answers `503` instead of skipping the limit. Event
idempotency fails open: the consumer runs anyway.

## Guest access and account transition

- `POST /api/auth/guest` returns a guest token. Store it on the device and send it in `X-Guest-Token`. Send the previous token when starting a new guest session after signing out to preserve the installation's daily AI allowance. Save the replacement token before browsing again.
- Routes require a verified patient by default. Apply `@GuestAllowed()` to shared discovery or AI routes. The guard resolves an optional patient or guest identity. Apply `@Public()` to entry points that do their own authentication, such as registration.
- Save a booking selection with `PUT /api/auth/guest/booking-intent` (doctor ID, clinic ID and ISO timestamp in `startsAt`). The app can then prompt for sign-up or sign-in. Send the same `X-Guest-Token` when verifying email. The optional `data.bookingResume` indicates whether the selected time has passed or needs an availability check by the booking module.
- When login lands, it can call `GuestPromotionService.claim(tx, userId, guestToken)` inside its successful authenticated transaction, or the verified client can call `POST /api/auth/guest/claim` with both credentials. This endpoint also lets the client retry a claim. A different patient cannot obtain the claimed booking or history.
- Discovery should call `GuestHistoryService.rememberSearch` after an accepted search. Ask AI should call `GuestAiQuotaService.reserveMessage` before sending an accepted guest message to the provider, then record conversation messages with `GuestHistoryService`. The daily limit resets at midnight UTC and applies per server-issued installation identity. Both guest and patient history are available through `GET /api/auth/guest/history` and `GET /api/auth/guest/history/conversations/:id`.

### Guest events

| Event | When | Payload | Consumer |
| --- | --- | --- | --- |
| `auth.guest_session_claimed` | Authentication claims a guest session and writes the outbox row in the same transaction | Guest ID, patient ID, event ID and correlation ID | PostgreSQL outbox worker transfers searches and conversations |
| `auth.guest_history_transferred` | The history transfer and the processed marker commit | Guest ID and patient ID | In-process event bus for subscribers |

Workers use row locks so only one instance processes a job at a time. The transfer and processed marker commit together. Failures back off and remain visible in the outbox with `failed_at` after five attempts. Migration `0002_sprint1_guest_access` adds the guest tables and outbox.

## Sprint 2 catalog API (CAT-1 and CAT-2)

| Method and path | Response or request body |
| --- | --- |
| `GET /api/catalog/home` | Public categories, Top Doctors, article teasers, search and Ask a Doctor prompts. Verified patients also receive their name, optional avatar, unread indicator, favorite state, and any eligible upcoming appointment or recent visit. |
| `GET /api/catalog/categories` | Categories in name order. |
| `GET /api/catalog/top-doctors` | Eligible doctor cards using the same ordering and fee as Home, with favorite state for verified patients. |
| `GET /api/catalog/doctors` | Search results (CAT-3) with the nine filters below (CAT-4). Optional `q` (doctor or specialty name), `specialtyId`, `sort` (`recommended`, `price_low_to_high`, `price_high_to_low`), `page` and `limit` (default 10, maximum 50). No match returns `200` with the code `NO_DOCTORS_FOUND`. |
| `GET /api/catalog/governorates` | Governorates in name order, for the Filter screen. |
| `GET /api/catalog/governorates/:id/cities` | Cities of one governorate in name order. |
| `GET /api/catalog/articles` | Published article cards, most recent first. |
| `GET /api/catalog/articles/:id` | Full published article body. Draft, scheduled, and unknown articles return `404`. |
| `GET /api/catalog/search/suggestions?q=den` | An object with `specialties` and `doctors` arrays. Render the specialty group first. Each item contains an ID, name, and type. |
| `GET /api/catalog/search/history` | Up to 20 searches with `id`, `term`, and `searchedAt`, newest first. |
| `POST /api/catalog/search/history` | Send `{"term":"Dentistry"}` when a search is submitted or selected. Returns `204`. Suggestions alone leave history unchanged. |
| `DELETE /api/catalog/search/history/:id` | Remove one entry from the caller's history. Returns `204`. |
| `DELETE /api/catalog/search/history` | Clear the caller's search history. Returns `204`. |

Send a verified patient's bearer token for personalized data, or `X-Guest-Token` for guest history. Public catalog reads also accept requests without credentials. The category, Top Doctors, and article lists accept `limit` (default 20, maximum 50) and `offset` (default 0).

Doctor cards include active verified doctors with an active listing at an active clinic. The price is the **lowest eligible clinic fee in EGP**. Top Doctors order by rating, completed-visit count, rating count, then ID. Search results use the same doctors and the same fee; Most Recommended orders by `(rating × reviews + 3 × 10) / (reviews + 10)`, so a few perfect reviews do not outrank many good ones, then by ID. Suggestions match case-insensitive substrings. Within each group, exact names come first, then earlier matches and name/ID ties. Queries shorter than two characters return empty groups. Search history reuses AUTH-5 storage and transfer.

Catalog, booking, favorites, and notifications code should share the tables in `src/database/schema/catalog.ts`. Home reads the next confirmed appointment, most recent completed visit, unread notification state, and favorites from those tables. The patient greeting uses `Africa/Cairo`. A booking writer should store the selected doctor-clinic pair. Search Results and Filters can use the doctor eligibility and lowest-fee rules in `CatalogService`.

Redis caches public Home sections for 45–54 seconds and suggestions for 30–39 seconds. Reads fall back to PostgreSQL if Redis is unavailable. Catalog writers should publish events after committing changes. `CatalogCache` listens to doctor, clinic, specialty, article, and appointment-completed events. The event consumer rotates the cache generation, and the TTL bounds staleness if delivery is interrupted. Concurrent cache fills share one query per API instance and expiry has a small randomized spread. Patient details and history are fetched outside the shared cache.

### Doctor filters (CAT-4)

All filters of `GET /api/catalog/doctors` are optional and work together with search, sort and pages. A filter that is not sent does not limit anything.

| Filter | Values |
| --- | --- |
| `gender` | `male`, `female` |
| `availability` | `any_day`, `today`, `tomorrow` |
| `place` | `clinic`, `center`, `hospital` |
| `title` | `professor`, `consultant`, `specialist` |
| `governorateId`, `cityId` | IDs from the two lists above. A city outside the governorate returns `400` with the code `CITY_NOT_IN_GOVERNORATE`. |
| `specialtyId` | An ID from `/api/catalog/categories` |
| `minPrice`, `maxPrice` | Whole EGP from 0 to 1000. `maxPrice=1000` means 1000 and above. |
| `minRating` | 1 to 5, meaning that many stars and above |

- The first four accept several values: `?gender=male,female` or `?gender=male&gender=female`. Choosing every value is the same as choosing none, and `any_day` turns the availability filter off.
- `today` and `tomorrow` are days in `Africa/Cairo`. The doctor needs a row in `slots` that is in the future and has no appointment at that time, except a cancelled one. When slot holds are added in Sprint 3, an active hold should also block the slot in `hasFreeSlot()`.
- Place, location and availability must match at the same clinic. Price uses the fee on the card.
- Gender, title, place type and city can be empty in the database. Such a doctor is hidden only while that filter is used.

### Local catalog demo

Apply the migrations and optionally seed example categories, doctors, clinic fees, and articles. Set `DATABASE_URL` to a development database. If you use the local config from the DOCURA setup, run:

```powershell
node --env-file=config/.env.docura.local node_modules/drizzle-kit/bin.cjs migrate
node --env-file=config/.env.docura.local -r ts-node/register scripts/seed-catalog.ts
```

The seed is safe to rerun with the same IDs. Run it against your development database and restart the API or allow the public cache TTL to pass before checking a previously cached Home.

For the filters, add 60 sample doctors and then their genders, titles, cities and free slots for the next 7 days. Both read `config/.env.dev`. Run the second one again when the slots are over.

```powershell
npx ts-node src/database/seed.doctors.ts
npx ts-node src/database/seed.filters.ts
```

To fill My Bookings, sign up first, and then run `npx ts-node src/database/seed.bookings.ts`. It gives every verified account an upcoming, two completed, a cancelled and a no-show appointment. One of the completed ones has a prescription. `npx ts-node src/database/seed.questions.ts` adds three Ask a Doctor questions: answered, waiting, and waiting for more than 24 hours.

## Sprint 3 doctor profile and slot holds (BOOK-1 and BOOK-2)

| Method and path | Behavior |
| --- | --- |
| `GET /api/doctors/:doctorId` | Public profile, metrics, reviews and active clinic fees. Verified patients also receive their favorite and notification state. |
| `GET /api/doctors/:doctorId/clinics/:clinicId/availability?date=YYYY-MM-DD` | Selected clinic fee, booking window and slots grouped into morning, afternoon and night in Cairo time. Today is the default date. Past, held and booked slots are disabled. |
| `POST /api/booking/holds` | Verified patients send `slotId` and `expectedFeePiastres` from availability. Returns the hold ID, expiry and locked fee. A retry by the owner returns the existing hold for the same slot. |
| `GET /api/booking/holds/:holdId` | Read an active hold in the caller's own checkout. |
| `DELETE /api/booking/holds/:holdId` | Release the caller's hold when leaving checkout. Returns `204`. |

BOOK-1 uses the existing `slots` table as the dated schedule for each doctor and clinic. The booking window includes today and the next 29 Cairo dates. Availability reads PostgreSQL on every request so bookings and holds show up immediately, including in the catalog's Today and Tomorrow filters. Static profile content and reviews use the catalog cache. Use the existing filter seed to populate upcoming development slots.

Guests can save `doctorId`, `clinicId` and `startsAt` with `PUT /api/auth/guest/booking-intent`. Continue from the returned `bookingResume` after verification or `POST /api/auth/guest/claim`. Reload the clinic date to resolve the slot ID and current availability before reserving.

The database locks the doctor row before checking availability or creating a hold. An active hold or overlapping appointment blocks the time across clinics. Holds last 10 minutes, with expiry applied at read time and a multi-instance-safe sweep for cleanup. A fee change before hold creation returns `SLOT_PRICE_CHANGED`. The stored price remains fixed once a hold is created.

Checkout (BOOK-4) uses `SlotHoldsService`: `lockForCheckout` before the card is charged, `extendForThreeDS` when the bank asks for a challenge (five more minutes, once), and `takePaidSlot` in the transaction that saves the appointment. Every appointment writer, also in BOOK-7, should lock the same doctor row before changing slot occupancy.

## Sprint 3 saved payment cards (BOOK-3)

| Method and path | Behavior |
| --- | --- |
| `GET /api/payment/cards` | The caller's saved cards, newest first, and `selectedCardId`: the newest card that has not expired. Expired cards are listed with `expired: true` and are never selected. |
| `POST /api/payment/cards` | Add New Card with Save Card ticked. Body: `paymentMethodId` (the Stripe id the app got, `pm_...`) and `holderName`. Returns the card. Sending the same card again returns the saved one. |
| `PATCH /api/payment/cards/:cardId` | Change `holderName`, `expiry` (`MM/YY`) or both. Nothing else can be changed. |
| `DELETE /api/payment/cards/:cardId` | Remove a card. Returns `204`. The row stays (with `deleted_at`) so past payments keep their card details. |
| `GET /api/payment/holds/:holdId/summary` | Booking Price and Total for the Payment Method screen, from the fee locked on the hold (BOOK-2). In piasters only: `20000` is EGP 200.00, so the app divides by 100 to show it. |

All of them need a verified patient. Another user's card answers `404 CARD_NOT_FOUND`. Responses have `Cache-Control: no-store`. Successful answers use the `{ code, message, data }` shape, like sign-in: `CARDS_LISTED`, `CARD_SAVED` (`201`), `CARD_UPDATED` and `PRICE_SUMMARY`.

**Card numbers never reach our server.** The app sends the card number, CCV and expiry date to Stripe with the Stripe SDK, and sends only the returned `pm_...` id here. We store the brand, last 4 digits, cardholder name, expiry month and year, and Stripe's id. A body with `cardNumber`, `ccv` or any other extra field is refused with `400`.

When Save Card is not ticked, the app doesn't call `POST /api/payment/cards`; checkout (BOOK-4) takes the `pm_...` id for that one payment.

Each user gets one Stripe customer the first time they save a card (`payment_customers`). Checkout (BOOK-4) calls `PaymentMethodsService.cardForPayment(userId, cardId)`: it returns the Stripe card and customer ids, and refuses another user's card (`CARD_NOT_FOUND`) or an expired one (`CARD_EXPIRED`).

| Code | Status | When |
| --- | --- | --- |
| `CARD_NOT_FOUND` | 404 | No such card for this user, or it was deleted |
| `CARD_NOT_ACCEPTED` | 400 | Stripe refused the card (wrong id, declined, or another customer's card) |
| `CARD_EXPIRED` | 400 | The card's expiry month has passed (Cairo time) |
| `PAYMENTS_NOT_CONFIGURED` | 503 | `STRIPE_SECRET_KEY` is not set |
| `PAYMENT_PROVIDER_UNAVAILABLE` | 503 | Stripe could not be reached, or the key is wrong |

All the code that talks to Stripe is in `src/stripe` (`StripeModule`). `PaymentModule` imports it and uses `CardProvider`, never the Stripe client. Checkout uses `PaymentProvider` in the same way.

### Trying it with Stripe test mode

1. In a Stripe account, turn on **Test mode** and copy the **Secret key** (`sk_test_...`) from Developers → API keys.
2. Add it to `config/.env.dev` as `STRIPE_SECRET_KEY=sk_test_...` and restart the app. Live keys (`sk_live_...`) are refused outside production.
3. Use one of Stripe's test card ids as `paymentMethodId`, for example `pm_card_visa` or `pm_card_mastercard`.

The tests never call Stripe: they use `test/support/fake-card-provider.ts`.

## Sprint 3 checkout and payment (BOOK-4)

| Method and path | Behavior |
| --- | --- |
| `POST /api/payment/checkout` | The Confirm button. Header `Idempotency-Key`: a new id for each checkout, the same one when the app retries. Body: `holdId`, and either `cardId` (a saved card) or `paymentMethodId` (a card for this payment only, not saved). Charges the fee locked on the hold. |
| `POST /api/payment/checkout/:paymentId/finish` | Call it after the bank's screen, or to ask again while the payment is processing. Safe to repeat. |
| `POST /api/payment/stripe/webhook` | Called by Stripe, not by the app. Needs `STRIPE_WEBHOOK_SECRET`. |

The first two need a verified patient. The app looks at `code` to choose the screen:

| Code | Status | Screen |
| --- | --- | --- |
| `APPOINTMENT_BOOKED` | 200 | Done. `data` has the appointment, `summary` ("On Tuesday, July 30 at 3:00 PM with Dr. Ahmed Mohamed"), `reminder` and `receipt` (`totalPiastres`, in piasters) |
| `PAYMENT_ACTION_REQUIRED` | 200 | The bank's screen (3-D Secure). Give `data.clientSecret` to the Stripe SDK, then call `finish` |
| `PAYMENT_PROCESSING` | 200 | Wait, then call `finish` again after a few seconds |
| `PAYMENT_DECLINED` | 402 | Failed. Nothing was charged and the slot is free again, so Try Again starts with a new hold |
| `HOLD_EXPIRED` | 409 | Nothing was charged. Choose a slot again |
| `PAYMENT_REFUNDED` | 409 | Rare: charged, but the slot could not be booked. The money goes back by itself |
| `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_REUSED` | 400 / 409 | The key is missing, or was used for another hold |

**How a payment works** (`checkout.service.ts`):

1. A short transaction checks the hold and saves a row in `payments`.
2. Stripe creates the payment (no money moves yet), we save its id, and then Stripe charges the card.
3. A second short transaction saves the appointment, uses up the hold and saves the `appointment.booked` event.

No transaction is open while we wait for Stripe.

**Never charged twice.** `payments.hold_id` is unique, so a hold can be paid only once, whatever key the app sends. A second tap gets the answer of the first one.

**Never charged without an appointment.** If the app stops after step 2, the row from step 1 is still `processing`. Three things can finish it: the app's retry, Stripe's webhook, or `PaymentReconciler`, which checks unfinished payments every minute. They ask Stripe what happened, then book the slot, free it, or refund the card when the slot is gone. The row is locked while booking, so only one of them does it.

**After the booking.** `OutboxService` reads saved events every 2 seconds and gives them to the consumers. If email is down, the booking is not affected.

| Event | Consumers |
| --- | --- |
| `appointment.booked` | `NotificationsConsumer` adds the in-app notification, `BookingEmailConsumer` sends the email, `RemindersService` schedules the reminder |
| `appointment.reminder_due` | The in-app notification and the reminder email |
| `payment.refunded` | The in-app notification |

The reminder comes 24 hours before the appointment, or 2 hours before when it was booked later than that. `RemindersService` checks every minute, and skips an appointment that is not `confirmed` any more, so BOOK-6 has nothing to do for reminders. BOOK-7 should change `remind_at` and clear `handled_at`.

Payments, outbox events and reminders are picked up with `FOR UPDATE SKIP LOCKED`, so several copies of the app can run together.

### Trying checkout with Stripe test mode

Use these test cards as `paymentMethodId`: `pm_card_visa` (paid), `pm_card_visa_chargeDeclined` (declined) and `pm_card_threeDSecure2Required` (3-D Secure). The steps are in [docs/swagger-test-cases.md](docs/swagger-test-cases.md).

The webhook is optional on your computer. To try it, install the [Stripe CLI](https://docs.stripe.com/stripe-cli), run `stripe listen --forward-to localhost:5000/api/payment/stripe/webhook`, and put the `whsec_...` it prints in `config/.env.dev`.

The tests never call Stripe: they use `test/support/fake-payment-provider.ts`.

## Sprint 3 My Bookings and prescriptions (BOOK-5)

| Method and path | Behavior |
| --- | --- |
| `GET /api/appointments?tab=all&page=1&limit=10` | My Bookings. `tab` is `all`, `upcoming`, `completed` or `cancelled`. Ordered by the time of the visit, newest first. An empty tab answers `200` with `NO_BOOKINGS` and the text of the empty screen. |
| `GET /api/appointments/:appointmentId` | One booking card. |
| `POST /api/appointments/:appointmentId/prescription/download-link` | The Select type popup. Body: `format`, `pdf` or `image`. Returns a `url` that works for 5 minutes. |
| `GET /api/appointments/:appointmentId/prescription/file?...` | That `url`. The answer is the file. After a `200` the app shows "Downloaded Successfully!". |
| `POST /api/admin/appointments/:appointmentId/prescription` | Back office only. Adds the prescription, as `file` in `multipart/form-data`. |
| `POST /api/admin/appointments/:appointmentId/no-show` | Back office only. The patient did not come. |

The first four need a verified patient. Another patient's appointment or prescription answers `404`, the same as one that does not exist.

**The status decides the buttons.** Every card has `status` and `actions`. `enabled: false` means that the button is shown in grey.

| `status` | `actions` |
| --- | --- |
| `upcoming` | `CANCEL`, and `RESCHEDULE` (grey in the last 24 hours, and after one reschedule) |
| `completed` | `DOWNLOAD_PRESCRIPTION` (grey when there is no prescription) |
| `cancelled` | `RE_BOOK` (grey when the doctor or clinic stopped working). `refund` shows the money that is on its way |
| `no_show` | None. It is only in the All tab, because it is not a completed visit |

**Re-Book** has no endpoint of its own. The app opens the normal booking screen with `doctor.id` and `clinic.id` of the card, so the cancelled appointment never changes.

**Completed by the clock.** `AppointmentLifecycleService` looks every minute for `confirmed` appointments whose time has come and makes them `completed`. My Bookings also looks at the clock (`appointment-status.ts`), so a visit is in the right tab from the first second. A no-show is final: it is never completed, cancelled or refunded.

**Prescriptions are private.**

- The files are in the `prescriptions` table, not in a public folder.
- The link is signed with the patient's id, the appointment, the format and the end time. The app has to send the access token too, so a forwarded link is useless.
- After 5 minutes the link answers `410 DOWNLOAD_LINK_EXPIRED`, and the app asks for a new one.

**One upload, two formats.** The back office sends one PDF, PNG or JPEG of up to 5 MB and 5 pages. The upload makes the other format at once (`prescription-file.ts`), so a broken file is refused there and never reaches the patient. The image of a PDF has all its pages under each other.

| Code | Status | When |
| --- | --- | --- |
| `APPOINTMENT_NOT_FOUND` | 404 | No such appointment for this user |
| `PRESCRIPTION_NOT_FOUND` | 404 | No prescription yet, another patient's prescription, or a link that was changed |
| `DOWNLOAD_LINK_EXPIRED` | 410 | The link is older than 5 minutes |
| `PRESCRIPTION_FILE_REQUIRED` / `PRESCRIPTION_FILE_NOT_ACCEPTED` / `PAYLOAD_TOO_LARGE` | 400 / 422 / 413 | The file is missing, not a good PDF or picture, or too big |
| `APPOINTMENT_NOT_COMPLETED` / `PRESCRIPTION_ALREADY_ISSUED` | 409 | The visit is not completed, or has a prescription already |
| `NO_SHOW_NOT_ALLOWED` | 409 | The visit is not over yet, was cancelled, or has a prescription |
| `ADMIN_KEY_INVALID` / `ADMIN_NOT_CONFIGURED` | 401 / 503 | The `x-admin-key` header is wrong, or `ADMIN_API_KEY` is not set |

There are no admin accounts. The back office sends the secret `ADMIN_API_KEY` in the `x-admin-key` header. Never put this key in the mobile app.

| Event | Consumers |
| --- | --- |
| `appointment.completed` | `CatalogCache` refreshes Home and the doctor profiles |
| `prescription.issued` | `NotificationsConsumer` adds the "Prescription ready" notification |

The steps to try it are in [docs/swagger-test-cases.md](docs/swagger-test-cases.md).

## Sprint 4 Ask a Doctor (ENG-2)

| Method and path | Behavior |
| --- | --- |
| `POST /api/ask-doctor/questions` | Submit. Body: `specialtyId` (from `GET /api/catalog/categories`), `concern` (1 to 50 characters), `symptoms` (1 to 250), `gender` (`male` or `female`) and `age` (1 to 120). All are required. |
| `GET /api/ask-doctor/questions?page=1&limit=10` | The patient's own questions, newest first. |
| `GET /api/ask-doctor/questions/:questionId` | One question, with its `status` and its `answer`. |
| `DELETE /api/ask-doctor/questions/:questionId` | Deletes the question, its answer and its notifications for good. |
| `GET /api/admin/questions?specialtyId=&page=1&limit=10` | For the doctors. The questions that wait for an answer, oldest first. |
| `POST /api/admin/questions/:questionId/answer` | For the doctors. Body: `answer`, up to 2000 characters. |

The first four need a verified patient. A guest gets `401` with the actions `SIGN_IN` and `SIGN_UP`. Another patient's question answers `404`. The last two need the `x-admin-key` header, like in BOOK-5.

| `status` | Meaning |
| --- | --- |
| `pending` | Waiting for a doctor. After 24 hours `bookDoctor` is the shortcut to the doctors of this specialty |
| `answered` | `answer` has the text and the time |
| `emergency` | `urgentCare` has the instructions. No doctor has to answer it |

**The disclaimer** is in every question, so it always travels with the answer. Home also has it, in `askADoctor`, for the form.

**Anonymous.** The doctors get the specialty, the concern, the symptoms, the gender and the age, and nothing about the account. If the patient wrote their own name, an email address or a phone number in the text, the doctor sees `[hidden]` (`hide-identity.ts`).

**Emergencies.** `src/modules/assistant/emergency.ts` is one list for Ask a Doctor and Ask AI. It looks for the signs of the story, in English and in Egyptian Arabic: chest pain, breathing problems, stroke signs, heavy bleeding and thoughts of suicide. It also looks for emergencies in pregnancy, a baby with a fever, and poisoning. When it finds one, the answer is `EMERGENCY_GUIDANCE` and the question never waits in the queue. A simple list of words can't find every emergency, and sometimes it warns for nothing ("no chest pain"). A doctor should review the list and the text before real patients use it.

**The 24-hour promise.** `QuestionDeadlinesService` looks every minute:

| Without an answer for | What happens |
| --- | --- |
| 20 hours | `question.escalated`, a warning in the log, and `escalated: true` in the doctors' list |
| 24 hours | `question.overdue`: the patient gets a notification. A doctor can still answer |

It also deletes every question after 12 months (BR-44).

**Private.** The question and the answer are encrypted in the database (AES-256-GCM, `health-cipher.ts`). Events and notifications have no medical text, because they are not encrypted.

| Code | Status | When |
| --- | --- | --- |
| `VALIDATION_FAILED` | 400 | A field is missing, too long or wrong. `errors` names every field |
| `SPECIALTY_NOT_FOUND` | 400 | The specialty does not exist |
| `QUESTION_NOT_FOUND` | 404 | No such question for this user, or it was deleted |
| `QUESTION_ALREADY_ANSWERED` | 409 | A doctor already answered it, or it was an emergency |
| `ASK_DOCTOR_NOT_CONFIGURED` | 503 | `HEALTH_DATA_SECRET` is not set |

| Event | Consumers |
| --- | --- |
| `question.answered` | `NotificationsConsumer` adds "Your question was answered" |
| `question.overdue` | `NotificationsConsumer` adds "Your question is still waiting" |
| `question.escalated` | None yet. An email to the clinic's team can listen to it |
| `question.emergency_detected` | None. It stays in `outbox_events` as the audit record (BR-42) |

The steps to try it are in [docs/swagger-test-cases.md](docs/swagger-test-cases.md).

## Sprint 4 Notifications inbox (ENG-1)

| Method and path | Behavior |
| --- | --- |
| `GET /api/notifications` | The whole screen: the first page of `newest` and of `old`, and `unreadCount`. |
| `GET /api/notifications?group=old&limit=20&cursor=...` | One group. Send `nextCursor` of the last answer as `cursor` to get the next page. `null` means the end. `limit` is 1 to 50. |
| `GET /api/notifications/unread-count` | The Home bell: `unreadCount` and `hasUnread`. Home also has `hasUnreadNotifications`. |
| `POST /api/notifications/read-all` | "Mark all as Read". Body: `group`, `newest` or `old`. The other group does not change, and a second tap changes nothing. |

All of them need a verified patient. A guest gets `401` with the actions `SIGN_IN` and `SIGN_UP`. Every query starts from the patient's own id, so nobody sees or marks another patient's notifications.

**Newest and Old.** Newest is the last 24 hours, by the clock of the database. The line is `NEWEST_WINDOW_HOURS` in `notification-inbox.ts`.

**What a notification has.** `type` is the event's name. `title` and `body` are English. `params` has the names, times (ISO) and amounts, so the app can write the text in Arabic. `appointmentId` or `questionId` says what a tap opens.

| Event | Consumer | Title |
| --- | --- | --- |
| `appointment.booked` | `NotificationsConsumer` | Booking Confirmed |
| `appointment.reminder_due` | `NotificationsConsumer` | Appointment Reminder |
| `payment.refunded` | `NotificationsConsumer` | Payment returned |
| `prescription.issued` | `NotificationsConsumer` | Prescription ready |
| `question.answered`, `question.overdue` | `NotificationsConsumer` | Your question was answered / is still waiting |
| `doctor.favorited` | `EngagementNotificationsConsumer` | Added to favorites |
| `appointment.cancelled` | `EngagementNotificationsConsumer` | Appointment cancelled |
| `appointment.rescheduled` | `EngagementNotificationsConsumer` | Appointment rescheduled |

Only one of the two consumers listens to each event. `notifications.event_id` is unique, so the same event twice makes one notification.

**Silent reminders.** A reminder is dropped, in the app and by email, when the visit was cancelled or moved after the reminder was made (`reminder-check.ts`).

| Code | Status | When |
| --- | --- | --- |
| `INVALID_CURSOR` | 400 | The cursor was changed or made up |
| `VALIDATION_FAILED` | 400 | A wrong `group` or `limit`, or a `cursor` without a `group` |

## Sprint 4 • Ask AI (ENG-3, ENG-4)

Home exposes `askAI.path`. Send `POST /api/assistant/messages` with JSON and either
`x-guest-token` from `POST /api/auth/guest` or a verified patient's bearer token.

```json
{"message":"My shoulder has hurt for two weeks after the gym"}
```

Use fetch with a streaming body or curl -N. POST requires a streaming client that supports request bodies.
Render the SSE events in order.

| Event | Client behavior |
| --- | --- |
| start | Save conversationId and display disclaimer immediately. |
| delta | Append text as plain text. Keep received chunks if disconnected. |
| done | Read code, optional listings and action. Open action.path for filtered doctor search or navigate to action.screen. Never auto-confirm an action. |

Send the same `conversationId` alongside `message` for follow-ups.
Read the transcript via `GET /api/auth/guest/history/conversations/:id` using either identity.
AUTH-5 transfers it asynchronously after sign-in/claim. A different owner gets 404.
Daily quotas reset at UTC midnight (guest device 10, verified patient 50).
HTTP 429 includes a localized notice and disclaimer. Emergency instructions bypass AI quota.

### Server configuration

The existing PostgreSQL migrations, Redis and auth configuration are required.
Add these optional settings to the ignored `config/.env.dev` or supply them via deployment secrets.

| Setting | Effect |
| --- | --- |
| OPENAI_API_KEY | Enables server-side OpenAI classification. Without it limited bilingual keyword routing is available locally. |
| OPENAI_MODEL | Defaults to gpt-4.1-mini. Requires strict JSON schema support. |
| AI_HISTORY_SECRET | Set a dedicated stable random secret of at least 32 characters before first production use. Defaults to a key derived from CODE_HASH_SECRET. Changing the secret requires re-encrypting old messages. |
| AI_MONTHLY_CALL_LIMIT | Shared Redis call cap, default 1000. Threshold events at 60%, 80%, 100%. This is a call count, not monetary accounting. |

### Safety checks

- Emergency rules in `src/modules/assistant/emergency.ts` (shared with Ask a Doctor) run before any model request. The classifier can also escalate. Review new phrasing with a clinician before deployment. Rules cannot detect every emergency.
- The provider receives the current and up to five preceding user messages with basic secret masking and catalog specialty names. These messages may contain health data. Review consent, provider retention and data protection before enabling external processing. No patient records or server-generated replies are sent.
- Only validated routing fields are consumed. Server-authored bilingual guidance streams to the client. Doctor and appointment facts come from read-only queries. Prices are in piastres and slot timestamps are ISO instants. Availability may change before checkout.
- New message text is encrypted using AES-256-GCM. Legacy plaintext remains readable. The server checks ownership on read and append. A supplied patient ID is rejected.
- Provider timeout, invalid responses and outages produce a localized retry message. ENG-5 owns cost ledgers, monetary ceilings, retention and deletion workflows.

Run `npm test -- --runInBand assistant` and `npm run test:e2e -- assistant.e2e` against a disposable test database.
