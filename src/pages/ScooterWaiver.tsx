import { useEffect, useState } from 'react';
import { Bike, CheckCircle2, Download } from 'lucide-react';
import { scooter, eastern } from '../lib/scooter';
import waiver from './scooter-waiver.txt?raw';

type Rider = {
  manager?: boolean;
  finalized?: boolean;
  ends?: string;
  name: string;
  starts: string;
  signed?: string;
  version: string;
};

export default function ScooterWaiver() {
  const [link] = useState(() => window.location.hash.slice(1));
  const [rider, setRider] = useState<Rider>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!link) return;
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname,
    );
    let active = true;
    scooter({ action: link.startsWith('m.') ? 'roster' : 'view', link })
      .then((data) => {
        if (active) setRider(data);
      })
      .catch(() =>
        setError(
          'We could not verify this link. Reopen your invitation or contact TKAC.',
        ),
      );
    return () => {
      active = false;
    };
  }, [link]);
  return (
    <main className="min-h-screen bg-teal-50 px-4 py-8 text-slate-800 sm:py-14">
      <div className="max-w-2xl mx-auto">
        <a href="/" className="font-bold text-teal-800">
          TKAC Vacations &amp; Rentals
        </a>
        <section className="mt-5 rounded-3xl shadow-sm bg-white overflow-hidden">
          <header className="p-6 bg-teal-900 text-white">
            <Bike size={32} />
            <h1 className="mt-3 text-3xl font-semibold">
              Scooter Waiver &amp; Access
            </h1>
            <p className="mt-2 text-teal-100">Karen’s Seafoam Oasis</p>
          </header>
          <div className="p-5 sm:p-8 space-y-5">
            {!rider ? (
              <p>
                {!link
                  ? 'Open the private invitation sent to the reservation email. Renters list the riders first. Each rider then signs through a separate link.'
                  : !error
                    ? 'Checking your reservation…'
                    : ''}
              </p>
            ) : (
              <>
                <p>
                  Scooter use is free. TKAC will email the renter one code for
                  both scooters once every rider has signed and check-in has
                  begun ({eastern(rider.starts)}).
                </p>
                {rider.manager ? (
                  rider.finalized ? (
                    <p role="status" className="rounded-xl bg-teal-50 p-4">
                      Your rider list is complete. Check your reservation inbox
                      for a separate link for each rider. Share each link only
                      with the named rider.
                    </p>
                  ) : (
                    <form
                      className="space-y-4"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const form = new FormData(e.currentTarget);
                        const names = String(form.get('names'))
                          .split('\n')
                          .map((n) => n.trim())
                          .filter(Boolean);
                        if (
                          !names.length ||
                          names.length > 30 ||
                          new Set(names.map((n) => n.toLowerCase())).size !==
                            names.length
                        ) {
                          setError('Enter 1–30 distinct rider names.');
                          return;
                        }
                        setBusy(true);
                        setError('');
                        try {
                          setRider(
                            await scooter({
                              action: 'register',
                              link,
                              names,
                              complete: form.has('complete'),
                            }),
                          );
                        } catch {
                          setError(
                            'Unable to save. Check the names or reopen the original invitation to check your reservation.',
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <h2 className="text-xl font-semibold">Who will ride?</h2>
                      <p>
                        Checkout is {eastern(rider.ends!)}. Keep this renter
                        link private. Include yourself if you plan to ride.
                      </p>
                      <label className="block">
                        Full names of all adult riders, one per line
                        <textarea
                          className="mt-2 block w-full rounded-lg border p-3"
                          rows={4}
                          name="names"
                          required
                        />
                      </label>
                      <p className="text-sm">
                        Use 2–70 characters per name. Use letters, spaces,
                        periods, hyphens or straight apostrophes. Each rider
                        must be at least 18 and have a valid driver’s license.
                      </p>
                      <label className="flex gap-3">
                        <input
                          name="complete"
                          className="h-5 w-5 shrink-0"
                          type="checkbox"
                          required
                        />
                        I confirm this is the complete list. I understand it
                        will be locked when I submit.
                      </label>
                      <button
                        className="w-full rounded-xl bg-teal-800 p-4 font-semibold text-white disabled:opacity-50"
                        disabled={busy}
                      >
                        {busy ? 'Saving…' : 'Send waiver links to my email'}
                      </button>
                    </form>
                  )
                ) : rider.signed ? (
                  <div role="status" className="bg-teal-50 p-4 rounded-xl">
                    <CheckCircle2 className="text-teal-700 mb-2" />
                    Signed by {rider.name} on {eastern(rider.signed)}. A PDF
                    copy will be emailed to the renter and TKAC.
                  </div>
                ) : (
                  <>
                    <button
                      className="flex items-center gap-2 underline text-teal-800"
                      onClick={() =>
                        scooter({ action: 'original', link }).catch(() =>
                          setError('Download failed. Please try again.'),
                        )
                      }
                    >
                      <Download size={18} />
                      Download original PDF
                    </button>
                    <article className="border-y py-5 leading-7">
                      {waiver
                        .trim()
                        .split('\n')
                        .map((line, i) => (
                          <span
                            key={i}
                            className={
                              i === 0 || /^\d\./.test(line)
                                ? 'block font-bold mt-4 mb-2'
                                : i < 5 || line.startsWith('•')
                                  ? 'block'
                                  : ''
                            }
                          >
                            {line}{' '}
                          </span>
                        ))}
                    </article>
                    <form
                      className="space-y-5"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const form = new FormData(e.currentTarget);
                        if (form.get('name') !== rider.name) {
                          setError('Enter your name exactly as shown.');
                          return;
                        }
                        setBusy(true);
                        setError('');
                        try {
                          const result = await scooter({
                            action: 'sign',
                            link,
                            version: rider.version,
                            name: rider.name,
                            age: Number(form.get('age')),
                            consent: form.has('consent'),
                          });
                          setRider({ ...rider, signed: result.signed });
                        } catch {
                          setError(
                            'Unable to confirm your signature. Reopen your invitation to check its status.',
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <p>
                        Guest name <strong>{rider.name}</strong>. If this is not
                        you, contact TKAC before signing.
                      </p>
                      <label className="block">
                        Age
                        <input
                          className="block w-full border p-3 rounded-lg"
                          name="age"
                          type="number"
                          inputMode="numeric"
                          min="18"
                          max="120"
                          required
                        />
                      </label>
                      <label className="block">
                        Type your full name as your electronic signature
                        <input
                          className="block w-full border p-3 rounded-lg"
                          autoComplete="name"
                          name="name"
                          required
                        />
                      </label>
                      <label className="flex gap-3">
                        <input
                          type="checkbox"
                          name="consent"
                          required
                          className="w-5 h-5 shrink-0"
                        />
                        I have read and agree to the waiver above, hold a valid
                        driver’s license and intend my typed name to be my
                        electronic signature.
                      </label>
                      <button
                        disabled={busy}
                        className="w-full bg-teal-800 rounded-xl p-4 text-white font-semibold disabled:opacity-50"
                      >
                        {busy ? 'Signing…' : 'Sign waiver'}
                      </button>
                    </form>
                  </>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="text-red-700">
                {error}
              </p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
