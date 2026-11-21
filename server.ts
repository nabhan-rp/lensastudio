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

export async function createServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(devTelemetryMiddleware);

  app.use('/api', apiRouter);

  // Dynamic SEO Sitemap generated from active merchants & published blog articles
  app.get('/sitemap.xml', async (req, res) => {
    try {
      const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      const data = await getBootstrapData({
        requestedHost: String(req.get('x-forwarded-host') || req.get('host') || ''),
        previewDomainQuery: String(req.query.tenant_domain || ''),
      });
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
      const merchantUrls = data.merchants.map((m) => `/studio/${m.slug}`);
      const blogUrls = (data.blogPosts || [])
        .filter((b) => b.status === 'published')
        .map((b) => `/blog/${b.slug}`);
      const allUrls = [...staticUrls, ...merchantUrls, ...blogUrls];

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls
  .map(
    (u) => `  <url>
    <loc>${baseUrl}${u}</loc>
    <lastmod>${now}</lastmod>
    <changefreq>${u === '/' || u === '/blog' ? 'daily' : 'weekly'}</changefreq>
    <priority>${u === '/' ? '1.0' : '0.8'}</priority>
  </url>`
  )
  .join('\n')}
</urlset>`;

      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.send(xml);
    } catch (error) {
      res.status(500).send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>');
    }
  });

  app.get('/robots.txt', (req, res) => {
    const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(`User-agent: *\nAllow: /\nSitemap: ${baseUrl}/sitemap.xml\n`);
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd && !process.env.VERCEL && !process.env.NETLIFY && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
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
      const indexPath = path.resolve(distDir, 'index.html');
      if (!fs.existsSync(indexPath)) {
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
    const canonical = `${baseUrl}${cleanPath}`;
    const data = await getBootstrapData({
      requestedHost: String(req.get('x-forwarded-host') || req.get('host') || ''),
      previewDomainQuery: String(req.query.tenant_domain || ''),
    });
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

    if (cleanPath === '/studios') {
      routeTitle = `Verified Photography Studios — ${brandName}`;
      routeDesc = 'Browse verified commercial, wedding, portrait, and architectural photography studios.';
    } else if (cleanPath === '/portfolio') {
      routeTitle = `Curated Photography Portfolio & EXIF Showcase — ${brandName}`;
    } else if (cleanPath === '/packages') {
      routeTitle = `Session Packages & Transparent Pricing — ${brandName}`;
    } else if (cleanPath.startsWith('/blog/')) {
      const slug = cleanPath.replace('/blog/', '');
      const matchedPost = (data.blogPosts || []).find((p) => p.slug === slug);
      if (matchedPost) {
        routeTitle = `${matchedPost.title} — ${brandName} Journal`;
        routeDesc = matchedPost.excerpt || routeDesc;
      }
    } else if (cleanPath === '/blog') {
      routeTitle = `Journal, News & Studio Field Notes — ${brandName}`;
    } else if (cleanPath === '/support') {
      routeTitle = `Support Ticket Portal & Helpdesk — ${brandName}`;
    } else if (cleanPath === '/api-docs') {
      routeTitle = `Public REST API v1 Documentation — ${brandName}`;
    } else if (cleanPath === '/concierge') {
      routeTitle = `AI Shoot Concierge & Moodboard Studio — ${brandName}`;
    } else if (cleanPath === '/dashboard') {
      routeTitle = `Operations & Merchant SaaS Console — ${brandName}`;
    }

    const schemaJson = {
      '@context': 'https://schema.org',
      '@type': cleanPath.startsWith('/blog/') ? 'Article' : 'WebApplication',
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

    const metaBlock = `
    <link rel="canonical" href="${canonical}" />
    <meta name="description" content="${routeDesc.replace(/"/g, '&quot;')}" />
    <meta property="og:type" content="${cleanPath.startsWith('/blog/') ? 'article' : 'website'}" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:title" content="${routeTitle.replace(/"/g, '&quot;')}" />
    <meta property="og:description" content="${routeDesc.replace(/"/g, '&quot;')}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${routeTitle.replace(/"/g, '&quot;')}" />
    <meta name="twitter:description" content="${routeDesc.replace(/"/g, '&quot;')}" />
    <script type="application/ld+json">${JSON.stringify(schemaJson)}</script>`;

    return html
      .replace(/<title>.*?<\/title>/, `<title>${routeTitle.replace(/</g, '&lt;')}</title>`)
      .replace('<!--SSR_META-->', metaBlock)
      .replace('<!--SSR_APP-->', '');
  } catch {
    return html.replace('<!--SSR_META-->', '').replace('<!--SSR_APP-->', '');
  }
}

const isDirectRun =
  !process.env.VERCEL && !process.env.NETLIFY && !process.env.AWS_LAMBDA_FUNCTION_NAME;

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
