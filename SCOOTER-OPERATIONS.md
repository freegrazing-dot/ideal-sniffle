# Scooter testing and release procedure

## Local validation now

Use the repository’s `project/` directory on Linux with a local Docker daemon, a local filesystem supporting Unix sockets, Node 20.17+ and npm. No Supabase project, API keys, linked CLI, database URL, real guests or email provider are needed. Do not import a production dump into these tests.

```sh
cd project
npm ci
npm run test:scooter:postgres
npm run test:scooter
```

The first test command pulls a pinned PostgreSQL 17 Alpine image if absent. After installation the tests can run offline. Each invocation creates a new disposable container with networking disabled and no TCP listener. Only a generated socket directory beneath a private temporary parent is shared. The native suite uses the application's postgres.js driver, two independent connections for concurrency checks, and the real service with an in-memory mail recipient log. Node fetch calls are blocked. Database files and dumps live in temporary memory-backed mounts. The harness stops and removes the test container on completion. After a forced interruption check Docker for an orphaned test container and verify its ID and mounts before stopping only that instance.

The second command runs the smaller in-process PGlite suite without Docker. Both apply the standalone waiver migration with simulated Supabase roles and no booking or calendar tables.

### Local acceptance criteria

- Confirm the schema installs independently, anonymous clients cannot read PDFs and the worker cannot erase audit entries.
- Sign without a booking, verify age, consent, signature match, document version and request limits. Verify concurrent duplicate submissions create a single signed record.
- Verify TKAC receives a copy, and a rider receives a copy only after email confirmation. Check expired links, retries, callback authentication and delivery tracking. No lock code is involved.
- Restore the migrated dummy database to a second isolated database. Compare signed PDFs and digests by aggregate checksum, audit and mail counts. Revoke schema access on the restored copy and verify records remain intact.

## Future production change window

These steps are for a separately authorized release. No commands in either test script target production. Assign a release operator, database owner and rollback decision maker. Record the release commit, previous Netlify deploy ID, environment setting names and secret-manager version references. Never record credentials, rental addresses, waiver contents or lock codes in tickets or logs.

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
2. Apply only `20260401000000_scooter.sql` from this branch once, transactionally. Stop if an earlier draft is present. Verify private schema grants and the non-login worker role. Keep the scooter schema out of the Data API.
3. Check existing reservation and calendar counts against the baseline. Provision a dedicated login as described in [SCOOTER.md](SCOOTER.md). Leave calendar importers unchanged. Verify the public form and protected admin downloads.
4. Review the queued messages and test recipients. Enable the mail scheduler last. Monitor failures, duplicate submissions, rates, webhook delivery and unexpected recipients.

### Rollback

1. Disable intake, scheduler and mail paths. Disable the dedicated login and terminate only its verified sessions. Reconcile in-flight sends. Capture queue state, audit records and a new protected backup before repair.
2. Restore the previous site deployment. Keep the private schema and records. If the migration committed, isolate the worker using the following step rehearsed on a local restored copy.

```sql
BEGIN;
REVOKE USAGE ON SCHEMA scooter FROM scooter_worker;
COMMIT;
```

3. Verify the worker has no schema access and existing site functions still operate. Keep signed documents, audit history, delivery IDs and migration history. Keep workers paused.
4. Before restarting, review pending jobs against Resend. Never replay accepted jobs or reset idempotency keys. Restore the schema grant through a reviewed corrective migration.
5. If data was damaged, restore the verified archive to a separate recovery target, compare changes after the cutoff and selectively repair under owner approval. A full production replacement requires a separate incident plan covering downtime, newer writes, roles, managed schemas and provider reconciliation.

## Remaining integration checks

| Environment | What remains |
| --- | --- |
| Local Supabase or isolated full-schema clone | Test real Auth tokens, role inheritance and admin restrictions. Verify the existing booking and calendar flows remain unaffected. |
| Hosted Supabase equivalent when available | Verify managed database permissions, TLS pooler access and restore permissions. Do not repurpose an occupied project. |
| Separate nonproduction Netlify site | Verify the public link from mobile navigation, client IP handling, production function bundling, scheduler timing and admin PDF downloads. |
| Resend test recipients | Test both attachments, mailbox confirmation links, expired tokens and signed delivery callbacks over HTTPS. |
