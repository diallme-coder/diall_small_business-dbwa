# Architecture & build contract

Next.js 15 (App Router, `src/`), React 19, TypeScript (strict), Tailwind CSS v4, PostgreSQL + Prisma 6, Clerk auth, Stripe Checkout, Vercel Blob (private store) for documents, pdf-lib for PDFs.

## Rules for every contributor
1. **Read first:** `prisma/schema.prisma`, `src/lib/*`, `src/components/ui/index.tsx`, `src/app/globals.css`. These are shared. Do not edit them; if you need a change, say so in your report.
2. **Only write files you own** (table below). Never edit another unit's files. Import other units' components by the exact paths listed under "Cross-unit components". They may not exist yet; write against the contract.
3. **Server actions** live in `src/app/actions/<area>.ts` with `"use server"`. Validate every input with zod. Return `ActionResult` from `src/lib/action-result.ts`. Re-check auth inside every action (`requireUser` / `requireStaff` from `src/lib/auth.ts`); never trust IDs from the client without checking ownership (`customerId` of the signed-in user, or staff role).
4. **Public forms** (booking, quote, contact, newsletter) must: call `recordHitAndCheckLimit()` (`src/lib/rate-limit.ts`; it records the hit and returns true when over the limit), include a hidden honeypot field named `company_website` that must be empty, and never ask for SSN, ITIN, bank or card numbers.
5. **Money** is integer cents (`src/lib/money.ts`). **Times** are stored UTC; shown and computed in `BUSINESS.timeZone` (America/New_York) with `Intl.DateTimeFormat` — no date libraries.
6. **Business facts** (name, phone, address, hours, prices, promotions) only from `getBusiness()` in `src/lib/business-settings.ts` (saved in Admin → Business settings, defaults in `src/lib/business-profile.ts`); fixed compliance facts from `src/lib/business.ts`. **Legal text** only from `src/lib/disclaimers.ts`.
7. **No new npm dependencies.** Allowed: what is in `package.json`. (Packages can't be installed in the build workspace.)
8. **UI:** Tailwind utilities with the theme tokens (`bg-navy`, `text-ink`, `text-ink-muted`, `border-line`, `bg-kraft-light`, `bg-signal`, `bg-mist`…). Use `src/components/ui` primitives. Mobile-first; 44px tap targets; labels on every input; visible focus; tables wrapped in `TableWrap`. No carrier logos — carrier names as text only. Never invent testimonials, reviews, ratings, awards or credentials.
9. **Client components** only where interactivity is needed (`"use client"` at top). Pages are server components by default.
10. Write a short JSDoc only where a rule or reason isn't obvious from the code.

## Routes and ownership

| Unit | Owner | Files |
|---|---|---|
| U1 Marketing site & design | designer | `src/app/(site)/layout.tsx`, `src/app/(site)/page.tsx` (home), `src/app/(site)/services/page.tsx`, `src/app/(site)/pricing/page.tsx`, `src/app/(site)/faq/page.tsx`, `src/app/(site)/privacy/page.tsx`, `src/app/(site)/terms/page.tsx`, `src/components/site/**` (Header, Footer, PromoBanner, Hero, section components, BusinessHours, MapEmbed, Testimonials, ReviewsCta) — may restyle (not rename) `src/components/ui/index.tsx` and extend `src/app/globals.css` |
| U2 Appointments + refund estimator | executor | `src/lib/appointments.ts`, `src/app/actions/appointments.ts`, `src/components/booking/**`, `src/app/(site)/book/page.tsx`, `src/app/dashboard/appointments/**`, `src/app/admin/appointments/**`, `src/lib/refund-estimator.ts`, `src/components/refund/**`, `src/app/(site)/refund-estimator/page.tsx` |
| U3 Documents + tax returns | executor | `src/lib/documents.ts`, `src/app/api/documents/**`, `src/components/documents/**`, `src/app/dashboard/documents/**`, `src/app/actions/tax-returns.ts`, `src/app/admin/tax-clients/**` |
| U4 Shipping, tracking, quotes, contact, newsletter | executor | `src/lib/shipping-estimate.ts`, `src/components/shipping/**`, `src/components/contact/**`, `src/app/actions/{quotes,contact,newsletter,shipments}.ts`, `src/app/(site)/{track,quote,contact}/page.tsx`, `src/app/dashboard/shipments/**`, `src/app/admin/shipping/**`, `src/app/admin/inbox/**`, `src/app/api/labels/**` |
| U5 Billing, Stripe, receipts | executor | `src/lib/pdf/**`, `src/lib/billing.ts`, `src/app/actions/billing.ts`, `src/app/api/checkout/**`, `src/app/api/stripe/webhook/route.ts`, `src/app/api/receipts/**`, `src/app/dashboard/invoices/**`, `src/app/admin/billing/**`, `src/components/billing/**` |
| U6 Shells, customers, reports, auth pages | executor | `src/app/dashboard/layout.tsx`, `src/app/dashboard/page.tsx`, `src/app/admin/layout.tsx`, `src/app/admin/page.tsx` (reports), `src/app/admin/customers/**`, `src/app/actions/customers.ts`, `src/components/shell/**`, `src/app/sign-in/[[...sign-in]]/page.tsx`, `src/app/sign-up/[[...sign-up]]/page.tsx`, `prisma/seed.ts`, `src/app/not-found.tsx`, `src/app/error.tsx` |

## Cross-unit components (exact paths and default-less named exports)
- `@/components/booking/BookingForm` → `export function BookingForm()` (client) — services Tax Consultation / Tax Filing / Business Tax Services; fields name, phone, email, date, preferred time.
- `@/components/refund/RefundEstimator` → `export function RefundEstimator()` (client).
- `@/components/documents/UploadPortal` → `export function UploadPortal()` (client; signed-in only — renders inside dashboard).
- `@/components/documents/UploadPortalTeaser` → `export function UploadPortalTeaser()` (server-safe; for the home page: what you can upload, accepted files, CTA to sign in / dashboard).
- `@/components/shipping/TrackingForm` → `export function TrackingForm({ compact }: { compact?: boolean })` (client).
- `@/components/shipping/QuoteCalculator` → `export function QuoteCalculator()` (client; instant estimate + "request exact quote").
- `@/components/contact/ContactForm` → `export function ContactForm()` (client).
- `@/components/contact/NewsletterForm` → `export function NewsletterForm()` (client).
- `@/components/site/BusinessHours` → `export function BusinessHours()`; `@/components/site/MapEmbed` → `export function MapEmbed()` (U1).
- `@/components/shell/DashboardNav`, `@/components/shell/AdminNav` (U6).

## Route map
Public: `/` home · `/services` · `/pricing` · `/book` · `/refund-estimator` · `/track` · `/quote` · `/contact` · `/faq` · `/privacy` · `/terms` · `/sign-in` · `/sign-up`
Customer (`/dashboard`): overview · `appointments` · `documents` · `invoices` (pay, receipts) · `shipments`
Admin (`/admin`, STAFF/ADMIN): reports · `customers` (add/edit/delete) · `appointments` · `tax-clients` (document status, return status) · `shipping` (create, track, labels) · `billing` (invoice & receipt generator, PDF/print) · `inbox` (quotes, messages, newsletter) · `analytics` (site totals and dated promotion windows, ADMIN)
API: `POST /api/documents/upload-url` · `POST /api/documents/[id]/confirm` · `GET /api/documents/[id]/download` · `POST /api/checkout` · `POST /api/stripe/webhook` · `GET /api/receipts/[id]` (PDF) · `GET /api/labels/[id]` (PDF) · `POST /api/analytics` (one counted page or step; same-origin only) · `GET /api/cron/{sessions,appointments}` (CRON_SECRET)


## Shared modules
One home per concept. Import these; do not keep local copies.

| Path | Purpose | Client-safe |
|---|---|---|
| `src/lib/business-time.ts` | New York calendar: `zonedTimeToUtc`, `todayISO`, `businessYear`, `dayBoundsUtc`, `businessDayRange`, `monthStartUtc`, `formatBusiness*` | yes |
| `src/lib/status-display.ts` | Label (and badge tone) per Prisma enum value | yes |
| `src/lib/sensitive-data.ts` | `containsSsnLike`, `containsCardLike` | yes |
| `src/lib/public-forms.ts` | Honeypot field/check, rate-limit message, sensitive-number zod rule | yes |
| `src/components/forms/Honeypot.tsx` | Off-screen honeypot input | yes |
| `src/components/forms/action-runner.tsx` | `useActionRunner`, `ActionNotice`, `fieldError`, `objectFromForm` | yes (client component) |
| `src/lib/validation.ts` | zod helpers: `optionalText`, `nullableText`, `email`, `phoneUS`, `dollarsToCents` | yes |
| `src/lib/fetch-json.ts` | `requestJson` / `postJson` returning `{ ok, data \| error }` | yes |
| `src/lib/upload-rules.ts` | Allowed upload types, size limit, magic-byte signatures | yes |
| `src/lib/file-names.ts` | `sanitizeFileName`, `contentDispositionName` | yes |
| `src/lib/customers.ts` | `customerDisplayName` | yes |
| `src/lib/numbering-format.ts` | `formatDocumentNumber` (INV-2026-000042) | yes |
| `src/lib/numbering.ts` | `nextNumber` (counter in a transaction; year = New York year) | no |
| `src/lib/prisma-errors.ts` | `isUniqueViolation` (P2002), `isNotFound` (P2025), `isSerializationFailure` (P2034) | no (imports Prisma) |
| `src/lib/http.ts` | `jsonResponse`, `jsonError` for route handlers (always `no-store`) | no |
| `src/lib/pdf/text.ts` | `toWinAnsi`, `wrapText` for pdf-lib | yes |
| `src/lib/rate-limit.ts` | `recordHitAndCheckLimit`, `clientIp` | no |
| `src/lib/analytics.ts` | Counted pages, form starts, funnel steps, fixed failure reasons and button taps; `pageviewName`, `isTrackedName`, `trackingRefused`, `isSameOriginRequest`, `formatRate`, `summarizeCounters`, `hasFunnelCounts`, `promotionComparisonWindows`, `promotionComparisonRange`, `promotionComparisonQueryRange`, `summarizePromotionComparisons` | yes |
| `src/lib/analytics-store.ts` | `recordAnalytics` (one daily counter; returns false and logs when the write fails) | no |
| `src/lib/analytics-client.ts` | `trackPageview`, `trackEvent` (beacon to `/api/analytics`; logs a count it could not send) | yes (browser) |
| `src/lib/file-storage.ts` | Presigned upload URL, `headObject`, `readObjectPrefix` (signature check), `openObject` (download stream), `deleteObject` | no |
| `src/lib/image-dimensions.ts` | `imageDimensions` reads a JPG, PNG or WebP header's pixel size when an upload is confirmed | yes |

## Security notes
- **Rate limiting:** `isRateLimited` was renamed `recordHitAndCheckLimit` (same signature). The client IP is `x-real-ip`, else the last `x-forwarded-for` entry (the one our proxy appended; earlier entries are client-controlled). Expired keys are pruned and the map is capped at 10,000 keys.
- **Content-Security-Policy** is built in `next.config.ts`. Set `NEXT_PUBLIC_CLERK_FAPI_URL` (the Clerk Frontend API URL, e.g. `https://clerk.yourdomain.com`) so Clerk scripts, requests and frames are allowed on your own domain. New third-party scripts, frames or API hosts must be added there.
- **Analytics counts:** `POST /api/analytics` refuses a request whose `Origin` is another origin or whose `Sec-Fetch-Site` is `cross-site`/`same-site` with 403 before reading the body, so a page elsewhere cannot inflate the totals behind the funnel rates. The browser's `Host` (or the last `X-Forwarded-Host` value behind a proxy) decides the site, because Next's `request.url` uses the configured hostname and would reject a preview or self-hosted name; `X-Forwarded-Proto: https` also refuses an `http` Origin, but an https page is accepted when Next reports the backend connection as http. A failed counter write is logged under "Analytics: could not count" and answers 503 rather than a misleading 204; a beacon cannot read that reply, so 403/503 shows in server logs and monitoring. Requests with neither header are server-style callers that can forge headers anyway; the per-address limiter (120/min) is the bound there.
- **ADMIN_EMAILS** promotes on every sign-in but never demotes. Removing an email from the list does not change an existing admin; demote by changing the user's role in the database.
- **Sign-in** only creates a user for a verified primary Clerk email. `requireUser()` rejects logins whose customer record is soft-deleted.
- `/api/labels` is protected by the Clerk middleware like the other APIs.

## Appointment fields
`Appointment.source` (`CUSTOMER` | `GUEST` | `STAFF`) records how it was booked. Guest bookings (website visitors not signed in) store `contactName` and `contactPhone` on the appointment; the guest's note is never shown in a matching customer's dashboard.
