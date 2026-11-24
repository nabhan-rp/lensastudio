# LensaStudio Deployment Guide

LensaStudio is an open-source multi-tenant SaaS photography studio marketplace, QRIS booking/payment platform, and editorial publishing suite. Developers can run it **100% on Cloudflare** (Workers + D1 + R2 + Cron Triggers), connect Cloudflare Workers to an external backend (`ORIGIN_URL`), or **self-host** anywhere on Node.js + PostgreSQL / Local JSON + S3 / MinIO / Local Disk.

---

## Deployment Matrix

| Target | Mode | Database (`DB_DRIVER`) | Media Storage (`STORAGE_DRIVER`) | Config File |
| :--- | :--- | :--- | :--- | :--- |
| **100% Cloudflare Native** | Full Edge Persistent (Switchable `demo` -> `production`) | **Cloudflare D1** (`[[d1_databases]]` `DB`, `migrations/d1/0001_init.sql`) | **Cloudflare R2** (`[[r2_buckets]]` `R2_BUCKET`) + Edge Cache | [`wrangler.toml`](./wrangler.toml) |
| **Cloudflare Workers (Zero-Config Demo)** | Edge Demo (`demo`, locked) | Isolate in-memory fallback (`edge_memory`) | R2 / S3 SigV4 / Drive / Edge memory | [`wrangler.toml`](./wrangler.toml) |
| **Cloudflare Workers + `ORIGIN_URL`** | Edge Proxy + External Origin | Proxies `/api/*` to Node + PostgreSQL | Origin PostgreSQL + S3/R2/Drive/Local | [`wrangler.toml`](./wrangler.toml) |
| **Cloudflare Containers** | Containerized Full-Stack Node | External PostgreSQL / Neon / Supabase | S3 / R2 S3-API / Drive Vault | [`wrangler.container.toml`](./wrangler.container.toml) |
| **Google Cloud Run / Docker / VPS** | Full-Stack Self-Hosted Node | PostgreSQL (`SQL_*` / `DATABASE_URL`) or JSON fallback | Local Disk (`data/uploads`), S3/MinIO, R2 S3-API, or Drive | [`server.ts`](./server.ts) + [`lensastudio.config.json`](./lensastudio.config.json) |
| **Vercel / Netlify / AWS Lambda** | Serverless Node | External PostgreSQL (`pg`) | S3 / MinIO / R2 S3-API / Drive Vault | [`vercel.json`](./vercel.json) / [`netlify.toml`](./netlify.toml) |

---

## 1. 100% Cloudflare Native (Workers + D1 + R2 + Cron Triggers)

Zero external VPS or Cloud Run required. Full database persistence, media CDN caching, and payment reminders run natively inside Cloudflare:

1. Create D1 & run migration:
   ```bash
   npx wrangler d1 create lensastudio-db
   npx wrangler d1 execute lensastudio-db --remote --file=migrations/d1/0001_init.sql
   npx wrangler r2 bucket create lensastudio-media
   ```
2. Uncomment `[[d1_databases]]`, `[[r2_buckets]]`, and `[triggers]` in [`wrangler.toml`](./wrangler.toml) and insert your `database_id`.
3. Build & deploy:
   ```bash
   npm run build
   npx wrangler deploy
   ```
4. Once `DB` is bound, `dbDriverActive` automatically becomes `cloudflare_d1`, `/api/system/capabilities` reflects `cloudflare_d1_r2`, Firebase RS256 verification activates via WebCrypto, and Runtime Environment switching (`Demo / Dev / Staging / Production`) unlocks in **Dashboard -> Admin -> Infrastructure**.

*(Note: Deploying without `DB` or `ORIGIN_URL` still works immediately out of the box in **Edge Demo** isolate mode with `envLocked: true`.)*

See [Guide 11 — 100% Cloudflare D1 + R2 & Hybrid Drivers](./docs/11-cloudflare-d1-r2-hybrid.md) and [Guide 02 — Cloudflare Workers](./docs/02-cloudflare-workers.md).

---

## 2. Cloudflare Workers Proxy to External Origin (`ORIGIN_URL`)

Prefer PostgreSQL on Cloud Run, Railway, Fly.io, or a VPS behind Cloudflare?
1. Deploy Node origin (`npm run build && npm start`) with PostgreSQL (`SQL_*` / `DATABASE_URL`).
2. Add `ORIGIN_URL="https://your-origin.example.com"` in Cloudflare Worker Variables/Secrets.
3. Cloudflare Worker proxies `/api/*`, `/sitemap.xml`, and `/robots.txt` to your Node origin automatically.

---

## 3. Full-Stack Self-Hosted Node.js / Docker / VPS

```bash
npm install
npm run build
NODE_ENV=production APP_ENV=production LOCK_APP_ENV=true npm start
```

Configure drivers seamlessly via **any** of:
- **Environment Variables**: `DB_DRIVER` (`auto | postgresql | json_fallback`), `STORAGE_DRIVER` (`auto | cloudflare_r2 | s3_minio | google_drive | local_disk`), `S3_*`, `LOCAL_STORAGE_DIR`.
- **Config File**: [`lensastudio.config.json`](./lensastudio.config.json).
- **Dashboard Admin UI**: **Admin -> Infrastructure** & **Drive CDN & Storage**.

---

## 4. Optional PHP Shared-Hosting Bridges (`php-bridges/*_php.txt`)

For cPanel / shared-hosting relays sitting alongside Node:
- Rename `php-bridges/qris_gopay_webhook_php.txt` -> `qris_gopay_webhook.php`
- Rename `php-bridges/gemini_proxy_api_php.txt` -> `gemini_proxy_api.php`
- Rename `php-bridges/smtp_whatsapp_relay_php.txt` -> `smtp_whatsapp_relay.php`

---

## 5. Complete Documentation Suite (`/docs`)

- [Documentation Index](./docs/README.md)
- [01 — Local Installation & Setup](./docs/01-local-installation.md)
- [02 — Cloudflare Workers, D1/R2 & `ORIGIN_URL` Guide](./docs/02-cloudflare-workers.md)
- [03 — Self-Hosted Node, Cloud Run, NGINX, Vercel & Netlify](./docs/03-server-and-containers.md)
- [04 — Multi-DB, Multi-Storage & Google Drive CDN Vault](./docs/04-database-and-drive-cdn.md)
- [05 — Dynamic QRIS, Webhooks, Invoices & WhatsApp Gateways](./docs/05-payments-qris-whatsapp.md)
- [06 — Auth, 7-Tier RBAC, 2FA, e-KYC & Custom Domains](./docs/06-auth-rbac-kyc-domains.md)
- [07 — Public REST API v1, AI Governance & Analytics](./docs/07-api-v1-ai-analytics.md)
- [08 — Cloudflare Containers Deployment Guide](./docs/08-cloudflare-containers.md)
- [09 — PaaS (Railway, Render, Fly.io), cPanel & PHP Bridges](./docs/09-paas-cpanel-and-php-bridges.md)
- [10 — Operations, Security Checklist & Troubleshooting](./docs/10-operations-security-troubleshooting.md)
- [11 — 100% Cloudflare (D1 + R2 + Cron) & Hybrid Drivers](./docs/11-cloudflare-d1-r2-hybrid.md)
