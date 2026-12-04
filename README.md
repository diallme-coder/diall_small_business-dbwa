# Diall Tax & Ship Center

A full-stack website for a Bronx, New York tax preparation and shipping storefront.

Customers can:
- book tax appointments
- upload tax documents securely
- pay invoices online and download PDF receipts
- track packages
- get shipping estimates and request exact quotes
- contact the office

Staff get an admin area for:
- customers
- appointments
- tax clients and return status
- shipments and labels
- invoices and receipts
- an inbox
- reports

**Stack:** Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS v4 · PostgreSQL + Prisma 6 · Clerk · Stripe Checkout · Vercel Blob · pdf-lib

> The site ships with **sample** business details and prices, with a banner saying so. An admin replaces them in **Admin → Business settings** (no code change); defaults live in `src/lib/business-profile.ts`.

## 1. Prerequisites
- Node.js 20.9+ and npm
- A PostgreSQL database (Neon, Supabase, Render, or local)
- Accounts for: [Clerk](https://dashboard.clerk.com), [Stripe](https://dashboard.stripe.com), [Vercel](https://vercel.com) (for Blob storage)

## 2. Install and configure
```bash
npm install
cp .env.example .env.local   # fill in every value (see comments in the file)
npx prisma migrate dev           # applies prisma/migrations to your database
npm run db:seed              # optional sample data for local development only
npm run dev                  # http://localhost:3000
```
Before deploying, run `npm run typecheck` and `npm run build`.

## 3. Service setup

### Clerk (sign-in)
1. Create an application. Enable email sign-in and keep **email verification on**. The app only links a login to a customer record when the email is verified.
2. Copy the publishable key and secret key into `.env.local`.
3. Copy the **Frontend API URL** into `NEXT_PUBLIC_CLERK_FAPI_URL`. The Content-Security-Policy uses it.
4. Put the owner's email in `ADMIN_EMAILS`. That person becomes ADMIN on first sign-in.
   - Removing an email from `ADMIN_EMAILS` does not demote that person. To demote someone, change their `role` in the `User` table.

### Stripe (online payments)
1. Put the secret key in `STRIPE_SECRET_KEY`. Use a test key first, then switch to the live key at launch.
2. Go to Developers → Webhooks → Add endpoint.
   - **URL:** `https://<your-domain>/api/stripe/webhook`
   - **Events:** `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`,
     `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
     `charge.dispute.funds_withdrawn` and `charge.dispute.funds_reinstated`
3. Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET`.
4. To test locally, run `stripe listen --forward-to localhost:3000/api/stripe/webhook` and pay with card `4242 4242 4242 4242`.

A paid checkout emails the receipt to the customer when Resend is configured, and an in-store payment does the
same. The hourly cron retries a receipt whose background send died, and it replays refund or dispute events that
arrived before their checkout settled. Full Stripe refunds and lost disputes reverse the payment and email the
refund receipt. An open dispute marks the invoice **Disputed**; a full loss marks it **Refunded**. Partial
refunds and partial dispute losses are stored on the invoice (`refundedCents` and `disputeLossCents`) and email
the owner for a manual adjustment, because a refund receipt reverses a whole payment. A closed partial dispute
stays **Disputed** until staff mark the loss resolved in billing.

### Vercel Blob (tax documents)
1. In the Vercel project, open **Storage → Create → Blob** and set access to **Private**. Connect it to the project.
   Vercel adds `BLOB_STORE_ID`; on Vercel the SDK signs in with the project's OIDC token, so there are no keys to copy.
2. For local development, run `vercel env pull` to get the store id and a development token.
3. Browsers upload straight to the store with 5-minute signed URLs limited to one file type and size.
   Downloads are streamed by `/api/documents/[id]/download` only after the access check.
4. Abandoned uploads (never confirmed) are not cleaned up by the app yet.

### PostgreSQL
Set `POSTGRES_PRISMA_URL`. On Vercel, a production build runs `prisma migrate deploy` automatically; preview builds skip it because they have no database credentials and must not change the production schema. On another host, run `npm run db:deploy` (`prisma migrate deploy`) on each release.

## 4. Deploy (Vercel recommended)
1. Import the GitHub repository.
2. Add every variable from `.env.example`.
3. Set `NEXT_PUBLIC_SITE_URL` to the live URL, `https://www.diall.dev`. It is required in production and must be the public http(s) origin: a missing, malformed or localhost value fails the build/request instead of publishing bad links in metadata, structured data, sitemap/robots or emails. Local development falls back to `http://localhost:3000`.
4. Point the Stripe webhook at the live domain.

## 5. Things to finish before launch
- **Admin → Business settings** (admins only):
  - real name, address, phone, WhatsApp, email, hours and prices
  - Google review link and promotions, each with the first and last day it should show (a promotion with no dates shows until it is removed)
  - untick "Show the sample information notice"
- `src/lib/business.ts` keeps the fixed facts (compliance switches, languages, booking rules); change those in code with counsel.
- `src/lib/disclaimers.ts` and `docs/compliance-notes.md`: have counsel review the wording.
- Money transfer: no provider is named on the site. Confirm your money-transfer partner holds a NY DFS license, and have counsel approve the wording, before you advertise it.
- Testimonials: add only real ones, with the client's written permission, to `TESTIMONIALS`.
- **Shipping estimates:** the rates in `src/lib/shipping-estimate.ts` are samples. Calibrate them to your real carrier prices.
- **Refund estimator:** it uses tax-year 2026 figures from `src/lib/refund-estimator.ts`. Re-check them against IRS Rev. Proc. 2025-32 each season.
- **Privacy and terms pages:** these are drafts and need a lawyer's review.
- **Data security:** keep a written information security plan, as paid preparers must under the FTC Safeguards Rule and IRS Publication 4557. The document audit log (`DocumentAccessLog`) supports it.

## Continuous integration
Every push to `main` or `nextjs-app` runs `.github/workflows/ci.yml` on GitHub Actions. The workflow runs:
- `npm install`
- `npm test` (unit tests)
- `prisma migrate deploy` on a throwaway PostgreSQL database, then the seed script
- `prisma generate` and `prisma validate`
- `tsc --noEmit`
- a full `next build` (with placeholder keys)
- `npm audit`, as a report only

**Status (2026-11-28):** typecheck, 30 unit tests, migrations on a real PostgreSQL 16 database (with a schema-drift check), the seed script and the production build all pass.

Run the tests locally with `npm test`. After changing `prisma/schema.prisma`, create a migration with `npx prisma migrate dev --name <change>`. CI fails if you forget.

**Remaining audit findings (4 high):** they are in Prisma's command-line config loader (`deepmerge-ts`, `effect` via `@prisma/config`). That code runs only when you run Prisma commands, never in the live site. The fix requires Prisma 7, a breaking upgrade. Plan it as a separate task.

**Commit a lockfile:** after your first local `npm install`, commit `package-lock.json` so every install uses the same audited versions.

**Clerk:** `@clerk/nextjs` v6 still works, but pulls in packages Clerk has deprecated (`@clerk/types`, `@clerk/clerk-react`). Upgrading to Clerk Core 3 is a separate migration.

## 6. Notes on scope
- **Package tracking:** links to each carrier's own tracking page. No carrier API key is needed.
- **Shipping quotes:** an instant estimate, plus a request form that staff answer in Admin → Inbox.
- **Labels:** "Print label" makes an in-store 4×6 package label. It is not carrier postage.
- **Upgrade path:** add a multi-carrier API (Shippo or EasyPost) later to get live rates, tracking events and postage labels.

## Project layout
See `docs/ARCHITECTURE.md` for routes, shared modules and conventions. The owner's requirements are in `docs/REQUIREMENTS.md`. The previous one-page static site is kept in `legacy/`.
