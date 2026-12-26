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
  return handle(request, context, runtime);
}

export async function handle(request, context, getApp) {
  let stage = 'request';
  const headers = {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  try {
    requireValid(
      request.method === 'POST' &&
        request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
    );
    const body = await request.text();
    requireValid(body.length < 5000);
    const input = JSON.parse(body);
    stage = 'setup';
    const app = getApp();
    if (['sign', 'confirm'].includes(input.action)) {
      stage = input.action === 'confirm' ? 'confirm' : 'validation';
      const result = await app.guest(input, context?.ip, (step) => { stage = step; });
      stage = 'response';
      return Response.json(result, { headers });
    }
    stage = 'admin';
    const result = await app.admin(input, await adminId(request));
    if (Buffer.isBuffer(result))
      return new Response(result, {
        headers: { ...headers, 'Content-Type': 'application/pdf' },
      });
    return Response.json(result, { headers });
  } catch (error) {
    // Never log the request, SQL, raw error, email, signature or link.
    const code = error instanceof Invalid ? 'rejected'
      : /^(?:[0-9][0-9A-Z]{4}|SELF_SIGNED_CERT_IN_CHAIN|ENOTFOUND|ECONNRESET|CONNECT_TIMEOUT|ETIMEDOUT|ECONNREFUSED)$/.test(error?.code ?? '')
        ? error.code : 'unexpected';
    console.error('scooter failure', stage, code);
    return new Response(null, {
      status: error instanceof Invalid ? 403 : 503,
      headers,
    });
  }
}
