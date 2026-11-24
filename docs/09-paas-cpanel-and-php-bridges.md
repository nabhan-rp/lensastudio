# 09 — PaaS (Railway, Render, Fly.io), cPanel Node.js & PHP Bridges

This guide covers managed PaaS container hosts, self-hosted panels (Coolify / Dokploy / cPanel), and optional PHP 8.2+ bridges.

---

## 1. Railway / Render / DigitalOcean App Platform

All three platforms natively support Node.js 20+ repos with managed PostgreSQL add-ons:

1. **Build Command**: `npm install && npm run build`
2. **Start Command**: `npm start` *(runs `node server.ts` on `process.env.PORT` or `3000`)*
3. **Health Check Path**: `/api/bootstrap`
4. **Required Environment Variables**:
   - `NODE_ENV=production`
   - `APP_ENV=production`
   - `LOCK_APP_ENV=true`
   - `APP_URL=https://your-app.up.railway.app`
   - `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` *(copy individual host/user/pass/dbname fields from your managed Postgres dashboard)*
   - `GEMINI_API_KEY`, `DRIVE_VAULT_SECRET`
5. *(Optional)* Copy the deployed HTTPS URL into Cloudflare Worker's `ORIGIN_URL` secret if you serve the frontend via `workers.dev`.

---

## 2. Fly.io Deployment

1. Install `flyctl` and run `fly launch --no-deploy`.
2. Use the production `Dockerfile` from [`03-server-and-containers.md`](./03-server-and-containers.md).
3. Ensure `internal_port = 3000` in `fly.toml` and attach Fly Postgres (or external Neon/Supabase):
   ```bash
   fly secrets set \
     APP_ENV=production \
     LOCK_APP_ENV=true \
     SQL_HOST=... \
     SQL_USER=... \
     SQL_PASSWORD=... \
     SQL_DB_NAME=... \
     GEMINI_API_KEY=... \
     DRIVE_VAULT_SECRET=...
   fly deploy
   ```

---

## 3. Coolify / Dokploy (Self-Hosted PaaS on VPS)

1. Point Coolify/Dokploy to your Git repository using **Dockerfile** or **Nixpacks**.
2. Expose port `3000` and enable **Auto HTTPS (Let's Encrypt)** via Traefik/Caddy.
3. Attach a Coolify PostgreSQL service on the same Docker network and populate `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`.
4. Note for **Custom Domains**: If studio tenants map their own domains (`studio.clientdomain.id`), use Caddy `on_demand_tls` pointing to `http://127.0.0.1:3000/api/domains/tls-verify` (see [`03-server-and-containers.md`](./03-server-and-containers.md)).

---

## 4. cPanel & Shared Hosting Guide

### Option A: cPanel with "Setup Node.js App" (Full Backend)
Can run LensaStudio directly **if your host provides Node.js v20+ and PostgreSQL**:
1. Build `./dist` locally (`npm run build`) or via SSH on the server.
2. In **cPanel -> Setup Node.js App**:
   - **Node.js Version**: `20.x` or `22.x`
   - **Application Mode**: `Production`
   - **Application Startup File**: `server.ts` *(or compiled entrypoint if Passenger restricts `.ts` — use `npx tsx server.ts` or Node 22 `--experimental-strip-types`)*
3. Add `SQL_*`, `APP_ENV=production`, `LOCK_APP_ENV=true`, `GEMINI_API_KEY` in the cPanel Environment Variables list and restart the app.

### Option B: Standard PHP-Only Shared Hosting
Standard PHP shared hosting **cannot** run `server.ts` or Drizzle PostgreSQL directly, so it **cannot** act as `ORIGIN_URL`. However, if you use a PHP host purely as an external webhook relay, LensaStudio ships 3 ready-to-use scripts inside [`php-bridges/`](../php-bridges):

| Template File | Rename To | Purpose & Environment Variables |
| :--- | :--- | :--- |
| `qris_gopay_webhook_php.txt` | `qris_gopay_webhook.php` | Verifies `X-QRIS-Signature` HMAC SHA-256 (`QRIS_WEBHOOK_SECRET`) and forwards verified payment payloads to `LENSASTUDIO_API_ORIGIN/api/webhooks/qris-gopay`. |
| `gemini_proxy_api_php.txt` | `gemini_proxy_api.php` | Server-side Gemini relay (`GEMINI_API_KEY`) for shared Apache/PHP-FPM environments calling Gemini models safely without exposing keys. |
| `smtp_whatsapp_relay_php.txt` | `smtp_whatsapp_relay.php` | Relays WhatsApp notifications to `WHATSAPP_API_ENDPOINT` (`WHATSAPP_API_TOKEN`) or dispatches SMTP fallback mail (`SMTP_FROM`). |

Rename the files on your PHP host, store secrets in server environment variables (`SetEnv` in `.htaccess` or PHP-FPM pool config), and never commit live secrets to the repository.
