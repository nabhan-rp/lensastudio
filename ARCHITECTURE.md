# LensaStudio Architecture Guide

## 1. Multi-Tenant SaaS vs. Single-Merchant Isolation
Every relational collection (`packages`, `portfolio_items`, `bookings`, `payments`, `reviews`) carries a mandatory `merchant_id` foreign key referencing `merchants.id`:
- **`saas_multi` mode**: Public storefronts aggregate all active studios with studio-level filtering, split commission calculation (`commissionRateBps`), and cross-merchant Super Admin reporting.
- **`single_merchant` mode**: Pins the storefront, hero copy, portfolio, and booking checkout to `platform_settings.primary_merchant_id`.

---

## 2. Hybrid Database & Serverless Runtime Architecture
LensaStudio decouples application business logic from a single runtime/database vendor:
- **Cloudflare Workers + D1 (`src/serverless/cloudflare-worker.ts`, `src/serverless/d1-store.ts`)**: Runs natively inside V8 isolates using Cloudflare D1 SQLite (`migrations/d1/0001_init.sql`) with strictly parameterized SQL batches (`db.prepare(...).bind(...)`) and Cron Triggers (`scheduled()`).
- **Node.js + Drizzle PostgreSQL (`src/db/index.ts`, `src/db/repository.ts`, `src/db/schema.ts`)**: Full-stack Express SSR & API using `pg.Pool` for Cloud SQL, Neon, Supabase, RDS, or self-hosted Postgres, with automatic JSON fallback (`.data/lensastudio-store.json`) outside strict `production`.
- **Stateless Edge Demo Fallback**: Runs completely zero-config on `workers.dev` without `DB` or `ORIGIN_URL` (with environment switching safely locked until persistent D1 or `ORIGIN_URL` is connected).
- **Live Introspection (`/api/system/capabilities`)**: Reports active runtime posture, active DB engine, active storage driver, configuration precedence (`admin_ui` -> `env` -> `lensastudio.config.json` -> `auto`), and binding status.

---

## 3. Authentication, RBAC & Two-Factor Security (2FA)
- **Google SSO**: Handled by Firebase Auth (`signInWithPopup`) with Google Workspace OAuth scopes cached strictly in memory (never persisted to `localStorage` or `sessionStorage`).
- **Node Verification**: Validated via `firebase-admin` (`src/middleware/auth.ts`).
- **Edge WebCrypto RS256 Verification (`src/serverless/edge-crypto.ts`)**: Validates Firebase JWT signatures directly in Cloudflare Workers against Google's official JWKs (`RS256` + `iss` + `aud` + `exp`), while strictly rejecting `demo_v1.*` tokens outside `demo`/`development`.
- **TOTP 2FA**: Implemented using RFC 6238 HMAC-SHA1 (`src/lib/totp.ts`) with QR provisioning (`otpauth://totp/...`).

---

## 4. Multi-Driver Object Storage & Edge Media CDN
Unified storage layer (`src/server/storage-driver.ts` + Cloudflare R2/S3 Edge handlers) supporting:
1. **Cloudflare R2**: Native `env.R2_BUCKET` binding in Workers or S3-API via WebCrypto SigV4 on Node.
2. **S3 / MinIO / Wasabi**: Signed using pure WebCrypto AWS Signature v4 (`signAwsSigV4Headers`).
3. **Google Drive CDN Vault**: Isolated credentials encrypted server-side via AES-256-GCM (`src/lib/encrypted-vault.ts` & Edge PBKDF2 WebCrypto).
4. **Confined Local Disk**: Zero-config self-hosted filesystem storage (`data/uploads`) guarded against path traversal via `path.resolve` + trailing separator checks.
5. **Immutable Media Serving (`/api/cdn/media/:key`)**: Streams objects with `Cache-Control: public, max-age=31536000, immutable` and Cloudflare `caches.default`.

---

## 5. Open-Source EMVCo QRIS GoPay Payment Engine
`src/lib/qris.ts` builds compliant dynamic Indonesian QRIS payloads (Tag `00`, `01`, `26`, `51`, `53`/`54`, and computed **CRC-16/CCITT-FALSE** checksum at Tag `63`) on both Node and Cloudflare Edge.
