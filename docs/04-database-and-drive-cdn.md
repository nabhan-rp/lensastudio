# 04 — PostgreSQL, JSON Fallback & Google Drive CDN Vault

LensaStudio uses Drizzle ORM (`src/db/schema.ts`) over PostgreSQL (`pg`) with strict production safety rules, per-section Template Auto-Hide, and an AES-256-GCM encrypted Google Drive CDN Vault.

---

## 1. Environment Modes & Database Behavior

Managed via [`src/lib/env-policy.ts`](../src/lib/env-policy.ts) and [`src/db/repository.ts`](../src/db/repository.ts):

| Mode (`APP_ENV`) | DB Driver Fallback | `StrictSqlUnavailableError` (HTTP 503) | Auto-Seed Demo Data | Admin RBAC |
| :--- | :--- | :--- | :--- | :--- |
| `demo` | Allowed (JSON / Edge isolate) | Disabled | Enabled | Relaxed for demo testers |
| `development` | Allowed | Disabled | Enabled | Relaxed for local dev |
| `staging` | Allowed | Disabled | Enabled | **Strict** |
| `production` | **Disabled (`requireStrictSql: true`)** | **Enforced if PostgreSQL is down** | **Disabled** | **Strict** |

To prevent accidental UI downgrades in live deployments, set `LOCK_APP_ENV="true"` alongside `APP_ENV="production"`.

---

## 2. Template Auto-Hide Mode (`templateVisibility`)

LensaStudio can cleanly strip sample seed cards in production without requiring a database wipe:
- **`auto` (Recommended)**: Once real non-demo data exists in a section (e.g., real Merchants, Packages, Portfolio items, or Blog posts), demo/template seed items for that specific section automatically hide while empty sections still show helpful samples until populated.
- **`always_show`**: Always renders seed templates alongside live records (ideal for showcasing a full marketplace in demos).
- **`always_hide`**: Strictly hides all seed templates across every page.

Configure this in **Dashboard -> Platform Administration -> Platform Settings** (`PATCH /api/settings`).

---

## 3. Google Drive CDN Vault (Isolated Storage Account)

LensaStudio strictly separates:
1. **Your Personal Login Account** (e.g., `akunsaya@gmail.com` via Google SSO) — used only for authentication and personal optional Calendar/Drive backups.
2. **Your Dedicated CDN Storage Account** (e.g., `cdnsaya@gmail.com`) — used solely for public studio/portfolio image hosting and CDN delivery.

### How Encryption Works (`src/lib/encrypted-vault.ts`)
- Credentials (Google **Service Account JSON** or **OAuth2 Client ID / Secret / Refresh Token**) are encrypted on the backend using **AES-256-GCM** with an `scrypt`-derived 32-byte key seeded by `DRIVE_VAULT_SECRET`.
- Private keys and tokens are **never** serialized back in `/api/bootstrap` or any public endpoint; clients receive only masked public status (`linked: true`, `linkedCdnEmail`, `authMode`).

### Linking the Dedicated CDN Vault
1. Open **Dashboard -> Admin -> Drive CDN & Storage**.
2. Choose **Service Account JSON** *(recommended for server automation)* or **OAuth2 Refresh Token**.
3. Provide your target Google Drive Folder ID (optional root folder) and paste credentials.
4. Click **Save & Encrypt CDN Vault** (`POST /api/drive/cdn-auth`).
5. Click **Verify Connection & Test Upload** to confirm write/public-read access.

---

## 4. Platform Backup & Restore Snapshots

Platform administrators can export/import snapshots (`GET /api/backup`, `POST /api/backup/restore`) or sync backups directly to:
- **Google Drive Private `appDataFolder`** (hidden from casual Drive browsing)
- **Visible Open Drive Folder** (`LensaStudio Backups`)
