# 05 — Dynamic QRIS, Webhooks, Invoices & WhatsApp Gateways

LensaStudio includes an end-to-end Indonesian + international payment pipeline featuring pure-JS EMVCo Dynamic QRIS generation, multi-gateway webhook verification, sequential WHMCS-style invoicing, and automated payment reminders.

---

## 1. Open-Source EMVCo Dynamic QRIS Generator (`src/lib/qris.ts`)

- Converts any **Static QRIS string** (tag `010211`) into a **Dynamic Single-Use QRIS** (`010212`) with:
  - Exact booking amount (`Tag 54`)
  - Reference invoice number (`Tag 62` subtag `01`)
  - Recalculated **CRC-16/CCITT-FALSE** checksum (`Tag 63`)
- Includes a live countdown controlled by `qrisExpiryMinutes` (default `15` minutes, editable in **Dashboard -> Finance & Billing** or `PATCH /api/settings`).
- **Sandbox vs Live**:
  - In `demo` or `development` (`allowPaymentSimulation: true`), testers can click **Confirm Sandbox Payment** directly.
  - In `staging` or `production`, simulation is blocked — payments must settle via verified gateway webhooks or bank reconciliation.

---

## 2. Payment Gateway Webhooks (`/api/webhooks/*`)

| Gateway | Endpoint | Verification Header / Signature |
| :--- | :--- | :--- |
| **Midtrans** | `POST /api/webhooks/midtrans` | Validates `signature_key` (`SHA-512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)`). |
| **Xendit** | `POST /api/webhooks/xendit` | Validates `x-callback-token` against `XENDIT_SECRET_KEY`. |
| **GoBiz / Custom QRIS** | `POST /api/webhooks/qris-verify` | Validates HMAC SHA-256 `X-Signature` against `PAYMENT_WEBHOOK_SECRET`. |

Every incoming webhook attempt is recorded in **Payment Verification Logs** (`GET /api/payments/verification-logs`) for full auditability.

---

## 3. Automated QRIS Poller & Payment Reminder Worker

When running full-stack Node (`server.ts`):
- **QRIS Auto-Poller (`src/server/qris-verifier.ts`)**: Periodically queries configured merchant gateway status APIs for `pending` / `awaiting_verification` QRIS transactions and triggers instant settlement.
- **Payment Reminder Worker (`src/server/payment-reminders.ts`)**: Automatically sends scheduled pre-expiry / overdue payment reminders via WhatsApp and Email (also triggerable manually via `POST /api/workers/payment-reminders/run`).

---

## 4. WHMCS-Style Sequential Invoices & Bulk Migration Exports

- Sequential invoice numbers follow `INV-YYYY-XXXX` formatting with tax/DP breakdown.
- Studio Owners and Super Admins can:
  - Email/WhatsApp individual invoices (`POST /api/invoices/:id/send`).
  - Export **Bulk Accounting Migration Packages** (`GET /api/invoices/export?format=csv|json|zip`) including CSV/JSON ledgers and printable sequential PDF invoices for WHMCS / Jurnal.id / Xero / QuickBooks reconciliation.

---

## 5. WhatsApp & SMTP Gateways

Configure directly in **Dashboard -> Admin -> Platform Settings** or `.env`:
- **Official Meta WhatsApp Business API (WABA)** (`graph.facebook.com`)
- **Indonesian Gateways**: Fonnte, Wablas, Starsender
- **Self-Hosted Open-Source Bridges**: Baileys / Zapo Docker webhook endpoints via `WHATSAPP_API_ENDPOINT`
- **SMTP Email**: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (or shared-hosting relay [`php-bridges/smtp_whatsapp_relay_php.txt`](../php-bridges/smtp_whatsapp_relay_php.txt))
- Test connectivity anytime using **Send Test Notification** (`POST /api/notifications/test`).
