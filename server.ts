import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { apiRouter } from './src/server/api.ts';
import { getBootstrapData } from './src/db/repository.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function createServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.use('/api', apiRouter);

  // Dynamic SEO Sitemap generated from active merchants & packages
  app.get('/sitemap.xml', async (req, res) => {
    try {
      const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      const data = await getBootstrapData();
      const now = new Date().toISOString().split('T')[0];

      const staticUrls = ['/', '/portfolio', '/faq', '/dashboard'];
      const merchantUrls = data.merchants.map((m) => `/studio/${m.slug}`);
      const allUrls = [...staticUrls, ...merchantUrls];

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls
  .map(
    (u) => `  <url>
    <loc>${baseUrl}${u}</loc>
    <lastmod>${now}</lastmod>
    <changefreq>${u === '/' ? 'daily' : 'weekly'}</changefreq>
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
      if (req.originalUrl.startsWith('/api')) return next();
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
      if (req.originalUrl.startsWith('/api')) return next();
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
    const canonical = `${baseUrl}${urlPath.split('?')[0]}`;
    const data = await getBootstrapData();
    const isSingle = data.platformSettings.tenancyMode === 'single_merchant';
    const primaryStudio =
      data.merchants.find((m) => m.id === data.platformSettings.primaryMerchantId) || data.merchants[0];

    const schemaJson = {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: isSingle && primaryStudio ? primaryStudio.studioName : 'LensaStudio',
      applicationCategory: 'PhotographyBookingPlatform',
      operatingSystem: 'All',
      url: canonical,
      description:
        'Photography booking marketplace and studio OS with QRIS GoPay, Stripe, Google Calendar sync, and cloud gallery delivery.',
      offers: {
        '@type': 'AggregateOffer',
        priceCurrency: 'IDR',
        lowPrice: '3500000',
        highPrice: '14500000',
      },
    };

    const metaBlock = `
    <link rel="canonical" href="${canonical}" />
    <meta property="og:url" content="${canonical}" />
    <script type="application/ld+json">${JSON.stringify(schemaJson)}</script>`;

    return html.replace('<!--SSR_META-->', metaBlock).replace('<!--SSR_APP-->', '');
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
    });
  });
}
