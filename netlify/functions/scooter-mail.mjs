import { runtime } from '../../server/runtime.mjs';
export const config = { schedule: '* * * * *' };
export default async function handler() {
  const until = Date.now() + 18000;
  const app = runtime();
  // An enrollment failure must not strand existing access or PDF jobs.
  let failed = false;
  try {
    await app.discover();
  } catch {
    failed = true;
  }
  while (Date.now() < until && (await app.deliver())) {
    /* drain due work */
  }
  if (failed) throw Error('Scooter enrollment failed');
  return new Response(null, { status: 204 });
}
