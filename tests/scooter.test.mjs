import { handle } from '../netlify/functions/scooter.mjs';
import { scooterDatabase } from '../server/runtime.mjs';
import { X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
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
const actor = randomUUID();
const original = readFileSync('server/TKAC_Scooter_Waiver.pdf');
const key = randomUUID();
const messages = new Map();
let failure = false;
function makeApp(client) {
  return service(
    client,
    {
      key,
      original,
      site: 'https://example.com',
      office: 'office@example.com',
    },
    async (m, id) => {
      if (messages.has(id)) assert.deepEqual(messages.get(id), m);
      messages.set(id, m);
      if (failure) throw Error('response lost');
      return id;
    },
  );
}
const signature = () => ({
  action: 'sign',
  id: randomUUID(),
  version: hash(original),
  name: 'Dummy Rider',
  signature: 'Dummy Rider',
  age: 22,
  consent: true,
  email: 'dummy@example.com',
});
test('public scooter waiver', async (t) => {
  t.mock.method(globalThis, 'fetch', () => {
    throw Error('Local tests only');
  });
  const native = process.env.SCOOTER_LOCAL_POSTGRES === '1';
  pg = native ? await localPostgres(t) : new PGlite();
  if (!native) t.after(() => pg.close());
  sql = native ? pg.sql : adapter(pg);
  const app = makeApp(sql);
  await pg.exec('create role anon;create role authenticated;');
  if (native) await t.test('backup before migration', () => pg.backupBefore());
  await t.test(
    'migration works without any booking or calendar tables',
    async () => {
      await pg.exec(
        'begin;' +
          readFileSync(
            'supabase/migrations/20260401000000_scooter.sql',
            'utf8',
          ) +
          ' commit;',
      );
    },
  );
  await t.test('private PDF and email protection', async () => {
    for (const role of ['anon', 'authenticated']) {
      await pg.exec('set role ' + role);
      await assert.rejects(
        pg.exec('select * from scooter.riders'),
        /permission denied/,
      );
    }
    await pg.exec('set role scooter_worker');
    await assert.rejects(
      pg.exec('delete from scooter.audit'),
      /permission denied/,
    );
    await assert.rejects(
      pg.exec('delete from scooter.riders'),
      /permission denied/,
    );
  });
  const input = signature();
  await t.test(
    'reject mismatched signature, missing consent, stale document, invalid age or address',
    async () => {
      for (const patch of [
        { signature: 'Wrong' },
        { age: 17 },
        { age: 22.4 },
        { email: 'not an email' },
        { consent: false },
        { version: 'stale' },
        { action: 'pdf' },
        { action: 'access' },
      ])
        await assert.rejects(
          app.guest({ ...input, ...patch }, 'test'),
          Invalid,
        );
    },
  );
  await t.test(
    'public signature without login or booking, retry safely',
    async () => {
      const response = await handle(new Request('https://example.org/.netlify/functions/scooter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify(input),
      }), { ip: '192.0.2.1' }, () => app);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.deepEqual(Object.keys(result), ['signed']);
      assert.ok(result.signed);
      await app.guest(input, 'test');
      const list = await app.admin({ action: 'list' }, actor);
      assert.equal(list.riders.length, 1);
      assert.deepEqual(list.mail.map((m) => m.kind).sort(), [
        'confirm',
        'office',
      ]);
      await assert.rejects(app.admin({ action: 'list' }, null), Invalid);
      const pdf = await app.admin({ action: 'pdf', id: input.id }, actor);
      assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
      const [row] =
        await sql`select digest from scooter.riders where id=${input.id}`;
      assert.equal(row.digest, hash(pdf));
    },
  );
  await t.test(
    'only office gets PDF before the signer confirms their email',
    async () => {
      while (await app.deliver()) {}
      assert.equal(messages.size, 2);
      const office = [...messages.values()].find(
        (m) => m.to === 'office@example.com',
      );
      assert.ok(office.attachments);
      const confirm = [...messages.values()].find((m) => m.to === input.email);
      assert.ok(!confirm.attachments);
      const link = confirm.text.split('#confirm=')[1];
      await assert.rejects(
        app.guest({ action: 'confirm', link: link.slice(0, -1) + 'X' }),
        Invalid,
      );
      await app.guest({ action: 'confirm', link });
      await app.guest({ action: 'confirm', link });
      failure = true;
      try {
        await app.deliver();
      } finally {
        failure = false;
      }
      await sql`update scooter.mail set due=now() where state='retry'`;
      await app.deliver();
      assert.equal(messages.size, 3);
      const copy = [...messages.values()].find(
        (m) => m.to === input.email && m.attachments,
      );
      assert.deepEqual(copy.attachments, office.attachments);
      const [mail] = await sql`select * from scooter.mail where kind='rider'`;
      assert.equal(mail.attempts, 2);
      assert.equal(mail.state, 'accepted');
      const event = {
        type: 'email.delivered',
        data: { email_id: mail.provider_id },
      };
      await app.receipt(event);
      await app.receipt(event);
      assert.equal(
        (await app.admin({ action: 'list' }, actor)).mail.find(
          (m) => m.kind === 'rider',
        ).state,
        'delivered',
      );
      await pg.exec('reset role');
      await sql`update scooter.riders set signed=now()-interval '49 hours' where id=${input.id}`;
      await pg.exec('set role scooter_worker');
      await assert.rejects(app.guest({ action: 'confirm', link }), Invalid);
    },
  );
  await t.test('public submissions are rate limited', async () => {
    for (let i = 0; i < 6; i++) await app.guest(signature(), 'test');
    await assert.rejects(app.guest(signature(), 'test'), Invalid);
  });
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

  if (native) {
    await t.test(
      'concurrent duplicate submissions produce a single waiver and two mail jobs',
      async () => {
        const other = pg.connect();
        await other`set role scooter_worker`;
        const request = { ...signature(), email: 'second@example.com' };
        await Promise.all([
          app.guest(request, 'a'),
          makeApp(other).guest(request, 'b'),
        ]);
        const rows =
          await sql`select kind from scooter.mail where rider=${request.id}`;
        assert.equal(rows.length, 2);
      },
    );
    await t.test('restore signed records and rehearse rollback', () =>
      pg.rehearse(),
    );
  }
});

test('database TLS trusts Supabase roots and retains hostname checks', async () => {
  for (const mode of ['verify-full', 'disable']) {
    const db = scooterDatabase('postgres://test@localhost/db?sslmode=' + mode);
    try {
      const { ssl } = db.options;
      assert.equal(ssl.rejectUnauthorized, true);
      assert.equal(ssl.checkServerIdentity, undefined);
      createSecureContext(ssl);
      const roots = ssl.ca.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g);
      assert.equal(roots.length, 2);
      for (const pem of roots) {
        const cert = new X509Certificate(pem);
        assert.match(cert.subject, /O=Supabase Inc/);
        assert.ok(cert.ca && cert.verify(cert.publicKey));
        assert.ok(Date.parse(cert.validTo) > Date.now());
      }
    } finally {
      await db.end();
    }
  }
});

test('signing diagnostics exclude private error details', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const response = await handle(new Request('https://example.org/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(signature()),
  }), { ip: '192.0.2.1' }, () => ({
    guest: async (_, ip, mark) => {
      mark('save');
      throw Object.assign(new Error('private data'), { code: '42501' });
    },
  }));
  assert.equal(response.status, 503);
  assert.equal(await response.text(), '');
  assert.deepEqual(log.mock.calls[0].arguments, ['scooter failure', 'save', '42501']);
});
