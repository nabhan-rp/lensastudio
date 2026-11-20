/**
 * Cloudflare Worker / Container Edge Adapter
 * Proxies /api/* and /sitemap.xml to an origin Node/Container backend or handles edge caching.
 */
export interface Env {
  ORIGIN_URL?: string;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (
      env.ORIGIN_URL &&
      (url.pathname.startsWith('/api/') ||
        url.pathname === '/sitemap.xml' ||
        url.pathname === '/robots.txt')
    ) {
      const target = new URL(url.pathname + url.search, env.ORIGIN_URL);
      return fetch(new Request(target.toString(), request));
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('LensaStudio Cloudflare Worker Ready', { status: 200 });
  },
};
