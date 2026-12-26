import { supabaseCA } from './supabase-ca.mjs';
import postgres from 'postgres';
import { readFileSync } from 'node:fs';
import { service, hash } from './scooter.mjs';
let instance;
export function runtime() {
  if (instance) return instance;
  const env = process.env;
  const original = readFileSync('server/TKAC_Scooter_Waiver.pdf');
  if (
    hash(original) !==
    '683ff2bb3dbe41dfde089e254a98380caca950ecb345b0588558622c563488a8'
  )
    throw Error();
  const {
    SCOOTER_DATABASE_URL: url,
    SCOOTER_LINK_KEY: key,
    SCOOTER_SITE: site,
    SCOOTER_OFFICE: office,
    SCOOTER_FROM: from,
    RESEND_API_KEY: api,
  } = env;
  if (
    !url ||
    !office ||
    !from ||
    !api ||
    !key ||
    key.length < 32 ||
    !site?.startsWith('https://') ||
    new URL(site).origin !== site
  )
    throw Error();
  const db = scooterDatabase(url);
  instance = service(
    db,
    {
      key,
      site,
      office,
      original,
    },
    async (message, id) => {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + api,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'scooter/' + id,
        },
        body: JSON.stringify({ from, ...message }),
        signal: AbortSignal.timeout(4500),
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!result.id) throw Error();
      return result.id;
    },
  );
  return instance;
}

export function scooterDatabase(url) {
  return postgres(url, {
    ssl: { ca: supabaseCA, rejectUnauthorized: true },
    prepare: false,
    max: 2,
    idle_timeout: 5,
    connect_timeout: 5,
  });
}
