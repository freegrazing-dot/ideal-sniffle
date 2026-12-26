import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';

export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export class Invalid extends Error {}
export function requireValid(ok) {
  if (!ok) throw new Invalid();
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const validEmail = (value) =>
  /^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(value);
const token = (id, key) =>
  id +
  '.' +
  createHmac('sha256', key)
    .update('scooter:' + id)
    .digest('hex');

export async function signedPDF(original, rider, at, age) {
  // Copy the page, not the source file's incremental catalog revisions.
  const source = await PDFDocument.load(original);
  const pdf = await PDFDocument.create();
  const [page] = await pdf.copyPages(source, [0]);
  pdf.addPage(page);
  const signature = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  function field(text, x, y, width, font = normal) {
    page.drawText(text, {
      x,
      y,
      font,
      size: Math.min(12, width / font.widthOfTextAtSize(text, 1)),
    });
  }
  field(rider.name, 118, 236, 218);
  field(String(age), 378, 236, 39);
  field(rider.name, 106, 207, 228, signature);
  field(
    at.toLocaleDateString('en-US', { timeZone: 'America/New_York' }),
    378,
    207,
    74,
  );
  const lines = [
    'TKAC | Electronic signature record',
    'Signed ' + at.toISOString(),
    at.toLocaleString('en-US', {
      timeZone: 'America/New_York',
      timeZoneName: 'short',
    }),
    'Waiver ' + rider.id,
    'Original PDF SHA-256: ' + hash(original),
  ];
  lines.forEach((line, i) =>
    page.drawText(line, { x: 51, y: 160 - i * 16, size: 9 }),
  );
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

export function service(db, { key, site, office, original }, send) {
  const document = hash(original);
  async function admin(input, actor) {
    requireValid(uuid.test(actor));
    if (input.action === 'list') {
      return {
        riders:
          await db`select id,name,email,signed,confirmed from scooter.riders order by signed desc`,
        mail: await db`select rider,kind,state,attempts,due,provider_id from scooter.mail order by due desc`,
      };
    }
    requireValid(input.action === 'pdf' && uuid.test(input.id));
    const [row] =
      await db`select pdf,digest from scooter.riders where id=${input.id}`;
    requireValid(row && hash(row.pdf) === row.digest);
    await db`insert into scooter.audit(rider,actor,event) values(${input.id},${actor},'admin download')`;
    return Buffer.from(row.pdf);
  }

  async function limit(sql, value, max) {
    const bucket = createHmac('sha256', key).update(value).digest('hex');
    const [row] =
      await sql`insert into scooter.limits as l(bucket,expires,attempts)
      values(${bucket},now()+interval '1 hour',1)
      on conflict(bucket) do update set attempts=l.attempts+1 returning attempts`;
    requireValid(row.attempts <= max);
  }

  async function guest(input, ip, mark = () => {}) {
    if (input.action === 'confirm') {
      const link = input.link;
      requireValid(
        typeof link === 'string' && /^[0-9a-f-]{36}\.[0-9a-f]{64}$/.test(link),
      );
      const id = link.slice(0, 36);
      requireValid(
        uuid.test(id) &&
          timingSafeEqual(Buffer.from(link), Buffer.from(token(id, key))),
      );
      return db.begin(async (sql) => {
        const [row] =
          await sql`select confirmed from scooter.riders where id=${id}
          and signed>now()-interval '48 hours' for update`;
        requireValid(row);
        if (!row.confirmed) {
          await sql`update scooter.riders set confirmed=now() where id=${id}`;
          await sql`insert into scooter.audit(rider,event) values(${id},'email confirmed')`;
          await sql`insert into scooter.mail(rider,kind) values(${id},'rider')`;
        }
        return { confirmed: true };
      });
    }
    mark('client-ip');
    requireValid(typeof ip === 'string' && ip.length > 0);
    mark('validation');
    const { name, email, signature, age, id } = input;
    requireValid(
      input.action === 'sign' &&
        input.consent === true &&
        input.version === document &&
        typeof id === 'string' &&
        uuid.test(id) &&
        typeof name === 'string' &&
        name === name.trim() &&
        /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ .’'-]{1,69}$/.test(name) &&
        signature === name &&
        Number.isInteger(age) &&
        age >= 18 &&
        age <= 120 &&
        typeof email === 'string' &&
        email.length <= 254 &&
        validEmail(email),
    );
    mark('connect');
    return db.begin(async (sql) => {
      mark('limits');
      await sql`delete from scooter.limits where expires<=now()`;
      await limit(sql, 'ip:' + ip, 30);
      await limit(sql, 'email:' + email.toLowerCase(), 8);
      const [{ stamp }] = await sql`select clock_timestamp() as stamp`;
      const signed = new Date(stamp);
      mark('pdf');
      const pdf = await signedPDF(original, { name, id }, signed, age);
      const digest = hash(pdf);
      mark('save');
      const [row] =
        await sql`insert into scooter.riders(id,name,email,signed,document,pdf,digest)
        values(${id},${name},${email},${signed},${document},${pdf},${digest})
        on conflict do nothing returning signed`;
      if (!row) {
        const [existing] =
          await sql`select signed from scooter.riders where id=${id} and name=${name} and email=${email}`;
        requireValid(existing);
        return existing;
      }
      mark('audit');
      await sql`insert into scooter.audit(rider,event,detail) values(${id},'signed',${digest})`;
      mark('queue');
      await sql`insert into scooter.mail(rider,kind) values(${id},'office'),(${id},'confirm')`;
      return row;
    });
  }
  // Commit the first-attempt timestamp BEFORE network I/O. Even a process
  // crash after provider acceptance cannot extend Resend's 24h dedupe window.
  async function deliver() {
    const [job] = await db`update scooter.mail set attempts=attempts+1,
 first_try=coalesce(first_try,clock_timestamp()), due=clock_timestamp()+interval '1 minute'*least(60,power(2,least(attempts,6)))
 where id=(select id from scooter.mail where state in ('queued','retry') and due<=clock_timestamp()
 order by due limit 1 for update skip locked)
 returning *,first_try < clock_timestamp()-interval '23 hours' as stale`;
    if (!job) return false;
    await db.begin(async (sql) => {
      const [locked] =
        await sql`select * from scooter.mail where id=${job.id} and attempts=${job.attempts} for update`;
      if (!locked) return;
      async function finish(state, provider = null) {
        await sql`update scooter.mail set state=${state},provider_id=${provider} where id=${job.id}`;
        await sql`insert into scooter.audit(rider,event,item,detail) values(${job.rider},${job.kind + ' ' + state},${job.id},${provider})`;
      }
      if (job.stale) return finish('review');
      const [r] =
        await sql`select email,confirmed,pdf,digest from scooter.riders where id=${job.rider}`;
      const message = { to: job.kind === 'office' ? office : r.email };
      if (job.kind === 'confirm') {
        if (r.confirmed) return finish('superseded');
        message.subject = 'TKAC | Confirm your waiver email';
        message.text =
          'To receive your signed scooter waiver, open this link within 48 hours and confirm your email. If you did not sign a waiver, ignore this message.\n' +
          site +
          '/scooter-waiver#confirm=' +
          token(job.rider, key);
      } else {
        if (job.kind === 'rider' && !r.confirmed) return finish('blocked');
        if (hash(r.pdf) !== r.digest) return finish('review');
        message.subject = 'TKAC | Signed scooter waiver';
        message.text = 'Attached is the signed scooter waiver.';
        message.attachments = [
          {
            filename: 'TKAC-signed.pdf',
            content: Buffer.from(r.pdf).toString('base64'),
          },
        ];
      }
      let provider;
      try {
        provider = await send(message, job.id);
      } catch {
        return finish('retry');
      }
      await finish('accepted', provider);
    });
    return true;
  }
  async function receipt(event) {
    const state = event.type?.split('.')[1];
    if (
      ![
        'delivered',
        'failed',
        'bounced',
        'suppressed',
        'delivery_delayed',
      ].includes(state)
    )
      return;
    const id = event.data.email_id;
    requireValid(uuid.test(id));
    await db.begin(async (sql) => {
      const [mail] =
        await sql`select * from scooter.mail where provider_id=${id} for update`;
      // A fast callback may arrive before the send transaction commits.
      if (!mail) throw Error('Unknown delivery');
      if (
        !['accepted', 'delivery_delayed'].includes(mail.state) ||
        state === mail.state
      )
        return;
      await sql`update scooter.mail set state=${state} where id=${mail.id}`;
      await sql`insert into scooter.audit(rider,event,item,detail) values(${mail.rider},${mail.kind + ' ' + state},${mail.id},${id})`;
    });
  }
  return { admin, guest, deliver, receipt };
}
