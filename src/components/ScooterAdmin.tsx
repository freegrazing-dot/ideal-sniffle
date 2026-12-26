import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../lib/auth';
import { scooter, eastern } from '../lib/scooter';
type Data = {
  riders: {
    id: string;
    name: string;
    email: string;
    signed: string;
    confirmed: string | null;
  }[];
  mail: {
    rider: string;
    kind: string;
    state: string;
    attempts: number;
    due: string;
    provider_id: string | null;
  }[];
};
export default function ScooterAdmin() {
  const { session, isAdmin } = useAuth();
  const [data, setData] = useState<Data>();
  const [error, setError] = useState('');
  const run = useCallback(
    async (id?: string) => {
      if (!isAdmin || !session) return;
      setError('');
      try {
        if (id) await scooter({ action: 'pdf', id }, session.access_token);
        else setData(await scooter({ action: 'list' }, session.access_token));
      } catch {
        setError(
          'Unable to load waivers. Check your admin session and try again.',
        );
      }
    },
    [isAdmin, session],
  );
  useEffect(() => {
    void run();
  }, [run]);
  if (!isAdmin) return <p>Sign in as an administrator to review waivers.</p>;
  return (
    <section className="max-w-3xl space-y-5 break-words">
      <h2 className="text-2xl font-bold">Signed scooter waivers</h2>
      <p>
        Verify every rider before sharing the lock code at check-in. The form
        never sends a lock code.
      </p>
      <div className="flex flex-wrap gap-4 text-teal-800 underline">
        <a href="/scooter-waiver">Public waiver</a>
        <button onClick={() => run()}>Refresh status</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data?.riders.length === 0 && <p>No waivers yet.</p>}
      {data?.riders.map((r) => (
        <article key={r.id} className="rounded-xl bg-white p-4 space-y-2">
          <h3 className="font-bold">
            {r.name} · {eastern(r.signed)}
          </h3>
          <p>
            {r.email} · {r.confirmed ? 'Email confirmed' : 'Unconfirmed email'}
          </p>
          <button className="underline text-teal-800" onClick={() => run(r.id)}>
            Download signed PDF
          </button>
          {data.mail
            .filter((m) => m.rider === r.id)
            .map((m) => (
              <p key={m.kind} className="text-sm">
                {m.kind} · {m.state} · {m.attempts} attempts{' '}
                {['queued', 'retry'].includes(m.state) &&
                  ' · due ' + eastern(m.due)}{' '}
                {m.provider_id}
              </p>
            ))}
        </article>
      ))}
    </section>
  );
}
