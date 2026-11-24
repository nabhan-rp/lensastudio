import express from 'express';
import { getBootstrapData, verifyPublicApiKey } from '../db/repository.ts';

export const apiV1Router = express.Router();

function extractApiKeyHeader(req: express.Request): string {
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.trim()) return xApiKey.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer lns_live_')) {
    return auth.slice(7).trim();
  }
  return '';
}

function requirePublicApiKey(requiredScope: string) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const key = extractApiKeyHeader(req);
      if (!key) {
        return res.status(401).json({
          error: 'Missing API key. Pass X-API-Key header (lns_live_...).',
        });
      }
      const valid = await verifyPublicApiKey(key, requiredScope);
      if (!valid) {
        return res.status(403).json({
          error: `Invalid, revoked, or insufficient-scope API key for ${requiredScope}.`,
        });
      }
      next();
    } catch (error: any) {
      res.status(500).json({ error: error?.message || 'API key verification failed' });
    }
  };
}

apiV1Router.get('/openapi.json', (req, res) => {
  const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  res.json({
    openapi: '3.0.3',
    info: {
      title: 'LensaStudio Public Read-Only API v1',
      version: '1.0.0',
      description: 'Read-only REST endpoints for studios, packages, portfolio highlights, and editorial blog articles.',
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
      },
    },
    security: [{ ApiKeyAuth: [] }],
    paths: {
      '/studios': { get: { summary: 'List active photography studios' } },
      '/packages': { get: { summary: 'List studio session packages' } },
      '/portfolio': { get: { summary: 'List curated photography portfolio frames' } },
      '/blog': { get: { summary: 'List published editorial articles & aggregate ratings' } },
    },
  });
});

apiV1Router.get('/studios', requirePublicApiKey('read:studios'), async (_req, res) => {
  const data = await getBootstrapData();
  const safeStudios = data.merchants.map((m) => ({
    id: m.id,
    slug: m.slug,
    studioName: m.studioName,
    tagline: m.tagline,
    bio: m.bio,
    city: m.city,
    ratingAvg: m.ratingAvg,
    reviewCount: m.reviewCount,
    coverUrl: m.coverUrl,
    isActive: m.isActive,
  }));
  res.json({ version: 'v1', count: safeStudios.length, data: safeStudios });
});

apiV1Router.get('/packages', requirePublicApiKey('read:packages'), async (req, res) => {
  const data = await getBootstrapData();
  const merchantId = req.query.merchantId ? Number(req.query.merchantId) : null;
  const rows = merchantId
    ? data.packages.filter((p) => p.merchantId === merchantId)
    : data.packages;
  res.json({ version: 'v1', count: rows.length, data: rows });
});

apiV1Router.get('/portfolio', requirePublicApiKey('read:portfolio'), async (req, res) => {
  const data = await getBootstrapData();
  const merchantId = req.query.merchantId ? Number(req.query.merchantId) : null;
  const rows = merchantId
    ? data.portfolioItems.filter((i) => i.merchantId === merchantId)
    : data.portfolioItems;
  res.json({ version: 'v1', count: rows.length, data: rows });
});

apiV1Router.get('/blog', requirePublicApiKey('read:blog'), async (_req, res) => {
  const data = await getBootstrapData();
  const ratings = data.blogRatings || [];
  const posts = (data.blogPosts || [])
    .filter((p) => p.status === 'published')
    .map((p) => {
      const postRatings = ratings.filter((r) => r.postId === p.id);
      const avgRating = postRatings.length
        ? Number((postRatings.reduce((a, b) => a + b.rating, 0) / postRatings.length).toFixed(1))
        : null;
      return {
        id: p.id,
        slug: p.slug,
        title: p.title,
        excerpt: p.excerpt,
        category: p.category,
        authorName: p.authorName,
        publishedAt: p.publishedAt,
        coverUrl: p.coverUrl,
        ratingAvg: avgRating,
        ratingCount: postRatings.length,
      };
    });
  res.json({ version: 'v1', count: posts.length, data: posts });
});
