# Owner requirements (2026-11-27)

Audience: a Bronx, New York tax preparation and shipping storefront. Multilingual, many immigrant and small-business clients. Look: a professional mix of a national tax-prep office, a neighborhood pack-and-ship store and a modern financial-services site. Match that *category* feel only — do not copy any real brand's name, logo, colours or trade dress.

## Customers can
1. Book tax appointments
2. Upload tax documents
3. Pay online
4. Receive receipts
5. Track packages
6. Get shipping quotes
7. Contact the office

## Homepage
- **Headline:** Tax Preparation & Shipping Center
- **Subheadline:** Fast Tax Filing, Secure Package Shipping, Professional Business Services
- **Buttons:** File Taxes · Ship a Package · Request a Quote · Contact Us
- **Promotions banner:** Early Tax Filing Discount · Free Shipping Supplies · Business Tax Packages

### Tax services (cards with pricing placeholders)
- Individual Tax Filing — W-2 Filing, 1099 Filing, Tax Refund Assistance, E-file Services
- Business Tax Filing — LLC Returns, Sole Proprietor Taxes, Corporate Returns
- ITIN Services — ITIN Application, ITIN Renewal
- Bookkeeping — Monthly Bookkeeping, Financial Reports

### Shipping services (changed 2026-11-29)
- The store's own service between the United States (Bronx office) and Niger (Niamey office), in both directions. No outside carriers (FedEx, UPS, USPS and DHL were removed at the owner's request).
- Price: per pound with a minimum per package, a separate rate for each direction, edited in Admin → Business settings.
- Packages are dropped off at one office and picked up at the other.

### Package tracking
- Each shipment gets its own number: "DN" + 8 characters (no 0/O/1/I/L). Staff post status updates (Received, In transit, Arrived, Ready for pickup, Picked up, Delayed, Cancelled) with a location and an optional note.
- `/track?number=…` shows the progress and history, with no names, phones or contents. Rate limited.
- Each update can email the sender: staff tick "Email the customer"; a master switch in Business settings turns all shipping emails off. Needs `RESEND_API_KEY` and `EMAIL_FROM`.

### Service switches (added 2026-11-29)
- Admin → Business settings → Services turns each service on or off. Off hides it from the public site (home, services, pricing, FAQ, menus, footer notices, booking choices) and the public forms refuse it. Staff pages keep working.

### Tax appointment booking
- Services: Tax Consultation, Tax Filing, Business Tax Services
- Fields: Name, Phone, Email, Appointment Date, Preferred Time
- Every booking emails the customer a confirmation (service, New York time, office address, what to bring, phone to call); a 24-hour reminder goes out about a day before. A failed email never loses the booking. The hourly cron `/api/cron/appointments` marks each reminder so it is sent once and retries a failed one on its next run. Needs `RESEND_API_KEY`, `EMAIL_FROM` and `CRON_SECRET`.

### Site analytics (added 2026-12-03)
- The site counts its own page views and the steps inside the booking, shipping quote, package tracking and refund estimator funnels, as one row per day and name in `AnalyticsCounter`. No cookies, visitor identifiers, IP addresses or form values are stored, and a browser sending Do Not Track or Global Privacy Control is not counted at all. `/privacy` explains this.
- Counted pages, form starts, funnel steps and button taps are the lists in `src/lib/analytics.ts`; a request for any other name is refused, and admin, dashboard, sign-in and API pages are never counted. Header, phone quick-bar and mobile-menu buttons carry `data-track`, read by `CtaTracking`; the fixed event name includes the surface, so a tap is counted once under the header, the phone quick bar or the mobile menu. Form starts come from the shared forms, so the homepage and the dedicated pages feed the same funnels.
- The counting endpoint accepts a request only from the site itself (403 otherwise, checked before the body is read), so another site cannot inflate the totals the funnel rates divide. A counter write that fails answers 503 and logs the day and fixed event name instead of pretending it was counted, so a lost count is visible in the server log and monitoring; the browser reports a count it could not send, though a beacon cannot read the reply. Tracking still never blocks a form. A server-side caller can forge headers, so the per-address limit remains the bound there.
- Admin → Site analytics (ADMIN) shows the last 30 days: views per page, one table for the booking, shipping quote, package tracking and refund funnels with each step once and step-to-step conversion, a short table for button taps that are not in any funnel, labelled by where they were tapped (header, phone quick bar or mobile menu), and the last 14 days side by side, so staff can see where people drop off. Fixed failure names explain stops (no open times, invalid details, tracking number not found or invalid) without recording what was typed. The rates compare the daily totals, so no extra data is collected for them.
- Promotion windows compares every promotion with both dates: total page views, each counted page, and completed booking, shipping quote, tracking and refund journeys for the seven days before, the whole promotion, and seven days after, with daily averages. A running promotion averages only the days that have happened; a future one is marked Upcoming. Promotions missing a date (or ending before they start) are named as not compared, with a prompt to fix them in Business settings. The 30-day report does not change.

### Document upload portal
- Upload W-2, 1099, Driver License, Passport, Tax Documents, Business Documents
- Accepted files: PDF, JPG, PNG

### Tax refund estimator
- Inputs: Filing Status, Income, Withholding, Dependents → estimated refund

### Receipt & invoice generator
- Receipt Number, Customer Name, Service Type, Tax Service Fee, Shipping Fee, Total Amount
- Export: PDF, Print
- A refund or void keeps the original payment receipt beside the reversal. Staff can download or email either one from the invoice page; emailing the original after a reversal says the money was returned.

### Contact section
- Business Address, Phone Number, WhatsApp, Email, Google Map
- Business Hours: Monday–Saturday 9:00 AM – 7:00 PM

### Marketing
- Google Reviews, Client Testimonials, FAQ, Newsletter Signup, Promotions Banner

## Customer dashboard
View appointments · View invoices · Download receipts · Upload documents · Check shipping status

## Admin dashboard (secure)
- Customers: add, edit, delete
- Tax clients: view document status, return status tracking
- Shipping: create shipment, track shipments, print labels
- Reports: total customers, tax returns filed, shipments processed, monthly revenue

## Decisions taken
- Shipping quotes are an instant price from the saved rates plus a request the office answers. The 4×6 label PDF carries the DN tracking number, the route, sender, recipient and pickup office.
- Google Reviews: a "Read our reviews / Leave a review on Google" call-to-action using `BUSINESS.googleReviewsUrl`; no scraped or invented reviews. Testimonials render only real entries from `TESTIMONIALS` (hidden while empty).
- Documents: private Vercel Blob store, presigned upload URLs, downloads streamed only after an access check, audit log.
- Build happens on the owner's computer; this workspace cannot install packages.

### Roles and image library (added 2026-11-29)
- Roles: **User** (stored as `CUSTOMER`, any signed-in person), **Staff** (the counter: customers, appointments, shipping, billing, inbox) and **Admin** (everything, plus the image library, business settings and user roles). The rules live in `src/lib/permissions.ts`; every page and action checks them on the server with `requirePermission`.
- Admin → Users & roles changes a person's role. Nobody can change their own role, the last admin cannot be demoted, and emails in `ADMIN_EMAILS` stay admins.
- Image library: only admins upload (JPG, PNG, WebP, up to 10 MB, checked by file signature), edit, delete, categorize, order and review images. New uploads wait for review; only approved images are visible to users. Rejecting needs a reason.
- When an upload is confirmed, its pixel size is recorded from the file header. The home page's header picture follows the published picture's own ratio, capped in height so very tall pictures show in a narrower frame; pictures without a recorded size keep the 4:3 frame.
- Users browse approved images in My account → Image library, search by title, description or tag, filter by category, and select images into “My selection”. Images are served only to signed-in people from the private store.

### Live chat (added 2026-11-29)
- A "Chat with us" button on the website and in My account. Signed-in users chat with staff; signed-out visitors are asked to sign in. The first message gets an automatic welcome with office hours, and the panel says whether the office is open now.
- Staff and admins answer in Admin → Live chat (open and closed chats, unread markers, customer record link). Updates arrive by polling every few seconds while a chat is open.
- Users can send files (PDF, JPG, PNG, up to 15 MB, signature-checked, private storage) only while a staff member allows it for their chat: 15 minutes, 1 hour or 24 hours, or until turned off. Staff can send files any time. Each change shows as a note in the chat.
- SSN- and card-shaped numbers are refused in chat text. Business settings → Services → "Live chat on the website" turns the feature off.
- Assistant (added 2026-11-29): every new chat starts with an automatic assistant that answers common questions from the saved business details (hours and address, booking, what to bring, tax prices, US ⇄ Niger rates, tracking by DN number, documents, ITIN, notary, money transfer), with quick-reply buttons and English/Spanish/French keywords. It gives no tax or legal advice. "Talk to a person" puts the chat in the staff queue (Waiting for staff, listed first with the wait time); the assistant keeps answering until a staff member presses **Join conversation**. Staff must join before replying, and can **Hand back to assistant**. Code: `src/lib/chat-bot.ts`.

### Activity history (added 2026-11-29)
- Every sign-in ("access"), change ("input": bookings, edits, uploads, status changes, payments, chat messages, role changes, settings) and download or record opened ("output": documents, receipts, labels, chat files, customer records, CSV exports) is recorded with who (email and role at the time), when, what, the record it concerns and the IP address. Contents of documents, messages, passwords and SSN/card numbers are never recorded; customer edits record which fields changed, not the values.
- Admin → Activity history (admins only): filter by person, role, type, area, dates and words; link to the record; CSV download (itself recorded). Users & roles links to each person's history. Records older than 2 years are removed. Code: `src/lib/activity.ts`.

### Workplace: PDF forms (added 2026-11-29)
- Admins turn the Workplace on or off in Business settings → Staff tools (on by default). When off, the tab is hidden and its pages, downloads, uploads and saves are refused for everyone; templates and saved forms are kept.
- Admin → Workplace (staff and admins). Admins add fillable PDFs as templates; the fields are read automatically, given readable labels, and matched to a prefill source (customer name, email, phone, address, business details, staff email, today's date) with optional default answers and hidden fields.
- Option 1: staff pick a form and a customer; the predefined information is filled in; they complete the rest and save. The server fills the PDF (fields stay editable) and stores it privately.
- Option 2: open a saved form, change any information, and save a new version. Every version's PDF is kept and can be opened; a save that started from an older version is refused. Admins can delete saved forms. All actions are in the activity history.
- Locked PDFs (standard PDF security: RC4, AES-128, AES-256) are unlocked when uploaded: forms that open without a password (most IRS and USCIS forms) unlock automatically; a PDF that needs a password to open unlocks with the password the admin types in the upload form, which is used once and never stored. The unlocked copy is what is stored and filled. Certificate-protected PDFs are refused.
- Limits: the PDF must have form fields (AcroForm); text uses the PDF's standard font (characters it cannot draw become plain letters or "?").
