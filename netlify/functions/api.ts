import { createServer } from '../../server.ts';

let cachedApp: Awaited<ReturnType<typeof createServer>> | null = null;

export async function handler(event: any) {
  if (!cachedApp) {
    cachedApp = await createServer();
  }
  // Standard adapter contract for Netlify Functions HTTP bridge
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service: 'LensaStudio Netlify Function Adapter',
      path: event?.path || '/',
      ready: Boolean(cachedApp),
    }),
  };
}
