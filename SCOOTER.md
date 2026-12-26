# Public scooter waiver

Production site: **tcacvacations.netlify.app** (Mark Shrode team), serving **www.tkacvacations.com**. Run commands at the repository root. The similarly named **tkacvacations.netlify.app** builds a separate app under `project/`. Its preview and environment settings do not verify production. Confirm the live Supabase project reference before configuring any credentials. Keep previews isolated from production data and mail.

The homepage’s Additional Options section links to `/scooter-waiver`. Guests can read the waiver and download the blank PDF without signing in or providing any booking information. Each adult rider enters their name, email and age, types their signature and consents. Use **Open a new waiver** for another rider on the same device.

TKAC receives the signed PDF. Riders confirm their own email address within 48 hours to receive their copy. The signature is recorded at submission, even if the email remains unconfirmed. No third party gets a copy just because someone entered their email. Email confirmation verifies mailbox control only. Staff review signatures, confirm each rider and share the lock code separately at check-in. The website never collects, stores or sends the combination. No booking lookup, payment integration or calendar sync is involved.

## Isolated testing

Run `npm run test:scooter:postgres` for disposable PostgreSQL 17 with dummy reservations, backup restoration and rollback checks. Use `npm run test:scooter` for the smaller embedded suite. Neither command needs a hosted project. See [local testing, production backup, migration and rollback](SCOOTER-OPERATIONS.md) for prerequisites, coverage and remaining hosted checks.

## Before enabling

1. Start locally. Reserve platform-specific checks for isolated nonproduction infrastructure when available. Keep both occupied Supabase projects untouched during testing. For a fresh installation apply only `supabase/migrations/20260401000000_scooter.sql` from the current branch as the database owner. The earlier booking-based migrations were unreleased drafts. If an earlier draft was already installed, stop and plan a data-preserving upgrade before proceeding. No calendar or booking changes are needed. Do not expose the scooter schema in the Data API. Create a dedicated database login with a generated password, INHERIT and membership in `scooter_worker` only. No elevated roles, schema ownership or RLS bypass. Verify default PUBLIC privileges in the target database. Use the Supabase TLS pooler URL for this login. Keep backups encrypted and agree on PDF/audit retention and mailbox access with TKAC.
2. Use the root as Netlify base, `npm run build` with `dist` published and the default `netlify/functions` directory. Retain the SPA fallback and the included PDF paths in netlify.toml. Use a supported Node runtime (22+ for Functions). Keep existing Vite variables. Set these **Functions-only** variables in Netlify, with separate values per environment. Never use the VITE prefix for these credentials or log personal data, links or credentials.

| Variable | Value |
| --- | --- |
| SCOOTER_DATABASE_URL | Restricted login URL with sslmode=verify-full. The functions bundle Supabase production roots in server/supabase-ca.mjs. Refresh from the pinned CLI source when Supabase rotates CAs. Never disable certificate or hostname verification. |
| SCOOTER_SUPABASE_URL, SCOOTER_SUPABASE_KEY | Same project URL and publishable key as the site for Auth user verification |
| SCOOTER_SITE | Canonical HTTPS origin with no trailing slash, including www if applicable |
| SCOOTER_LINK_KEY | Stable random secret, at least 32 random bytes encoded as hex. Changing it invalidates outstanding links |
| RESEND_API_KEY | Sending key for a verified domain |
| SCOOTER_FROM | Dedicated bare sender address for scooter messages only |
| SCOOTER_OFFICE | TKAC mailbox for waiver copies |
| SCOOTER_WEBHOOK_SECRET | Signing secret for the Resend endpoint below |

3. Disable email click tracking for bearer links. Subscribe Resend to email.delivered, email.delivery_delayed, email.failed, email.bounced and email.suppressed at the site origin plus `/.netlify/functions/scooter-receipt`. Verify the callback's from field matches SCOOTER_FROM. Use a dedicated sender. Keep request bodies, authorization headers, PDF bytes and message contents out of monitoring. Confirm Netlify shows scooter-mail running every minute. Scheduled invocations require a published site, so use an isolated staging deployment or manually invoke the function in local Netlify development. Never give untrusted PR builds production credentials.
4. Open **Admin → Scooters** as a Supabase user with `app_metadata.role = admin`. Check that the signature is available before sharing physical access. The admin page shows email confirmation separately from signing. Access to signed PDFs requires server-verified admin credentials.

## Privacy and delivery

Only the blank document is public. The signed copy is stored in the private schema with its hash and timestamp. The Netlify function uses the platform-provided client IP for throttling. Hourly database limits are 30 submissions per IP and 8 per email. Limit keys use a keyed hash. Configure additional edge abuse protection, monitor unusual submission volume and keep the mailboxes restricted. Names must fit the PDF font, currently Latin-1 letters, spaces, periods, apostrophes and hyphens (2–70 characters).

Refresh the admin page to check mail status. Queued or retry jobs run with backoff. Accepted means Resend acknowledged the request. Signed webhooks record final status. Stable Resend idempotency keys protect against lost responses. At 23 hours from first attempt, ambiguous sends stop for review. Investigate failed or bounced messages before manual recovery. Never reset a job blindly. Check scooter.audit for signature hashes, administrative downloads and delivery events.

## Approved document

The uploaded original lives in server/TKAC_Scooter_Waiver.pdf. Its SHA-256 is pinned in server/runtime.mjs and src/pages/ScooterWaiver.tsx. The mobile text is the verbatim output of `pdftotext -raw server/TKAC_Scooter_Waiver.pdf -` up to the blank Guest Name form fields. Never substitute a revised document without approval and version handling for existing signatures.
