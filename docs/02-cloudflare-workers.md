# 02 — Cloudflare Workers & `ORIGIN_URL` Production Guide

LensaStudio runs cleanly on **Cloudflare Workers + Static Assets** via [`wrangler.toml`](../wrangler.toml) and [`src/serverless/cloudflare-worker.ts`](../src/serverless/cloudflare-worker.ts).

---

## 1. How Cloudflare Workers Routing Works

Look at [`wrangler.toml`](../wrangler.toml):

```toml
name = "lensastudio"
main = "src/serverless/cloudflare-worker.ts"
compatibility_date = "2026-01-01"
compatibility_flags = ["nodejs_compat"]
workers_dev = true
preview_urls = true

[assets]
directory = "./dist"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = ["/api/*", "/sitemap.xml", "/robots.txt"]
```

- **Static & SPA Routes (`/`, `/studios`, `/dashboard`, `/blog/...`)**: Served directly from Cloudflare Assets `./dist` with `single-page-application` fallback (`index.html`).
- **Worker-First Routes (`/api/*`, `/sitemap.xml`, `/robots.txt`)**: Intercepted by `cloudflare-worker.ts` before asset fallback so API calls never return HTML instead of JSON.

---

## 2. Two Operating Modes on Cloudflare Workers

### Mode A: Standalone Edge Demo (Default — No `ORIGIN_URL`)
When `ORIGIN_URL` is **not set**, `cloudflare-worker.ts` activates its built-in V8-isolate **Edge API Fallback**:
- Loads full `INITIAL_SEED` merchants, packages, portfolio items, reviews, bookings, blog posts, and public API docs.
- Supports interactive **Quick Demo Login** across all RBAC roles (`demo_super_admin`, `demo_merchant`, `demo_staff_finance`, `demo_customer`, etc.).
- Supports **Dashboard Admin Actions** in isolate memory:
  - Creating bookings + generating **EMVCo Dynamic QRIS** + 1-click Sandbox confirmations (`POST /api/bookings`, `POST /api/qris/generate-custom`, `GET /api/invoices/export?format=csv`).
  - Updating Platform Branding & Settings (`PATCH /api/settings`), AI Feature Governance (`PATCH /api/governance/ai`), Blog Governance (`PATCH /api/governance/blog`), and KYC settings (`PATCH /api/governance/kyc`).
  - Creating Merchants, Packages, Portfolio items, Reviews, Support Tickets, Blog Articles, Billing Plans/Invoices, Public API Keys (`lsk_live_...`), and verifying Custom Domains via **Cloudflare DNS-over-HTTPS (`cloudflare-dns.com/dns-query`)**.
- **Important Caveat**: Worker isolate memory resets when Cloudflare recycles an isolate or across global PoPs. Edge mode is designed for previews, demos, and UI evaluation — not persistent production transactions.

### Why Environment Mode Switching Is Locked on Serverless Edge
Without `ORIGIN_URL`, there is **no PostgreSQL database** connected. Therefore:
- `environmentPolicy.serverlessEdgeFallback` is set to `true` and `envLocked` is `true`.
- In **Dashboard -> Platform Administration -> Infrastructure**, the interactive 4-tier switcher (`Demo / Dev / Staging / Production`) is replaced by a **Serverless Edge Locked** status panel with a quick upgrade tip.
- Calling `PATCH /api/environment` directly returns HTTP `403` JSON explaining how to connect `ORIGIN_URL`.

---

## 3. Deploying Standalone Edge Demo

### Via Cloudflare Dashboard (Git Integration)
1. Connect your repository in **Workers & Pages -> Create -> Workers**.
2. Set:
   - **Worker name**: `lensastudio` (matches `wrangler.toml`)
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler deploy`
3. Deploy. Your app will be live on `https://lensastudio.<your-subdomain>.workers.dev`.

### Via Wrangler CLI
```bash
npm install
npm run build
npx wrangler deploy
```

### Optional: Enable Real Gemini AI on Edge Demo
Add your Gemini key as a Cloudflare Secret so FAQ & Concierge routes call Gemini directly from the Edge Worker:
```bash
npx wrangler secret put GEMINI_API_KEY
```

---

## 4. Short Guide: Upgrading to Production (`ORIGIN_URL`)

Whenever you are ready to run LensaStudio in **real Production mode with PostgreSQL**, you do **not** need to leave Cloudflare Workers or rebuild your Worker code:

### Step 1: Deploy Your Node + PostgreSQL Backend Origin
Run `npm run build && npm start` on **Google Cloud Run**, a **VPS**, **Railway**, or **Render** with:
- `APP_ENV="production"`
- `LOCK_APP_ENV="true"`
- `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`
- `GEMINI_API_KEY`, `DRIVE_VAULT_SECRET`, and payment webhook secrets

Verify `https://your-origin.example.com/api/bootstrap` returns `"dbDriverActive": "postgresql"` and `"mode": "production"`.

### Step 2: Set `ORIGIN_URL` in Cloudflare Worker Variables & Secrets
- **Cloudflare Dashboard**:
  Go to **Workers & Pages -> `lensastudio` -> Settings -> Variables and Secrets -> + Add**, enter:
  - Name: `ORIGIN_URL`
  - Value: `https://your-origin.example.com` *(exact URL without trailing slash)*
  Click **Deploy / Save**.
- **Or via CLI**:
  ```bash
  npx wrangler secret put ORIGIN_URL
  # Paste: https://your-origin.example.com
  ```

### Result Immediately After Adding `ORIGIN_URL`
- `cloudflare-worker.ts` forwards `/api/*`, `/sitemap.xml`, and `/robots.txt` directly to `ORIGIN_URL` (preserving `X-Forwarded-Host`, cookies, and Authorization headers).
- Edge Demo fallback is bypassed, `serverlessEdgeFallback` becomes `false`, and real PostgreSQL persistence, live QRIS webhooks, Drive CDN uploads, and WHMCS PDF/ZIP generation take effect immediately.

---

## 5. Troubleshooting Cloudflare Workers

| Symptom | Cause & Solution |
| :--- | :--- |
| `Unexpected end of JSON input` | Ensure `run_worker_first = ["/api/*", "/sitemap.xml", "/robots.txt"]` is in `wrangler.toml` so `/api/*` never falls through to `index.html`. |
| `ORIGIN_URL` proxy returns `502` | Confirm your Node origin is reachable over HTTPS on port 443 and does not have a trailing slash in `ORIGIN_URL`. |
| Build fails on `vite.config.ts` | Uses `import.meta.dirname` (Node 20+). Set Node compatibility in Cloudflare build settings if using an older Node image (`NODE_VERSION = 20`). |
| Edge data resets after a few minutes | Normal isolate lifecycle when `ORIGIN_URL` is unset. Connect `ORIGIN_URL` + PostgreSQL for permanent storage. |
