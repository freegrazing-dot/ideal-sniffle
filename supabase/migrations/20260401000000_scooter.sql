-- Standalone public waiver service. No dependencies on rental or calendar tables.
create schema scooter;
revoke all on schema scooter from public, anon, authenticated;

create table scooter.riders (
 id uuid primary key,
 name text not null,
 email text not null,
 signed timestamptz not null,
 confirmed timestamptz,
 document text not null,
 pdf bytea not null,
 digest text not null
);

create table scooter.mail (
 id uuid primary key default gen_random_uuid(),
 rider uuid not null references scooter.riders,
 kind text not null check(kind in ('confirm','office','rider')),
 due timestamptz not null default now(),
 first_try timestamptz,
 attempts integer not null default 0,
 state text not null default 'queued',
 provider_id text unique,
 unique(rider,kind)
);
create index ready_mail on scooter.mail(due) where state in ('queued','retry');
create table scooter.audit (
 at timestamptz not null default clock_timestamp(),
 rider uuid not null references scooter.riders,
 actor uuid,
 event text not null,
 item uuid,
 detail text
);
create table scooter.limits (
 bucket text primary key,
 expires timestamptz not null,
 attempts integer not null
);

create role scooter_worker nologin;
grant usage on schema scooter to scooter_worker;
grant select,insert,update(confirmed) on scooter.riders to scooter_worker;
grant select,insert,update on scooter.mail to scooter_worker;
grant select,insert,update,delete on scooter.limits to scooter_worker;
grant insert on scooter.audit to scooter_worker;
