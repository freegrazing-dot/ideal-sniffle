# Scooter waiver rollout

This feature uses the root Vite site, Supabase PostgreSQL and Auth, Netlify Functions and Resend. It does not change booking writes, checkout, Stripe, or iCal. The supplied PDF names Karen’s Seafoam Oasis. Configure that property's UUID only.

## Before enabling

1. Test in a separate staging site, Supabase project and Resend sandbox with dummy recipients. Apply `supabase/migrations/20260401000000_scooter.sql` once as the database owner after the existing tables. Do not expose the scooter schema in the Data API. Create a dedicated database login with a generated password, INHERIT and membership in `scooter_worker` only. No elevated roles, schema ownership or RLS bypass. Verify default PUBLIC privileges in the target database. Use the Supabase TLS pooler URL for this login. Keep backups encrypted and agree on PDF/audit retention and mailbox access with TKAC.
2. Use the root as Netlify base, `npm run build` with `dist` published and the default `netlify/functions` directory. Retain the SPA fallback and the included PDF paths in netlify.toml. Use a supported Node runtime (22+ for Functions). Keep existing Vite variables. Set these **Functions-only** variables in Netlify, with separate values per environment. Never use the VITE prefix for these credentials or place the combination in the build, URLs or logs.

| Variable | Value |
| --- | --- |
| SCOOTER_DATABASE_URL | Restricted login connection string with verified TLS |
| SCOOTER_SUPABASE_URL, SCOOTER_SUPABASE_KEY | Same project URL and publishable key as the site for Auth user verification |
| SCOOTER_PROPERTY_ID | Approved property's UUID |
| SCOOTER_SITE | Canonical HTTPS origin with no trailing slash, including www if applicable |
| SCOOTER_LINK_KEY | Stable random secret, at least 32 random bytes encoded as hex. Changing it invalidates outstanding links |
| RESEND_API_KEY | Sending key for a verified domain |
| SCOOTER_FROM | Dedicated bare sender address for scooter messages only |
| SCOOTER_OFFICE | TKAC mailbox for waiver copies |
| SCOOTER_WEBHOOK_SECRET | Signing secret for the Resend endpoint below |

3. Disable email click tracking for bearer links. Subscribe Resend to email.delivered, email.delivery_delayed, email.failed, email.bounced and email.suppressed at the site origin plus `/.netlify/functions/scooter-receipt`. Verify the callback's from field matches SCOOTER_FROM. Use a dedicated sender. Keep request bodies, authorization headers, PDF bytes and message contents out of monitoring. Confirm Netlify shows scooter-mail running every minute. Scheduled invocations require a published site, so use an isolated staging deployment or manually invoke the function in local Netlify development. Never give untrusted PR builds production credentials.
4. As a Supabase admin (app_metadata.role = admin), open /admin → Scooters, set both physical locks and enter the matching 3–12 digit combination. The server never returns the saved value. Confirm each booking against TKAC's records, especially the renter email. Only confirmed, paid rental_bookings for this property qualify. Calendar-only imports lack verified renter details and cannot be enrolled. Enter scheduled local times for both booking dates and the complete list of adult riders. Verify spelling before approval. Names currently support Latin-1 letters, spaces, apostrophes, dots and hyphens. Each name must be distinct. One enrollment per booking. Revocation stops future signing and access and is permanent in this UI.
5. Each rider gets a distinct private link via the verified renter's mailbox. The renter passes each link to its intended rider. Possession of that link plus typed name, adult age and explicit assent records an electronic signature. This does not independently verify a driver's license. Only the renter receives the combination. Signed copies go separately to TKAC and the renter. Review this consent and forwarding workflow with TKAC before launch.

## Delivery and recovery

PostgreSQL converts dates and times using America/New_York. Avoid ambiguous or nonexistent local times during DST changes. The worker checks the live booking, approved property, renter, dates, waiver version, signatures and checkout at send time. Access is due at check-in, normally within one scheduler tick, or attempted in the final signing request after check-in. Provider/network delays remain possible. A changed booking fails closed. Revoking a link or cancelling a stay cannot retract a code already sent. Rotate both physical locks and the server setting when needed. Existing recipients are never automatically re-emailed after rotation.

Refresh Scooters to check each job. Queued or retry jobs run with backoff. Accepted means Resend acknowledged the request. Signed webhooks report final delivery status. A unique access job and stable Resend idempotency key protect against concurrent sends and lost responses. At 23 hours from first attempt, ambiguous sends stop for review before Resend's 24-hour window ends. Bounces, suppressed or failed deliveries require staff investigation. Verify provider history, current eligibility and the address before any manual recovery. Never blindly reset a job or change its key. Check scooter.audit for timestamps, staff identifiers, signature digests, job IDs and delivery results. Monitor scheduled invocation failures, overdue jobs and review states.

## Validation

Run `npm ci`, `npm run test:scooter`, `npm run build` and `npm run typecheck`. The tests use in-memory PostgreSQL and fake mail. In staging verify login restrictions, PDF download, links on a phone, both attachment recipients, the delivery webhook, and the scheduler before production. Test a cancellation before release and an expired link. Confirm existing payment and calendar flows in staging without charging a real card.

The uploaded original lives in server/TKAC_Scooter_Waiver.pdf. Its SHA-256 is pinned in server/runtime.mjs. The mobile text is the verbatim output of `pdftotext -raw server/TKAC_Scooter_Waiver.pdf -` up to the blank Guest Name form fields. Never substitute a revised document without approval and version handling for pending invites.
