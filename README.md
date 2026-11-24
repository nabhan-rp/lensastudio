# LensaStudio — Photography Booking, Portfolio & Studio SaaS OS

LensaStudio is a bilingual (**Indonesian & English**, **IDR & USD**) photography booking marketplace and studio management platform engineered to run flexibly across **100% Cloudflare (Workers + D1 + R2 + Cron Triggers)**, **Cloudflare Hybrid Proxy (`ORIGIN_URL`)**, or **Self-Hosted Node.js / Docker / VPS**.

## Core Capabilities

- **Dual Tenancy & Custom Domain Routing**: Instant switching between **Multi-Merchant SaaS Marketplace** and **Single-Merchant Studio Mode**, plus Custom Domain resolution (`CNAME` / `?tenant_domain=...` preview) preserving single-slash URLs.
- **Hybrid Multi-Database Architecture (`DB_DRIVER`)**: Supports **Cloudflare D1** serverless SQLite (`migrations/d1/0001_init.sql`), **PostgreSQL / Cloud SQL / Neon / Supabase** via Drizzle ORM, **Local JSON Fallback** (`.data/lensastudio-store.json`), and zero-config **Edge Isolate Memory** for demos. Live engine & bindings are reported at `GET /api/system/capabilities`.
- **Multi-Driver Object Storage & Edge Media CDN (`STORAGE_DRIVER`)**: Supports **Cloudflare R2** (native `R2_BUCKET` binding or S3-API), **AWS S3 / MinIO** (WebCrypto SigV4), **AES-256-GCM Encrypted Google Drive CDN Vault**, and **Path-Confined Local Disk** (`data/uploads`), with cached `/api/cdn/media/:key` streaming.
- **3-Layer Developer Configuration**: Switch database & storage drivers via **Env Vars / Worker Secrets**, **Declarative Config File** (`lensastudio.config.json` & `wrangler.toml`), or **Dashboard Admin UI**.
- **WebCrypto RS256 Firebase JWT + Isolated Google SSO**: Verifies real Firebase ID tokens natively at Edge via Google JWKs (`src/serverless/edge-crypto.ts`), keeps Drive CDN accounts isolated from personal SSO, and disables Demo Quick Login (`demo_v1.*`) in `staging`/`production`.
- **AI Feature On/Off Governance & Gemma 4 FAQ Bubble**: Super Admins and Business Owners can toggle AI features globally, per module, or per merchant (`403` server enforcement + auto-hiding storefront UI & bottom-left floating Gemma 4 FAQ bubble).
- **4-Role Operational Consoles & B2B/B2C Billing**: Customer portal, Photographer/Merchant studio workspace, Business Owner ledger/calendar/ZIP exports, and Super Admin console (B2B billing, QRIS/GoPay & Multi-Gateway WhatsApp workers, Custom Domains & SSL, 7-tier RBAC + e-KYC, External Analytics, and REST API v1 keys).
- **Online Payments (Indonesia & Global)**: EMVCo QRIS / GoPay dynamic CRC-16 generator, Custom DP deposits, Midtrans/Xendit webhook handlers, SSE real-time updates, Cloudflare Cron payment sweepers (`scheduled()`), and Stripe (USD).

---

## Project Directory Structure

```text
lensastudio/
├── .env.example                          # Environment variables template (DB_DRIVER, STORAGE_DRIVER, S3_*, SQL_*, ORIGIN_URL)
├── lensastudio.config.json               # Declarative config for DB, object storage, local dirs, and deployment target
├── wrangler.toml                         # Cloudflare Workers + Assets + optional D1/R2/Cron bindings
├── migrations/d1/0001_init.sql           # Idempotent Cloudflare D1 / SQLite schema migration (21 tables)
├── server.ts                             # Express SSR, route-aware SEO injector, dev telemetry, dynamic /sitemap.xml
├── docs/                                 # Complete modular engineering & deployment guides (01 through 11)
├── php-bridges/                          # Optional PHP reference adapters stored safely as *_php.txt files
└── src/
    ├── App.tsx                           # Clean 1-slash SPA router, lightweight `/` landing & global feature shell
    ├── lib/
    │   ├── runtime-config.ts             # Isomorphic DB/Storage driver normalization & SystemCapabilities types
    │   ├── env-policy.ts                 # 4-tier environment enforcement (demo / development / staging / production)
    │   ├── encrypted-vault.ts            # AES-256-GCM cipher for Google Drive CDN Service Account / Refresh Tokens
    │   ├── firebase.ts / firebase-admin.ts
    │   ├── gemini-server.ts              # Server-side @google/genai client (Gemini + Gemma 4 FAQ runner)
    │   └── qris.ts                       # EMVCo QRIS / GoPay dynamic payload & CRC-16 generator
    ├── server/
    │   ├── api.ts                        # Express API routes (/system/capabilities, /storage/*, /cdn/media/*, etc.)
    │   ├── api-v1.ts                     # Public Read-Only REST API v1 (/api/v1/studios, /packages, /portfolio, /blog)
    │   └── storage-driver.ts             # Node Multi-Driver storage (Local Disk, S3/MinIO & R2 SigV4, Drive)
    ├── serverless/
    │   ├── cloudflare-worker.ts          # Hybrid Edge Worker (D1 + R2 + Cron + ORIGIN_URL proxy + Edge Demo fallback)
    │   ├── d1-store.ts                   # Parameterized D1 persistence, schema init, storage registry & KV meta
    │   └── edge-crypto.ts                # Pure WebCrypto RS256 Firebase JWT verifier, PBKDF2 AES-GCM & AWS SigV4
    └── db/
        ├── drizzle.config.ts             # Drizzle Kit configuration for PostgreSQL
        ├── index.ts                      # pg.Pool & Drizzle ORM client
        ├── repository.ts                 # PostgreSQL + Local JSON fallback repository & template auto-hide
        └── schema.ts                     # PostgreSQL relational schema (19 tables)
```

---

## Quick Start

### 1. Local Development (Node + Auto JSON Fallback or PostgreSQL)
```bash
npm install
npm run dev
```
Runs cleanly on `http://localhost:3000`.

### 2. Build for Production (Node / Docker / VPS)
```bash
npm run build
NODE_ENV=production APP_ENV=production LOCK_APP_ENV=true npm start
```

### 3. Deploy 100% on Cloudflare (Workers + D1 + R2)
See [`docs/11-cloudflare-d1-r2-hybrid.md`](./docs/11-cloudflare-d1-r2-hybrid.md) and [`DEPLOYMENT.md`](./DEPLOYMENT.md).
