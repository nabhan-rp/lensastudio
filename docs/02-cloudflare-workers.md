# 02 — Cloudflare Workers, D1+R2 Native & `ORIGIN_URL` Guide

LensaStudio runs flexibly on **Cloudflare Workers + Static Assets** via [`wrangler.toml`](../wrangler.toml) and [`src/serverless/cloudflare-worker.ts`](../src/serverless/cloudflare-worker.ts).

---

## 1. How Cloudflare Workers Routing Works

In [`wrangler.toml`](../wrangler.toml):
- **Static & SPA Routes (`/`, `/studios`, `/dashboard`, `/blog/...`)**: Served directly from Cloudflare Assets `./dist` with `single-page-application` fallback (`index.html`).
- **Worker-First Routes (`/api/*`, `/sitemap.xml`, `/robots.txt`)**: Intercepted by `cloudflare-worker.ts` before asset fallback so API calls always return JSON.

---

## 2. Three Operating Modes on Cloudflare Workers

### Mode A: 100% Cloudflare Persistent Mode (Workers + D1 + R2 + Cron)
Zero external backend server required. When you bind a **Cloudflare D1 (`DB`)** database and **Cloudflare R2 (`R2_BUCKET`)** bucket in `wrangler.toml`:
- `dbDriverActive` upgrades to **`cloudflare_d1`** (`serverlessEdgeFallback: false`).
- All CRUD operations (Merchants, Bookings, QRIS payments, Blog, Tickets, KYC, Custom Domains, Settings) persist permanently across isolates in SQLite D1.
- Portfolio & media uploads (`POST /api/storage/upload`) write directly to **`env.R2_BUCKET`** and serve cached via `/api/cdn/media/:key`.
- Runtime Environment switching (`Demo / Dev / Staging / Production`) unlocks in **Admin -> Infrastructure**.
- Cron Triggers (`scheduled()`) automatically sweep pending QRIS bookings every 15 minutes.

See full step-by-step setup in **[Guide 11 — 100% Cloudflare D1 + R2 & Hybrid Drivers](./11-cloudflare-d1-r2-hybrid.md)**.

### Mode B: Standalone Zero-Config Edge Demo (No `DB` and No `ORIGIN_URL`)
If neither `DB` nor `ORIGIN_URL` is configured, `cloudflare-worker.ts` activates its built-in V8-isolate **Edge API Fallback** (`dbDriverActive: "edge_memory"`):
- Loads full `INITIAL_SEED` sample marketplace data, QRIS generator, billing, KYC providers, Blog, Tickets, and DoH Custom Domain checks.
- **Environment Mode Switcher Is Locked (`envLocked: true`)**: Prevents accidental switching to `production` without a persistent database. Calling `PATCH /api/environment` returns HTTP `403`.

### Mode C: External Origin Proxy (`ORIGIN_URL`)
When `ORIGIN_URL` is set (Cloudflare Dashboard -> Settings -> Variables and Secrets, or `npx wrangler secret put ORIGIN_URL`), `cloudflare-worker.ts` transparently forwards `/api/*`, `/sitemap.xml`, and `/robots.txt` to your external Node/PostgreSQL server (Cloud Run, Railway, Render, VPS, or Cloudflare Containers).

---

## 3. Deploying & Verifying on Cloudflare

```bash
npm install
npm run build
npx wrangler deploy
```

### Optional Secrets & Variables
```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put DRIVE_VAULT_SECRET
# Optional S3/MinIO or R2 S3-API credentials if not using native R2_BUCKET binding:
npx wrangler secret put S3_ACCESS_KEY_ID
npx wrangler secret put S3_SECRET_ACCESS_KEY
```

Check live Worker status anytime at `GET /api/system/capabilities`.

---

## 4. Troubleshooting Cloudflare Workers

| Symptom | Cause & Solution |
| :--- | :--- |
| `Unexpected end of JSON input` | Ensure `run_worker_first = ["/api/*", "/sitemap.xml", "/robots.txt"]` is in `wrangler.toml`. |
| `ORIGIN_URL` proxy returns `502` | Confirm your Node origin is reachable over HTTPS and `ORIGIN_URL` has no trailing slash. |
| Edge data resets on cold start | Worker is in `edge_memory` demo mode. Bind `DB` (`D1`) in `wrangler.toml` or set `ORIGIN_URL`. |
| Real Google SSO returns 401 on Worker | Confirm `FIREBASE_PROJECT_ID` (defaults to `firebase-applet-config.json`) matches your Firebase web client app. |
