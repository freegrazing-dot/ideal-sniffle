# Scooter waiver rollout

This feature uses the root Vite site, Supabase PostgreSQL and Auth, Netlify Functions and Resend. A database trigger records trusted rental confirmations. Calendar importers keep the provider status alongside the existing availability status. Checkout and Stripe logic are unchanged. The supplied PDF names Karen’s Seafoam Oasis. Configure that property's UUID only.

## Isolated testing

Run `npm run test:scooter:postgres` for disposable PostgreSQL 17 with dummy reservations, backup restoration and rollback checks. Use `npm run test:scooter` for the smaller embedded suite. Neither command needs a hosted project. See [local testing, production backup, migration and rollback](SCOOTER-OPERATIONS.md) for prerequisites, coverage and remaining hosted checks.

## Before enabling

1. Start locally. Reserve platform-specific checks for isolated nonproduction infrastructure when available. Keep both occupied Supabase projects untouched during testing. After the existing tables, apply `supabase/migrations/20260401000000_scooter.sql` followed by `supabase/migrations/20260402000000_scooter_self_service.sql` as the database owner. If the first migration has already run, apply only the second. **Apply the database changes before deploying either importer.** Deploy both `sync-airbnb-calendar` and `sync-all-calendars` to staging and refresh the calendar feeds. This populates the new provider_status field. Existing scooter approvals and signed documents remain intact. Do not expose the scooter schema in the Data API. Create a dedicated database login with a generated password, INHERIT and membership in `scooter_worker` only. No elevated roles, schema ownership or RLS bypass. Verify default PUBLIC privileges in the target database. Use the Supabase TLS pooler URL for this login. Keep backups encrypted and agree on PDF/audit retention and mailbox access with TKAC.
2. Use the root as Netlify base, `npm run build` with `dist` published and the default `netlify/functions` directory. Retain the SPA fallback and the included PDF paths in netlify.toml. Use a supported Node runtime (22+ for Functions). Keep existing Vite variables. Set these **Functions-only** variables in Netlify, with separate values per environment. Never use the VITE prefix for these credentials or place the combination in the build, URLs or logs.

| Variable | Value |
| --- | --- |
| SCOOTER_DATABASE_URL | Restricted login connection string with verified TLS |
| SCOOTER_SUPABASE_URL, SCOOTER_SUPABASE_KEY | Same project URL and publishable key as the site for Auth user verification |
| SCOOTER_PROPERTY_ID | Approved property's UUID |
| SCOOTER_CHECK_IN, SCOOTER_CHECK_OUT | Optional local HH:MM values. Defaults are 16:00 and 11:00 from the welcome guide. Confirm these before enabling. Changes affect new enrollments only. |
| SCOOTER_SITE | Canonical HTTPS origin with no trailing slash, including www if applicable |
| SCOOTER_LINK_KEY | Stable random secret, at least 32 random bytes encoded as hex. Changing it invalidates outstanding links |
| RESEND_API_KEY | Sending key for a verified domain |
| SCOOTER_FROM | Dedicated bare sender address for scooter messages only |
| SCOOTER_OFFICE | TKAC mailbox for waiver copies |
| SCOOTER_WEBHOOK_SECRET | Signing secret for the Resend endpoint below |

3. Disable email click tracking for bearer links. Subscribe Resend to email.delivered, email.delivery_delayed, email.failed, email.bounced and email.suppressed at the site origin plus `/.netlify/functions/scooter-receipt`. Verify the callback's from field matches SCOOTER_FROM. Use a dedicated sender. Keep request bodies, authorization headers, PDF bytes and message contents out of monitoring. Confirm Netlify shows scooter-mail running every minute. Scheduled invocations require a published site, so use an isolated staging deployment or manually invoke the function in local Netlify development. Never give untrusted PR builds production credentials.
4. As a Supabase admin (app_metadata.role = admin), open /admin → Scooters, set both physical locks and enter the matching 3–12 digit combination. The server never returns the saved value.

## Automatic direct rentals

Scooter use is free. Rental payment status, including a refund, has no effect on scooter eligibility. If a stay is canceled, mark the reservation canceled or revoke scooter access explicitly. Every rider must sign. The code cannot be emailed before the scheduled check-in in America/New_York, even if an access job becomes due early.

The scheduled scooter-mail function runs every minute. It enrolls up to 25 new verified reservations per run, prioritizing earlier arrivals. No staff action is required for eligible stays. The property, reservation dates, recorded renter email and booking status must match. Checkout must still be in the future. The lock must be configured.

The site's RLS policies permit some authenticated clients to write reservation status. The trigger therefore records a private confirmation only when a trusted database role (`service_role`, `postgres`, or `supabase_admin`) inserts a confirmed rental or transitions it to that state. A client changing the renter, dates, property or status invalidates the proof. A mere metadata correction cannot create proof. Older rows have no role history and require independent verification. Never bulk trust historical flags.

**Staging prerequisite:** Create a confirmed reservation without payment through the reservation system. Verify a trusted role sets `public.rental_bookings.status` to `confirmed`. Confirm the booking appears in `scooter.confirmations`, then in `scooter.stays` with a null approved_by. Verify cancellation reaches the rental record and prevents delivery. No Stripe event is required.

The private roster link goes only to the email on file. The renter keeps that link private, includes themselves if riding, and submits all adult riders together. The list locks on submission and cannot be shortened by reopening the link. Enter 1–30 distinct names of 2–70 characters using Latin-1 letters, spaces, apostrophes, periods or hyphens. Each rider gets a separate signing link through the renter. Only share each link with the intended rider. The rider enters their name and age and explicitly consents. This does not independently verify a driver's license. Only the renter receives the combination. Signed copies go separately to TKAC and the renter.

## Manual verification fallback

Use **Admin → Scooters → Manual verification fallback** only for exceptions. Verify identity, email, property, dates and local times against the original reservation. For a direct rental select the confirmed record. For a third-party booking select the matching refreshed calendar event and supply the independently verified renter address. Staff must attest to verification. A calendar block alone never authorizes access. Both paths invite the renter to list riders and enforce the same signatures, timing, and delivery checks. Approval does not send a code.

Third-party checks require an unchanged provider UID, source, property and dates with a confirmed or unspecified provider status and an import less than 26 hours old. This accommodates the existing daily refresh. Monitor sync failures. Explicit cancellations, stale or removed events block access. The feed cannot reveal changes before the next sync. Immediately revoke access in the admin section on learning of a cancellation. If there is no matching event, sync first. Never approve an unrelated calendar block. Revocation is permanent in this UI. Review blocked jobs after an interrupted feed refresh.

## Delivery and recovery

PostgreSQL converts dates and times using America/New_York. Avoid ambiguous or nonexistent local times during DST changes. The worker checks the live booking, approved property, renter, dates, waiver version, signatures and checkout at send time. Access is due at check-in, normally within one scheduler tick, or attempted in the final signing request after check-in. Provider/network delays remain possible. A changed booking fails closed. Revoking a link or cancelling a stay cannot retract a code already sent. Rotate both physical locks and the server setting when needed. Existing recipients are never automatically re-emailed after rotation.

Refresh Scooters to check each job. Queued or retry jobs run with backoff. Accepted means Resend acknowledged the request. Signed webhooks report final delivery status. A unique access job and stable Resend idempotency key protect against concurrent sends and lost responses. At 23 hours from first attempt, ambiguous sends stop for review before Resend's 24-hour window ends. Bounces, suppressed or failed deliveries require staff investigation. Verify provider history, current eligibility and the address before any manual recovery. Never blindly reset a job or change its key. Check scooter.audit for timestamps, staff identifiers, signature digests, job IDs and delivery results. Monitor scheduled invocation failures, overdue jobs and review states.

## Validation

Run `npm ci`, `npm run test:scooter`, `npm run build` and `npm run typecheck`. The tests use in-memory PostgreSQL and fake mail. In staging test one trusted confirmation without admin intervention, a client-written paid row, a verified third-party stay, a removed event, and a canceled provider event. Verify login restrictions, PDF download, links on a phone, both attachment recipients, the delivery webhook, and the scheduler before production. Test a cancellation before release and an expired link. Confirm existing payment and calendar flows in staging without charging a real card.

The uploaded original lives in server/TKAC_Scooter_Waiver.pdf. Its SHA-256 is pinned in server/runtime.mjs. The mobile text is the verbatim output of `pdftotext -raw server/TKAC_Scooter_Waiver.pdf -` up to the blank Guest Name form fields. Never substitute a revised document without approval and version handling for pending invites.
