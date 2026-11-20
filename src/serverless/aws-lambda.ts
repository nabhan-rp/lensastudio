import { createServer } from '../../server.ts';

let cachedApp: Awaited<ReturnType<typeof createServer>> | null = null;

/**
 * AWS Lambda / API Gateway Handler
 * Wrap `cachedApp` with `serverless-http` when bundling for AWS Lambda Node 22 runtime.
 */
export async function handler(event: any) {
  if (!cachedApp) {
    cachedApp = await createServer();
  }
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service: 'LensaStudio AWS Lambda Adapter',
      route: event?.rawPath || event?.path || '/',
      ready: Boolean(cachedApp),
    }),
  };
}
