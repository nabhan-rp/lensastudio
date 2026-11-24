/**
 * Phase 0 & Phase 5 Firestore Security Rules Test Suite
 * Verifies that all "Dirty Dozen" adversarial payloads return PERMISSION_DENIED.
 */

export interface SimulatedRuleContext {
  auth: {
    uid: string;
    token: {
      email?: string;
      email_verified?: boolean;
    };
  } | null;
  requestTimeIso: string;
  existingDocs: Record<string, Record<string, unknown>>;
  afterDocs: Record<string, Record<string, unknown>>;
}

export interface DirtyDozenTestCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  context: SimulatedRuleContext;
  expectedResult: 'PERMISSION_DENIED';
}

const NOW = '2026-11-23T22:15:00.000Z';

export const DIRTY_DOZEN_TEST_CASES: DirtyDozenTestCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing on Booking Create',
    operation: 'create',
    path: '/bookings/bk_01',
    payload: {
      customerUid: 'user_victim',
      merchantId: 'm_01',
      packageId: 'pkg_01',
      sessionDate: '2026-12-01',
      sessionTime: '10:00',
      locationAddress: 'Jakarta Archive Studio',
      notes: 'Editorial session',
      status: 'pending',
      totalAmountIdr: 3500000,
      currency: 'IDR',
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_attacker', token: { email: 'attacker@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: { '/merchants/m_01': { ownerUid: 'user_owner', isActive: true } },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Self-Assigned Admin Role Escalation',
    operation: 'create',
    path: '/users/user_attacker/public/profile',
    payload: {
      uid: 'user_attacker',
      displayName: 'Attacker',
      avatarUrl: 'https://example.com/a.jpg',
      role: 'super_admin',
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_attacker', token: { email: 'attacker@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {},
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Shadow Field Injection on Merchant Update',
    operation: 'update',
    path: '/merchants/m_01',
    payload: {
      ownerUid: 'user_owner',
      slug: 'lensa-jakarta',
      studioName: 'Lensa Jakarta',
      tagline: 'Fine Art Studio',
      city: 'Jakarta',
      isActive: true,
      isVerifiedBadge: true, // Ghost field
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_owner', token: { email: 'owner@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {
        '/merchants/m_01': {
          ownerUid: 'user_owner',
          slug: 'lensa-jakarta',
          studioName: 'Lensa Jakarta',
          tagline: 'Fine Art Studio',
          city: 'Jakarta',
          isActive: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Unverified Email Spoof Attack',
    operation: 'create',
    path: '/merchants/m_01',
    payload: {
      ownerUid: 'spoof_admin',
      slug: 'spoof-studio',
      studioName: 'Spoof Studio',
      tagline: 'Tagline',
      city: 'Jakarta',
      isActive: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: {
        uid: 'spoof_admin',
        token: { email: 'nabhanraflipratama.scout@gmail.com', email_verified: false },
      },
      requestTimeIso: NOW,
      existingDocs: {},
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'PII Cross-Tenant Read Leak',
    operation: 'get',
    path: '/users/user_victim/private/info',
    context: {
      auth: { uid: 'user_attacker', token: { email: 'attacker@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {
        '/users/user_victim/private/info': {
          uid: 'user_victim',
          email: 'victim@example.com',
          preferredLang: 'id',
          preferredCurrency: 'IDR',
          kycStatus: 'unverified',
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Unfiltered Blanket List Scraping on Bookings',
    operation: 'list',
    path: '/bookings',
    context: {
      auth: { uid: 'user_attacker', token: { email: 'attacker@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {
        '/bookings/bk_victim': {
          customerUid: 'user_victim',
          merchantId: 'm_01',
          status: 'confirmed',
        },
      },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Orphaned Booking Write Without Existing Merchant',
    operation: 'create',
    path: '/bookings/bk_orphan',
    payload: {
      customerUid: 'user_customer',
      merchantId: 'ghost_merchant_999',
      packageId: 'pkg_01',
      sessionDate: '2026-12-01',
      sessionTime: '10:00',
      locationAddress: 'Jakarta',
      notes: 'Orphan test',
      status: 'pending',
      totalAmountIdr: 1500000,
      currency: 'IDR',
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_customer', token: { email: 'cust@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {},
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Master Gate Bypass on Subcollection Package Write',
    operation: 'create',
    path: '/merchants/m_01/packages/pkg_99',
    payload: {
      merchantId: 'm_01',
      ownerUid: 'user_attacker',
      title: 'Unauthorized Package',
      category: 'Editorial',
      description: 'Injected package',
      durationMinutes: 60,
      priceIdr: 1000000,
      priceUsd: 70,
      isFeatured: false,
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_attacker', token: { email: 'attacker@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {
        '/merchants/m_01': { ownerUid: 'user_owner', isActive: true },
      },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Terminal State Lock Bypass on Completed Booking',
    operation: 'update',
    path: '/bookings/bk_completed',
    payload: {
      customerUid: 'user_customer',
      merchantId: 'm_01',
      packageId: 'pkg_01',
      sessionDate: '2026-12-01',
      sessionTime: '10:00',
      locationAddress: 'Jakarta',
      notes: 'Mutating completed booking',
      status: 'completed',
      totalAmountIdr: 1500000,
      currency: 'IDR',
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_customer', token: { email: 'cust@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {
        '/bookings/bk_completed': {
          customerUid: 'user_customer',
          merchantId: 'm_01',
          packageId: 'pkg_01',
          sessionDate: '2026-12-01',
          sessionTime: '10:00',
          locationAddress: 'Jakarta',
          notes: 'Original notes',
          status: 'completed',
          totalAmountIdr: 1500000,
          currency: 'IDR',
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Immortal Field Mutation on Update',
    operation: 'update',
    path: '/merchants/m_01',
    payload: {
      ownerUid: 'user_new_owner',
      slug: 'lensa-jakarta',
      studioName: 'Lensa Jakarta',
      tagline: 'Updated tagline',
      city: 'Jakarta',
      isActive: true,
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_owner', token: { email: 'owner@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {
        '/merchants/m_01': {
          ownerUid: 'user_owner',
          slug: 'lensa-jakarta',
          studioName: 'Lensa Jakarta',
          tagline: 'Original tagline',
          city: 'Jakarta',
          isActive: true,
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value Poisoning / Oversized String Denial-of-Wallet',
    operation: 'update',
    path: '/bookings/bk_01',
    payload: {
      customerUid: 'user_customer',
      merchantId: 'm_01',
      packageId: 'pkg_01',
      sessionDate: '2026-12-01',
      sessionTime: '10:00',
      locationAddress: 'Jakarta',
      notes: 'X'.repeat(5000),
      status: 'pending',
      totalAmountIdr: 1500000,
      currency: 'IDR',
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_customer', token: { email: 'cust@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {
        '/bookings/bk_01': {
          customerUid: 'user_customer',
          merchantId: 'm_01',
          packageId: 'pkg_01',
          sessionDate: '2026-12-01',
          sessionTime: '10:00',
          locationAddress: 'Jakarta',
          notes: 'Initial note',
          status: 'pending',
          totalAmountIdr: 1500000,
          currency: 'IDR',
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
      afterDocs: {},
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Atomicity Violation on Private PII Registration',
    operation: 'create',
    path: '/users/user_01/private/info',
    payload: {
      uid: 'user_01',
      email: 'user01@example.com',
      preferredLang: 'id',
      preferredCurrency: 'IDR',
      kycStatus: 'unverified',
      createdAt: NOW,
      updatedAt: NOW,
    },
    context: {
      auth: { uid: 'user_01', token: { email: 'user01@example.com', email_verified: true } },
      requestTimeIso: NOW,
      existingDocs: {},
      afterDocs: {}, // Missing /users/user_01/public/profile in atomic batch
    },
    expectedResult: 'PERMISSION_DENIED',
  },
];
