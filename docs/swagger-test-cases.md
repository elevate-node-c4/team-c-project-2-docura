# Test the Sprint 3 APIs on Swagger

34 test cases for the 10 new endpoints: doctor profile, time slots, slot holds and saved cards
(BOOK-1, BOOK-2 and BOOK-3).

Do the parts in order: later cases use ids you copy from earlier ones.

## Before you start

1. **Add free time slots.** The sample slots cover only 7 days. Run this from the project folder
   when they are over:

   ```powershell
   npx ts-node src/database/seed.filters.ts
   ```

2. **Start the app** with `npm run start:dev` and open <http://localhost:5000/api/docs>.
3. Cards need `STRIPE_SECRET_KEY` (a `sk_test_...` key) in `config/.env.dev`. Without it, card
   requests that talk to Stripe answer `503`.

**How to send a request:** click the endpoint → **Try it out** → fill in the boxes → **Execute**.
The answer is under **Server response**. Don't mix it up with the **Responses** list below it, which
is only documentation.

### Values to copy

| Name | Value |
| --- | --- |
| `doctorId` (Ahmed Fathy) | `a89573e3-9ffa-4b6e-b763-82c2c1e19881` |
| `clinicId` 1 (Al Shifa Clinic, 1000 EGP) | `53617a24-c260-42e5-a670-ad92a8f52e94` |
| `clinicId` 2 (Dokki Hospital, 900 EGP) | `b2cec6ec-4210-46bf-bdeb-e781390827f1` |
| An id that does not exist | `11111111-1111-4111-8111-111111111111` |

The doctor and clinic ids are different on every computer. To find yours, run
`GET /api/catalog/doctors` for a doctor id, then `GET /api/doctors/{doctorId}` for the clinic ids.

## Part 1: without signing in

If you are signed in on the page, click **Authorize** → **Logout** first.

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 1 | `GET /api/payment/cards` | nothing | `401` `UNAUTHENTICATED` |
| 2 | `POST /api/booking/holds` | the example, as it is | `401` `UNAUTHENTICATED` |
| 3 | `GET /api/doctors/{doctorId}` | the `doctorId` | `200`. Guests can see a doctor, but there is no `isFavorite` |

## Part 2: sign in

1. Run `POST /api/auth/sign-in` with your email and password. Expected: `200` `SIGNED_IN`.
2. Copy `accessToken` from the answer, without the quotes.
3. Click **Authorize** at the top, paste it in the **bearer** box, click **Authorize**, then **Close**.
   Don't type the word `Bearer`, and leave the **guest** box empty.

The token works for 15 minutes. When you start getting `401`, sign in again.

## Part 3: doctor profile and time slots (BOOK-1)

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 4 | `GET /api/doctors/{doctorId}` | the `doctorId` | `200` with 2 clinics, each with its own `feePiastres`, and now `isFavorite` |
| 5 | same | the id that does not exist | `404` `NOT_FOUND` |
| 6 | same | `abc` | `400`, "uuid is expected" |
| 7 | `GET .../availability` | `doctorId`, `clinicId` 1, no date | `200`. `date` is today, and `lastDate` is 29 days later |
| 8 | same | the same, with a date from `workingDates`, for example `2026-12-26` | `200` with `morning`, `afternoon` and `night` slots |
| 9 | same | the same, with a day after `lastDate`, for example `2027-03-01` | `200` with empty groups. An empty day is not an error |
| 10 | same | the `clinicId` that does not exist | `404` `NOT_FOUND` |
| 11 | same | date `26-12-2026` | Swagger shows a red box and does not send it. The app itself answers `400` |

From case 8, copy the `id` of the **morning** slot. This is your `slotId`.

Times end in `Z` (UTC), so they are 2 hours behind Egypt in winter: `08:00Z` is 10:00 am in Cairo.

## Part 4: hold a slot (BOOK-2)

Use `POST /api/booking/holds` for cases 12 to 17. Prices are in piasters: `100000` is 1000 EGP.

**12. A price that is too low** → `409` `SLOT_PRICE_CHANGED`, with the real price in `details`

```json
{ "slotId": "PASTE_SLOT_ID", "expectedFeePiastres": 5000 }
```

**13. A negative price** → `400` `VALIDATION_FAILED`, field `expectedFeePiastres`

```json
{ "slotId": "PASTE_SLOT_ID", "expectedFeePiastres": -1 }
```

**14. An empty body** → `400` `VALIDATION_FAILED`, with 2 errors

```json
{}
```

**15. A slot that does not exist** → `409` `SLOT_UNAVAILABLE`

```json
{ "slotId": "11111111-1111-4111-8111-111111111111", "expectedFeePiastres": 100000 }
```

**16. The right price** → `201`. `expiresAt` is 10 minutes after `createdAt`. Copy the `id`: this is
your `holdId`.

```json
{ "slotId": "PASTE_SLOT_ID", "expectedFeePiastres": 100000 }
```

**17. Send case 16 again** → `201` with the **same** `id`. A double tap doesn't make a second hold.

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 18 | `GET .../availability` | the same as case 8 | the morning slot is now `"status": "held"`, `"available": false` |
| 19 | same | the same, with `clinicId` 2 | its morning slot is `held` too: the doctor can't be in two clinics at once |
| 20 | `GET /api/booking/holds/{holdId}` | the `holdId` | `200` with the same hold |
| 21 | same | the id that does not exist | `404` `HOLD_NOT_FOUND` |
| 22 | `GET /api/payment/holds/{holdId}/summary` | the `holdId` | `200`, `"total": "1000.00"` |

The hold ends after 10 minutes. If you get `409` `HOLD_EXPIRED` in cases 20 or 22, do case 16 again and
use the new `holdId`.

## Part 5: saved cards (BOOK-3)

Never type a real card number. These ids are Stripe's test cards.

**23.** `GET /api/payment/cards` → `200`, with `"cards": []` and `"selectedCardId": null` if you have no
cards yet

Use `POST /api/payment/cards` for cases 24 to 28.

**24. A Visa card** → `201` `CARD_SAVED`, `**** **** **** 4242`. Copy the `id`: this is your `cardId`.

```json
{ "paymentMethodId": "pm_card_visa", "holderName": "Ahmed Mohamed" }
```

**25. A Mastercard** → `201`, `**** **** **** 4444`. Copy this `id` too, for case 33.

```json
{ "paymentMethodId": "pm_card_mastercard", "holderName": "Ahmed Mohamed" }
```

**26. A declined card** → `400` `CARD_NOT_ACCEPTED`

```json
{ "paymentMethodId": "pm_card_chargeDeclined", "holderName": "Ahmed Mohamed" }
```

**27. A card number sent to our server** → `400`, "This field is not allowed" for `cardNumber` and `ccv`

```json
{
  "paymentMethodId": "pm_card_visa",
  "holderName": "Ahmed Mohamed",
  "cardNumber": "4242424242424242",
  "ccv": "123"
}
```

**28. A name with numbers** → `400`, "Enter Full Name"

```json
{ "paymentMethodId": "pm_card_visa", "holderName": "Ahmed 123" }
```

**29.** `GET /api/payment/cards` → `200` with 2 cards, newest first. `selectedCardId` is the Mastercard.

Use `PATCH /api/payment/cards/{cardId}` with the Visa `cardId` for cases 30 to 32.

**30. A new name and date** → `200` `CARD_UPDATED`

```json
{ "holderName": "Ahmed Ali", "expiry": "08/30" }
```

**31. A date that has passed** → `400`, "This date has passed"

```json
{ "expiry": "01/20" }
```

**32. Nothing to change** → `400`, "Send holderName, expiry or both"

```json
{}
```

**33.** `DELETE /api/payment/cards/{cardId}` with the **Mastercard** id → `204` with no body. Execute it
again → `404` `CARD_NOT_FOUND`. In `GET /api/payment/cards`, the Visa is now the selected card.

## Part 6: leave checkout

**34.** `DELETE /api/booking/holds/{holdId}` → `204`. Then check:

- `GET /api/booking/holds/{holdId}` → `409` `HOLD_EXPIRED`
- the availability request from case 8 → the morning slot is `available` again

## If something looks wrong

| You see | Reason |
| --- | --- |
| `401` in parts 3 to 6 | The token ended after 15 minutes. Do part 2 again |
| `403` `EMAIL_NOT_VERIFIED` | This account has not entered its email code yet |
| Empty `workingDates` | There are no slots left. Run the command in "Before you start" |
| `503` `PAYMENTS_NOT_CONFIGURED` | `STRIPE_SECRET_KEY` is missing. Add it and restart the app |
| "Failed to fetch" | The app is not running |

Two rules need a second account, so they are only in the automated tests: another patient can't take a
held slot, and can't see or use your cards. See `test/booking.e2e-spec.ts` and
`test/payment-cards.e2e-spec.ts`.
