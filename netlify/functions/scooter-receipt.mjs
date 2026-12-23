import { Webhook } from 'standardwebhooks';
import { runtime } from '../../server/runtime.mjs';

export default async function handler(request) {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const raw = await request.text();
  try {
    new Webhook(process.env.SCOOTER_WEBHOOK_SECRET).verify(
      raw,
      {
        'webhook-id': request.headers.get('svix-id'),
        'webhook-signature': request.headers.get('svix-signature'),
        'webhook-timestamp': request.headers.get('svix-timestamp'),
      },
    );
  } catch {
    return new Response(null, { status: 401 });
  }
  const event = JSON.parse(raw);
  // Use a dedicated From address to ignore unrelated Resend account events.
  if (event.data?.from === process.env.SCOOTER_FROM) {
    try {
      await runtime().receipt(event);
    } catch {
      return new Response(null, { status: 503 });
    }
  }
  return new Response(null, { status: 204 });
}
