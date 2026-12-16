# DOCURA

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

Workers use row locks so only one instance processes a job at a time. The transfer and processed marker commit together. Failures back off and remain visible in the outbox with `failed_at` after five attempts. The next database migration adds the guest tables and outbox.

## Sprint 2 catalog API (CAT-1 and CAT-2)

| Method and path | Response or request body |
| --- | --- |
| `GET /api/catalog/home` | Public categories, Top Doctors, article teasers, search and Ask a Doctor prompts. Verified patients also receive their name, optional avatar, unread indicator, favorite state, and any eligible upcoming appointment or recent visit. |
| `GET /api/catalog/categories` | Categories in name order. |
| `GET /api/catalog/top-doctors` | Eligible doctor cards using the same ordering and fee as Home, with favorite state for verified patients. |
| `GET /api/catalog/articles` | Published article cards, most recent first. |
| `GET /api/catalog/articles/:id` | Full published article body. Draft, scheduled, and unknown articles return `404`. |
| `GET /api/catalog/search/suggestions?q=den` | An object with `specialties` and `doctors` arrays. Render the specialty group first. Each item contains an ID, name, and type. |
| `GET /api/catalog/search/history` | Up to 20 searches with `id`, `term`, and `searchedAt`, newest first. |
| `POST /api/catalog/search/history` | Send `{"term":"Dentistry"}` when a search is submitted or selected. Returns `204`. Suggestions alone leave history unchanged. |
| `DELETE /api/catalog/search/history/:id` | Remove one entry from the caller's history. Returns `204`. |
| `DELETE /api/catalog/search/history` | Clear the caller's search history. Returns `204`. |

Send a verified patient's bearer token for personalized data, or `X-Guest-Token` for guest history. Public catalog reads also accept requests without credentials. The category, Top Doctors, and article lists accept `limit` (default 20, maximum 50) and `offset` (default 0).

Doctor cards include active verified doctors with an active listing at an active clinic. The price is the **lowest eligible clinic fee in EGP**. Top Doctors order by rating, completed-visit count, rating count, then ID. Suggestions match case-insensitive substrings. Within each group, exact names come first, then earlier matches and name/ID ties. Queries shorter than two characters return empty groups. Search history reuses AUTH-5 storage and transfer.

Catalog, booking, favorites, and notifications code should share the tables in `src/database/schema/catalog.ts`. Home reads the next confirmed appointment, most recent completed visit, unread notification state, and favorites from those tables. The patient greeting uses `Africa/Cairo`. A booking writer should store the selected doctor-clinic pair. Search Results and Filters can use the doctor eligibility and lowest-fee rules in `CatalogService`.

Redis caches public Home sections for 45–54 seconds and suggestions for 30–39 seconds. Reads fall back to PostgreSQL if Redis is unavailable. Catalog writers should publish events after committing changes. `CatalogCache` listens to doctor, clinic, specialty, article, and appointment-completed events. The event consumer rotates the cache generation, and the TTL bounds staleness if delivery is interrupted. Concurrent cache fills share one query per API instance and expiry has a small randomized spread. Patient details and history are fetched outside the shared cache.

### Local catalog demo

Apply the migrations and optionally seed example categories, doctors, clinic fees, and articles. Set `DATABASE_URL` to a development database. If you use the local config from the DOCURA setup, run:

```powershell
node --env-file=config/.env.docura.local node_modules/drizzle-kit/bin.cjs migrate
node --env-file=config/.env.docura.local -r ts-node/register scripts/seed-catalog.ts
```

The seed is safe to rerun with the same IDs. Run it against your development database and restart the API or allow the public cache TTL to pass before checking a previously cached Home.
