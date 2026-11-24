# LensaStudio Documentation Hub

Welcome to the official engineering, installation, deployment, and operations documentation for **LensaStudio** — a multi-tenant SaaS photography marketplace, EMVCo QRIS booking & invoice engine, editorial publishing platform, and AI concierge built with React 19, Express, Drizzle ORM (PostgreSQL + Cloudflare D1 SQLite), and Hybrid Multi-Driver Object Storage (Cloudflare R2 / S3 / MinIO / Google Drive Vault / Local Disk).

---

## Table of Contents

| Guide | Topics Covered |
| :--- | :--- |
| **[01. Local Installation & Setup](./01-local-installation.md)** | Prerequisites (Node 20+, PostgreSQL 15+ or Local JSON fallback), `.env` setup, Firebase Auth, Drizzle schema push, dev server (`localhost:3000`), and TypeScript checks. |
| **[02. Cloudflare Workers & Edge Modes](./02-cloudflare-workers.md)** | `wrangler.toml`, SPA routing, Standalone Edge Demo fallback, 100% Cloudflare D1+R2 persistent mode, and optional `ORIGIN_URL` Node/PostgreSQL proxy switchover. |
| **[03. Self-Hosted Server & Containers](./03-server-and-containers.md)** | Production Node (`server.ts`), Google Cloud Run, Docker, NGINX & Caddy reverse proxy, Vercel, Netlify, and AWS Lambda. |
| **[04. Database, Multi-Storage & Google Drive CDN Vault](./04-database-and-drive-cdn.md)** | Hybrid `DB_DRIVER` (D1 / PostgreSQL / Local JSON), `STORAGE_DRIVER` (R2 / S3 / MinIO / Local Disk / Drive), Production strict SQL vs fallback, Template Auto-Hide, and AES-256-GCM Drive CDN Vault. |
| **[05. Payments, QRIS, Invoices & WhatsApp](./05-payments-qris-whatsapp.md)** | Dynamic EMVCo QRIS + CRC-16, expiry countdown, Midtrans/Xendit/GoBiz/Stripe webhooks, automated poller & reminders, PDF/ZIP accounting exports, WhatsApp gateways. |
| **[06. Auth, RBAC, 2FA, e-KYC & Custom Domains](./06-auth-rbac-kyc-domains.md)** | Basic-first Google SSO, WebCrypto RS256 Edge JWT verification, Demo Simulator guardrails, RFC 6238 TOTP 2FA, 7-tier RBAC, Verihubs/VIDA/Sumsub/Persona KYC, Custom Domains + ACME TLS. |
| **[07. Public API v1, AI Governance & Analytics](./07-api-v1-ai-analytics.md)** | Public Read-Only REST API (`/api/v1/*`, `/api-docs`), AI Feature On/Off Governance & per-tenant overrides, GA4/GTM/Meta Pixel/Plausible/Umami, Blog moderation. |
| **[08. Cloudflare Containers](./08-cloudflare-containers.md)** | Running Node (`server.ts`) inside Cloudflare Containers (`[[containers]]` + Durable Objects), `Dockerfile.container`, external PostgreSQL, and secrets. |
| **[09. PaaS, cPanel Node.js & PHP Bridges](./09-paas-cpanel-and-php-bridges.md)** | Step-by-step guides for Railway, Render, Fly.io, Coolify/Dokploy, cPanel Setup Node.js App, and PHP 8.2+ optional bridges (`php-bridges/`). |
| **[10. Operations, Security & Troubleshooting](./10-operations-security-troubleshooting.md)** | Complete env var reference (`DB_DRIVER`, `STORAGE_DRIVER`, `S3_*`, etc.), security rotation checklist, cron triggers, backups, and production troubleshooting matrix. |
| **[11. 100% Cloudflare (D1 + R2 + Cron) & Hybrid Drivers](./11-cloudflare-d1-r2-hybrid.md)** | Step-by-step guide to 100% Cloudflare persistence (D1 SQLite + R2 + Edge Cache + Cron Triggers), S3/MinIO SigV4 self-hosting, `lensastudio.config.json`, and `/api/system/capabilities`. |

---

## Quick Architectural Overview

```
Browser (React 19 + Vite SPA)
   │
   ├──► 100% Cloudflare Edge (`src/serverless/cloudflare-worker.ts`)
   │       ├── Static Assets (`./dist`) + SPA Fallback
   │       ├── Native Persistent: Cloudflare D1 (`DB`) + Cloudflare R2 (`R2_BUCKET`) + Edge Cache + Cron Triggers
   │       ├── No `DB` & No `ORIGIN_URL`: Edge Demo Fallback (in-memory isolate + EMVCo QRIS + DoH DNS)
   │       ├── Cloudflare Containers: Containerized `server.ts` via Durable Objects
   │       └── With `ORIGIN_URL`: Transparent HTTPS Proxy to External Origin ──┐
   │                                                                           ▼
   └──► Full-Stack Node Origin (`server.ts` / Express) ◄───────────────────────┘
           ├── Hybrid DB (`DB_DRIVER`): PostgreSQL / Cloud SQL (`pg.Pool`) or Local JSON Fallback
           ├── Hybrid Storage (`STORAGE_DRIVER`): Cloudflare R2 S3-API / S3 & MinIO (SigV4) / Drive Vault / Local Disk
           ├── Gemini API (`@google/genai`): AI Concierge, Moodboard, Venue Scout, Gemma FAQ
           └── Background Workers: QRIS Auto-Poller + WhatsApp/SMTP Payment Reminders
```

For architectural module details, also see [`ARCHITECTURE.md`](../ARCHITECTURE.md).
