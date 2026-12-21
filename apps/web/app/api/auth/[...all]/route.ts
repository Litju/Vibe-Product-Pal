import { toNextJsHandler } from 'better-auth/next-js';
import { getAuth } from '@vibeproductpal/auth';

export const runtime = 'nodejs';

const handlers = () => toNextJsHandler(getAuth());

export async function GET(request: Request) {
  if (new URL(request.url).pathname.startsWith('/api/auth/reset-password/')) {
    return new Response(null, { status: 404 });
  }
  return handlers().GET(request);
}

export async function POST(request: Request) {
  return handlers().POST(request);
}
