# 04 — Multi-Database, Multi-Storage & Google Drive CDN Vault

LensaStudio supports swappable database engines (`DB_DRIVER`), swappable media storage drivers (`STORAGE_DRIVER`), per-section Template Auto-Hide, and an AES-256-GCM encrypted Google Drive CDN Vault.

---

## 1. Hybrid Database Engines (`DB_DRIVER`)

| Engine | Configured Via | Runtime Behavior |
| :--- | :--- | :--- |
| **`cloudflare_d1`** | `[[d1_databases]]` (`DB` binding in `wrangler.toml`) | Full persistent serverless SQLite at Cloudflare Edge (`migrations/d1/0001_init.sql`). Parameterized `db.batch()` sync & `storage_objects` metadata table. |
| **`postgresql`** | `SQL_*` / `DATABASE_URL` env vars | Primary Node.js engine using `pg.Pool` + Drizzle ORM (`src/db/schema.ts`). |
| **`json_fallback`** | `DB_DRIVER="json_fallback"` or automatic fallback outside `production` | Persists locally to `.data/lensastudio-store.json` for zero-setup development & single-node evaluation. |
| **`edge_memory`** | Worker without `DB` or `ORIGIN_URL` | Ephemeral V8 isolate seed state (`envLocked: true`) for live public demos. |

---

## 2. Environment Modes & Database Enforcement

Managed via [`src/lib/env-policy.ts`](../src/lib/env-policy.ts), [`src/db/repository.ts`](../src/db/repository.ts), and `cloudflare-worker.ts`:

| Mode (`APP_ENV`) | Fallback Behavior | `StrictSqlUnavailableError` (HTTP 503) | Auto-Seed Demo Data | Admin RBAC & Demo Tokens |
| :--- | :--- | :--- | :--- | :--- |
| `demo` | Allowed (JSON / Edge isolate) | Disabled | Enabled | Demo tokens allowed; relaxed RBAC |
| `development` | Allowed | Disabled | Enabled | Demo tokens + Dev Diagnostics active |
| `staging` | Allowed | Disabled | Enabled | **Strict RBAC (`demo_v1.*` rejected 403)** |
| `production` | **Disabled (`requireStrictSql: true`)** | **Enforced if PostgreSQL is down** | **Disabled** | **Strict RBAC (`demo_v1.*` rejected 403)** |

To prevent accidental UI downgrades in live deployments, set `LOCK_APP_ENV="true"` alongside `APP_ENV="production"`.

---

## 3. Multi-Driver Object Storage (`/api/storage/*`)

Configure storage driver precedence across **Admin UI -> Infrastructure / Drive CDN & Storage**, **Environment Variables (`STORAGE_DRIVER`, `S3_*`, `LOCAL_STORAGE_DIR`)**, or **`lensastudio.config.json`**:

1. **Cloudflare R2**: Uses native `env.R2_BUCKET` binding on Workers or WebCrypto AWS SigV4 over `S3_ENDPOINT` on Node.
2. **AWS S3 / MinIO / Wasabi (`s3_minio`)**: Standard S3 PUT/GET/DELETE/LIST v2 signed with WebCrypto SigV4 (`src/serverless/edge-crypto.ts`). Works identically on Node and Workers.
3. **Confined Local Disk (`local_disk`)**: Self-hosted Node filesystem storage inside `data/uploads/` (guarded with `path.resolve` + trailing separator confinement to block path traversal).
4. **Google Drive CDN Vault (`google_drive`)**: Stores media assets on an isolated Google Drive account.

All public R2, S3/MinIO, and Local Disk uploads are served through `/api/cdn/media/:key` with immutable Edge caching. Private e-KYC attachments (`scope: "kyc_attachment"`, `visibility: "private"`) are stored with `kyc-priv-` prefix, blocked (`HTTP 403`) from `/api/cdn/media/:key`, and served solely via RBAC-checked `/api/storage/private/:key` and `/api/kyc/:id/attachment`.

Multi-driver AES-256-GCM encrypted backup snapshots (`BACKUP_ENCRYPTION_KEY` / `DRIVE_VAULT_SECRET`) are managed via `/api/storage/backups` across Cloudflare R2 (`backups/`), S3/MinIO (`backups/`), and confined Local Disk (`data/backups/*.lsbk.json`).

---

## 4. Template Auto-Hide Mode (`templateVisibility`)

- **`auto` (Recommended)**: Automatically hides seeded sample cards per collection once real data exists while keeping empty sections populated.
- **`always_show`**: Always displays seeded templates alongside real data.
- **`always_hide`**: Strictly hides all seed templates across every page.

---

## 5. Google Drive CDN Vault (Isolated Storage Account)

LensaStudio strictly separates:
1. **Personal Login SSO** (e.g., `akunsaya@gmail.com`) — authentication only.
2. **Dedicated CDN Storage Account** (e.g., `cdnsaya@gmail.com`) — public portfolio hosting and backups.

### Encryption & Security
- Node server encrypts Service Account JSON and OAuth2 Refresh Tokens using **AES-256-GCM** (`scrypt` key seeded by `DRIVE_VAULT_SECRET`).
- Edge Worker supports **WebCrypto PBKDF2 + AES-256-GCM** (`src/serverless/edge-crypto.ts`).
- Secrets are never serialized back in `/api/bootstrap`; clients only inspect `cdnVaultStatus`.
