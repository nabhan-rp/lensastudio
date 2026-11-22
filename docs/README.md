# LensaStudio Documentation Hub

Welcome to the official engineering, installation, deployment, and operations documentation for **LensaStudio** — a multi-tenant SaaS photography marketplace, EMVCo QRIS booking & invoice engine, editorial publishing platform, and AI concierge built with React 19, Express, Drizzle ORM (PostgreSQL), and Cloudflare Workers/Containers Edge support.

---

## Table of Contents

| Guide | Topics Covered |
| :--- | :--- |
| **[01. Local Installation & Setup](./01-local-installation.md)** | Prerequisites (Node 20+, PostgreSQL 15+), `.env` setup, Firebase Auth, Drizzle schema push, dev server (`localhost:3000`), and TypeScript checks. |
| **[02. Cloudflare Workers & `ORIGIN_URL`](./02-cloudflare-workers.md)** | `wrangler.toml`, SPA routing, built-in Edge Demo API fallback, locked Edge Environment Mode, and step-by-step `ORIGIN_URL` Production switchover. |
| **[03. Self-Hosted Server & Containers](./03-server-and-containers.md)** | Production Node (`server.ts`), Google Cloud Run, Docker, NGINX & Caddy reverse proxy, Vercel, Netlify, and AWS Lambda. |
| **[04. Database & Google Drive CDN Vault](./04-database-and-drive-cdn.md)** | PostgreSQL (`SQL_*`), Production strict SQL enforcement vs JSON fallback, Template Auto-Hide, isolated AES-256-GCM Drive CDN Vault, and backups. |
| **[05. Payments, QRIS, Invoices & WhatsApp](./05-payments-qris-whatsapp.md)** | Dynamic EMVCo QRIS + CRC-16, expiry countdown, Midtrans/Xendit/GoBiz/Stripe webhooks, automated poller & reminders, PDF/ZIP accounting exports, WhatsApp gateways. |
| **[06. Auth, RBAC, 2FA, e-KYC & Custom Domains](./06-auth-rbac-kyc-domains.md)** | Basic-first Google SSO, Demo Simulator guardrails, RFC 6238 TOTP 2FA, 7-tier RBAC + staff departments, Verihubs/VIDA/Sumsub/Persona KYC, Custom Domains + ACME TLS. |
| **[07. Public API v1, AI Governance & Analytics](./07-api-v1-ai-analytics.md)** | Public Read-Only REST API (`/api/v1/*`, `/api-docs`), AI Feature On/Off Governance & per-tenant overrides, GA4/GTM/Meta Pixel/Plausible/Umami, Blog moderation. |
| **[08. Cloudflare Containers](./08-cloudflare-containers.md)** | Running Node (`server.ts`) inside Cloudflare Containers (`[[containers]]` + Durable Objects), `Dockerfile.container`, external PostgreSQL, and secrets. |
| **[09. PaaS, cPanel Node.js & PHP Bridges](./09-paas-cpanel-and-php-bridges.md)** | Step-by-step guides for Railway, Render, Fly.io, Coolify/Dokploy, cPanel Setup Node.js App, and PHP 8.2+ optional bridges (`php-bridges/`). |
| **[10. Operations, Security & Troubleshooting](./10-operations-security-troubleshooting.md)** | Complete env var reference, security rotation checklist, external cron triggers, `pg_dump` backups, and production troubleshooting matrix. |

---

## Quick Architectural Overview

```
Browser (React 19 + Vite SPA)
   │
   ├──► Cloudflare Edge (`src/serverless/cloudflare-worker.ts`)
   │       ├── Static Assets (`./dist`) + SPA Fallback
   │       ├── No `ORIGIN_URL` ──► Built-in Edge Demo API (in-memory isolate + EMVCo QRIS + DoH DNS)
   │       ├── Cloudflare Containers ──► Containerized `server.ts` via Durable Objects
   │       └── With `ORIGIN_URL` ─────► Transparent HTTPS Proxy to External Origin ──┐
   │                                                                                  ▼
   └──► Full-Stack Node Origin (`server.ts` / Express) ◄──────────────────────────────┘
           ├── REST API (`/api/*`) + OpenAPI (`/api/v1/openapi.json`)
           ├── Drizzle ORM ──► PostgreSQL / Cloud SQL (fallback JSON only outside production)
           ├── AES-256-GCM Vault ──► Isolated Google Drive CDN Account (`cdnsaya@gmail.com`)
           ├── Gemini API (`@google/genai`) ──► AI Concierge, Moodboard, Venue Scout, Gemma FAQ
           └── Background Workers ──► QRIS Auto-Poller + WhatsApp/SMTP Payment Reminders
```

For architectural module details, also see [`ARCHITECTURE.md`](../ARCHITECTURE.md).
