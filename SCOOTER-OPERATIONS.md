# Scooter testing and release procedure

## Local validation now

Use the repository root on Linux with a local Docker daemon, a local filesystem supporting Unix sockets, Node 20.17+ and npm. No Supabase project, API keys, linked CLI, database URL, real guests or email provider are needed. Do not import a production dump into these tests.

```sh
npm ci
npm run test:scooter:postgres
npm run test:scooter
```

The first test command pulls a pinned PostgreSQL 17 Alpine image if absent. After installation the tests can run offline. Each invocation creates a new disposable container with networking disabled and no TCP listener. Only a generated socket directory beneath a private temporary parent is shared. The native suite uses the application's postgres.js driver, two independent connections for concurrency checks, and the real service with an in-memory mail recipient log. Node fetch calls are blocked. Database files and dumps live in temporary memory-backed mounts. The harness stops and removes the test container on completion. After a forced interruption check Docker for an orphaned test container and verify its ID and mounts before stopping only that instance.

The second command runs the smaller in-process PGlite suite without Docker. The suites overlap. Both apply the actual scooter migrations in order to a minimal schema containing the relevant rental, property and calendar columns and simulated roles. They do not replay the site's full Supabase history or emulate its complete RLS, Auth, Storage or PostgREST configuration.

### Local acceptance criteria

- Restore the initial dummy rental into a clean database. Apply each migration transactionally. Preserve the historical paid rental without granting it automatic access. Deny anonymous and authenticated reads of the combination and PDFs.
- Accept trusted confirmations for the right property. Reject client-written reservation confirmations, changed identities, invalid links, incomplete lists and invalid signatures. Verify the renter cannot shorten a submitted list.
- Save one dated PDF per rider. Verify stored digest, admin retrieval, signature audit entries and both attachment recipients. Use only dummy recipients. Confirm early signatures wait, the last late signature makes access immediately eligible, and concurrent signatures plus two workers at the actual database time boundary produce one provider call.
- Reject revoked, canceled, expired, pending or deleted stays. Confirm unpaid reservations qualify and payment changes alone cannot release the code before check-in. Check third-party refresh, removal, cancellation and stale feeds. Simulate a lost response, retry with a stable key, and cancel during backoff. No new call is allowed after cancellation.
- Dump the migrated database and restore to another empty database in the same isolated cluster. Compare PDF bytes and digests by aggregate checksum, audit and job counts and rental counts. Exercise the access revocation and trigger removal below on the restored copy only. Cluster roles already exist in this rehearsal.

## Future production change window

These steps are for a separately authorized release. No commands in either test script target production. Assign a release operator, database owner and rollback decision maker. Record the release commit, previous Netlify deploy ID, importer revisions, environment setting names and secret-manager version references. Never record credentials, rental addresses, waiver contents or lock codes in tickets or logs.

### Backup and restore gate

1. Identify the exact project, database, PostgreSQL major version, extensions, migration ledger and existing schemas. Check available recovery points and retention in the dashboard. Do not assume free-plan backups or point-in-time recovery. Use a matching PostgreSQL client, a direct or session connection with verified TLS and an authorized backup role. Avoid transaction pooling for dumps. Configure libpq service entries and a protected password file outside the checkout. Confirm the host against the dashboard before any operation.
2. Arrange a quiet write window, pause scheduled sync and mail work, and account for concurrent Stripe events and reservations. Record UTC cutoff, booking and payment counts by status, calendar counts and last sync times. Capture existing grants, custom roles, RLS policies, triggers, migration versions and function configuration. Back up storage objects separately if relied upon. Logical database exports exclude actual Storage files, platform settings, Edge Function code and secrets.
3. Example for a future operator on an encrypted, access-controlled volume with a preconfigured read-only service. Keep archive files outside Git. Stop on any incomplete dump, permissions issue or restore error.

```sh
set -eu
umask 077
: "${ENCRYPTED_BACKUP_ROOT:?Set an encrypted destination}"
backup=$(mktemp -d "$ENCRYPTED_BACKUP_ROOT/tkac.XXXXXXXX")
cd "$backup"
export PGSERVICE=tkac_backup_readonly
psql -X -v ON_ERROR_STOP=1 -c 'select current_database(), current_user, version(), now()'
pg_dump --format=custom --file=before.dump
pg_restore --list before.dump > contents.txt
sha256sum before.dump > SHA256SUMS
sha256sum -c SHA256SUMS
```

4. Keep a second encrypted copy with separate access controls. Use supported Supabase exports for custom role definitions and any managed components requiring separate handling. A database dump alone omits cluster roles. If permissions prevent a complete backup, stop and resolve with the project owner.
5. Rehearse restoration to a **fresh, isolated recovery target** with matching dependencies, roles and compatible Supabase-managed schemas. Disable outbound mail, webhooks, cron and sync. Use a reviewed restore list for managed objects. Example for an empty compatible target after verifying its identity and archive checksum:

```sh
PGSERVICE=tkac_isolated_restore pg_restore --dbname='service=tkac_isolated_restore' \
  --exit-on-error --single-transaction --use-list=reviewed-contents.txt before.dump
```

Compare the baseline counts, schema, ownership, grants and trigger definitions. Verify sample records and any existing signature digests in the isolated target. Record elapsed restore time, acceptable data-loss window and sign-off. Do not proceed from a table-of-contents check alone.

### Migration sequence

1. Keep automatic mail disabled and the worker login disconnected. Verify the migration ledger and inspect for existing scooter objects or a conflicting role. Review only the pending files below. Use the project's migration runner with a reviewed dry run, transaction per file, stop on error and a short lock timeout. Do not apply unrelated pending migrations.
2. Apply `20260401000000_scooter.sql` once, then `20260402000000_scooter_self_service.sql` once. If either is already recorded, verify its actual state before proceeding. Verify private schema grants, the non-login worker role, the enabled confirmation trigger, the nullable calendar provider_status column, and both active views. Keep the scooter schema out of the Data API. Historical flags must not populate confirmations.
3. Check that booking and payment counts and calendar availability match the baseline after accounting for intervening writes. Provision a dedicated login as described in [SCOOTER.md](SCOOTER.md). Update both calendar importers only after the column exists. Refresh feeds and verify provider status, dates and stable IDs. Verify existing site, payment and calendar functions before enabling scooter jobs.
4. Review the eligible queue and outstanding retries before enabling any live sender. Configure both physical locks and the matching server value. Resume workers last. Monitor failed jobs, duplicate job counts, webhook failures, booking errors, lock waits and calendar freshness. Stop on any unverified eligibility, unexpected recipient, premature send or booking regression.

### Rollback

1. Immediately disable the scheduler, guest signing and sending paths. Disable the dedicated login and terminate only its verified sessions after accounting for in-flight requests. Disable the dedicated sending key if needed. Capture queue state, audit records and a new protected backup before any repair. If a code might have escaped, change both physical locks immediately. Already delivered messages cannot be recalled.
2. Restore the previous site deployment and both earlier calendar importers. Keep the additive provider_status column and private tables. If only the first migration succeeded, leave its private schema dormant and do not run trigger removal. If both succeeded, the following reversible isolation step was rehearsed locally on the restored copy:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
REVOKE USAGE ON SCHEMA scooter FROM scooter_worker;
DROP TRIGGER scooter_confirmation ON public.rental_bookings;
COMMIT;
```

3. Verify the worker has no schema access, the trigger is absent, and reservations, cancellation, checkout and calendar sync still work. Retain signed documents, audit history, provider IDs, deduplication keys and migration history. Do not drop the schema or overwrite the live database. Keep workers paused throughout recovery.
4. For a later restart, use a reviewed corrective migration to restore the trigger and grant. Reconcile every affected reservation, payment, cancellation, confirmation and pending job against authoritative records and Resend before restarting. Proof can become stale while the trigger is absent. Require manual review for unresolved stays and uncertain sends. Do not replay accepted jobs or reset idempotency keys.
5. If data was damaged, restore the verified archive to a separate recovery target, compare changes after the cutoff and selectively repair under owner approval. A full production replacement requires a separate incident plan covering downtime, newer writes, roles, managed schemas and provider reconciliation.

## Remaining integration checks

| Environment | What remains |
| --- | --- |
| Local Supabase stack or sanitized full-schema clone | Replay the full site migration history, validate actual RLS and role inheritance, and exercise Auth, PostgREST, Edge Functions and booking writes end to end. These checks can be done without a new hosted project. |
| Isolated hosted Supabase equivalent when available | Check managed role and trigger permissions, TLS pooler behavior, exact Auth admin claims, hosted network rules, scheduled feed refresh and restore permissions. Do not repurpose either occupied project. |
| Separate nonproduction Netlify site | Test actual minute scheduling, cold starts, function timeouts, bundled PDF access, secret scopes and HTTPS links. Local tests exercise the service and clock, not Netlify's scheduler. |
| Resend test recipients and controlled calendar feeds | Exercise signed callbacks, redirects and retries through isolated endpoints. Confirm a trusted reservation without payment qualifies, cancellations propagate, attachments render and delivery receipts arrive. Check both importers against real iCal formats. Local tunnels or sandbox endpoints can cover parts of this without hosted Supabase. |

Do not enable automatic delivery until the trusted reservation confirmation and cancellation paths have been observed end to end. Scooter access has no payment dependency.
