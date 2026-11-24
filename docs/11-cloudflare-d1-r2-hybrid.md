# 11 — 100% Cloudflare Native (D1 + R2 + Cron) & Hybrid Multi-Driver Guide

LensaStudio runs either **100% natively inside Cloudflare's edge network** (zero external VPS, Cloud Run, or PostgreSQL server required) OR **self-hosted on any Node.js / Docker / VPS / PaaS environment** with plug-and-play database and storage drivers.

---

## 1. 100% Cloudflare Native Architecture

```
Browser (React 19 SPA)
  └── Cloudflare Workers (`src/serverless/cloudflare-worker.ts`)
        ├── Static SPA (`./dist` via `[assets]`)
        ├── Auth: WebCrypto RS256 Firebase JWT + Demo Simulator (demo/dev only)
        ├── Database: Cloudflare D1 (`env.DB`, SQLite serverless via `migrations/d1/0001_init.sql`)
        ├── Object Storage: Cloudflare R2 (`env.R2_BUCKET`) + Edge Cache (`caches.default`)
        ├── AI: Gemini / Gemma 4 (`GEMINI_API_KEY` Worker Secret)
        └── Scheduled Cron (`[triggers] crons`): Automated QRIS Payment Reminder sweeps
```

### Step-by-Step Setup (Zero External Origin Required)

1. **Create D1 Database & Apply Schema Migration**
   ```bash
   npx wrangler d1 create lensastudio-db
   # Copy the returned database_id into wrangler.toml
   npx wrangler d1 execute lensastudio-db --remote --file=migrations/d1/0001_init.sql
   ```

2. **Create Cloudflare R2 Media Bucket**
   ```bash
   npx wrangler r2 bucket create lensastudio-media
   ```

3. **Enable Bindings & Cron Triggers in `wrangler.toml`**
   Uncomment the `[[d1_databases]]`, `[[r2_buckets]]`, and `[triggers]` blocks in `wrangler.toml`:
   ```toml
   [[d1_databases]]
   binding = "DB"
   database_name = "lensastudio-db"
   database_id = "YOUR_D1_DATABASE_ID"
   migrations_dir = "migrations/d1"

   [[r2_buckets]]
   binding = "R2_BUCKET"
   bucket_name = "lensastudio-media"

   [triggers]
   crons = ["*/15 * * * *"]
   ```

4. **Set Worker Secrets (Optional but Recommended)**
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put DRIVE_VAULT_SECRET
   npx wrangler secret put FIREBASE_PROJECT_ID   # Defaults to firebase-applet-config.json projectId
   ```

5. **Build & Deploy**
   ```bash
   npm run build
   npx wrangler deploy
   ```

6. **Verify Capabilities & Unlock Staging/Production Modes**
   Visit `GET /api/system/capabilities`. You will see:
   - `"deploymentPosture": "cloudflare_d1_r2"`
   - `"activeDbEngine": "cloudflare_d1"`
   - `"activeStorageEngine": "cloudflare_r2"`
   - `"canSwitchEnvironmentMode": true` (unless `LOCK_APP_ENV="true"`)

---

## 2. Three Ways to Switch DB, Storage & Deployment Mode

LensaStudio resolves active drivers automatically using deterministic precedence:

1. **Dashboard Admin UI** *(highest priority for explicit driver overrides)*
   - Navigate to **Dashboard → Platform Administration → Infrastructure** (`PATCH /api/settings`) to pick **Active DB Driver**, **Serverless Target**, and **Primary Delivery Storage Driver**, or switch **Runtime Environment Mode** (`Demo / Development / Staging / Production`).
   - Use **Drive CDN & Hybrid Object Storage** to upload assets directly to R2 / S3 / MinIO / Local Disk and copy `/api/cdn/media/:key` links.
2. **Environment Variables & Worker Secrets**
   - `DB_DRIVER`: `auto` | `postgresql` | `cloudflare_d1` | `json_fallback` | `edge_memory`
   - `STORAGE_DRIVER`: `auto` | `cloudflare_r2` | `s3_minio` | `google_drive` | `local_disk`
   - `ORIGIN_URL`: Optional proxy upstream URL (Node + PostgreSQL server)
   - `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`: Enables S3 / MinIO / Cloudflare R2 S3-API via pure WebCrypto AWS SigV4 (zero AWS SDK bloat).
   - `LOCAL_STORAGE_DIR`: Defaults to `data/uploads` on self-hosted Node.
3. **Declarative Config File (`lensastudio.config.json`)**
   ```json
   {
     "deployment": { "target": "auto", "defaultMode": "demo" },
     "database": { "driver": "auto", "fallbackDriver": "json_fallback" },
     "storage": {
       "driver": "auto",
       "localUploadDir": "data/uploads",
       "localBackupDir": "data/backups"
     }
   }
   ```

---

## 3. Hybrid Object Storage API (`/api/storage/*` & `/api/cdn/media/:key`)

| Endpoint | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/system/capabilities` | Public | Inspect active runtime posture, DB engine, storage engine, bindings & Cron status (no secrets exposed). |
| `GET /api/storage/status` | Public | Returns active & available storage drivers (`cloudflare_r2`, `s3_minio`, `google_drive`, `local_disk`). |
| `GET /api/storage/files` | Bearer | Lists uploaded objects from D1 `storage_objects` / R2 bucket / S3 prefix / Local Disk `.meta.json`. |
| `POST /api/storage/upload` | Bearer | Uploads asset (`fileName`, `mimeType`, `contentBase64`, optional `driver`, `merchantId`, `bookingId`) up to 15 MB. |
| `DELETE /api/storage/files/:key` | Admin | Deletes object from active storage backend, removes D1 index, and purges Cloudflare Edge Cache. |
| `GET /api/cdn/media/:key` | Public | Streams public media bytes with `Cache-Control: public, max-age=31536000, immutable` backed by `caches.default` on Edge (blocks `kyc-priv-` / private files with `403`). |
| `GET /api/storage/private/:key` / `/api/kyc/:id/attachment` | Owner or KYC Reviewer | Serves private e-KYC documents (`visibility: "private"`) after verifying Bearer token + ownership or `canReviewKyc`. |
| `GET/POST /api/storage/backups` & `/:key/download\|restore` | Admin | Lists, creates, decrypts, restores, and deletes AES-256-GCM encrypted DB snapshots (`BACKUP_ENCRYPTION_KEY`) across R2, S3/MinIO, and `data/backups`. |

---

## 4. Security & Isolation Guarantees

- **Strict Path Confinement on Local Disk**: All self-hosted `local_disk` media (`data/uploads`) and encrypted backup writes/reads (`data/backups`) sanitize keys via `sanitizeStorageKey()` and enforce canonical `path.resolve()` + trailing `path.sep` prefix verification to prevent path traversal.
- **RS256 JWT Cryptographic Verification on Edge**: In `staging` and `production` on Cloudflare Workers, demo tokens (`demo_v1.*`) are strictly blocked (`403`), and Google SSO tokens are verified cryptographically against Google's JWK public keys via WebCrypto `RSASSA-PKCS1-v1_5`.
- **Parameterized D1 Queries**: All Cloudflare D1 operations strictly use `.prepare(...).bind(...)` placeholders inside atomic `db.batch()` transactions.
- **No Secret Leakage**: `SQL_*`, `S3_SECRET_ACCESS_KEY`, `DRIVE_VAULT_SECRET`, `BACKUP_ENCRYPTION_KEY`, and `GEMINI_API_KEY` are never serialized to client bundles or `/api/system/capabilities`.
