# LensaStudio — Full-Stack Audit, Hardening, Parity & Stress-Testing Plan

A comprehensive engineering pass across LensaStudio to eliminate verified concurrency, permission, and edge-runtime bugs, unify Node Express and Cloudflare Workers behavior, elevate editorial and dashboard UI polish, and prove system resilience through an automated unit, integration, parity, and concurrency stress-testing suite.

---

## User Review & Critical Decisions

Based on your selections, this plan is scoped around four confirmed priorities:

- **Audit Scope**: Full-stack evaluation across all subsystems (booking, QRIS & invoicing; authentication, role permissions, 2FA & e-KYC; database, Firestore, storage & backups; frontend UX, themes & AI services).
- **Testing & Stress Testing**: Automated unit tests, end-to-end API & runtime parity tests, and high-concurrency stress tests with latency and conflict metrics.
- **Remediation Approach**: Comprehensive fixes across backend, edge runtime, and frontend, paired with visual polish and UI cleanup.
- **Runtime Target**: Full functional and permission parity between the Node Express server and the Cloudflare Workers edge runtime.

---

## 1. Overview & Core Concept

Our codebase reconnaissance uncovered a rich multi-tenant photography marketplace with several concrete production risks that undermine reliability under real-world traffic and cross-runtime deployment:

1. **Permission Parity Drift at the Edge**: Several administrative and catalog mutation routes in the Cloudflare Workers runtime currently verify only that a user is signed in rather than confirming administrative or merchant role privileges, creating an inconsistency with the Node server.
2. **Booking Concurrency & Persistence Bottlenecks**: Concurrent booking requests for the same studio date and time slot currently perform a full-store read followed by a separate write without an atomic slot lock—allowing double-bookings under simultaneous load. On disk, fallback storage writes synchronously without atomic file replacement, risking data corruption during bursts.
3. **Read Amplification on Hot Paths**: Core endpoints and server-side SEO rendering repeatedly load the entire platform state on every request instead of using lightweight targeted lookups and short-lived caching.
4. **Outbound Request, Webhook & Template Hardening**: Several integration helpers rely on default fallback webhook secrets, allow unvalidated outbound destination URLs (including internal network ranges), or interpolate dynamic theme/metadata values without full sanitization.
5. **AI & Edge Model Parity**: The edge runtime currently calls an older text model with silent hardcoded fallback copy on errors, diverging from the Node AI layer and masking real upstream failures.
6. **Editorial & Workspace Polish**: Select header, metadata badge, theme contrast, and error-boundary details can be refined to match high-craft photography marketplace and SaaS dashboard standards.

This engagement resolves every identified defect, refines the interface, and builds a repeatable automated verification and load-testing harness so regressions are caught immediately.

---

## 2. User Experience & Visual Design

While keeping LensaStudio's established identity and dual-theme system intact, the UI polish pass focuses on editorial restraint, legible financial density, and resilient feedback states:

- **Editorial Portfolio & Marketplace Clarity**: Preserve generous imagery and calm breathing room across the public showcase and booking flow. Replace unnecessary rounded pill clutter on static metadata (camera specs, categories, status text) with crisp typographic separators and subtle hairline rules so interactive buttons and filters stand out unmistakably.
- **Compact, Restrained Navigation**: Audit the top bar across desktop and mobile viewports to maintain a clean 3-zone structure (brand mark, core navigation, primary action/account control), keeping mobile sticky navigation compact and preventing single-line button wrapping.
- **High-Signal Studio & Admin Dashboard**: Ensure all pricing, QRIS totals, invoice figures, and diagnostics latency metrics use tabular numerals for vertical alignment. Keep KPI summaries uncluttered and pair every chart or table with clear loading skeletons, actionable empty states, and inline error notices.
- **Dual-Theme Contrast & Safe Customization**: Verify accessible foreground/background contrast pairs in both Light and Dark themes, and tighten custom CSS sanitization so studio-defined theme tweaks remain safe and visually stable.
- **App-Wide Error Resilience**: Wrap the workspace in a dedicated error boundary with graceful recovery so unexpected network, Firestore, or rendering failures never leave a blank screen, and confirm zero browser-native alert or popup calls remain.

---

## 3. Key Product Decisions & Trade-Offs

- **Strict Role Enforcement Without Breaking Demo Exploration**: Both Node Express and Cloudflare Workers will enforce role-based access consistently across admin, merchant, and customer actions. In Demo mode, the Demo Account Simulator will remain effortless to switch roles—each simulated role will accurately experience its real permissions rather than bypassing checks entirely.
- **Atomic Booking Locks Over Optimistic Retry**: To guarantee zero double-bookings under stress testing, booking creation will serialize slot checks per `(merchant, date, time)` key atomically in memory on Node and validate conflicts strictly before committing on both runtimes, returning a clean `409 Conflict` to losing concurrent callers.
- **Honest AI & Integration Error Reporting**: Instead of silently masking upstream AI or webhook failures with fabricated placeholder responses, both runtimes will use current recommended Gemini models with bounded request timeouts and return clear, actionable status responses when a service is unavailable or unconfigured.
- **Safe Outbound Connectivity by Default**: Admin-configured webhook, payment gateway, WhatsApp bridge, storage endpoint, and custom-domain verification URLs will block private network and cloud metadata addresses by default, preventing accidental or malicious internal network probing while still allowing legitimate external HTTPS endpoints.
- **Non-Destructive Dependency Hygiene**: Outdated or advisory-flagged packages will be evaluated and updated only where fully compatible with the existing build, Vite, and Firebase toolchain.

---

## 4. Technical Architecture & Data Strategy

```
┌────────────────────────────────────────────────────────────────────────────┐
│                           CLIENT APPLICATION                               │
│   Public Marketplace · Booking & QRIS · Studio/Admin Workspace · Themes    │
│   Error Boundary · Tabular Financial Views · Safe Analytics & CSS Engine   │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │ HTTPS / JSON / SSE
              ┌────────────────┴────────────────┐
              ▼                                 ▼
┌───────────────────────────┐     ┌───────────────────────────┐
│   NODE EXPRESS RUNTIME    │     │ CLOUDFLARE WORKERS EDGE   │
│ · Unified RBAC & 2FA Gate │◄───►│ · Unified RBAC & Auth Gate│
│ · Atomic Slot Booking Lock│Parity│ · Conflict-Safe Bookings  │
│ · Rate Limit & SSE Caps   │Layer│ · Gemini Model Parity     │
│ · Lightweight SSR Cache   │     │ · D1 & R2 Edge Adapters   │
└─────────────┬─────────────┘     └─────────────┬─────────────┘
              │                                 │
   ┌──────────┴──────────┐           ┌──────────┴──────────┐
   ▼                     ▼           ▼                     ▼
┌──────────────┐  ┌────────────┐  ┌──────────────┐  ┌──────────────┐
│ Persistent   │  │ Safeguard  │  │ External &   │  │ Automated    │
│ Data & Media │  │ Utilities  │  │ Cloud Sync   │  │ QA & Stress  │
│ · Firestore  │  │ · Safe URL │  │ · Gemini AI  │  │ · Unit Suite │
│ · Atomic JSON│  │   & DNS    │  │ · QRIS/WA    │  │ · API/Parity │
│   Write Queue│  │ · Vault Key│  │ · e-KYC APIs │  │ · 50x Slot   │
│ · S3/R2/Drive│  │   Isolation│  │ · G-Calendar │  │   Race & Load│
└──────────────┘  └────────────┘  └──────────────┘  └──────────────┘
```

### Core Architectural Safeguards
- **Consistent Access & Webhook Verification**: All administrative, governance, user-role, and merchant management routes verify explicit role capabilities on both Node Express and Cloudflare Workers. Payment, WhatsApp, and e-KYC webhooks require configured signing secrets instead of falling back to predictable default tokens, and encrypted vault keys are isolated from unrelated API keys.
- **Safe Outbound Connections & Rendered Output**: Every server-initiated outbound request (payment verification, messaging bridges, object storage, and TLS/domain inspection) validates destination addresses against internal and link-local IP ranges before connecting. Server-rendered structured metadata, canonical links, custom studio stylesheets, and analytics snippets are strictly escaped and validated before reaching the browser.
- **Concurrency, Persistence & Traffic Stability**: Booking writes acquire a per-slot lock and query targeted booking records instead of loading the entire database; fallback local storage serializes writes through an atomic temp-file swap queue so parallel updates never corrupt state; live payment event streams cap concurrent subscribers, and hot API endpoints enforce sensible rate and payload limits.

### Automated Verification & Stress-Testing Strategy
1. **Unit Verification**: Automated checks for QRIS payload & checksum generation, TOTP verification, signed demo session tokens, encrypted vault round-trips, URL/domain safety validators, and role-permission matrices.
2. **API & Cross-Runtime Parity Suite**: Automated end-to-end tests exercising both the live Express router and the Cloudflare Worker fetch handler (with simulated D1/R2 bindings) across authentication boundaries, role rejection (`401`/`403`), booking lifecycle, dynamic QRIS, webhook verification, storage/backups, and malformed-input handling.
3. **Concurrency & Load Stress Suite**:
   - **Double-Booking Race Test**: 50+ simultaneous booking requests targeting the exact same studio, date, and start time—verifying exactly `1` booking succeeds (`201`) and all competing requests cleanly receive `409 Conflict` with zero duplicate records.
   - **Mixed High-Concurrency Burst Test**: Parallel read/write bursts across health, bootstrap, catalog, public API v1, and booking endpoints—measuring p50/p95/p99 latency, requests per second, zero `5xx` errors, and intact persisted state after the load wave.
4. **Verification Report**: Document all resolved defects, security verifications, and measured benchmark results in a concise walkthrough summary alongside clean build and lint verification.
