# LensaStudio — Photography Booking, Portfolio & Studio SaaS OS

LensaStudio is a bilingual (**Indonesian & English**, **IDR & USD**) photography booking marketplace and studio management platform engineered to run seamlessly in either **Multi-Merchant SaaS Mode** or **Single-Merchant Studio Mode**.

## Core Capabilities

- **Dual Tenancy Architecture**: Instant switching between **Multi-Merchant SaaS Marketplace** (multiple independent photography studios with isolated packages, portfolios, payouts, and real-time analytics) and **Single-Merchant Mode** (dedicated flagship studio website).
- **Online Payments (Indonesia & Global)**:
  - Open-source **EMVCo QRIS / GoPay** dynamic payload generator with real-time **CRC-16/CCITT-FALSE** checksum calculation and scannable QR code rendering.
  - Extensible support for **Midtrans VA**, **Xendit VA**, and **Stripe (USD)**.
- **3-Role Operational Dashboards**:
  - **Customer (`pelanggan`)**: Booking history, QRIS/Stripe invoice status, Google Calendar event sync, Google Drive gallery links, and verified post-session 5-star reviews.
  - **Photographer / Merchant (`fotografer`)**: Real-time revenue analytics, package CRUD, booking lifecycle management, Google Drive client folder creation, Google Tasks shoot checklists, and Gmail notifications.
  - **Platform Admin (`admin`)**: Cross-merchant transaction ledger, automated monthly financial & payout reports (CSV & printable PDF), RBAC role management, SMTP & WhatsApp notification gateway settings, multi-cloud storage & CDN config (Google Drive, AWS S3, R2/MinIO, GCS, Azure Blob), configurable DB & serverless endpoints, and immutable audit logs.
- **Google SSO + Two-Factor Security (2FA TOTP)**: Firebase Google Sign-In coupled with RFC 6238 TOTP authenticator QR setup and verification.
- **Google Workspace & AI Integrations**:
  - Google Calendar (`freeBusy` availability + event sync), Google Drive, Gmail, Google Tasks, Forms, Chat, and Contacts using in-memory OAuth access tokens.
  - Server-side `@google/genai` concierge chatbot (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`, `gemini-4-carbon`) with **Google Search Grounding**, **Google Maps Grounding** venue scouting, and **Aspect-Ratio Moodboard Generation** (`1:1` to `21:9`).
- **Multi-Theme Studio**: Day / Night / System theme toggle plus live **Custom CSS** and **XML Theme Manifest** (`theme.xml`) import/export.
- **SEO & SSR**: Server-side HTML meta/OpenGraph/Twitter/JSON-LD Schema.org injection, dynamic `/sitemap.xml`, and `/robots.txt`.

---

## Project Directory Structure

```text
lensastudio/
├── .env.example                          # Environment variables template (GEMINI_API_KEY, APP_URL, optional SMTP/S3/WA)
├── index.html                            # HTML entry point with SEO meta, Schema.org hook & Google Fonts
├── metadata.json                         # Application metadata & server-side Gemini capability declaration
├── package.json                          # Dependencies & scripts (dev: tsx server.ts, build: vite build, start: node server.ts)
├── server.ts                             # Express SSR, SEO metadata injector, dynamic /sitemap.xml & Vite dev/prod bridge
├── tsconfig.json                         # TypeScript compiler configuration
├── vite.config.ts                        # Vite + Tailwind v4 configuration
├── vercel.json                           # Vercel serverless routing configuration
├── netlify.toml                          # Netlify build & edge function redirects
├── wrangler.toml                         # Cloudflare Workers / Containers deployment config
├── README.md                             # Project overview & developer directory map
├── ARCHITECTURE.md                       # Multi-tenant SaaS isolation, QRIS spec, 2FA & Workspace security architecture
├── DEPLOYMENT.md                         # Serverless & self-hosted deployment guide
├── api/
│   └── index.ts                          # Vercel Node serverless entrypoint
├── netlify/
│   └── functions/
│       └── api.ts                        # Netlify serverless function adapter
├── php-bridges/                          # Optional PHP adapters stored safely as *_php.txt files
│   ├── gemini_proxy_api_php.txt          # PHP server-side Gemini proxy reference
│   ├── qris_gopay_webhook_php.txt        # PHP QRIS GoPay HMAC webhook forwarder
│   └── smtp_whatsapp_relay_php.txt       # PHP SMTP & WhatsApp notification relay
└── src/
    ├── App.tsx                           # Root SPA uniting Storefront, Hero, Studios, Packages, Reviews & Dashboards
    ├── index.css                         # Tailwind v4 @custom-variant dark + Day/Night/Custom CSS tokens
    ├── main.tsx                          # React 19 client mount
    ├── assets/
    │   └── images/                       # Curated generated editorial photography & avatar assets
    ├── components/
    │   ├── AiConciergeAndMoodboard.tsx   # Multi-turn Gemini chatbot, Search Grounding, Moodboard (1:1..21:9) & FAQ
    │   ├── AnalyticsCharts.tsx           # Real-time revenue & merchant performance SVG visualizations
    │   ├── BookingCheckoutModal.tsx      # Slot checker, Maps Grounding venue scout, QRIS GoPay QR & Calendar sync
    │   ├── DashboardWorkspace.tsx        # 3-Role console (Customer, Photographer, Admin + Theme CSS/XML + Infra)
    │   ├── PortfolioLightbox.tsx         # Media-first portfolio grid & fullscreen EXIF lightbox
    │   ├── TopBar.tsx                    # 3-Zone Top Bar Contract + Workspace Utility Strip
    │   └── TwoFactorModal.tsx            # RFC 6238 TOTP 2FA QR setup & verification modal
    ├── db/
    │   ├── drizzle.config.ts             # Drizzle Kit admin configuration for PostgreSQL
    │   ├── index.ts                      # pg.Pool (Object Method) & Drizzle ORM client
    │   ├── repository.ts                 # Two-layer resilient DB repository (Cloud SQL + runtime fallback store)
    │   ├── schema.ts                     # PostgreSQL relational schema (users, merchants, bookings, payments, auditLogs...)
    │   └── seed-data.ts                  # Initial multi-merchant studios, packages, EXIF portfolio & XML theme seed
    ├── i18n/
    │   └── translations.ts               # Bilingual Indonesian (id) / English (en) dictionary & IDR/USD formatter
    ├── lib/
    │   ├── firebase-admin.ts             # Server-side Firebase Admin ID token verifier
    │   ├── firebase.ts                   # Client Firebase Google SSO & in-memory Workspace OAuth token cache
    │   ├── gemini-server.ts              # Server-side @google/genai client (Chat, Search/Maps Grounding, Moodboard)
    │   ├── qris.ts                       # Open-source EMVCo QRIS / GoPay dynamic payload & CRC-16 generator
    │   ├── theme-engine.ts               # Day/Night/System switcher, XML theme parser & Custom CSS injector
    │   ├── totp.ts                       # RFC 6238 HMAC-SHA1 TOTP secret & verification utility
    │   └── workspace-client.ts           # Client Google Calendar, Drive, Gmail, Tasks & Contacts REST helpers
    ├── middleware/
    │   └── auth.ts                       # Express Bearer Firebase ID token verification middleware
    ├── server/
    │   └── api.ts                        # Modular Express API routes (/api/bootstrap, /bookings, /payments, /ai...)
    ├── serverless/
    │   ├── aws-lambda.ts                 # AWS Lambda / API Gateway adapter
    │   └── cloudflare-worker.ts          # Cloudflare Workers edge proxy adapter
    └── types/
        └── platform.ts                   # Shared TypeScript domain interfaces
```

## Quick Start

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables (`GEMINI_API_KEY`, Cloud SQL `SQL_*`, optional `APP_URL`).
3. Start development server on port `3000`:
   ```bash
   npm run dev
   ```
4. Build for production:
   ```bash
   npm run build
   npm start
   ```
