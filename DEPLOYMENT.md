# LensaStudio Deployment Guide

LensaStudio is an open-source multi-tenant SaaS photography studio marketplace, QRIS booking/payment platform, and editorial publishing suite. You can deploy it either as a **serverless Edge demo** or as a **full-stack PostgreSQL-backed production SaaS**.

---

## Deployment Matrix

| Target | Mode | Database | AI & Admin APIs | Config File |
| :--- | :--- | :--- | :--- | :--- |
| **Cloudflare Workers (Standalone)** | Edge Demo (`demo`, locked) | Isolate in-memory fallback (`INITIAL_SEED`) | Full built-in Edge API + optional `GEMINI_API_KEY` | [`wrangler.toml`](./wrangler.toml) |
| **Cloudflare Workers + `ORIGIN_URL`** | Production Proxy | Proxies `/api/*` to Node + PostgreSQL origin | Full live backend, webhooks, Drive CDN, PDF/ZIP | [`wrangler.toml`](./wrangler.toml) |
| **Google Cloud Run / Docker / VPS** | Full-Stack Production | PostgreSQL 15+ / Cloud SQL (`SQL_*` env vars) | 100% live (`server.ts` + background workers) | [`server.ts`](./server.ts) |
| **Vercel** | Serverless Node | PostgreSQL (external managed DB) | Express router via `api/index.ts` | [`vercel.json`](./vercel.json) |
| **Netlify** | Netlify Functions + CDN | PostgreSQL (external managed DB) | Express router via `netlify/functions/api.ts` | [`netlify.toml`](./netlify.toml) |
| **AWS Lambda** | Serverless Adapter | RDS PostgreSQL | `src/serverless/aws-lambda.ts` | [`src/serverless/aws-lambda.ts`](./src/serverless/aws-lambda.ts) |

---

## 1. Cloudflare Workers (Recommended Edge Frontend + Optional Production Proxy)

`wrangler.toml` builds static SPA assets into `./dist` (`not_found_handling = "single-page-application"`) and routes `/api/*`, `/sitemap.xml`, and `/robots.txt` through `src/serverless/cloudflare-worker.ts`.

### Quick Deploy (Edge Demo Mode)
1. Ensure **Build command** is `npm run build` and **Deploy command** is `npx wrangler deploy`.
2. Without `ORIGIN_URL`, LensaStudio automatically boots in **Serverless Edge Demo (`envLocked: true`)**:
   - All Dashboard tabs (Merchant, Finance & Billing, KYC, Custom Domains, API Keys, AI & Blog Governance, Support Tickets) operate interactively in Worker isolate memory.
   - The 4-mode Environment Switcher (`Demo / Dev / Staging / Production`) is locked on Serverless Edge so testers do not hit SQL errors without a backend origin.
3. Optional: add `GEMINI_API_KEY` in **Cloudflare Dashboard -> Workers & Pages -> `lensastudio` -> Settings -> Variables and Secrets** to enable live Gemini AI responses on Edge.

### Brief Guide: Upgrading Cloudflare Workers to Production (`ORIGIN_URL`)
When you are ready to switch from Edge Demo to real **Production + PostgreSQL** without changing your `*.workers.dev` or custom domain:
1. Deploy the Node backend (`npm run build && npm start`) to **Google Cloud Run**, a **VPS**, or **Railway/Render** with PostgreSQL (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`) and `APP_ENV="production"` + `LOCK_APP_ENV="true"`.
2. Open **Cloudflare Dashboard -> Workers & Pages -> `lensastudio` -> Settings -> Variables and Secrets**, add:
   - `ORIGIN_URL` = `https://your-backend-origin.example.com` (no trailing slash)
   (Or run `npx wrangler secret put ORIGIN_URL` from CLI.)
3. As soon as `ORIGIN_URL` is saved, `cloudflare-worker.ts` automatically forwards `/api/*`, `/sitemap.xml`, and `/robots.txt` to your Node origin and unlocks live PostgreSQL + Production mode.

See [Cloudflare Workers & Production Origin Guide](./docs/02-cloudflare-workers.md) for full details.

---

## 2. Full-Stack Node.js / Cloud Run / Docker / VPS

```bash
npm install
npm run build
NODE_ENV=production APP_ENV=production LOCK_APP_ENV=true npm start
```

- Listens on port `3000` (or `process.env.PORT`).
- Serves compiled SPA assets from `dist/`, Express API under `/api/*`, dynamic `/sitemap.xml` & `/robots.txt`, plus background QRIS verification poller and WhatsApp/Email payment reminder workers.
- See [Server, Cloud Run, NGINX & Containers Guide](./docs/03-server-and-containers.md).

---

## 3. Vercel, Netlify & AWS Lambda

- **Vercel**: [`vercel.json`](./vercel.json) routes `/api/*`, `/sitemap.xml`, `/robots.txt`, and fallback requests to [`api/index.ts`](./api/index.ts). Set `GEMINI_API_KEY`, `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, and `APP_URL` in Project Environment Variables.
- **Netlify**: [`netlify.toml`](./netlify.toml) builds `./dist` via `npm run build` and binds `/api/*` to [`netlify/functions/api.ts`](./netlify/functions/api.ts).
- **AWS Lambda**: Bundle [`src/serverless/aws-lambda.ts`](./src/serverless/aws-lambda.ts) behind API Gateway or Lambda Web Adapter.

---

## 4. Optional PHP Shared-Hosting Bridges (`php-bridges/*_php.txt`)

For cPanel / shared-hosting relays sitting alongside or in front of Node:
- Rename `php-bridges/qris_gopay_webhook_php.txt` -> `qris_gopay_webhook.php`
- Rename `php-bridges/gemini_proxy_api_php.txt` -> `gemini_proxy_api.php`
- Rename `php-bridges/smtp_whatsapp_relay_php.txt` -> `smtp_whatsapp_relay.php`

---

## 5. Complete Documentation Suite (`/docs`)

- [Documentation Index](./docs/README.md)
- [01 — Local Installation & Setup](./docs/01-local-installation.md)
- [02 — Cloudflare Workers & `ORIGIN_URL` Production Guide](./docs/02-cloudflare-workers.md)
- [03 — Self-Hosted Node, Cloud Run, NGINX, Vercel & Netlify](./docs/03-server-and-containers.md)
- [04 — PostgreSQL, JSON Fallback & Google Drive CDN Vault](./docs/04-database-and-drive-cdn.md)
- [05 — Dynamic QRIS, Webhooks, Invoices & WhatsApp Gateways](./docs/05-payments-qris-whatsapp.md)
- [06 — Auth, 7-Tier RBAC, 2FA, e-KYC & Custom Domains](./docs/06-auth-rbac-kyc-domains.md)
- [07 — Public REST API v1, AI Governance & Analytics](./docs/07-api-v1-ai-analytics.md)
- [08 — Cloudflare Containers Deployment Guide](./docs/08-cloudflare-containers.md)
- [09 — PaaS (Railway, Render, Fly.io), cPanel & PHP Bridges](./docs/09-paas-cpanel-and-php-bridges.md)
- [10 — Operations, Security Checklist & Troubleshooting](./docs/10-operations-security-troubleshooting.md)
