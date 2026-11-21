# LensaStudio — Photography Booking, Portfolio & Studio SaaS OS

LensaStudio is a bilingual (**Indonesian & English**, **IDR & USD**) photography booking marketplace and studio management platform engineered to run seamlessly in either **Multi-Merchant SaaS Mode** or **Single-Merchant Studio Mode**.

## Core Capabilities

- **Dual Tenancy & Custom Domain Routing**: Instant switching between **Multi-Merchant SaaS Marketplace** and **Single-Merchant Studio Mode**, plus Custom Domain resolution (`CNAME` / `?tenant_domain=...` preview) preserving single-slash URLs.
- **1-Slash Clean Path Architecture (`/studios`, `/portfolio`, `/packages`, `/blog`, `/blog/:slug`, `/concierge`, `/support`, `/api-docs`, `/dashboard`)**: Lightweight landing page (`/`) with dedicated 1-slash routes, route-aware server-side SEO `<title>` / OpenGraph / JSON-LD injection, and dynamic `/sitemap.xml`.
- **Isolated Google SSO vs. AES-256-GCM Google Drive CDN Vault**: Secondary Firebase Auth app (`lensastudio-cdn-auth`) ensures linking a dedicated Drive CDN Google account (`cdnsaya@gmail.com`) never signs out or overrides primary Google SSO (`akunsaya@gmail.com`), while persisting Service Account JSON or OAuth2 Refresh Tokens encrypted server-side across browser/device sessions.
- **AI Feature On/Off Governance & Gemma 4 FAQ Bubble**: Super Admins and Business Owners can toggle AI features globally, per module, or per merchant (`403` server enforcement + auto-hiding storefront UI & bottom-left floating Gemma 4 `gemma-4-26b-a4b-it` / `gemma-4-31b-it` FAQ bubble).
- **Per-Section Template Auto-Hide, Demo Role Simulator & Developer Diagnostics**: `auto` hides seeded templates per collection once real items exist (`always_show` supports demo previews, `production` hides all seeds). Interactive 5-role Demo Simulator activates only in `demo`/`development` (blocked HTTP 403 in `staging`/`production`), alongside `development` HTTP telemetry ring-buffer & security audit diagnostics.
- **4-Role Operational Consoles & B2B/B2C Billing**:
  - **Customer (`pelanggan`)**: Booking history, QRIS/Stripe invoices, WHMCS PDF downloads, Calendar sync, and verified reviews.
  - **Photographer / Merchant / Crew**: Analytics, package CRUD, booking queue, Drive CDN uploads, and Workspace Tasks/Gmail actions.
  - **Business Owner / Multi-Branch Admin**: Branch operations ledger, drag-and-drop Admin Calendar with Quick Edit drawer, Bulk Accounting Migration ZIP (`CSV` + `JSON` + manifest), AI/Template governance, and Support Tickets.
  - **Super Admin / Server Owner**: B2B/B2C Merchant Billing (tier-fee, quota-overage, commission-only), QRIS/GoPay & Multi-Gateway WhatsApp workers, Custom Domains & SSL, 7-tier RBAC + e-KYC, External Analytics (GA4, GTM, Meta Pixel, Plausible, Umami), and Public REST API v1 SHA-256 keys.
- **Blog Reactions, Google Play 1–5 Star Ratings & Threaded Replies**: Editorial journal & `/blog/:slug` deep links with toggleable reactions, rating distribution bars, and cross-role nested comment threads (`parentId`).
- **Online Payments (Indonesia & Global)**: EMVCo QRIS / GoPay dynamic CRC-16 generator, Custom DP deposits, Midtrans/Xendit webhook handlers, SSE real-time updates, and Stripe (USD).

---

## Project Directory Structure

```text
lensastudio/
├── .env.example                          # Environment variables template (GEMINI_API_KEY, CDN_VAULT_SECRET, SQL_*, APP_URL)
├── index.html                            # HTML entry point with SEO meta, Schema.org hook & Google Fonts
├── metadata.json                         # Application metadata & server-side Gemini/Gemma capability declaration
├── package.json                          # Dependencies & scripts (dev: tsx server.ts, build: vite build, start: node server.ts)
├── server.ts                             # Express SSR, route-aware SEO injector, dev telemetry, dynamic /sitemap.xml
├── tsconfig.json                         # TypeScript compiler configuration
├── vite.config.ts                        # Vite + Tailwind v4 configuration
├── vercel.json / netlify.toml / wrangler.toml
├── README.md / ARCHITECTURE.md / DEPLOYMENT.md
├── php-bridges/                          # PHP reference adapters stored safely as *_php.txt files
│   ├── gemini_proxy_api_php.txt          # PHP server-side Gemini & Gemma 4 proxy reference
│   ├── qris_gopay_webhook_php.txt        # PHP QRIS GoPay HMAC webhook forwarder
│   └── smtp_whatsapp_relay_php.txt       # PHP SMTP & WhatsApp notification relay
└── src/
    ├── App.tsx                           # Clean 1-slash SPA router, lightweight `/` landing & global feature shell
    ├── index.css                         # Tailwind v4 @custom-variant dark + Day/Night/Custom CSS tokens
    ├── main.tsx                          # React 19 client mount
    ├── components/
    │   ├── AiConciergeAndMoodboard.tsx   # /concierge Gemini assistant, Search Grounding & Moodboard (gated by AI switch)
    │   ├── AnalyticsInjector.tsx         # GA4, GTM, Meta Pixel, Plausible & Umami runtime tag injector
    │   ├── ApiDocsPage.tsx               # /api-docs interactive REST API v1 documentation & X-API-Key tester
    │   ├── BlogAndNewsSection.tsx        # /blog & /blog/:slug with reactions, 5-star histogram & nested replies
    │   ├── BookingCheckoutModal.tsx      # Slot checker, Maps Grounding venue scout, QRIS GoPay QR & Calendar sync
    │   ├── DashboardWorkspace.tsx        # 4-Role console (Customer, Merchant, Business Owner, Super Admin & Dev)
    │   ├── DemoAccountSimulatorModal.tsx # 5-role quick simulator (demo/dev only, blocked in staging/production)
    │   ├── DeveloperDiagnosticsPanel.tsx # Development-mode HTTP ring-buffer telemetry & security audit checks
    │   ├── DriveBackupAndCdnPanel.tsx    # Separated Google Drive Backup vs. AES-256-GCM Encrypted Drive CDN Vault
    │   ├── FloatingFaqGemmaWidget.tsx    # Bottom-left FAQ + Gemma 4 AI chatbot widget (respects AI on/off)
    │   ├── PlatformGovernanceAndApiPanel.tsx # AI On/Off switches, Template Auto-Hide, Analytics & Public API keys
    │   ├── SupportTicketPage.tsx         # /support helpdesk portal with ticket lookup & threaded replies
    │   └── TopBar.tsx                    # 3-Zone Top Bar Contract (1-slash links) + Workspace Utility Strip
    ├── db/
    │   ├── drizzle.config.ts             # Drizzle Kit admin configuration for PostgreSQL
    │   ├── index.ts                      # pg.Pool (Object Method) & Drizzle ORM client
    │   ├── repository.ts                 # Cloud SQL + JSON fallback repository, vault sanitization & template auto-hide
    │   ├── schema.ts                     # PostgreSQL relational schema (users, merchants, bookings, tickets, reactions...)
    │   └── seed-data.ts                  # Multi-merchant studios, packages, EXIF portfolio, blog & tickets seeds
    ├── i18n/
    │   └── translations.ts               # Bilingual Indonesian (id) / English (en) dictionary & IDR/USD formatter
    ├── lib/
    │   ├── demo-session.ts               # HMAC-signed demo_v1.* tokens (auto-disabled outside demo/development)
    │   ├── dev-diagnostics.ts            # Development-mode HTTP ring buffer & security audit inspector
    │   ├── encrypted-vault.ts            # AES-256-GCM cipher for Google Drive CDN Service Account / Refresh Tokens
    │   ├── firebase-admin.ts             # Server-side Firebase Admin ID token verifier
    │   ├── firebase.ts                   # Isolated SSO + secondary Drive CDN Auth app + in-memory demo session cache
    │   ├── gemini-server.ts              # Server-side @google/genai client (Gemini + Gemma 4 FAQ runner)
    │   ├── google-drive-service.ts       # Encrypted vault token minting, Backup & Drive CDN uploads
    │   ├── qris.ts                       # EMVCo QRIS / GoPay dynamic payload & CRC-16 generator
    │   ├── theme-engine.ts               # Day/Night/System switcher, XML theme parser & Custom CSS injector
    │   └── workspace-client.ts           # Client Google Calendar, Drive, Gmail, Tasks & Contacts REST helpers
    ├── middleware/
    │   └── auth.ts                       # Express Bearer token verification (Firebase ID + demo_v1 in demo/dev)
    ├── server/
    │   ├── api-v1.ts                     # Public Read-Only REST API v1 (/api/v1/studios, /packages, /portfolio, /blog)
    │   └── api.ts                        # Express API routes (/api/bootstrap, /drive/cdn-auth, /governance/ai, /tickets...)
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
