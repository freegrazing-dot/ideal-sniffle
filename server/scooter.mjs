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
    'Reservation ' + rider.booking,
    'Rider ' + rider.id,
    'Original PDF SHA-256: ' + hash(original),
  ];
  lines.forEach((line, i) =>
    page.drawText(line, { x: 51, y: 160 - i * 16, size: 9 }),
  );
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

export function service(db, config, send) {
  const { key, site, office, original, property } = config;
  const document = original && hash(original);
  // Only enqueue an invitation to the address on the trusted rental.
  // Approval, roster creation and release are separate transactions.
  async function discover() {
    const start = config.start ?? '16:00';
    const end = config.end ?? '11:00';
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    requireValid(document && clock.test(start) && clock.test(end));
    return db.begin(async (sql) => {
      const added = await sql`insert into scooter.stays
        (booking,property,renter,arrival,departure,starts,ends,document)
        select b.id,b.property_id,b.customer_email,b.check_in_date,b.check_out_date,
          (b.check_in_date+${start}::time) at time zone 'America/New_York',
          (b.check_out_date+${end}::time) at time zone 'America/New_York',${document}
        from scooter.rentals b join scooter.confirmations c on c.booking=b.id
        where b.property_id=${property} and status='confirmed' and payment_status='paid'
          and customer_email ~ '^[^[:space:]<>,;@]+@[^[:space:]<>,;@]+[.][^[:space:]<>,;@]+$'
          and (check_out_date+${end}::time) at time zone 'America/New_York'>clock_timestamp()
          and exists(select from scooter.settings)
          and not exists(select from scooter.stays where booking=b.id)
        order by check_in_date limit 25 on conflict do nothing returning booking`;
      for (const { booking } of added) {
        await sql`insert into scooter.audit(booking,event,detail) values(${booking},'automatically verified',${document})`;
        await sql`insert into scooter.mail(booking,kind) values(${booking},'roster')`;
      }
      return added.length;
    });
  }

  async function register(sql, booking, names) {
    requireValid(
      Array.isArray(names) && names.length > 0 && names.length <= 30,
    );
    requireValid(
      names.every(
        (n) =>
          typeof n === 'string' &&
          n === n.trim() &&
          /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ .'-]{1,69}$/.test(n),
      ) && new Set(names.map((n) => n.toLowerCase())).size === names.length,
    );
    for (const name of names) {
      const [r] =
        await sql`insert into scooter.riders(booking,name) values(${booking},${name}) returning id`;
      await sql`insert into scooter.mail(booking,rider,kind) values(${booking},${r.id},'invite')`;
    }

    await sql`insert into scooter.audit(booking,event,detail) values(${booking},'roster finalized',${String(names.length)})`;
  }

  async function roster(input) {
    requireValid(
      typeof input.link === 'string' &&
        input.link.length === 103 &&
        input.link.startsWith('m.'),
    );
    const manager = input.link.slice(2, 38);
    const expected = 'm.' + token(manager, key);
    requireValid(
      uuid.test(manager) &&
        Buffer.byteLength(input.link) === expected.length &&
        timingSafeEqual(Buffer.from(input.link), Buffer.from(expected)),
    );
    return db.begin(async (sql) => {
      const [stay] =
        await sql`select booking from scooter.stays where manager=${manager} for update`;
      requireValid(stay);
      const [live] =
        await sql`select starts,ends from scooter.live where booking=${stay.booking}
        and property=${property} and document=${document}`;
      requireValid(live);
      const existing =
        await sql`select name from scooter.riders where booking=${stay.booking}`;
      if (input.action === 'register') {
        requireValid(!existing.length && input.complete === true);
        await register(sql, stay.booking, input.names);
      }
      return {
        ...live,
        manager: true,
        finalized: existing.length > 0 || input.action === 'register',
      };
    });
  }

  async function admin(input, actor) {
    requireValid(uuid.test(actor));
    const { action, booking, code, start, end, id } = input;
    if (action === 'list') {
      return {
        bookings:
          await db`select b.id,b.customer_name,b.customer_email,b.check_in_date::text as arrival,b.check_out_date::text as departure,b.property_name as property
 from scooter.rentals b
 where b.property_id=${property} and b.status='confirmed' and payment_status='paid' and check_out_date >= (now() at time zone 'America/New_York')::date
 and not exists(select from scooter.stays where booking=b.id) order by b.check_in_date`,
        events:
          await db`select id,source,summary,start_date::text as arrival,end_date::text as departure
          from scooter.events e where property_id=${property}
          and end_date >= (now() at time zone 'America/New_York')::date
          and not exists(select from scooter.stays s where s.property=e.property_id and s.source=e.source and s.external_id=e.external_id)
          order by start_date`,
        stays:
          await db`select s.booking,s.starts,s.ends,s.renter,s.source,s.approved_by is null as automatic,
          a.booking is not null as active from scooter.stays s left join scooter.live a using(booking) order by s.starts desc`,
        riders:
          await db`select r.id,r.name,r.signed,r.booking,s.renter,s.starts,s.ends,a.booking is not null as active
 from scooter.riders r join scooter.stays s using(booking) left join scooter.live a using(booking) order by s.starts desc`,
        mail: await db`select booking,rider,kind,state,attempts,due,provider_id from scooter.mail order by due desc`,
        ready:
          !!document &&
          (await db`select singleton from scooter.settings`).length > 0,
      };
    }
    if (action === 'pdf') {
      requireValid(uuid.test(id));
      const [row] =
        await db`select pdf from scooter.riders where id=${id} and signed is not null`;
      requireValid(row);
      return Buffer.from(row.pdf);
    }
    return db.begin(async (sql) => {
      if (action === 'code') {
        requireValid(typeof code === 'string' && /^\d{3,12}$/.test(code));
        await sql`insert into scooter.settings(code) values(${code}) on conflict(singleton) do update set code=excluded.code,revision=excluded.revision`;
        await sql`insert into scooter.audit(actor,event) values(${actor},'code changed')`;
        return {};
      }
      requireValid(uuid.test(booking));
      if (action === 'revoke') {
        await sql`update scooter.stays set revoked=true where booking=${booking}`;
        await sql`insert into scooter.audit(booking,actor,event) values(${booking},${actor},'revoked')`;
        return {};
      }
      const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
      requireValid(
        action === 'approve' &&
          document &&
          clock.test(start) &&
          clock.test(end) &&
          input.verified === true &&
          typeof input.email === 'string' &&
          validEmail(input.email) &&
          typeof input.arrival === 'string' &&
          typeof input.departure === 'string',
      );
      const [stay] = input.external
        ? await sql`insert into scooter.stays(booking,property,renter,arrival,departure,starts,ends,approved_by,document,source,external_id)
          select gen_random_uuid(),property_id,${input.email},start_date,end_date,
          (start_date+${start}::time) at time zone 'America/New_York',
          (end_date+${end}::time) at time zone 'America/New_York',${actor},${document},source,external_id
          from scooter.events where id=${booking} and property_id=${property}
          and start_date=${input.arrival} and end_date=${input.departure}
          and exists(select from scooter.settings)
          and (end_date+${end}::time) at time zone 'America/New_York'>clock_timestamp()
          returning booking,renter`
        : await sql`insert into scooter.stays(booking,property,renter,arrival,departure,starts,ends,approved_by,document)
 select id,property_id,customer_email,check_in_date,check_out_date,
 (check_in_date+${start}::time) at time zone 'America/New_York',
 (check_out_date+${end}::time) at time zone 'America/New_York',${actor},${document}
 from scooter.rentals where id=${booking} and property_id=${property} and status='confirmed' and payment_status='paid'
 and customer_email=${input.email} and check_in_date=${input.arrival} and check_out_date=${input.departure}
 and exists(select from scooter.settings)
 and (check_out_date+${end}::time) at time zone 'America/New_York'>clock_timestamp()
 returning booking,renter`;
      requireValid(stay && validEmail(stay.renter));
      await sql`insert into scooter.mail(booking,kind) values(${stay.booking},'roster')`;
      await sql`insert into scooter.audit(booking,actor,event,detail) values(${stay.booking},${actor},'approved',${document})`;
      return {};
    });
  }
  async function guest(input) {
    if (['roster', 'register'].includes(input.action)) return roster(input);
    const { action, link, name, consent, version } = input;
    requireValid(document && typeof link === 'string' && link.length === 101);
    const id = link.split('.')[0];
    requireValid(
      uuid.test(id) &&
        /^[a-f0-9]{64}$/.test(link.slice(37)) &&
        timingSafeEqual(Buffer.from(link), Buffer.from(token(id, key))),
    );
    return db.begin(async (sql) => {
      // Serialize final signatures for different riders on the same stay.
      await sql`select booking from scooter.stays where booking=(select booking from scooter.riders where id=${id}) for update`;
      const [r] =
        await sql`select r.*,a.starts,clock_timestamp() as stamp from scooter.riders r join scooter.live a using(booking)
 where r.id=${id} and a.property=${property} and a.document=${document} for update of r`;
      requireValid(r);
      if (action === 'original') return original;
      if (action === 'view' || r.signed)
        return {
          name: r.name,
          signed: r.signed,
          version: document,
          starts: r.starts,
        };
      requireValid(
        action === 'sign' &&
          name === r.name &&
          consent === true &&
          version === document &&
          Number.isInteger(input.age) &&
          input.age >= 18 &&
          input.age <= 120,
      );
      const at = new Date(r.stamp);
      const pdf = await signedPDF(original, r, at, input.age);
      const digest = hash(pdf);
      await sql`update scooter.riders set signed=${at},pdf=${pdf},digest=${digest} where id=${id}`;
      await sql`insert into scooter.audit(booking,item,event,detail) values(${r.booking},${id},'signed',${digest})`;
      await sql`insert into scooter.mail(booking,rider,kind) values(${r.booking},${id},'office'),(${r.booking},${id},'renter')`;
      await sql`insert into scooter.mail(booking,kind,due)
 select booking,'access',starts from scooter.live where booking=${r.booking}
 and not exists(select from scooter.riders where booking=${r.booking} and signed is null)
 on conflict do nothing`;
      return { signed: at, booking: r.booking };
    });
  }
  // Commit the first-attempt timestamp BEFORE network I/O. Even a process
  // crash after provider acceptance cannot extend Resend's 24h dedupe window.
  async function deliver(booking = null) {
    const [job] = await db`update scooter.mail set attempts=attempts+1,
 first_try=coalesce(first_try,clock_timestamp()), due=clock_timestamp()+interval '1 minute'*least(60,power(2,least(attempts,6)))
 where id=(select id from scooter.mail where state in ('queued','retry') and due<=clock_timestamp()
 and (${booking}::uuid is null or booking=${booking})
 order by (kind='access') desc,due limit 1 for update skip locked)
 returning *,first_try < clock_timestamp()-interval '23 hours' as stale`;
    if (!job) return false;
    await db.begin(async (sql) => {
      const [locked] =
        await sql`select * from scooter.mail where id=${job.id} and attempts=${job.attempts} for update`;
      if (!locked) return;
      async function finish(state, provider = null) {
        await sql`update scooter.mail set state=${state},provider_id=${provider} where id=${job.id}`;
        await sql`insert into scooter.audit(booking,event,item,detail) values(${job.booking},${job.kind + ' ' + state},${job.id},${provider})`;
      }
      if (job.stale) return finish('review');
      const [stay] =
        await sql`select * from scooter.stays where booking=${job.booking} and property=${property} for share`;
      if (!stay) return finish('blocked');
      const message = { to: stay.renter };
      if (['access', 'invite', 'roster'].includes(job.kind)) {
        // Hold a shared lock through provider handoff so cancellation cannot
        // commit between the final eligibility check and the send.
        const [active] = stay.source
          ? await sql`select * from scooter.external_active where booking=${job.booking} and document=${document} for share`
          : await sql`select * from scooter.active where booking=${job.booking} and document=${document} for share`;
        if (!active) return finish('blocked');
        if (job.kind === 'roster') {
          message.subject = 'TKAC | Choose your scooter riders';
          message.text =
            'For your reservation starting ' +
            new Date(stay.starts).toLocaleDateString('en-US', {
              timeZone: 'America/New_York',
            }) +
            ', enter every adult rider. Keep this renter link private. Each rider will receive a separate waiver via your email.\n' +
            site +
            '/scooter-waiver#m.' +
            token(stay.manager, key);
        } else if (job.kind === 'access') {
          const [eligible] =
            await sql`select bool_and(signed is not null) as complete from scooter.riders where booking=${job.booking}`;
          const [lock] = await sql`select * from scooter.settings for share`;
          if (!lock || !eligible.complete) return finish('blocked');
          if (job.revision && job.revision !== lock.revision)
            return finish('review');
          await sql`update scooter.mail set revision=${lock.revision} where id=${job.id}`;
          const [due] =
            await sql`select booking from scooter.live where booking=${job.booking} and starts<=clock_timestamp()`;
          if (!due) return finish('blocked');
          message.subject = 'TKAC | Scooter access';
          message.text =
            'Your shared lock code for both scooters is ' +
            lock.code +
            '. Only signed riders may use them.';
        } else {
          const [r] =
            await sql`select name,signed from scooter.riders where id=${job.rider}`;
          if (r.signed) return finish('blocked');
          message.subject = 'TKAC | Scooter waiver for ' + r.name;
          message.text =
            'Please give this private signing link only to ' +
            r.name +
            ':\n' +
            site +
            '/scooter-waiver#' +
            token(job.rider, key);
        }
      } else {
        const [r] =
          await sql`select pdf,digest from scooter.riders where id=${job.rider}`;
        if (!r.pdf || hash(r.pdf) !== r.digest) return finish('review');
        if (job.kind === 'office') message.to = office;
        message.subject = 'TKAC | Signed scooter waiver';
        message.text = 'Attached is your signed scooter waiver.';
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
      await sql`insert into scooter.audit(booking,event,item,detail) values(${mail.booking},${mail.kind + ' ' + state},${mail.id},${id})`;
    });
  }
  return { admin, guest, deliver, receipt, discover };
}
