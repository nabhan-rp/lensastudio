# 08 — Cloudflare Containers Deployment Guide

In addition to running **Standalone Edge Demo** or proxying via **`ORIGIN_URL`**, LensaStudio's Node.js + Express backend (`server.ts`) can run inside **Cloudflare Containers** backed by Durable Objects so both your static SPA and full-stack Node origin live inside Cloudflare's edge network.

---

## 1. Prerequisites

- **Cloudflare Workers Paid plan** (required for Cloudflare Containers & Durable Objects).
- **Docker** installed locally (or Cloudflare CI container builder enabled) to build & push the container image.
- **External PostgreSQL 15+ database** (e.g., **Neon**, **Supabase**, **Google Cloud SQL**, or **AWS RDS**) accessible over the internet via TLS/SSL or **Cloudflare Hyperdrive**.

---

## 2. Create `Dockerfile.container` (for Cloudflare Containers)

Create a `Dockerfile.container` at the repository root:

```dockerfile
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=builder /app/package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src ./src
COPY --from=builder /app/tsconfig.json ./tsconfig.json
EXPOSE 3000
CMD ["npm", "start"]
```

---

## 3. Configure `wrangler.toml` for Containers

To route `/api/*` directly into a Cloudflare Container instead of an external `ORIGIN_URL`, add a Container + Durable Object binding to `wrangler.toml`:

```toml
name = "lensastudio"
main = "src/serverless/cloudflare-container-entry.ts"
compatibility_date = "2026-01-01"
compatibility_flags = ["nodejs_compat"]
workers_dev = true

[assets]
directory = "./dist"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = ["/api/*", "/sitemap.xml", "/robots.txt"]

[[containers]]
class_name = "LensaStudioOrigin"
image = "./Dockerfile.container"
max_instances = 3
instance_type = "standard"

[[durable_objects.bindings]]
name = "LENSA_CONTAINER"
class_name = "LensaStudioOrigin"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["LensaStudioOrigin"]
```

---

## 4. Container Durable Object Entrypoint Example

Install `@cloudflare/containers` (`npm install @cloudflare/containers`) and create `src/serverless/cloudflare-container-entry.ts`:

```ts
import { Container, getContainer } from '@cloudflare/containers';

export interface Env {
  LENSA_CONTAINER: DurableObjectNamespace<LensaStudioOrigin>;
  ASSETS: { fetch: (req: Request) => Promise<Response> };
  SQL_HOST: string;
  SQL_USER: string;
  SQL_PASSWORD: string;
  SQL_DB_NAME: string;
  GEMINI_API_KEY: string;
  DRIVE_VAULT_SECRET: string;
  APP_ENV: string;
  LOCK_APP_ENV: string;
}

export class LensaStudioOrigin extends Container<Env> {
  defaultPort = 3000;
  // Keep alive for 15 minutes of inactivity before sleeping;
  // increase or call ping endpoints if relying on long-lived QRIS pollers.
  sleepAfter = '15m';

  envVars = {
    NODE_ENV: 'production',
    PORT: '3000',
    APP_ENV: this.env.APP_ENV || 'production',
    LOCK_APP_ENV: this.env.LOCK_APP_ENV || 'true',
    SQL_HOST: this.env.SQL_HOST,
    SQL_USER: this.env.SQL_USER,
    SQL_PASSWORD: this.env.SQL_PASSWORD,
    SQL_DB_NAME: this.env.SQL_DB_NAME,
    GEMINI_API_KEY: this.env.GEMINI_API_KEY,
    DRIVE_VAULT_SECRET: this.env.DRIVE_VAULT_SECRET,
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.pathname.startsWith('/api/') ||
      url.pathname === '/sitemap.xml' ||
      url.pathname === '/robots.txt'
    ) {
      const container = getContainer(env.LENSA_CONTAINER, 'primary-origin');
      return container.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
```

---

## 5. Secrets & Deployment Commands

Push your secrets into Cloudflare Worker Secrets:

```bash
npx wrangler secret put SQL_HOST
npx wrangler secret put SQL_USER
npx wrangler secret put SQL_PASSWORD
npx wrangler secret put SQL_DB_NAME
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put DRIVE_VAULT_SECRET
npx wrangler secret put PAYMENT_WEBHOOK_SECRET
```

Build the SPA and deploy both assets + container image:

```bash
npm run build
npx wrangler deploy
```

---

## 6. Operational Notes & Recommendations

- **Single Shared Container vs Regional Routing**: Passing a fixed ID `'primary-origin'` keeps Drizzle pool warm and avoids cold-start churn on PostgreSQL connections.
- **Background Workers**: Because containers go to sleep after `sleepAfter`, schedule an external **Cloudflare Cron Trigger** calling `/api/workers/payment-reminders/run` every 15–30 minutes if traffic is low overnight.
- **Comparison vs `ORIGIN_URL`**: If you prefer zero container cold starts or already run a VPS/Cloud Run PostgreSQL stack, setting `ORIGIN_URL` on the existing Worker (`docs/02-cloudflare-workers.md`) requires no Docker build or paid Durable Objects tier.
