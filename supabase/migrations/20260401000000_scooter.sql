-- Deliberately outside the PostgREST schemas. No changes to booking writes.
create schema scooter;
revoke all on schema scooter from public, anon, authenticated;

create table scooter.settings (
 singleton boolean primary key default true check(singleton),
 code text not null check(code ~ '^[0-9]{3,12}$'),
 revision uuid not null default gen_random_uuid()
);
create table scooter.stays (
 booking uuid primary key,
 property uuid not null,
 renter text not null,
 arrival date not null,
 departure date not null,
 starts timestamptz not null,
 ends timestamptz not null check(ends > starts),
 approved_by uuid not null,
 document text not null,
 revoked boolean not null default false
);
create table scooter.riders (
 id uuid primary key default gen_random_uuid(),
 booking uuid not null references scooter.stays,
 name text not null,
 signed timestamptz,
 pdf bytea,
 digest text,
 unique(booking,name),
 check ((signed is null and pdf is null and digest is null)
     or (signed is not null and pdf is not null and digest is not null))
);
create table scooter.mail (
 id uuid primary key default gen_random_uuid(),
 booking uuid not null references scooter.stays,
 rider uuid references scooter.riders,
 kind text not null check(kind in ('invite','access','office','renter')),
 check ((kind='access') = (rider is null)),
 due timestamptz not null default now(),
 first_try timestamptz,
 attempts integer not null default 0,
 state text not null default 'queued',
 provider_id text,
 revision uuid,
 unique(rider,kind)
);
create unique index one_release on scooter.mail(booking) where kind='access';
create index ready_mail on scooter.mail(due) where state in ('queued','retry');
create table scooter.audit (
 at timestamptz not null default clock_timestamp(),
 booking uuid,
 actor uuid,
 event text not null,
 item uuid,
 detail text
);

-- Recheck the approved reservation snapshot, including identity and status.
create view scooter.active as
 select s.* from scooter.stays s join public.rental_bookings b
 on b.id=s.booking and b.property_id=s.property and b.customer_email=s.renter
 and b.check_in_date=s.arrival and b.check_out_date=s.departure
 where not s.revoked and b.status='confirmed'
 and clock_timestamp()<s.ends;

-- Owner-backed read views avoid granting the worker direct booking access.
create view scooter.rentals as
 select b.id,b.customer_name,b.customer_email,b.property_id,b.check_in_date,
 b.check_out_date,b.status,
 -- Hosted properties use title while the original schema uses name.
 coalesce(to_jsonb(p)->>'title',to_jsonb(p)->>'name') as property_name
 from public.rental_bookings b join public.properties p on p.id=b.property_id;
create unique index scooter_provider on scooter.mail(provider_id);
create role scooter_worker nologin;
grant usage on schema scooter to scooter_worker;
grant select on scooter.rentals to scooter_worker;
-- PostgreSQL requires an UPDATE privilege to take row locks. The join
-- view is not updatable and exposes no write path to public tables.
grant select,update(revoked) on scooter.active to scooter_worker;
grant select,insert,update on scooter.settings,scooter.mail to scooter_worker;
grant select,insert,update(revoked) on scooter.stays to scooter_worker;
grant select,insert,update(signed,pdf,digest) on scooter.riders to scooter_worker;
grant insert on scooter.audit to scooter_worker;
