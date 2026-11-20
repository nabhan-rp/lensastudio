# LensaStudio Architecture Guide

## 1. Multi-Tenant SaaS vs. Single-Merchant Isolation
Every relational table (`packages`, `portfolio_items`, `bookings`, `payments`, `reviews`) carries a mandatory `merchant_id` foreign key referencing `merchants.id`.
- **`saas_multi` mode**: Public storefronts aggregate all active studios with studio-level filtering, split commission calculation (`commissionRateBps`), and cross-merchant Super Admin reporting.
- **`single_merchant` mode**: Pins the storefront, hero copy, portfolio, and booking checkout to `platform_settings.primary_merchant_id`.

## 2. Authentication, RBAC & Two-Factor Security (2FA)
- **Google SSO**: Handled by Firebase Auth (`signInWithPopup`) with Google Workspace OAuth scopes cached strictly in memory (never persisted to `localStorage` or `sessionStorage`).
- **Backend Verification**: Every protected route validates the Firebase ID Token via `firebase-admin` (`requireAuth`) and upserts the user record in PostgreSQL.
- **TOTP 2FA**: Implemented using RFC 6238 HMAC-SHA1 (`src/lib/totp.ts`) with QR provisioning (`otpauth://totp/...`) compatible with Google Authenticator and Authy.

## 3. Open-Source EMVCo QRIS GoPay Payment Engine
`src/lib/qris.ts` builds compliant dynamic Indonesian QRIS payloads:
- Tag `00`: Payload Format Indicator (`01`)
- Tag `01`: Dynamic Point of Initiation (`12`)
- Tag `26`: GoPay / QRIS domestic Merchant Account Info
- Tag `51`: National Merchant ID (`NMID`)
- Tag `53` & `54`: Currency `360` (IDR) + exact dynamic transaction amount
- Tag `63`: Computed **CRC-16/CCITT-FALSE** checksum

## 4. Storage, CDN & Database Configurability
Admins can configure active media delivery (`google_drive`, `aws_s3`, `s3_compatible_r2`, `gcs`, `azure_blob`), CDN edge prefixes, SMTP servers, WhatsApp notification endpoints, and external serverless DB endpoints directly inside the Admin Console (`platform_settings`).
