# 01 — Local Installation & Development Setup

This guide covers setting up LensaStudio locally for development, testing, and building production artifacts.

---

## 1. System Prerequisites

- **Node.js**: `v20.x` or `v22.x` LTS (uses ESM + `tsx`)
- **npm**: `v10.x` or newer
- **PostgreSQL** *(recommended for Staging/Production)*: `v15+` or Google Cloud SQL PostgreSQL
  - Note: In `demo` or `development` mode, if PostgreSQL is unreachable, LensaStudio gracefully falls back to local JSON persistence (`data/` fallback store) so you can start developing immediately.

---

## 2. Install Dependencies

```bash
git clone <your-repo-url> lensastudio
cd lensastudio
npm install
```

Verify available scripts in `package.json`:
- `npm run dev` — Starts `tsx server.ts` on port `3000` with Vite middleware + Express API.
- `npm run build` — Compiles the Vite SPA production bundle into `./dist`.
- `npm start` — Runs `node server.ts` in production mode (serves `./dist` + `/api/*`).
- `npm run lint` — Runs TypeScript strict check (`tsc --noEmit`).

---

## 3. Configure Environment Variables (`.env`)

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

### Core Application Variables
```env
# Server URL & Port
APP_URL="http://localhost:3000"
PORT="3000"

# Environment Mode: demo | development | staging | production
APP_ENV="demo"
LOCK_APP_ENV="false"

# Google Gemini AI (server-side only, never exposed to Vite client)
GEMINI_API_KEY="AIza..."
```

### PostgreSQL / Cloud SQL Variables
LensaStudio's Drizzle pool (`src/db/index.ts`) reads standard `SQL_*` credentials:

```env
SQL_HOST="127.0.0.1"
SQL_USER="lensastudio"
SQL_PASSWORD="your_strong_password"
SQL_DB_NAME="lensastudio_db"
```

### Optional Security & Integration Secrets
```env
# Encrypts isolated Google Drive CDN Service Account / Refresh Tokens (AES-256-GCM)
DRIVE_VAULT_SECRET="replace-with-32-byte-random-secret"

# Payment & Messaging Webhooks
PAYMENT_WEBHOOK_SECRET="your-hmac-webhook-secret"
MIDTRANS_SERVER_KEY=""
XENDIT_SECRET_KEY=""
STRIPE_SECRET_KEY=""
WHATSAPP_API_ENDPOINT=""
```

> **Security Note**: Never prefix server secrets (`GEMINI_API_KEY`, `SQL_PASSWORD`, `DRIVE_VAULT_SECRET`, `MIDTRANS_SERVER_KEY`) with `VITE_`. Only public Firebase/client values belong in client code.

---

## 4. Database Setup & Drizzle Schema

1. Create the PostgreSQL database:
   ```sql
   CREATE DATABASE lensastudio_db;
   ```
2. Push the Drizzle schema (`src/db/schema.ts`) or allow `server.ts` bootstrap seeding on startup:
   ```bash
   npx drizzle-kit push
   ```
3. On first boot in `demo`, `development`, or `staging`, `repository.ts` checks if tables are empty and populates `INITIAL_SEED` automatically (unless `APP_ENV="production"`, where auto-seeding demo data is disabled).

---

## 5. Run & Verify Locally

Start the full-stack development server:

```bash
npm run dev
```

Open `http://localhost:3000`:
1. Visit `http://localhost:3000/api/bootstrap` — confirm JSON returns `environmentPolicy`, `merchants`, `packages`, and `settings`.
2. Open **Dashboard** (`/dashboard`) -> **Quick Demo Login** (available when `APP_ENV` is `demo` or `development`) to test Super Admin, Studio Owner, Staff, and Customer roles.
3. Run static type checking & production build verification:
   ```bash
   npm run lint
   npm run build
   ```
