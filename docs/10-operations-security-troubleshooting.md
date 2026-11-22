# 10 — Operations, Security Checklist, Cron Jobs & Troubleshooting

Complete production operations reference for maintaining LensaStudio safely in live environments.

---

## 1. Master Environment Variables Reference

| Variable | Scope | Required In Prod? | Purpose |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Node Server | **Yes (`production`)** | Disables Vite dev middleware and serves prebuilt `./dist`. |
| `APP_ENV` | Node / Worker | **Yes (`production`)** | Enforces strict SQL, live payment verification, disables Demo Simulator. |
| `LOCK_APP_ENV` | Node Server | **Recommended (`true`)** | Locks UI Environment Switcher so admins cannot downgrade live prod to demo. |
| `APP_URL` | Node Server | **Yes** | Public HTTPS base URL used in `/sitemap.xml`, `/robots.txt`, and invoice links. |
| `PORT` | Node Server | No (default `3000`) | HTTP listen port (`3000` in dev/AI Studio, dynamic on PaaS). |
| `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` | Node Server | **Yes** | PostgreSQL / Cloud SQL connection pool credentials (`src/db/index.ts`). |
| `GEMINI_API_KEY` | Node / Worker | Recommended | Enables AI Concierge, Moodboard, Venue Scout, and Gemma 4 FAQ. |
| `DRIVE_VAULT_SECRET` | Node Server | **Yes (if using Drive CDN)** | 32+ char seed for AES-256-GCM encryption of Google Drive CDN credentials. |
| `PAYMENT_WEBHOOK_SECRET` | Node Server | Conditional | HMAC SHA-256 secret for custom QRIS / GoBiz webhook verification. |
| `MIDTRANS_SERVER_KEY` | Node Server | Conditional | Validates Midtrans `SHA-512` `signature_key` callbacks. |
| `XENDIT_SECRET_KEY` | Node Server | Conditional | Validates Xendit `x-callback-token` webhook headers. |
| `STRIPE_SECRET_KEY` | Node Server | Conditional | Stripe payment integration key. |
| `WHATSAPP_API_ENDPOINT` | Node Server | Optional | External WhatsApp gateway webhook (Fonnte/Wablas/Starsender/Baileys/WABA). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Node Server | Optional | Outbound SMTP credentials for invoices & payment reminders. |
| `KYC_DEFAULT_PROVIDER`, `KYC_WEBHOOK_SECRET`, `VERIHUBS_*`, `VIDA_*`, `SUMSUB_*`, `PERSONA_API_KEY`, `STRIPE_IDENTITY_WEBHOOK_SECRET` | Node Server | Optional | Automated external e-KYC studio verification providers & callback verification. |
| `CUSTOM_DOMAIN_CNAME_TARGET`, `CUSTOM_DOMAIN_A_RECORD`, `CUSTOM_DOMAIN_AAAA_RECORD` | Node Server | Optional | DNS target values displayed to tenants in Dashboard -> Custom Domains. |
| `ORIGIN_URL` | Cloudflare Worker | Conditional | Upgrades Cloudflare Worker from Edge Demo to full transparent Node+SQL proxy. |

---

## 2. Security & Hardening Checklist

1. **Rotate Default Vault & Webhook Secrets** before onboarding real merchants:
   ```bash
   openssl rand -hex 32
   ```
   Use unique random strings for `DRIVE_VAULT_SECRET`, `PAYMENT_WEBHOOK_SECRET`, and `KYC_WEBHOOK_SECRET`.
2. **Never Expose Secrets to Vite Client**: Only `VITE_*` variables are bundled into browser JavaScript. Keep all database, Gemini, Drive Vault, and payment keys strictly on the server or Cloudflare Worker Secrets.
3. **Verify Production Lock**: Call `GET /api/bootstrap` and verify:
   - `"mode": "production"`
   - `"envLocked": true`
   - `"allowPaymentSimulation": false`
   - `"requireStrictSql": true`
   - `"dbDriverActive": "postgresql"`
4. **Enforce 2FA for Super Admins & Finance Staff**: Enable RFC 6238 TOTP (`POST /api/auth/2fa/setup`) for all privileged staff accounts.
5. **Audit `Payment Verification Logs` & `Audit Logs`** periodically inside Dashboard -> Platform Administration.

---

## 3. External Cron Jobs (For Serverless / Sleeping Containers)

If running on **Vercel**, **Netlify**, **AWS Lambda**, or **Cloudflare Containers** (`sleepAfter` enabled), schedule an external cron (GitHub Actions, Cloudflare Cron Triggers, or Cloud Scheduler) every 30–60 minutes:

```bash
curl -X POST https://your-domain.com/api/workers/payment-reminders/run \
  -H "Content-Type: application/json"
```

---

## 4. Backup & Disaster Recovery

### Database Backup (`pg_dump`)
```bash
pg_dump -h "$SQL_HOST" -U "$SQL_USER" -d "$SQL_DB_NAME" -F c -f "lensastudio_$(date +%F).dump"
```

### Restore Database
```bash
pg_restore -h "$SQL_HOST" -U "$SQL_USER" -d "$SQL_DB_NAME" --clean --if-exists "lensastudio_2026-01-01.dump"
```

### Platform JSON Snapshot Backup
Super Admins can also trigger application-level snapshots via **Dashboard -> Backup & Restore** (`GET /api/backup`, `POST /api/backup/restore`) or sync encrypted snapshots to Google Drive `appDataFolder`.

---

## 5. Troubleshooting Matrix

| Issue | Root Cause | Resolution |
| :--- | :--- | :--- |
| **`Unexpected end of JSON input` on Cloudflare Workers** | `/api/*` fell through to static SPA `index.html` or Worker had no Edge fallback. | Confirm `run_worker_first = ["/api/*", "/sitemap.xml", "/robots.txt"]` in `wrangler.toml` and deploy updated `cloudflare-worker.ts`. |
| **HTTP `503 StrictSqlUnavailableError` in Production** | `APP_ENV=production` cannot connect to PostgreSQL (`SQL_HOST` unreachable or wrong credentials). | Verify PostgreSQL firewall/SSL, test `SQL_*` credentials, and restart Node server. |
| **`Environment Mode switching is locked on Serverless Edge Demo`** | Expected safety guardrail when Cloudflare Worker runs without `ORIGIN_URL`. | Deploy Node + PostgreSQL origin and add `ORIGIN_URL` to Worker Variables & Secrets. |
| **Custom Domain SSL fails ACME challenge** | DNS `A`/`CNAME` has not propagated or proxy CDN intercepts `/.well-known/acme-challenge`. | Run **Verify DNS & SSL** in Dashboard -> Custom Domains; verify `CNAME`/`A` target matches `CUSTOM_DOMAIN_*`. |
| **Dynamic QRIS expires too quickly for manual review** | Default `qrisExpiryMinutes` is `15` minutes. | Increase `qrisExpiryMinutes` in **Dashboard -> Finance & Billing** or `PATCH /api/settings`. |
| **Demo Quick Login returns HTTP `403`** | Expected security protection when `APP_ENV` is `staging` or `production`. | Sign in using Google SSO or real registered user credentials in staging/production. |
