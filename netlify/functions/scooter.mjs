import { runtime } from '../../server/runtime.mjs';
import { Invalid, requireValid } from '../../server/scooter.mjs';

async function adminId(request) {
  const auth = request.headers.get('authorization');
  requireValid(auth?.startsWith('Bearer '));
  const response = await fetch(
    process.env.SCOOTER_SUPABASE_URL + '/auth/v1/user',
    {
      headers: {
        Authorization: auth,
        apikey: process.env.SCOOTER_SUPABASE_KEY,
      },
      signal: AbortSignal.timeout(5000),
    },
  );
  requireValid(response.ok);
  const user = await response.json();
  requireValid(user.app_metadata?.role === 'admin');
  return user.id;
}
export default async function handler(request) {
  const headers = {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  try {
    requireValid(
      request.method === 'POST' &&
        request.headers.get('content-type') === 'application/json',
    );
    const body = await request.text();
    requireValid(body.length < 5000);
    const input = JSON.parse(body);
    const app = runtime();
    if (
      ['view', 'original', 'sign', 'roster', 'register'].includes(input.action)
    ) {
      const result = await app.guest(input);
      if (result.booking) {
        try {
          await app.deliver(result.booking);
        } catch {
          /* durable queue handles outage */
        }
        return Response.json({ signed: result.signed }, { headers });
      }
      if (!Buffer.isBuffer(result)) return Response.json(result, { headers });
      return new Response(result, {
        headers: { ...headers, 'Content-Type': 'application/pdf' },
      });
    }
    const result = await app.admin(input, await adminId(request));
    if (Buffer.isBuffer(result))
      return new Response(result, {
        headers: { ...headers, 'Content-Type': 'application/pdf' },
      });
    return Response.json(result, { headers });
  } catch (error) {
    return new Response(null, {
      status: error instanceof Invalid ? 403 : 503,
      headers,
    });
  }
}
