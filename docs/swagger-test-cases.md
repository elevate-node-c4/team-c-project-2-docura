# Test the Sprint 3 and 4 APIs on Swagger

78 test cases: doctor profile, time slots, slot holds, saved cards, checkout, My Bookings and
prescriptions (BOOK-1 to BOOK-5), and Ask a Doctor (ENG-2).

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
| 22 | `GET /api/payment/holds/{holdId}/summary` | the `holdId` | `200`, `"totalPiastres": 100000` (piasters: 1000 EGP) |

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

## Part 7: pay and book (BOOK-4)

Use `POST /api/payment/checkout` for cases 35 to 41. It has two inputs:

- `idempotency-key` box: any text without spaces, for example `test-1`. Use a **new** one for each
  case, unless the case says to repeat it.
- the body, as below.

First do case 16 again for a new `holdId`. (Case 34 released the old one.)

**35. No key** → `400` `IDEMPOTENCY_KEY_REQUIRED`. Leave the `idempotency-key` box empty.

```json
{ "holdId": "PASTE_HOLD_ID", "paymentMethodId": "pm_card_visa" }
```

**36. Two cards** → `400`, "Send cardId or paymentMethodId, not both"

```json
{ "holdId": "PASTE_HOLD_ID", "paymentMethodId": "pm_card_visa", "cardId": "11111111-1111-4111-8111-111111111111" }
```

**37. A declined card** → `402` `PAYMENT_DECLINED`, the Failed screen. In the availability request from
case 8, the slot is `available` again.

```json
{ "holdId": "PASTE_HOLD_ID", "paymentMethodId": "pm_card_visa_chargeDeclined" }
```

**38. The same hold after it failed**, with a new key → `409` `HOLD_EXPIRED`

```json
{ "holdId": "PASTE_HOLD_ID", "paymentMethodId": "pm_card_visa" }
```

**39. Pay with your saved Visa.** Do case 16 again for a new `holdId`. → `200` `APPOINTMENT_BOOKED`, the
Done screen. `totalPiastres` is `100000`, which is 1000 EGP.

```json
{ "holdId": "PASTE_NEW_HOLD_ID", "cardId": "PASTE_CARD_ID" }
```

**40. Execute case 39 again**, with the same key → the same answer, with the same `paymentId`. You are
not charged again.

After case 39, check:

- the availability request from case 8 → the slot is now `booked`
- `GET /api/catalog/home` → the visit is in `upcomingAppointment`, and `hasUnreadNotifications` is `true`
- your email → "Your DOCURA appointment is booked"
- the Stripe dashboard in test mode → one payment of EGP 1,000.00

**41. A card that needs the bank (3-D Secure).** Hold **another** slot first: do case 16 with a different
`slotId`. → `200` `PAYMENT_ACTION_REQUIRED`, with a `clientSecret`. Copy the `paymentId`.

```json
{ "holdId": "PASTE_NEW_HOLD_ID", "paymentMethodId": "pm_card_threeDSecure2Required" }
```

**42.** `GET /api/booking/holds/{holdId}` with this hold → `expiresAt` is now 15 minutes after `createdAt`

**43.** `POST /api/payment/checkout/{paymentId}/finish` with the `paymentId` → still
`PAYMENT_ACTION_REQUIRED`. Swagger can't show the bank's screen, so this payment can't be completed
here. When the hold ends, the app cancels it: a few minutes later the same request answers `402`.

## Part 8: My Bookings (BOOK-5)

Do this once, from the project folder. The first command adds sample bookings to your account. The
second one makes the admin key and saves it in `config/.env.dev`. Then restart the app.

```powershell
npx ts-node src/database/seed.bookings.ts
```

```powershell
node -e "require('fs').appendFileSync('config/.env.dev', '\nADMIN_API_KEY=' + require('crypto').randomBytes(32).toString('hex') + '\n')"
```

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 44 | `GET /api/appointments` | nothing | `200` `BOOKINGS_FOUND`, with all your bookings, newest first |
| 45 | same | `tab` = `upcoming` | only `upcoming` ones, with `CANCEL` and `RESCHEDULE` |
| 46 | same | `tab` = `completed` | 2 sample visits. `DOWNLOAD_PRESCRIPTION` is `"enabled": true` for one and `false` for the other |
| 47 | same | `tab` = `cancelled` | `RE_BOOK` |
| 48 | same | `limit` = `2`, `page` = `2` | the next 2 bookings, and `totalPages` |
| 49 | same | `tab` = `cancelled`, `page` = `50` | `200` with `"bookings": []` |
| 50 | `GET /api/appointments/{appointmentId}` | the id that does not exist | `404` `APPOINTMENT_NOT_FOUND` |

The no-show visit is only in `all`, and it has no actions.

From case 46, copy two ids: `withPrescription` (`"enabled": true`) and `withoutPrescription`
(`"enabled": false`).

**Download.** Use `POST /api/appointments/{appointmentId}/prescription/download-link`.

**51.** `withPrescription` → `200` `PRESCRIPTION_LINK_READY`, with a `url` that works for 5 minutes

```json
{ "format": "pdf" }
```

**52.** Open `GET /api/appointments/{appointmentId}/prescription/file` and fill in the same
`appointmentId`, and `format`, `expires` and `signature` from the `url` of case 51 → `200` and a
**Download file** link

**53. Case 52 again, with `format` = `image`** → `404` `PRESCRIPTION_NOT_FOUND`. A link can't be
changed. Ask for a new one with `{ "format": "image" }`, and it works.

**54. Case 52 again after 5 minutes** → `410` `DOWNLOAD_LINK_EXPIRED`

**55. Paste the `url` in a new browser tab**, after `http://localhost:5000` → `401`. The link alone is
not enough.

**56.** Case 51 with `withoutPrescription` → `404` `PRESCRIPTION_NOT_FOUND`

**The back office.** Copy the value of `ADMIN_API_KEY` from `config/.env.dev` into the `x-admin-key`
box.

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 57 | `POST /api/admin/appointments/{appointmentId}/prescription` | `withoutPrescription`, a wrong key, any PDF or photo | `401` `ADMIN_KEY_INVALID` |
| 58 | same | the right key, and a text file | `422` `PRESCRIPTION_FILE_NOT_ACCEPTED` |
| 59 | same | the right key, and a PDF or photo | `201` `PRESCRIPTION_ISSUED`. Case 46 now shows `"enabled": true` for it |
| 60 | same | case 59 again | `409` `PRESCRIPTION_ALREADY_ISSUED` |
| 61 | `POST /api/admin/appointments/{appointmentId}/no-show` | the id of an upcoming booking | `409` `NO_SHOW_NOT_ALLOWED`. The visit is not over yet |

## Part 9: Ask a Doctor (ENG-2)

Do this once, from the project folder. The first command adds the secrets that are missing in
`config/.env.dev`, and keeps the ones you have. The second one adds three sample questions to your
account. Then restart the app.

```powershell
node -e "const fs=require('fs'),f='config/.env.dev';for(const k of ['ADMIN_API_KEY','HEALTH_DATA_SECRET'])if(!new RegExp('^'+k+'=.','m').test(fs.readFileSync(f,'utf8')))fs.appendFileSync(f,'\n'+k+'='+require('crypto').randomBytes(32).toString('hex')+'\n')"
```

```powershell
npx ts-node src/database/seed.questions.ts
```

Copy the `id` of any speciality from `GET /api/catalog/categories`. This is your `specialtyId`.

**Ask.** Use `POST /api/ask-doctor/questions`, signed in as in part 2.

**62. A good question** → `201` `QUESTION_SUBMITTED`, with `"status": "pending"` and the
`disclaimer`. Copy its `id`: this is your `questionId`.

```json
{
  "specialtyId": "PASTE-THE-SPECIALTY-ID",
  "concern": "Knee pain",
  "symptoms": "My knee hurts when I climb the stairs.",
  "gender": "male",
  "age": 30
}
```

Change one thing in case 62 each time:

| # | Change | Expected |
| --- | --- | --- |
| 63 | `"age": 200` | `400` `VALIDATION_FAILED`, with `"field": "age"` |
| 64 | send only `{}` | `400`, with all five fields in `errors` |
| 65 | `concern` with more than 50 characters | `400` "Please use 50 characters or less" |
| 66 | `"specialtyId"` = the id that does not exist | `400` `SPECIALTY_NOT_FOUND` |
| 67 | `"symptoms": "Severe chest pain and I can't breathe"` | `201` `EMERGENCY_GUIDANCE`, with `"status": "emergency"` and `urgentCare` |
| 68 | `"symptoms": "ألم شديد في الصدر"` | the same as case 67 |
| 69 | sign out on Swagger (**Authorize** → **Logout**) | `401` `UNAUTHENTICATED`, with `SIGN_IN` and `SIGN_UP`. Sign in again after it |

**Your questions.**

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 70 | `GET /api/ask-doctor/questions` | nothing | `200` `QUESTIONS_FOUND`, newest first. "Sample: answered" has an `answer`, and "Sample: too late" has `bookDoctor` |
| 71 | `GET /api/ask-doctor/questions/{questionId}` | your `questionId` | `200`, `"status": "pending"` |

**The doctor.** Put the value of `ADMIN_API_KEY` into the `x-admin-key` box.

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 72 | `GET /api/admin/questions` | the right key | `200`, the oldest first, with no name and no email. The emergencies are not there |
| 73 | same | a wrong key | `401` `ADMIN_KEY_INVALID` |
| 74 | `POST /api/admin/questions/{questionId}/answer` | your `questionId` and `{ "answer": "Rest your knee for a week." }` | `201` `QUESTION_ANSWERED` |
| 75 | same | case 74 again | `409` `QUESTION_ALREADY_ANSWERED` |
| 76 | `GET /api/ask-doctor/questions/{questionId}` | your `questionId` | `"status": "answered"`, with the `answer` and the `disclaimer` |

**Delete.**

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 77 | `DELETE /api/ask-doctor/questions/{questionId}` | your `questionId` | `200` `QUESTION_DELETED` |
| 78 | same | case 77 again | `404` `QUESTION_NOT_FOUND`. It is gone for good |

To see the notifications, do part 10:
case 74 adds "Your question was answered", and case 77 removes it. The "too late" sample gets "Your
question is still waiting" about a minute after the app starts.

## Part 10: Notifications (ENG-1)

Do parts 7 and 9 first, so that there is something to see.

| # | Endpoint | Send | Expected |
| --- | --- | --- | --- |
| 79 | `GET /api/notifications/unread-count` | nothing | `200`, `"hasUnread": true` |
| 80 | `GET /api/notifications` | nothing | `200` with `newest`, `old` and `unreadCount`. Your booking is "Booking Confirmed" |
| 81 | `PUT /api/doctors/{doctorId}/favorite`, then case 80 | your `doctorId` | "Dr. ... has been added to favorite" is the first one in `newest` |
| 82 | `POST /api/notifications/read-all` | `{ "group": "newest" }` | `200` `NOTIFICATIONS_MARKED_READ`. `old` does not change |
| 83 | same | case 82 again | `200`, `"updated": 0` |
| 84 | same | `{ "group": "all" }` | `400` `VALIDATION_FAILED` |
| 85 | `GET /api/notifications` | `group` = `old`, `cursor` = `abc` | `400` `INVALID_CURSOR` |
| 86 | `GET /api/notifications` | sign out first | `401` `UNAUTHENTICATED`, with `SIGN_IN` and `SIGN_UP` |

## If something looks wrong

| You see | Reason |
| --- | --- |
| `401` in parts 3 to 9 | The token ended after 15 minutes. Do part 2 again |
| `403` `EMAIL_NOT_VERIFIED` | This account has not entered its email code yet |
| Empty `workingDates` | There are no slots left. Run the command in "Before you start" |
| `503` `PAYMENTS_NOT_CONFIGURED` | `STRIPE_SECRET_KEY` is missing. Add it and restart the app |
| `500` in parts 7 to 9 | The new tables are missing. Run `npm run db:migrate` |
| `503` `ADMIN_NOT_CONFIGURED` | `ADMIN_API_KEY` is missing. See the start of part 8, and restart the app |
| `503` `ASK_DOCTOR_NOT_CONFIGURED` | `HEALTH_DATA_SECRET` is missing. See the start of part 9, and restart the app |
| "Failed to fetch" | The app is not running |

Some rules are only in the automated tests, because they need a second account or a broken connection:
another patient can't take a held slot or use your cards, and a payment is finished or refunded when
the app stops in the middle. A forwarded prescription link doesn't work for another patient, and an
appointment completes by itself. See `test/booking.e2e-spec.ts`, `test/payment-cards.e2e-spec.ts`,
`test/checkout.e2e-spec.ts` and `test/my-bookings.e2e-spec.ts`. Nobody can open another patient's
question, and the 20 and 24 hour limits work: see `test/ask-doctor.e2e-spec.ts`.
