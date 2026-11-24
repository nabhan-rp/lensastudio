# 10 — Operations, Security Checklist, Cron Jobs & Troubleshooting

Complete production operations reference for maintaining LensaStudio safely across Node, PostgreSQL, S3/MinIO, and Cloudflare D1 + R2 environments.

---

## 1. Master Environment Variables Reference

| Variable | Scope | Required In Prod? | Purpose |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Node Server | **Yes (`production`)** | Disables Vite dev middleware and serves prebuilt `./dist`. |
| `APP_ENV` | Node / Worker | **Yes (`production`)** | Enforces strict DB mode, live payment checks, and blocks `demo_v1.*` tokens. |
| `LOCK_APP_ENV` | Node / Worker | **Recommended (`true`)** | Locks UI Environment Switcher so admins cannot downgrade live prod to demo. |
| `DB_DRIVER` | Node / Worker | No (default `auto`) | Selects DB adapter: `auto \| postgresql \| cloudflare_d1 \| json_fallback \| edge_memory`. |
| `STORAGE_DRIVER` | Node / Worker | No (default `auto`) | Selects upload driver: `auto \| cloudflare_r2 \| s3_minio \| google_drive \| local_disk`. |
| `LOCAL_STORAGE_DIR` / `LOCAL_BACKUP_DIR` | Node Server | No (`data/uploads`, `data/backups`) | Path-confined directories for local disk storage uploads & snapshots. |
| `APP_URL` | Node Server | **Yes** | Public HTTPS base URL used in `/sitemap.xml`, `/robots.txt`, and invoice links. |
| `PORT` | Node Server | No (default `3000`) | HTTP listen port (`3000` in dev/AI Studio, dynamic on PaaS). |
| `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `DATABASE_URL` | Node Server | **Yes (Node Prod)** | PostgreSQL / Cloud SQL connection pool credentials (`src/db/index.ts`). |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Node / Worker | Conditional | Credentials for AWS S3, MinIO, Wasabi, or Cloudflare R2 S3-API (WebCrypto SigV4). |
| `CDN_BASE_URL` | Node / Worker | Optional | Custom public CDN domain prefix for uploaded media objects. |
| `FIREBASE_PROJECT_ID` | Node / Worker | Optional | Overrides `firebase-applet-config.json` `projectId` for Edge RS256 token verification. |
| `GEMINI_API_KEY` | Node / Worker | Recommended | Enables AI Concierge, Moodboard, Venue Scout, and Gemma 4 FAQ. |
| `DRIVE_VAULT_SECRET` | Node / Worker | **Yes (if using Drive Vault)** | 32+ char seed for AES-256-GCM encryption of Google Drive CDN credentials. |
| `PAYMENT_WEBHOOK_SECRET`, `MIDTRANS_SERVER_KEY`, `XENDIT_SECRET_KEY`, `STRIPE_SECRET_KEY` | Node Server | Conditional | Webhook signature verification and payment settlement gateways. |
| `KYC_DEFAULT_PROVIDER`, `KYC_WEBHOOK_SECRET`, `VERIHUBS_*`, `VIDA_*`, `SUMSUB_*`, `PERSONA_API_KEY` | Node Server | Optional | External e-KYC verification providers & webhook authentication. |
| `CUSTOM_DOMAIN_CNAME_TARGET`, `CUSTOM_DOMAIN_A_RECORD`, `CUSTOM_DOMAIN_AAAA_RECORD` | Node / Worker | Optional | DNS target values displayed to tenants in Dashboard -> Custom Domains. |
| `ORIGIN_URL` | Cloudflare Worker | Conditional | Proxies Worker `/api/*` to external Node+PostgreSQL origin instead of built-in D1/Edge handler. |

---

## 2. Security & Hardening Checklist

1. **Rotate Default Vault & Webhook Secrets** before onboarding real merchants:
   ```bash
   openssl rand -hex 32
   ```
   Use unique random strings for `DRIVE_VAULT_SECRET`, `PAYMENT_WEBHOOK_SECRET`, and `KYC_WEBHOOK_SECRET`.
2. **Never Expose Secrets to Vite Client**: Only `VITE_*` variables are bundled into browser JavaScript. Inspect `GET /api/system/capabilities` — it exposes boolean availability flags only, never keys or passwords.
3. **Verify Production Lock**: Call `GET /api/bootstrap` or `GET /api/system/capabilities` and verify:
   - `"mode": "production"` & `"envLocked": true`
   - `"allowPaymentSimulation": false`
   - `"activeDbEngine": "postgresql"` (Node) or `"cloudflare_d1"` (Edge)
4. **Enforce 2FA for Super Admins & Finance Staff**: Enable RFC 6238 TOTP (`POST /api/auth/2fa/setup`).
5. **Confirm Edge Auth Verification**: In `staging`/`production`, Worker `resolveEdgeActor()` rejects `demo_v1.*` tokens (`HTTP 403`) and verifies Firebase JWTs via RS256 Google JWKs (`iss`, `aud`, `exp`).

---

## 3. Cron Jobs (Cloudflare Workers Native + External Cron)

- **100% Cloudflare Workers**: Uncomment `[triggers]` `crons = ["*/15 * * * *"]` in `wrangler.toml`. The exported `scheduled()` handler sweeps pending QRIS bookings and updates `edge_kv_meta.lastCronSweepAt` in D1.
- **Vercel / Netlify / Sleeping Containers**: Schedule an external cron every 30–60 minutes:
  ```bash
  curl -X POST https://your-domain.com/api/workers/payment-reminders/run \
    -H "Content-Type: application/json"
  ```

---

## 4. Backup & Disaster Recovery

### PostgreSQL (`pg_dump` / `pg_restore`)
```bash
pg_dump -h "$SQL_HOST" -U "$SQL_USER" -d "$SQL_DB_NAME" -F c -f "lensastudio_$(date +%F).dump"
pg_restore -h "$SQL_HOST" -U "$SQL_USER" -d "$SQL_DB_NAME" --clean --if-exists "lensastudio_2026-01-01.dump"
```

### Cloudflare D1 Export
```bash
npx wrangler d1 export lensastudio-db --remote --output=lensastudio-d1-backup.sql
```

### Platform JSON Snapshot Backup
Super Admins can also trigger application-level snapshots via **Dashboard -> Backup & Restore** (`GET /api/backup`, `POST /api/backup/restore`) or sync encrypted snapshots to Google Drive `appDataFolder`.

---

## 5. Troubleshooting Matrix

| Issue | Root Cause | Resolution |
| :--- | :--- | :--- |
| **`Unexpected end of JSON input` on Cloudflare Workers** | `/api/*` fell through to static SPA `index.html`. | Confirm `run_worker_first = ["/api/*", "/sitemap.xml", "/robots.txt"]` in `wrangler.toml` and redeploy. |
| **HTTP `503 StrictSqlUnavailableError` in Production** | `APP_ENV=production` cannot connect to PostgreSQL (`SQL_HOST` unreachable). | Verify Postgres firewall/SSL, test `SQL_*` credentials, or run 100% Cloudflare D1 mode. |
| **`Environment Mode switching is locked on Serverless Edge`** | Worker running in `edge_memory` demo without `DB` binding or `ORIGIN_URL`. | Either bind `DB` (`[[d1_databases]]` in `wrangler.toml`) for 100% Cloudflare mode OR set `ORIGIN_URL`. |
| **Upload succeeds locally but fails on MinIO/R2 S3-API** | Missing `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` or invalid endpoint URL scheme. | Ensure `S3_ENDPOINT` begins with `https://` or `http://`, bucket exists, and keys have PutObject permission. |
| **Demo Quick Login returns HTTP `403`** | Expected security protection when `APP_ENV` is `staging` or `production`. | Sign in using real Google SSO credentials (`RS256` Firebase ID token). |
