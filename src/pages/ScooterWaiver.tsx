import { useState } from 'react';
import { Bike, CheckCircle2, Download } from 'lucide-react';
import { scooter, eastern } from '../lib/scooter';
import waiver from './scooter-waiver.txt?raw';
import original from '../../server/TKAC_Scooter_Waiver.pdf?url';

const version =
  '683ff2bb3dbe41dfde089e254a98380caca950ecb345b0588558622c563488a8';
const field = 'mt-1 block w-full rounded-lg border border-slate-300 p-3';
const button =
  'w-full rounded-xl bg-teal-800 p-4 font-semibold text-white disabled:opacity-50';

export default function ScooterWaiver() {
  const [id, setId] = useState(() => crypto.randomUUID());
  const [link, setLink] = useState(() =>
    window.location.hash.startsWith('#confirm=')
      ? window.location.hash.slice(9)
      : '',
  );
  const [confirmed, setConfirmed] = useState(false);
  const [signed, setSigned] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function restart() {
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname,
    );
    setLink('');
    setSigned('');
    setConfirmed(false);
    setError('');
    setId(crypto.randomUUID());
    window.scrollTo(0, 0);
  }
  return (
    <main className="min-h-screen bg-teal-50 px-4 py-8 text-slate-800 sm:py-14">
      <div className="max-w-2xl mx-auto">
        <a href="/" className="font-bold text-teal-800">
          TKAC Vacations &amp; Rentals
        </a>
        <section className="mt-5 rounded-3xl shadow-sm bg-white overflow-hidden">
          <header className="p-6 bg-teal-900 text-white">
            <Bike size={32} />
            <h1 className="mt-3 text-3xl font-semibold">Scooter Waiver</h1>
            <p className="mt-2 text-teal-100">Karen’s Seafoam Oasis</p>
          </header>
          <div className="p-5 sm:p-8 space-y-5">
            {link || signed ? (
              <>
                <div role="status" className="bg-teal-50 p-4 rounded-xl">
                  {confirmed || signed ? (
                    <CheckCircle2 className="text-teal-700 mb-2" />
                  ) : null}
                  {signed
                    ? 'Signed on ' +
                      eastern(signed) +
                      '. TKAC will receive your waiver. Check your inbox and confirm your email within 48 hours to get your PDF copy.'
                    : confirmed
                      ? 'Email confirmed. Your signed PDF will arrive by email.'
                      : 'Confirm your email to receive your signed PDF. If you did not sign a waiver, close this page.'}
                </div>
                {link && !confirmed && (
                  <button
                    className={button}
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      try {
                        await scooter({ action: 'confirm', link });
                        setConfirmed(true);
                        window.history.replaceState(
                          window.history.state,
                          '',
                          window.location.pathname,
                        );
                      } catch {
                        setError(
                          'This link may have expired. Try again or contact TKAC.',
                        );
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Confirm my email
                  </button>
                )}
                <p>TKAC shares the lock code separately at check-in.</p>
                <button
                  disabled={busy}
                  className="underline text-teal-800"
                  onClick={restart}
                >
                  Open a new waiver
                </button>
              </>
            ) : (
              <>
                <p>
                  Scooter use is free for guests, wherever you booked. Each
                  rider must complete a separate waiver. No login or reservation
                  number is needed.
                </p>
                <p className="rounded-xl bg-teal-50 p-4">
                  You can sign now. TKAC shares the lock code separately at
                  check-in.
                </p>
                <a
                  href={original}
                  download="TKAC_Scooter_Waiver.pdf"
                  className="flex items-center gap-2 underline text-teal-800"
                >
                  <Download size={18} />
                  Download original PDF
                </a>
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
                    const data = new FormData(e.currentTarget);
                    const name = String(data.get('name')).trim();
                    const signature = String(data.get('signature')).trim();
                    if (name !== signature) {
                      setError(
                        'Your typed signature must match your full name.',
                      );
                      return;
                    }
                    if (
                      !/^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ .’'-]{1,69}$/.test(
                        name,
                      )
                    ) {
                      setError(
                        'Use 2–70 Latin letters, spaces, periods, hyphens or apostrophes.',
                      );
                      return;
                    }
                    setBusy(true);
                    setError('');
                    try {
                      const result = await scooter({
                        action: 'sign',
                        id,
                        name,
                        signature,
                        version,
                        email: String(data.get('email')).trim(),
                        age: Number(data.get('age')),
                        consent: data.has('consent'),
                      });
                      setSigned(result.signed);
                      window.scrollTo(0, 0);
                    } catch {
                      setError(
                        'We could not confirm your submission. Check your details and try again or contact TKAC.',
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <label className="block">
                    Rider’s full name
                    <input
                      className={field}
                      name="name"
                      maxLength={70}
                      autoComplete="name"
                      required
                    />
                  </label>
                  <label className="block">
                    Email for your signed copy
                    <input
                      className={field}
                      type="email"
                      autoComplete="email"
                      maxLength={254}
                      name="email"
                      required
                    />
                  </label>
                  <label className="block">
                    Age
                    <input
                      className={field}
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
                      className={field}
                      maxLength={70}
                      autoComplete="off"
                      name="signature"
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
                  <button disabled={busy} className={button}>
                    {busy ? 'Signing…' : 'Sign waiver'}
                  </button>
                </form>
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
