import { localPostgres } from './local-postgres.mjs';
import { Webhook } from 'standardwebhooks';
import webhook from '../netlify/functions/scooter-receipt.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { service, Invalid, hash } from '../server/scooter.mjs';
import { PDFDocument } from 'pdf-lib';

function adapter(client) {
  const sql = async (parts, ...args) =>
    (
      await client.query(
        parts.reduce((s, v, i) => s + '$' + i + v),
        args,
      )
    ).rows;
  sql.begin = (fn) => client.transaction((tx) => fn(adapter(tx)));
  return sql;
}
let pg, sql;
const property = randomUUID(),
  actor = randomUUID();
const original = readFileSync('server/TKAC_Scooter_Waiver.pdf');
const messages = new Map();
let failure = false;
let accessAttempts = 0;
const linkKey = randomUUID();
let app;
const makeApp = (client) =>
  service(
    client,
    {
      property,
      key: linkKey,
      site: 'https://example.com',
      office: 'office@example.com',
      original,
    },
    async (m, id) => {
      if (m.subject.includes('access')) accessAttempts++;
      if (messages.has(id)) assert.deepEqual(messages.get(id), m);
      messages.set(id, m);
      if (failure) throw Error('lost response');
      return id;
    },
  );
async function enroll(names = ['Alex Doe'], future = false) {
  const booking = randomUUID();
  await pg.exec('reset role');
  await sql`insert into rental_bookings values(${booking},${property},'guest@example.com',current_date+${future ? 2 : -2}::int,current_date+4,'confirmed','pending')`;
  await pg.exec('set role scooter_worker');
  assert.equal(await app.discover(), 1);
  assert.equal(await app.discover(), 0);
  await app.deliver(booking);
  const invite = [...messages.values()].at(-1);
  const link = invite.text.split('#')[1];
  assert.equal(invite.to, 'guest@example.com');
  assert.equal((await app.guest({ action: 'roster', link })).finalized, false);
  await app.guest({ action: 'register', link, names, complete: true });
  await assert.rejects(
    app.guest({
      action: 'register',
      link,
      names: ['Replacement'],
      complete: true,
    }),
    Invalid,
  );
  const links = [];
  for (const name of names) {
    assert.ok(await app.deliver(booking));
    const invite = [...messages.values()].at(-1);
    assert.equal(invite.to, 'guest@example.com');
    links.push({
      action: 'sign',
      name,
      link: invite.text.split('#')[1],
      age: 25,
      consent: true,
      version: hash(original),
    });
  }
  return { booking, links };
}
const access = () =>
  [...messages.values()].filter((m) => m.subject.includes('access'));
test('private scooter workflow', async (t) => {
  t.mock.method(globalThis, 'fetch', () => {
    throw Error('Network calls disabled in local scooter tests');
  });
  const native = process.env.SCOOTER_LOCAL_POSTGRES === '1';
  pg = native ? await localPostgres(t) : new PGlite();
  if (!native) t.after(() => pg.close());
  sql = native ? pg.sql : adapter(pg);
  app = makeApp(sql);
  await pg.exec(
    `create role anon;create role authenticated;
 create table external_calendar_events(id uuid primary key,property_id uuid,source text,external_id text,start_date date,end_date date,summary text,status text,created_at timestamptz default now());
 create table properties(id uuid,${native ? 'title' : 'name'} text);insert into properties values('${property}','Test');
 create table rental_bookings(id uuid primary key,property_id uuid,customer_email text,check_in_date date,check_out_date date,status text,payment_status text,customer_name text default 'Test');
 insert into rental_bookings values(gen_random_uuid(),'${property}','historical@example.com',current_date-1,current_date+2,'confirmed','paid');`,
  );
  if (native)
    await t.test('pre-migration backup restores to a clean database', () =>
      pg.backupBefore(),
    );
  for (const file of [
    '20260401000000_scooter.sql',
    '20260402000000_scooter_self_service.sql',
  ]) {
    await t.test('apply ' + file, async () => {
      const migration = readFileSync('supabase/migrations/' + file, 'utf8');
      await pg.exec('begin;' + migration + ' commit;');
    });
  }
  await pg.exec('set role scooter_worker');
  await app.admin({ action: 'code', code: '0123' }, actor);
  await t.test(
    'migration preserves historical rentals without trusting them',
    async () => {
      assert.equal(await app.discover(), 0);
      const list = await app.admin({ action: 'list' }, actor);
      assert.equal(list.bookings[0].property, 'Test');
      assert.equal(list.bookings[0].customer_email, 'historical@example.com');
      assert.equal(list.mail.length, 0);
      for (const role of ['anon', 'authenticated']) {
        await pg.exec('set role ' + role);
        await assert.rejects(
          pg.exec('select code from scooter.settings'),
          /permission denied/,
        );
        await assert.rejects(
          pg.exec('select pdf from scooter.riders'),
          /permission denied/,
        );
      }
      await pg.exec('set role scooter_worker');
    },
  );
  await t.test(
    'unpaid confirmed stay, early signatures, New York schedule, one release and two copies per rider',
    async () => {
      const {
        booking,
        links: [a, b],
      } = await enroll(['Rider One', 'Rider Two'], true);
      const [row] =
        await sql`select (starts at time zone 'America/New_York')::time::text as local from scooter.stays where booking=${booking}`;
      assert.equal(row.local, '16:00:00');
      await app.guest(a);
      await app.guest(a);
      const [count] =
        await sql`select count(*) as n from scooter.mail where booking=${booking} and kind='access'`;
      assert.equal(Number(count.n), 0);
      await app.guest(b);
      while (await app.deliver(booking)) {}
      assert.equal(access().length, 0);
      const copies = [...messages.values()].filter((m) => m.attachments);
      assert.equal(copies.length, 4);
      assert.deepEqual(
        new Set(copies.map((m) => m.to)),
        new Set(['office@example.com', 'guest@example.com']),
      );
      const pdf = Buffer.from(copies[0].attachments[0].content, 'base64');
      assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
      await pg.exec('reset role');
      await sql`update scooter.stays set starts=now()-interval '1 second' where booking=${booking}`;
      await sql`update scooter.mail set due=now() where booking=${booking}`;
      await pg.exec('set role scooter_worker');
      assert.ok(await app.deliver());
      assert.equal(await app.deliver(), false);
      assert.equal(access().length, 1);
    },
  );
  await t.test(
    'invalid token, age, consent, wrong name or waiver rejected',
    async () => {
      const {
        links: [a],
      } = await enroll();
      for (const patch of [
        { link: a.link + 'x' },
        { age: 17 },
        { consent: false },
        { name: 'Not Me' },
        { version: 'old' },
      ])
        await assert.rejects(app.guest({ ...a, ...patch }), Invalid);
    },
  );
  await t.test(
    'late signing and lost provider response reuse one key',
    async () => {
      const {
        booking,
        links: [a],
      } = await enroll();
      await app.guest(a);
      failure = true;
      await app.deliver(booking);
      failure = false;
      assert.match(access().at(-1).text, /0123/);
      await sql`update scooter.mail set due=now()-interval '1 second' where state='retry'`;
      await app.deliver(booking);
      assert.equal(access().length, 2);
      const [job] =
        await sql`select * from scooter.mail where booking=${booking} and kind='access'`;
      assert.equal(job.state, 'accepted');
      assert.equal(job.attempts, 2);
      const event = {
        type: 'email.delivered',
        data: { email_id: job.provider_id },
      };
      await app.receipt(event);
      await app.receipt(event);
      const admin = await app.admin({ action: 'list' }, actor);
      assert.equal(
        admin.mail.find((m) => m.provider_id === job.provider_id).state,
        'delivered',
      );
      assert.ok(!JSON.stringify(admin).includes('"code":'));
    },
  );
  for (const reason of [
    'cancelled',
    'pending',
    'expired',
    'deleted',
    'revoked',
  ]) {
    await t.test(reason + ' blocks signing and access', async () => {
      const {
        booking,
        links: [a],
      } = await enroll();
      await app.guest(a);
      await pg.exec('reset role');
      if (reason === 'expired')
        await sql`update scooter.stays set ends=now()-interval '1 second' where booking=${booking}`;
      else if (reason === 'deleted')
        await sql`delete from rental_bookings where id=${booking}`;
      else if (reason === 'revoked')
        await app.admin({ action: 'revoke', booking }, actor);
      else
        await sql`update rental_bookings set status=${reason} where id=${booking}`;
      await pg.exec('set role scooter_worker');
      await assert.rejects(app.guest(a), Invalid);
      await app.deliver(booking);
      assert.equal(access().length, 2);
    });
  }
  await t.test(
    'no automatic resend outside the provider deduplication window',
    async () => {
      const {
        booking,
        links: [a],
      } = await enroll();
      await app.guest(a);
      await sql`update scooter.mail set first_try=now()-interval '25 hours',state='retry' where booking=${booking} and kind='access'`;
      await app.deliver(booking);
      const [row] =
        await sql`select state from scooter.mail where booking=${booking} and kind='access'`;
      assert.equal(row.state, 'review');
      assert.equal(access().length, 2);
    },
  );
  await t.test(
    'authenticate delivery callbacks before processing',
    async () => {
      const secret = Buffer.from(randomUUID()).toString('base64');
      process.env.SCOOTER_WEBHOOK_SECRET = secret;
      const body = JSON.stringify({ data: { from: 'unrelated@example.com' } });
      const date = new Date();
      const headers = {
        'svix-id': 'dummy',
        'svix-timestamp': String(Math.floor(date.getTime() / 1000)),
        'svix-signature': new Webhook(secret).sign('dummy', date, body),
      };
      const valid = await webhook(
        new Request('https://example.com', {
          method: 'POST',
          body,
          headers,
        }),
      );
      assert.equal(valid.status, 204);
      const response = await webhook(
        new Request('https://example.com', { method: 'POST', body: '{}' }),
      );
      assert.equal(response.status, 401);
    },
  );
  await t.test(
    'worker cannot write rentals, edit audit or delete signatures',
    async () => {
      for (const statement of [
        'delete from public.rental_bookings',
        'delete from scooter.audit',
        'delete from scooter.riders',
      ])
        await assert.rejects(pg.exec(statement), /permission denied/);
    },
  );
  await t.test(
    'only trusted reservation confirmations trigger automatic enrollment',
    async () => {
      await pg.exec(`reset role; create role service_role;
     grant select,insert,update on rental_bookings to authenticated,service_role;
     set role authenticated`);
      const id = randomUUID();
      await sql`insert into rental_bookings values(${id},${property},'client@example.com',current_date-1,current_date+2,'confirmed','pending')`;
      await pg.exec('set role scooter_worker');
      assert.equal(await app.discover(), 0);
      const [snapshot] =
        await sql`select check_in_date::text as arrival,check_out_date::text as departure from scooter.rentals where id=${id}`;
      const input = {
        action: 'approve',
        booking: id,
        start: '16:00',
        end: '11:00',
        ...snapshot,
        email: 'client@example.com',
      };
      await assert.rejects(app.admin(input, actor), Invalid);
      await assert.rejects(
        app.admin(
          { ...input, verified: true, email: 'wrong@example.com' },
          actor,
        ),
        Invalid,
      );
      await app.admin({ ...input, verified: true }, actor);
      assert.ok(await app.deliver(id));
      assert.equal([...messages.values()].at(-1).to, input.email);
      await pg.exec('set role service_role');
      const trusted = randomUUID();
      await sql`insert into rental_bookings values(${trusted},${property},'trusted@example.com',current_date-1,current_date+2,'pending','pending')`;
      await pg.exec('set role scooter_worker');
      assert.equal(await app.discover(), 0);
      await pg.exec('set role service_role');
      await sql`update rental_bookings set status='confirmed' where id=${trusted}`;
      await pg.exec('set role scooter_worker');
      assert.equal(await app.discover(), 1);
      await app.deliver(trusted);
      const link = [...messages.values()].at(-1).text.split('#')[1];
      const request = {
        action: 'register',
        complete: true,
        link,
        names: ['Real Rider'],
      };
      for (const patch of [
        { link: link.slice(0, -2) + 'ZZ' },
        { names: [] },
        { names: ['Duplicate', 'duplicate'] },
        { complete: false },
      ]) {
        await assert.rejects(app.guest({ ...request, ...patch }), Invalid);
      }
      await pg.exec('set role authenticated');
      await sql`update rental_bookings set customer_email='other@example.com' where id=${trusted}`;
      await sql`update rental_bookings set customer_email='trusted@example.com' where id=${trusted}`;
      await pg.exec('set role scooter_worker');
      await assert.rejects(app.guest(request), Invalid);
    },
  );
  for (const reason of ['refreshed', 'removed', 'cancelled', 'stale']) {
    await t.test('third-party reservation ' + reason, async () => {
      const removed = reason !== 'refreshed';
      const event = randomUUID();
      await pg.exec('reset role');
      await sql`insert into external_calendar_events values(${event},${property},'vrbo',${event},current_date-1,current_date+3,'Test','blocked',now(),'unspecified')`;
      await pg.exec('set role scooter_worker');
      assert.equal(await app.discover(), 0);
      const { arrival, departure } = (
        await app.admin({ action: 'list' }, actor)
      ).events.find((e) => e.id === event);
      const approve = {
        action: 'approve',
        external: true,
        booking: event,
        email: 'external@example.com',
        start: '16:00',
        end: '11:00',
        arrival,
        departure,
      };
      await assert.rejects(app.admin(approve, actor), Invalid);
      await app.admin({ ...approve, verified: true }, actor);
      const [{ booking }] =
        await sql`select booking from scooter.stays where external_id=${event}`;
      await app.deliver(booking);
      const link = [...messages.values()].at(-1).text.split('#')[1];
      await app.guest({
        action: 'register',
        link,
        complete: true,
        names: ['Guest Rider'],
      });
      await app.deliver(booking);
      const rider = [...messages.values()].at(-1).text.split('#')[1];
      await assert.rejects(
        app.guest({ action: 'roster', link: rider }),
        Invalid,
      );
      await app.guest({
        action: 'sign',
        link: rider,
        name: 'Guest Rider',
        age: 28,
        consent: true,
        version: hash(original),
      });
      await pg.exec('reset role');
      if (reason === 'cancelled')
        await sql`update external_calendar_events set provider_status='cancelled' where id=${event}`;
      else if (reason === 'stale')
        await sql`update external_calendar_events set created_at=now()-interval '27 hours' where id=${event}`;
      else if (removed)
        await sql`delete from external_calendar_events where id=${event}`;
      else
        await sql`update external_calendar_events set id=gen_random_uuid() where id=${event}`;
      await pg.exec('set role scooter_worker');
      const before = access().length;
      await app.deliver(booking);
      assert.equal(access().length, before + (removed ? 0 : 1));
      if (!removed) assert.equal(access().at(-1).to, approve.email);
    });
  }
  await t.test(
    'payment changes alone neither revoke access nor bypass check-in',
    async () => {
      const {
        booking,
        links: [rider],
      } = await enroll(['Free Rider'], true);
      const before = accessAttempts;
      await pg.exec('reset role');
      await sql`update rental_bookings set payment_status='paid' where id=${booking}`;
      await pg.exec('set role scooter_worker');
      await app.guest(rider);
      await pg.exec('reset role');
      await sql`update rental_bookings set payment_status='refunded' where id=${booking}`;
      await pg.exec('set role scooter_worker');
      while (await app.deliver(booking)) {}
      assert.equal(accessAttempts, before);
      const [live] =
        await sql`select starts>clock_timestamp() as early from scooter.live where booking=${booking}`;
      assert.equal(live.early, true);
      await pg.exec('reset role');
      await sql`update scooter.stays set starts=now()-interval '1 second' where booking=${booking}`;
      await sql`update scooter.mail set due=now() where booking=${booking} and kind='access'`;
      await pg.exec('set role scooter_worker');
      assert.ok(await app.deliver(booking));
      assert.equal(accessAttempts, before + 1);
    },
  );
  await t.test(
    'an incorrectly early access job cannot send the code',
    async () => {
      const {
        booking,
        links: [rider],
      } = await enroll(['Early Rider'], true);
      await app.guest(rider);
      const before = accessAttempts;
      await sql`update scooter.mail set due=now() where booking=${booking} and kind='access'`;
      await app.deliver(booking);
      const [job] =
        await sql`select state from scooter.mail where booking=${booking} and kind='access'`;
      assert.equal(job.state, 'blocked');
      assert.equal(accessAttempts, before);
    },
  );
  if (native) {
    await t.test(
      'real check-in boundary, concurrent signatures and competing workers',
      async () => {
        const other = pg.connect();
        await other`set role scooter_worker`;
        const second = makeApp(other);
        const {
          booking,
          links: [a, b],
        } = await enroll(['Local Rider', 'Test Rider'], true);
        await pg.exec('reset role');
        await sql`update scooter.stays set starts=clock_timestamp()+interval '2 seconds' where booking=${booking}`;
        await pg.exec('set role scooter_worker');
        const before = access().length;
        const sentBefore = accessAttempts;
        await Promise.all([app.guest(a), second.guest(b)]);
        const jobs =
          await sql`select due>clock_timestamp() as early from scooter.mail where booking=${booking} and kind='access'`;
        assert.equal(jobs.length, 1);
        assert.equal(jobs[0].early, true);
        const records =
          await sql`select id,pdf,digest,signed from scooter.riders where booking=${booking}`;
        assert.equal(records.length, 2);
        for (const row of records) {
          assert.ok(row.signed);
          assert.equal(hash(row.pdf), row.digest);
          assert.deepEqual(
            await app.admin({ action: 'pdf', id: row.id }, actor),
            row.pdf,
          );
        }
        await app.deliver(booking);
        assert.equal(accessAttempts, sentBefore);
        await sql`select pg_sleep(greatest(0,extract(epoch from starts-clock_timestamp()))) from scooter.stays where booking=${booking}`;
        await Promise.all([app.deliver(booking), second.deliver(booking)]);
        assert.equal(access().length, before + 1);
        assert.equal(accessAttempts, sentBefore + 1);
        await pg.exec('reset role');
        const trail =
          await sql`select event,item,detail from scooter.audit where booking=${booking}`;
        for (const row of records)
          assert.ok(
            trail.some(
              (e) =>
                e.event === 'signed' &&
                e.item === row.id &&
                e.detail === row.digest,
            ),
          );
        assert.equal(
          trail.filter((e) => e.event === 'access accepted').length,
          1,
        );
        await pg.exec('set role scooter_worker');
      },
    );
    await t.test(
      'cancellation during backoff prevents a second provider call',
      async () => {
        const {
          booking,
          links: [rider],
        } = await enroll();
        await app.guest(rider);
        const before = accessAttempts;
        failure = true;
        try {
          await app.deliver(booking);
        } finally {
          failure = false;
        }
        assert.equal(accessAttempts, before + 1);
        await pg.exec('reset role');
        await sql`update rental_bookings set status='cancelled' where id=${booking}`;
        await sql`update scooter.mail set due=now() where booking=${booking} and kind='access'`;
        await pg.exec('set role scooter_worker');
        await app.deliver(booking);
        assert.equal(accessAttempts, before + 1);
        const [job] =
          await sql`select state from scooter.mail where booking=${booking} and kind='access'`;
        assert.equal(job.state, 'blocked');
      },
    );
  }
  if (native)
    await t.test('restore signed records and rehearse rollback', () =>
      pg.rehearse(),
    );
});
