-- Public booking policies allow client writes to status/payment_status.
-- Track only trusted confirmations, without changing checkout or its RLS.
create table scooter.confirmations (
 booking uuid primary key references public.rental_bookings(id) on delete cascade,
 confirmed_at timestamptz not null default clock_timestamp()
);
create function scooter.track_confirmation() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
 if tg_op='UPDATE' then
   if row(old.id,old.property_id,old.customer_email,old.check_in_date,old.check_out_date,old.status,old.payment_status)
      is not distinct from
      row(new.id,new.property_id,new.customer_email,new.check_in_date,new.check_out_date,new.status,new.payment_status)
   then return new; end if;
   delete from scooter.confirmations where booking=old.id;
   -- A metadata correction alone is not a payment confirmation.
   if old.status='confirmed' and old.payment_status='paid' then return new; end if;
 end if;
 if new.status='confirmed' and new.payment_status='paid'
    and coalesce(nullif(current_setting('role'), 'none'),session_user::text)
        in ('service_role','postgres','supabase_admin')
 then
   insert into scooter.confirmations(booking) values(new.id) on conflict do nothing;
 end if;
 return new;
end $$;
revoke all on function scooter.track_confirmation() from public;
create trigger scooter_confirmation after insert or update on public.rental_bookings
 for each row execute function scooter.track_confirmation();

alter table scooter.stays alter column approved_by drop not null,
 add column manager uuid not null unique default gen_random_uuid(),
 add column source text, add column external_id text,
 add constraint verified_source check (
   (source is null and external_id is null) or
   (source is not null and external_id is not null and approved_by is not null)),
 add unique(property,source,external_id);
alter table scooter.mail drop constraint mail_kind_check, drop constraint mail_check,
 add check(kind in ('invite','access','office','renter','roster')),
 add check((kind in ('access','roster')) = (rider is null));
create unique index one_roster on scooter.mail(booking) where kind='roster';

-- Keep independently lockable views for both sources. Calendar sync
-- replaces row UUIDs, so match the provider UID, property and dates.
create or replace view scooter.active as
 select s.* from scooter.stays s join public.rental_bookings b
 on b.id=s.booking and b.property_id=s.property and b.customer_email=s.renter
 and b.check_in_date=s.arrival and b.check_out_date=s.departure
 where s.source is null and not s.revoked and b.status='confirmed' and b.payment_status='paid'
 and (s.approved_by is not null or exists(select from scooter.confirmations c where c.booking=s.booking))
 and clock_timestamp()<s.ends;

-- Preserve the existing availability status while distinguishing explicit
-- iCal cancellations. Existing rows require a fresh sync before approval.
alter table public.external_calendar_events add column provider_status text;
create view scooter.external_active as
 select s.* from scooter.stays s join public.external_calendar_events e
 on e.property_id=s.property and e.source=s.source and e.external_id=s.external_id
 and e.start_date=s.arrival and e.end_date=s.departure
 where s.approved_by is not null and not s.revoked and e.status in ('blocked','reserved')
 and e.provider_status in ('confirmed','unspecified')
 and e.created_at > clock_timestamp()-interval '26 hours'
 and clock_timestamp()<s.ends;
create view scooter.live as
 select * from scooter.active union all select * from scooter.external_active;
create view scooter.events as
 select id,property_id,source,external_id,start_date,end_date,summary
 from public.external_calendar_events
 where status in ('blocked','reserved') and end_date>start_date and external_id<>''
 and provider_status in ('confirmed','unspecified')
 and created_at > clock_timestamp()-interval '26 hours';
grant select on scooter.live,scooter.events,scooter.confirmations to scooter_worker;
grant select,update(revoked) on scooter.external_active to scooter_worker;
