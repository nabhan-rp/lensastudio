# 06 — Authentication, 7-Tier RBAC, 2FA, e-KYC & Custom Domains

LensaStudio provides production-grade identity, role-based access control, studio verification (e-KYC), and automated white-label domain routing.

---

## 1. Google SSO (Basic-First Least-Privilege OAuth)

- Initial sign-in requests **only basic identity** (`email`, `profile`, `openid`) — LensaStudio **never** requests Contacts, Forms, or Chat permissions.
- Optional **Google Calendar** (sync studio shooting schedules) and **Google Drive** (personal snapshot backup) permissions are requested **incrementally** only if the user explicitly initiates those features inside the Dashboard.
- **Demo Account Simulator**:
  - Enabled **only** when `APP_ENV` is `demo` or `development`.
  - Automatically returns HTTP `403 Forbidden` when `APP_ENV` is `staging` or `production`.

---

## 2. 7-Tier RBAC & Staff Departments

| Role | Access Scope |
| :--- | :--- |
| `super_admin` | Full global platform control, infrastructure, AI/Blog governance, KYC approval, financial ledger, and role promotion. |
| `staff_finance` | Billing plans, payouts, QRIS verification logs, invoice exports, and tax/settlement audits. |
| `staff_support` | Support ticket triage, internal team escalation notes, customer dispute resolution. |
| `staff_moderator` | Blog comment moderation, review moderation, merchant content compliance. |
| `staff_kyc` | Studio KYC & merchant verification queue approvals/rejections. |
| `merchant` | Own studio profile, packages, portfolio gallery, bookings, QRIS setup, studio invoices, and custom domain setup. |
| `customer` | Bookings, QRIS payments, saved wishlists, support tickets, and post-session reviews. |

---

## 3. RFC 6238 TOTP Two-Factor Authentication (2FA)

- Zero third-party auth dependency (`src/lib/totp.ts` implements standard HMAC-SHA1 6-digit TOTP with QR provisioning URI).
- Compatible with **Google Authenticator**, **Authy**, **1Password**, and **Bitwarden**.
- Enable/verify/disable endpoints: `POST /api/auth/2fa/setup`, `POST /api/auth/2fa/verify`, `POST /api/auth/2fa/disable`.

---

## 4. Merchant e-KYC Verification Providers

Supports both **Manual Admin Review** and **External Automated e-KYC APIs**:
- **Verihubs** (`VERIHUBS_APP_ID`, `VERIHUBS_API_KEY`) — Indonesian KTP OCR & Biometric Liveness
- **VIDA** (`VIDA_CLIENT_ID`, `VIDA_CLIENT_SECRET`) — Digital Identity & E-Sign Trust
- **Sumsub** (`SUMSUB_APP_TOKEN`, `SUMSUB_SECRET_KEY`)
- **Persona** (`PERSONA_API_KEY`)
- **Stripe Identity** (`STRIPE_IDENTITY_WEBHOOK_SECRET`)

Switch active provider, toggle sandbox vs live mode, or configure webhook secrets (`KYC_WEBHOOK_SECRET`) in **Dashboard -> Admin -> KYC & Verification**.

---

## 5. Multi-Tenant White-Label Custom Domains

Studio merchants can attach custom domains (e.g., `booking.lumierejakarta.id`) via **Dashboard -> Custom Domains**:
1. Add domain (`POST /api/domains`). LensaStudio issues DNS verification instructions:
   - `CNAME` -> `CUSTOM_DOMAIN_CNAME_TARGET` (default `edge.lensastudio.id`) **or** `A`/`AAAA` records (`CUSTOM_DOMAIN_A_RECORD`, `CUSTOM_DOMAIN_AAAA_RECORD`)
   - `TXT` ownership record (`_lensastudio-verify.<domain>`)
2. Click **Verify DNS & SSL** (`POST /api/domains/:id/verify`):
   - Full-stack Node validates DNS via Node `dns` + TCP/TLS socket probe (`src/lib/domain-checker.ts`).
   - Standalone Cloudflare Edge validates live DNS records via **Cloudflare DNS-over-HTTPS (`cloudflare-dns.com/dns-query`)**.
3. Visiting the verified custom domain automatically resolves `resolvedTenant` in `/api/bootstrap`, rendering that studio's branded white-label storefront & booking flow.
4. For automated SSL on self-hosted servers, point Caddy's `on_demand_tls` ask endpoint to `GET /api/domains/tls-verify?domain=...`.
