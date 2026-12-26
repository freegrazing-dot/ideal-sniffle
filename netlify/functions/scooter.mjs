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
export default async function handler(request, context) {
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
    if (['sign', 'confirm'].includes(input.action)) {
      const result = await app.guest(input, context?.ip);
      return Response.json(result, { headers });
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
