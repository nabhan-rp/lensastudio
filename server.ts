import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { apiRouter } from './src/server/api.ts';
import { getBootstrapData } from './src/db/repository.ts';
import { startQrisAutoPoller } from './src/server/qris-verifier.ts';
import { startPaymentReminderWorker } from './src/server/payment-reminders.ts';
import { devTelemetryMiddleware } from './src/lib/dev-diagnostics.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(raw: string): string {
  return escapeHtml(raw);
}

const seoBootstrapCache = new Map<
  string,
  { expiresAt: number; data: Awaited<ReturnType<typeof getBootstrapData>> }
>();
const SEO_CACHE_TTL_MS = 5_000;

async function getCachedSeoBootstrap(requestedHost: string, previewDomainQuery: string) {
  const key = `${requestedHost.toLowerCase()}|${previewDomainQuery.toLowerCase()}`;
  const now = Date.now();
  const hit = seoBootstrapCache.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.data;
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const data = await Promise.race([
    getBootstrapData({
      requestedHost,
      previewDomainQuery,
    }),
    new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => reject(new Error('SEO bootstrap timeout')), 1500);
    }),
  ]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId);
  });
  if (seoBootstrapCache.size > 100) {
    seoBootstrapCache.clear();
  }
  seoBootstrapCache.set(key, { expiresAt: now + SEO_CACHE_TTL_MS, data });
  return data;
}

export async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    next();
  });
  app.use(express.json({ limit: '25mb' }));
  app.use(devTelemetryMiddleware);

  app.use('/api', apiRouter);

  // Dynamic SEO Sitemap generated from active merchants & published blog articles
  app.get('/sitemap.xml', async (req, res) => {
    try {
      const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      const data = await getCachedSeoBootstrap(
        String(req.get('x-forwarded-host') || req.get('host') || ''),
        String(req.query.tenant_domain || '')
      );
      const now = new Date().toISOString().split('T')[0];

      const staticUrls = [
        '/',
        '/studios',
        '/portfolio',
        '/packages',
        '/blog',
        '/concierge',
        '/support',
        '/api-docs',
        '/dashboard',
      ];
      const merchantUrls = data.merchants.map((m) => `/studio/${encodeURIComponent(m.slug)}`);
      const blogUrls = (data.blogPosts || [])
        .filter((b) => b.status === 'published')
        .map((b) => `/blog/${encodeURIComponent(b.slug)}`);
      const allUrls = [...staticUrls, ...merchantUrls, ...blogUrls];

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls
  .map(
    (u) => `  <url>
    <loc>${escapeXml(`${baseUrl}${u}`)}</loc>
    <lastmod>${now}</lastmod>
    <changefreq>${u === '/' || u === '/blog' ? 'daily' : 'weekly'}</changefreq>
    <priority>${u === '/' ? '1.0' : '0.8'}</priority>
  </url>`
  )
  .join('\n')}
</urlset>`;

      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.send(xml);
    } catch {
      res.status(500).send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>');
    }
  });

  app.get('/robots.txt', (req, res) => {
    const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(`User-agent: *\nAllow: /\nSitemap: ${baseUrl}/sitemap.xml\n`);
  });

  const isProd = process.env.NODE_ENV === 'production';
  const skipVite = Boolean(process.env.LENSA_TEST_NO_VITE);

  if (
    !isProd &&
    !skipVite &&
    !process.env.VERCEL &&
    !process.env.NETLIFY &&
    !process.env.AWS_LAMBDA_FUNCTION_NAME
  ) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      const reqPathname = req.originalUrl.split('?')[0];
      if (reqPathname === '/api' || reqPathname.startsWith('/api/')) return next();
      try {
        const templatePath = path.resolve(__dirname, 'index.html');
        let template = fs.readFileSync(templatePath, 'utf-8');
        template = await vite.transformIndexHtml(req.originalUrl, template);
        const ssrInjected = await injectSeoMetadata(template, req.originalUrl, req);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(ssrInjected);
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { index: false }));
    }
    app.use('*', async (req, res, next) => {
      const reqPathname = req.originalUrl.split('?')[0];
      if (reqPathname === '/api' || reqPathname.startsWith('/api/')) return next();
      const distIndexPath = path.resolve(distDir, 'index.html');
      const fallbackIndexPath = path.resolve(__dirname, 'index.html');
      const indexPath = fs.existsSync(distIndexPath)
        ? distIndexPath
        : skipVite && fs.existsSync(fallbackIndexPath)
        ? fallbackIndexPath
        : '';
      if (!indexPath) {
        return res.status(404).send('Build output not found. Run npm run build.');
      }
      const template = fs.readFileSync(indexPath, 'utf-8');
      const ssrInjected = await injectSeoMetadata(template, req.originalUrl, req);
      res.status(200).set({ 'Content-Type': 'text/html' }).end(ssrInjected);
    });
  }

  return app;
}

async function injectSeoMetadata(html: string, urlPath: string, req: express.Request): Promise<string> {
  try {
    const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const cleanPath = urlPath.split('?')[0] || '/';
    const safeCleanPath = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
    const canonical = `${baseUrl}${safeCleanPath}`;
    const data = await getCachedSeoBootstrap(
      String(req.get('x-forwarded-host') || req.get('host') || ''),
      String(req.query.tenant_domain || '')
    );
    const isSingle = data.platformSettings.tenancyMode === 'single_merchant';
    const domainMerchant = data.resolvedTenant?.merchantId
      ? data.merchants.find((m) => m.id === data.resolvedTenant?.merchantId)
      : undefined;
    const primaryStudio =
      domainMerchant ||
      data.merchants.find((m) => m.id === data.platformSettings.primaryMerchantId) ||
      data.merchants[0];

    const brandName =
      domainMerchant?.studioName ||
      (isSingle && primaryStudio ? primaryStudio.studioName : 'LensaStudio');

    let routeTitle = `${brandName} — Photography Booking & Studio OS`;
    let routeDesc =
      domainMerchant?.tagline ||
      'Editorial photography marketplace & studio SaaS OS with QRIS GoPay, Stripe, Google Calendar sync, and Google Drive CDN galleries.';

    if (safeCleanPath === '/studios') {
      routeTitle = `Verified Photography Studios — ${brandName}`;
      routeDesc = 'Browse verified commercial, wedding, portrait, and architectural photography studios.';
    } else if (safeCleanPath === '/portfolio') {
      routeTitle = `Curated Photography Portfolio & EXIF Showcase — ${brandName}`;
    } else if (safeCleanPath === '/packages') {
      routeTitle = `Session Packages & Transparent Pricing — ${brandName}`;
    } else if (safeCleanPath.startsWith('/blog/')) {
      const slug = safeCleanPath.replace('/blog/', '');
      const matchedPost = (data.blogPosts || []).find((p) => p.slug === slug);
      if (matchedPost) {
        routeTitle = `${matchedPost.title} — ${brandName} Journal`;
        routeDesc = matchedPost.excerpt || routeDesc;
      }
    } else if (safeCleanPath === '/blog') {
      routeTitle = `Journal, News & Studio Field Notes — ${brandName}`;
    } else if (safeCleanPath === '/support') {
      routeTitle = `Support Ticket Portal & Helpdesk — ${brandName}`;
    } else if (safeCleanPath === '/api-docs') {
      routeTitle = `Public REST API v1 Documentation — ${brandName}`;
    } else if (safeCleanPath === '/concierge') {
      routeTitle = `AI Shoot Concierge & Moodboard Studio — ${brandName}`;
    } else if (safeCleanPath === '/dashboard') {
      routeTitle = `Operations & Merchant SaaS Console — ${brandName}`;
    }

    const schemaJson = {
      '@context': 'https://schema.org',
      '@type': safeCleanPath.startsWith('/blog/') ? 'Article' : 'WebApplication',
      name: routeTitle,
      applicationCategory: 'PhotographyBookingPlatform',
      operatingSystem: 'All',
      url: canonical,
      description: routeDesc,
      offers: {
        '@type': 'AggregateOffer',
        priceCurrency: 'IDR',
        lowPrice: '3500000',
        highPrice: '14500000',
      },
    };

    const escapedCanonical = escapeHtml(canonical);
    const escapedTitle = escapeHtml(routeTitle);
    const escapedDesc = escapeHtml(routeDesc);
    const safeJsonLd = JSON.stringify(schemaJson)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

    const metaBlock = `
    <link rel="canonical" href="${escapedCanonical}" />
    <meta name="description" content="${escapedDesc}" />
    <meta property="og:type" content="${safeCleanPath.startsWith('/blog/') ? 'article' : 'website'}" />
    <meta property="og:url" content="${escapedCanonical}" />
    <meta property="og:title" content="${escapedTitle}" />
    <meta property="og:description" content="${escapedDesc}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapedTitle}" />
    <meta name="twitter:description" content="${escapedDesc}" />
    <script type="application/ld+json">${safeJsonLd}</script>`;

    return html
      .replace(/<title>.*?<\/title>/, `<title>${escapedTitle}</title>`)
      .replace('<!--SSR_META-->', metaBlock)
      .replace('<!--SSR_APP-->', '');
  } catch {
    return html.replace('<!--SSR_META-->', '').replace('<!--SSR_APP-->', '');
  }
}

const isDirectRun =
  !process.env.VERCEL &&
  !process.env.NETLIFY &&
  !process.env.AWS_LAMBDA_FUNCTION_NAME &&
  !process.env.LENSA_NO_AUTO_LISTEN;

if (isDirectRun) {
  const port = Number(process.env.PORT || 3000);
  createServer().then((app) => {
    app.listen(port, '0.0.0.0', () => {
      console.log(`LensaStudio server listening on http://0.0.0.0:${port}`);
      startQrisAutoPoller();
      startPaymentReminderWorker();
    });
  });
}
