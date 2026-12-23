import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../lib/auth';
import { scooter, eastern } from '../lib/scooter';
type Data = {
  ready: boolean;
  events: {
    id: string;
    source: string;
    summary: string;
    arrival: string;
    departure: string;
  }[];
  stays: {
    booking: string;
    active: boolean;
    automatic: boolean;
    renter: string;
    source: string | null;
    starts: string;
    ends: string;
  }[];
  bookings: {
    id: string;
    customer_name: string;
    customer_email: string;
    arrival: string;
    departure: string;
    property: string;
  }[];
  riders: {
    id: string;
    booking: string;
    name: string;
    signed: string | null;
    renter: string;
    starts: string;
    ends: string;
    active: boolean;
  }[];
  mail: {
    booking: string;
    rider: string | null;
    kind: string;
    state: string;
    attempts: number;
    due: string;
    provider_id: string | null;
  }[];
};
const field = 'block w-full border p-2 rounded mb-3';
const button = 'bg-slate-800 text-white rounded px-4 py-2 disabled:opacity-50';
export default function ScooterAdmin() {
  const { session, isAdmin } = useAuth();
  const [data, setData] = useState<Data>();
  const [message, setMessage] = useState('');
  const [external, setExternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (input: Record<string, unknown>) => {
      if (!isAdmin || !session) return;
      setBusy(true);
      setMessage('');
      try {
        if (input.action !== 'list') await scooter(input, session.access_token);
        setData(await scooter({ action: 'list' }, session.access_token));
        if (input.action !== 'list') setMessage('Request completed.');
      } catch {
        setMessage(
          'Request failed. Check your session and settings, then refresh the list.',
        );
      } finally {
        setBusy(false);
      }
    },
    [isAdmin, session],
  );
  useEffect(() => {
    void run({ action: 'list' });
  }, [run]);
  if (!isAdmin) return <p>Sign in as an administrator to manage scooters.</p>;
  return (
    <section className="max-w-3xl space-y-5 break-words">
      <h2 className="text-2xl font-bold">Scooter Waiver &amp; Access</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const code = new FormData(form).get('code');
          form.reset();
          void run({ action: 'code', code });
        }}
      >
        <label>
          New shared code for both locks (3–12 digits)
          <input
            className={field}
            required
            name="code"
            type="password"
            inputMode="numeric"
            pattern="[0-9]{3,12}"
            autoComplete="new-password"
          />
        </label>
        <p className="mb-2">
          Set both physical locks to match. Previous recipients won’t get
          another access email.
        </p>
        <button className={button} disabled={busy}>
          Change shared code
        </button>
      </form>
      {message && <p role="status">{message}</p>}
      {data?.ready && (
        <form
          className="bg-white rounded-xl p-4"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const values = new FormData(form);
            if (
              !confirm(
                'Confirm you independently verified the reservation, dates and renter email? The renter will receive a private link to list riders.',
              )
            )
              return;
            const selected = (external ? data.events : data.bookings).find(
              (b) => b.id === values.get('booking'),
            );
            if (!selected) return;
            void run({
              arrival: selected.arrival,
              departure: selected.departure,
              action: 'approve',
              booking: values.get('booking'),
              start: values.get('start'),
              end: values.get('end'),
              verified: values.has('verified'),
              external,
              email:
                'customer_email' in selected
                  ? selected.customer_email
                  : values.get('email'),
            });
          }}
        >
          <h3 className="font-bold">Manual verification fallback</h3>
          <p className="mb-3">
            Eligible direct bookings are enrolled automatically. Use this form
            only after independent verification.
          </p>
          <label className="block mb-3">
            <input
              type="checkbox"
              checked={external}
              onChange={(e) => setExternal(e.target.checked)}
            />{' '}
            Third-party calendar reservation
          </label>
          {external ? (
            <div>
              <label>
                Calendar event
                <select className={field} name="booking" required>
                  <option value="">Select a verified reservation</option>
                  {data.events.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.source} · {e.summary} · {e.arrival} – {e.departure}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Verified renter email
                <input type="email" className={field} name="email" required />
              </label>
            </div>
          ) : (
            <label>
              Verified rental
              <select className={field} required name="booking">
                <option value="">Select a confirmed booking</option>
                {data.bookings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.property} · {b.customer_name} · {b.customer_email} ·{' '}
                    {b.arrival} – {b.departure}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Check-in (New York)
            <input type="time" className={field} required name="start" />
          </label>
          <label>
            Checkout (New York)
            <input type="time" className={field} required name="end" />
          </label>
          <label className="block mb-3">
            <input type="checkbox" required name="verified" /> I verified the
            confirmed, active reservation, property, dates, times and renter email
            against the original booking. A calendar block alone is
            insufficient.
          </label>
          <button disabled={busy} className={button}>
            Approve and invite renter
          </button>
        </form>
      )}
      <button
        className="underline"
        disabled={busy}
        onClick={() => run({ action: 'list' })}
      >
        Refresh delivery status
      </button>
      {data &&
        data.stays.map((stay) => {
          const booking = stay.booking;
          const riders = data.riders.filter((r) => r.booking === booking);

          return (
            <article
              key={booking}
              className="rounded-xl bg-white p-4 space-y-2"
            >
              <h3 className="font-bold">
                {stay.renter} · {stay.active ? 'Active' : 'Inactive'}
              </h3>
              <p>
                {eastern(stay.starts)} – {eastern(stay.ends)}
              </p>
              <p>
                {stay.automatic ? 'Automatically verified' : 'Staff verified'} ·{' '}
                {stay.source || 'Direct rental'} ·{' '}
                {riders.length
                  ? riders.length + ' riders'
                  : 'Awaiting rider list'}
              </p>
              {riders.map((r) => (
                <p key={r.id}>
                  {r.name} ·{' '}
                  {r.signed ? (
                    <button
                      className="underline text-teal-800"
                      onClick={() => run({ action: 'pdf', id: r.id })}
                    >
                      Signed PDF · {eastern(r.signed)}
                    </button>
                  ) : (
                    'Awaiting signature'
                  )}
                </p>
              ))}
              {data.mail
                .filter((m) => m.booking === booking)
                .map((m) => (
                  <p key={m.kind + m.rider} className="text-sm">
                    {riders.find((r) => r.id === m.rider)?.name} {m.kind} ·{' '}
                    {m.state} · {m.attempts} attempts{' '}
                    {['queued', 'retry'].includes(m.state) &&
                      ' · due ' + eastern(m.due)}{' '}
                    {m.provider_id}
                  </p>
                ))}
              {stay.active && (
                <button
                  className="text-red-700 underline"
                  disabled={busy}
                  onClick={() =>
                    confirm(
                      'Permanently stop signing and future access emails for this booking?',
                    ) && run({ action: 'revoke', booking })
                  }
                >
                  Revoke access
                </button>
              )}
            </article>
          );
        })}
    </section>
  );
}
