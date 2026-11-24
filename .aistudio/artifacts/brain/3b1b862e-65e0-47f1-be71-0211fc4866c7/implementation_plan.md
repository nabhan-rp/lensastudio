# LensaStudio Complete Hybrid Parity, Multi-Driver Backup Snapshots & Private e-KYC Attachments

Close every remaining configuration and workflow gap discovered during codebase auditing: wire declarative config file precedence into the Cloudflare Worker, enable full Admin UI DB/Storage/Backup driver control across both runtimes, implement encrypted multi-driver backup snapshot export/restore (`R2`, `S3/MinIO`, `Local Disk`), and add private multi-driver document attachment uploads to e-KYC submissions.

---

### User Review & Critical Decisions

> [!IMPORTANT] All scope and feature choices were confirmed in Phase 1 clarification answers and are reflected in full below.

- **Confirmed Decision 1 (Full Gap Closure & Audit)**: Resolve every identified gap—declarative config parity on Edge, Admin UI DB/Storage driver synchronization, multi-driver backup execution, e-KYC attachment uploads, and any related edge-cases uncovered during verification.
- **Confirmed Decision 2 (Multi-Driver Encrypted Backup Snapshots)**: Extend snapshot export, listing, download, restore, and deletion beyond Google Drive to natively support **Cloudflare R2**, **AWS S3 / MinIO**, and **Path-Confined Local Disk (`data/backups`)**.
- **Confirmed Decision 3 (Private e-KYC Document Storage)**: Support uploading verification documents (KTP, Passport, SIM, NPWP, or selfie) directly during e-KYC submission via the active Multi-Driver Object Storage while strictly isolating them from public CDN streaming.

---

### 1. Overview & Core Concept

- **What It Does**: Unifies configuration precedence (`Admin UI` > `Env Vars` > `Declarative Config File` > `Auto`), completes self-hosted and 100%-Cloudflare backup/restore workflows without requiring Google Drive OAuth, and lets applicants attach identity documents directly in the e-KYC pipeline.
- **Target Audience / Persona**: Self-hosters running Docker/VPS, Cloudflare Workers/D1/R2 operators, Business Admins managing multi-tenant studio configurations, and applicants/reviewers completing e-KYC compliance.
- **Key Value**: Guarantees 100% parity between what administrators configure in the Dashboard UI / config files and how the Node Express and Cloudflare Worker runtimes actually store data, snapshots, and sensitive identity attachments.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  - **3-Layer Configuration Control**: Developers configure defaults in the declarative config file, override via environment variables/Worker secrets, or adjust live in **Admin → Env, DB, Storage & SMTP** (including `edge_memory`, `cloudflare_d1`, `postgresql`, `json_fallback`, `explicitStorageDriver`, and `backupDriver`), with immediate reflection in the live **Runtime Posture** banner.
  - **Multi-Driver Snapshot Backup & Restore**: Inside **Drive Backup, CDN & Hybrid Storage**, admins can trigger encrypted snapshot exports directly to **Cloudflare R2**, **S3 / MinIO**, or **Local Disk (`data/backups`)** (in addition to Google Drive Private/Open spaces), browse stored snapshots, download decrypted JSON copies, one-click restore platform data, or delete obsolete snapshots.
  - **e-KYC Document Attachment & Review**: Inside **Admin / User → e-KYC, Blog Policy & 7-Tier RBAC**, applicants select an optional ID/selfie document image or PDF alongside their form submission. After upload, the submission row displays a verified attachment badge allowing authorized reviewers and the applicant themselves to securely view or download the attached document.
- **Visual Identity & Theme**:
  - Matches LensaStudio's clean studio editorial surface palette (`--bg-surface`, `--bg-canvas`, `--border-hairline`, `--accent-primary`) with crisp monospace metadata indicators and clear bilingual ID/EN descriptions.
- **Interactive Feedback & Motion**:
  - Explicit upload/backup progress states, loading spinners, confirmation prompts before destructive snapshot restores, clear size/type validation messages, and full Error Boundary recovery across all Admin and Role tabs.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1: Isomorphic 4-Tier Configuration Precedence (`Admin UI` > `Env` > `Config File` > `Auto`)**
  - *Chosen Approach*: Bundle the declarative JSON config directly into the Cloudflare Worker entrypoint alongside Node's runtime reader, and evaluate both DB and Storage overrides across Admin UI settings, environment bindings/variables, and config defaults consistently.
  - *Why*: Eliminates drift where a setting written to the declarative config file or saved in the Admin DB panel worked on Node Express but was ignored on Cloudflare Workers.
  - *Alternatives Considered*: Keeping config files Node-only—rejected because Edge self-hosters also customize defaults declaratively before deploying.
- **Decision 2: Encrypted Multi-Driver Backup Snapshots (`AES-256-GCM`)**
  - *Chosen Approach*: Serialize full platform snapshots into encrypted envelopes using WebCrypto PBKDF2 + AES-256-GCM (matching the existing Edge Vault cipher) and store them under a dedicated backup prefix/directory (`data/backups` on Node local disk, or `backups/` key prefix on R2/S3/MinIO) with dedicated admin-only backup API routes.
  - *Why*: Keeps backups portable across Node and Cloudflare Workers without requiring external Google Workspace OAuth, while protecting sensitive platform records at rest.
  - *Alternatives Considered*: Plaintext JSON backups—rejected to prevent unencrypted PII exposure in object buckets or local disk backups.
- **Decision 3: Private Access Control for e-KYC Attachments**
  - *Chosen Approach*: Upload e-KYC documents with `visibility: 'private'` so public unauthenticated CDN media streaming refuses to serve them (`HTTP 403`), and expose a dedicated authenticated retrieval endpoint restricted strictly to the submitting user and users with KYC review capabilities.
  - *Why*: National ID cards, passports, and tax documents must never leak onto open CDN URLs even when stored in the same multi-driver object bucket as public portfolio photography.
  - *Alternatives Considered*: Serving KYC documents through the public cached CDN path—rejected due to privacy and compliance risks.

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                         LensaStudio Admin & User UI                         │
│  ┌──────────────────────┐  ┌─────────────────────────┐  ┌─────────────────┐ │
│  │ Admin Infra Panel    │  │ Multi-Driver Backup &   │  │ e-KYC Form &    │ │
│  │ - DB/Storage Drivers │  │   Object Storage Panel  │  │   Review Queue  │ │
│  │ - Runtime Posture    │  │ - R2/S3/Local/Drive     │  │ - ID File Upload│ │
│  └──────────┬───────────┘  └────────────┬────────────┘  └────────┬────────┘ │
└─────────────┼───────────────────────────┼────────────────────────┼──────────┘
              │                           │                        │
              ▼                           ▼                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                Shared Config, WebCrypto & Access Control Layer              │
│  Precedence: Admin UI Settings  >  Env / Secrets  >  Config File  >  Auto   │
│  Security:   AES-256-GCM Backup Vault · Private KYC Guard (403 on CDN)      │
└───────────────────────────────┬───────────────────────────────┬─────────────┘
                                │                               │
                ┌───────────────▼─────────────┐   ┌─────────────▼─────────────┐
                │   Node.js Express Runtime   │   │  Cloudflare Worker Edge   │
                │ - Postgres / JSON DB        │   │ - D1 SQLite / Edge Memory │
                │ - R2 / S3 / Drive /         │   │ - R2 Bucket / S3 SigV4    │
                │   Confined Disk (uploads &  │   │ - Edge Cache (Public Only)│
                │   backups)                  │   │ - Cron Scheduled Sweeps   │
                └─────────────────────────────┘   └───────────────────────────┘
```

- **Data Model & State**:
  - **Unified Config Resolution**: Combines runtime policy, database driver (`cloudflare_d1`, `postgresql`, `json_fallback`, `edge_memory`), primary media driver, and backup snapshot driver into a consistent system capabilities state reported to the UI.
  - **Backup Snapshot Envelopes**: Encrypted JSON payloads storing timestamp, version, record counts, and serialized platform tables, tagged with driver metadata and byte size.
  - **KYC Submission Attachment Metadata**: Links each KYC submission to its uploaded storage object key, storage driver, filename, and content type inside structured submission summary metadata without breaking existing SQL schemas.
- **Interactive Component & State Mapping**:
  - **Infra Settings**: Selecting DB, Primary Storage, or Backup Target updates persisted platform settings and refreshes capabilities/posture indicators immediately.
  - **Backup Actions**: Clicking Create Snapshot exports & encrypts DB state to the selected backup driver (`R2`, `S3/MinIO`, or `Local Disk`); clicking Download/Restore/Delete fetches/decrypts/restores or removes snapshots with live toast feedback.
  - **e-KYC Attachment Flow**: Selecting an ID image/PDF in the KYC form uploads the private object first (`visibility: 'private'`), submits the KYC verification payload referencing that private key, and renders a secure download/preview trigger in the review table.
- **Security Safeguards**:
  - Private objects (`visibility: 'private'`) are explicitly rejected on unauthenticated public CDN media endpoints and gated behind authenticated ownership or KYC-reviewer checks.
  - Local disk storage enforces separate directory confinement for public uploads (`data/uploads`) and encrypted backups (`data/backups`), blocking path traversal.
  - Encryption keys, S3/R2 secrets, and database credentials stay strictly server-side with ephemeral fallback protection when unconfigured, and all database operations remain parameterized.
