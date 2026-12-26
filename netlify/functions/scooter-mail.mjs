import { runtime } from '../../server/runtime.mjs';
export const config = { schedule: '* * * * *' };
export default async function handler() {
  const until = Date.now() + 18000;
  const app = runtime();
  while (Date.now() < until && (await app.deliver())) {
    /* drain due work */
  }
  return new Response(null, { status: 204 });
}
