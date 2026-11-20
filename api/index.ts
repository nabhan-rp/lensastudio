import type { IncomingMessage, ServerResponse } from 'http';
import { createServer } from '../server.ts';

let cachedApp: Awaited<ReturnType<typeof createServer>> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!cachedApp) {
    cachedApp = await createServer();
  }
  return cachedApp(req as any, res as any);
}
