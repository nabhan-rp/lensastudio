# LensaStudio Firestore Zero-Trust Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Global Default-Deny Safety Net**: Any path not explicitly matched is unconditionally denied (`allow read, write: if false;`).
2. **Verified Identity Invariant**: Every standard write operation requires `request.auth != null && request.auth.token.email_verified == true`.
3. **Path Variable Hardening (`isValidId`)**: All single-document target operations (`get`, `create`, `update`, `delete`) validate path IDs with `id is string && id.size() >= 1 && id.size() <= 128 && id.matches('^[a-zA-Z0-9_\\-]+$')`.
4. **PII Split-Collection & Atomicity Invariant**:
   - User PII (`email`, `preferredLang`, `preferredCurrency`, `kycStatus`) lives exclusively in `/users/{userId}/private/{docId}` and is readable ONLY by `request.auth.uid == userId || isAdmin()`.
   - Self-registration of `/users/{userId}/private/{docId}` requires atomic existence of `/users/{userId}/public/profile` via `existsAfter()` and enforces `role == 'customer'` and `kycStatus == 'unverified'` to prevent privilege escalation.
5. **Master Gate Relational Sync Invariant**:
   - Sub-collection `/merchants/{merchantId}/packages/{packageId}` requires `exists(/databases/$(database)/documents/merchants/$(merchantId))` and verifies `get(/databases/$(database)/documents/merchants/$(merchantId)).data.ownerUid == request.auth.uid` on writes.
6. **Booking Referential Integrity & Terminal State Locking**:
   - A `StudioBooking` in `/bookings/{bookingId}` can only be created if `incoming().customerUid == request.auth.uid`, `incoming().status == 'pending'`, and `exists(/databases/$(database)/documents/merchants/$(incoming().merchantId))` is true.
   - Once a booking reaches a terminal status (`completed` or `cancelled`), non-admin updates are locked out (`existing().status != 'completed' && existing().status != 'cancelled'`).
7. **Temporal Integrity & Immortal Fields**:
   - On `create`: `incoming().createdAt == request.time && incoming().updatedAt == request.time`.
   - On `update`: `incoming().createdAt == existing().createdAt && incoming().updatedAt == request.time`, and identity fields (`uid`, `ownerUid`, `customerUid`, `merchantId`, `packageId`) remain immutable.
8. **Secure List Queries (Query Enforcer)**:
   - `/merchants`: `allow list: if resource.data.isActive == true || (isSignedIn() && resource.data.ownerUid == request.auth.uid) || isAdmin();`
   - `/bookings`: `allow list: if isSignedIn() && (resource.data.customerUid == request.auth.uid || isAdmin());`

---

## 2. The "Dirty Dozen" Payloads (Adversarial Attack Vectors)

1. **Payload 1 (Identity Spoofing on Booking Create)**: Authenticated user `user_attacker` creates `/bookings/bk_01` with `customerUid: "user_victim"`. Must return `PERMISSION_DENIED`.
2. **Payload 2 (Self-Assigned Admin Role Escalation)**: Authenticated user `user_attacker` creates `/users/user_attacker/public/profile` with `role: "super_admin"`. Must return `PERMISSION_DENIED`.
3. **Payload 3 (Shadow Field Injection on Merchant Update)**: Studio owner updates `/merchants/m_01` with an undeclared ghost key `isVerifiedBadge: true`. Must return `PERMISSION_DENIED`.
4. **Payload 4 (Unverified Email Spoof Attack)**: User authenticated with `email: "nabhanraflipratama.scout@gmail.com"` but `email_verified: false` attempts to write `/merchants/m_01`. Must return `PERMISSION_DENIED`.
5. **Payload 5 (PII Cross-Tenant Read Leak)**: Authenticated user `user_attacker` attempts `get` on `/users/user_victim/private/info`. Must return `PERMISSION_DENIED`.
6. **Payload 6 (Unfiltered Blanket List Scraping on Bookings)**: Authenticated user `user_attacker` runs an unconstrained `list` query on `/bookings` without filtering `customerUid == request.auth.uid`. Must return `PERMISSION_DENIED`.
7. **Payload 7 (Orphaned Booking Write Without Existing Merchant)**: Customer creates `/bookings/bk_orphan` referencing non-existent `merchantId: "ghost_merchant_999"`. Must return `PERMISSION_DENIED`.
8. **Payload 8 (Master Gate Bypass on Subcollection Package Write)**: User `user_attacker` attempts to create `/merchants/m_01/packages/pkg_99` where `m_01` is owned by `user_owner`. Must return `PERMISSION_DENIED`.
9. **Payload 9 (Terminal State Lock Bypass on Completed Booking)**: Customer attempts to update `notes` on `/bookings/bk_completed` after `status` is already `'completed'`. Must return `PERMISSION_DENIED`.
10. **Payload 10 (Immortal Field Mutation on Update)**: Studio owner attempts to mutate `createdAt` or `ownerUid` during an update to `/merchants/m_01`. Must return `PERMISSION_DENIED`.
11. **Payload 11 (Value Poisoning / Oversized String Denial-of-Wallet)**: Customer updates `notes` on `/bookings/bk_01` with a 5,000-character string (exceeding `maxLength: 1000`) or wrong type (`notes: 12345`). Must return `PERMISSION_DENIED`.
12. **Payload 12 (Atomicity Violation on Private PII Registration)**: User creates `/users/user_01/private/info` without creating `/users/user_01/public/profile` in the same atomic transaction/batch. Must return `PERMISSION_DENIED`.
