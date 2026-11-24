import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditLogs,
  blogComments,
  blogPosts,
  blogRatings,
  blogReactions,
  bookings,
  domainErrorLogs,
  kycSubmissions,
  merchants,
  notificationsLog,
  packages,
  payments,
  platformSettings,
  portfolioItems,
  reviews,
  supportTickets,
  tenantDomains,
  ticketMessages,
  users,
} from './schema.ts';
import { INITIAL_SEED } from './seed-data.ts';
import { generateDynamicQrisPayload } from '../lib/qris.ts';
import {
  getBootAppEnv,
  isAppEnvLocked,
  normalizeAppEnv,
  resolveEnvironmentPolicy,
} from '../lib/env-policy.ts';
import {
  extractPublicVaultStatus,
  sanitizeStorageConfigJsonForClient,
} from '../lib/encrypted-vault.ts';
import { normalizeDbDriverSelection } from '../lib/runtime-config.ts';
import {
  readLensaConfigFile,
  resolveConfiguredDbPreference,
} from '../server/storage-driver.ts';
import type {
  AiFeatureConfig,
  AppEnvironmentMode,
  BlogReactionType,
  EnvironmentPolicy,
  KycProviderId,
  PublicApiKeyRecord,
  ResolvedTenantContext,
  StaffDepartment,
  SupportTicketCategory,
  SupportTicketPriority,
  SupportTicketStatus,
  TemplateAutoHideSummary,
  TemplateVisibilityMode,
  UserRole,
} from '../types/platform.ts';

export class StrictSqlUnavailableError extends Error {
  status = 503;
  constructor(message = 'Production mode requires an active PostgreSQL connection. JSON fallback is disabled.') {
    super(message);
    this.name = 'StrictSqlUnavailableError';
  }
}

export class SlotConflictError extends Error {
  status = 409;
  constructor(
    message = 'Time slot already reserved for this studio. Please pick another time or date.'
  ) {
    super(message);
    this.name = 'SlotConflictError';
  }
}

const slotMutexQueues = new Map<string, Promise<unknown>>();
let bookingCodeSequence = 0;

function withSlotLock<T>(slotKey: string, task: () => Promise<T>): Promise<T> {
  const prev = slotMutexQueues.get(slotKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  slotMutexQueues.set(slotKey, chained);

  return prev.then(async () => {
    try {
      return await task();
    } finally {
      release();
      if (slotMutexQueues.get(slotKey) === chained) {
        slotMutexQueues.delete(slotKey);
      }
    }
  });
}

function generateUniqueBookingCode(): string {
  bookingCodeSequence = (bookingCodeSequence + 1) % 10000;
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  const seq = String(bookingCodeSequence).padStart(4, '0');
  return `LNS-2026-${seq}-${rand}`;
}

function toIso(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : String(val);
}

function toIsoNullable(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

interface FallbackStore {
  users: Array<{
    id: number;
    uid: string;
    email: string;
    fullName: string;
    avatarUrl: string;
    role: string;
    staffDepartment: string;
    assignedMerchantId: number | null;
    kycStatus: string;
    twoFactorEnabled: boolean;
    twoFactorSecret: string;
    preferredLang: string;
    preferredCurrency: string;
    createdAt: string;
  }>;
  merchants: typeof INITIAL_SEED.merchants;
  packages: typeof INITIAL_SEED.packages;
  portfolioItems: typeof INITIAL_SEED.portfolioItems;
  bookings: typeof INITIAL_SEED.bookings;
  payments: typeof INITIAL_SEED.payments;
  reviews: typeof INITIAL_SEED.reviews;
  notificationsLog: typeof INITIAL_SEED.notificationsLog;
  platformSettings: typeof INITIAL_SEED.platformSettings;
  auditLogs: typeof INITIAL_SEED.auditLogs;
  tenantDomains: typeof INITIAL_SEED.tenantDomains;
  domainErrorLogs: typeof INITIAL_SEED.domainErrorLogs;
  blogPosts: Array<Omit<(typeof INITIAL_SEED.blogPosts)[number], 'merchantId'> & { merchantId: number | null }>;
  blogComments: Array<
    Omit<(typeof INITIAL_SEED.blogComments)[number], 'parentId'> & { parentId: number | null }
  >;
  blogReactions: typeof INITIAL_SEED.blogReactions;
  blogRatings: typeof INITIAL_SEED.blogRatings;
  supportTickets: Array<
    Omit<(typeof INITIAL_SEED.supportTickets)[number], 'merchantId'> & { merchantId: number | null }
  >;
  ticketMessages: typeof INITIAL_SEED.ticketMessages;
  kycSubmissions: Array<Omit<(typeof INITIAL_SEED.kycSubmissions)[number], 'merchantId'> & { merchantId: number | null }>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'lensastudio-store.json');

let memoryStore: FallbackStore | null = null;
let cachedAppEnvMode: AppEnvironmentMode | null = null;
let cachedAdminDbEndpointsJson: string | null = null;
let lastDbDriverActive: 'postgresql' | 'json_fallback' = 'postgresql';

function extractModeFromDbJson(dbEndpointsJson?: string): AppEnvironmentMode | null {
  if (!dbEndpointsJson) return null;
  try {
    const parsed = JSON.parse(dbEndpointsJson);
    if (parsed?.appEnvMode) return normalizeAppEnv(parsed.appEnvMode);
  } catch {
    // ignore malformed json
  }
  return null;
}

function getEffectiveAdminDbEndpointsJson(): string {
  if (cachedAdminDbEndpointsJson !== null) return cachedAdminDbEndpointsJson;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8')) as FallbackStore;
      if (raw?.platformSettings?.dbEndpointsJson) {
        cachedAdminDbEndpointsJson = raw.platformSettings.dbEndpointsJson;
        return cachedAdminDbEndpointsJson;
      }
    }
  } catch {
    // ignore
  }
  return INITIAL_SEED.platformSettings.dbEndpointsJson;
}

function getEffectiveAppEnvMode(): AppEnvironmentMode {
  if (isAppEnvLocked()) return getBootAppEnv();
  if (cachedAppEnvMode) return cachedAppEnvMode;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8')) as FallbackStore;
      const fromStore = extractModeFromDbJson(raw?.platformSettings?.dbEndpointsJson);
      if (fromStore) {
        cachedAppEnvMode = fromStore;
        return fromStore;
      }
    }
  } catch {
    // fallback to boot env
  }
  return getBootAppEnv();
}

function loadFallbackStore(allowSeed = true): FallbackStore {
  if (memoryStore) return memoryStore;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8')) as Partial<FallbackStore>;
      let migrated = false;
      const hydrated: FallbackStore = {
        users: Array.isArray(raw.users)
          ? raw.users.map((u) => ({
              ...u,
              staffDepartment: u.staffDepartment ?? '',
              assignedMerchantId: u.assignedMerchantId ?? null,
              kycStatus: u.kycStatus ?? 'unverified',
            }))
          : [],
        merchants: raw.merchants ?? (allowSeed ? structuredClone(INITIAL_SEED.merchants) : []),
        packages: raw.packages ?? (allowSeed ? structuredClone(INITIAL_SEED.packages) : []),
        portfolioItems:
          raw.portfolioItems ?? (allowSeed ? structuredClone(INITIAL_SEED.portfolioItems) : []),
        bookings: raw.bookings ?? (allowSeed ? structuredClone(INITIAL_SEED.bookings) : []),
        payments: raw.payments ?? (allowSeed ? structuredClone(INITIAL_SEED.payments) : []),
        reviews: raw.reviews ?? (allowSeed ? structuredClone(INITIAL_SEED.reviews) : []),
        notificationsLog:
          raw.notificationsLog ?? (allowSeed ? structuredClone(INITIAL_SEED.notificationsLog) : []),
        platformSettings: {
          ...structuredClone(INITIAL_SEED.platformSettings),
          ...(raw.platformSettings || {}),
          kycConfigJson:
            raw.platformSettings?.kycConfigJson || INITIAL_SEED.platformSettings.kycConfigJson,
          blogConfigJson:
            raw.platformSettings?.blogConfigJson || INITIAL_SEED.platformSettings.blogConfigJson,
          paymentConfigJson:
            raw.platformSettings?.paymentConfigJson || INITIAL_SEED.platformSettings.paymentConfigJson,
          aiConfigJson:
            raw.platformSettings?.aiConfigJson || INITIAL_SEED.platformSettings.aiConfigJson,
          analyticsConfigJson:
            raw.platformSettings?.analyticsConfigJson ||
            INITIAL_SEED.platformSettings.analyticsConfigJson,
          apiKeysJson:
            raw.platformSettings?.apiKeysJson || INITIAL_SEED.platformSettings.apiKeysJson,
          templateVisibilityMode:
            raw.platformSettings?.templateVisibilityMode ||
            INITIAL_SEED.platformSettings.templateVisibilityMode,
        },
        auditLogs: raw.auditLogs ?? (allowSeed ? structuredClone(INITIAL_SEED.auditLogs) : []),
        tenantDomains:
          raw.tenantDomains ?? (allowSeed ? structuredClone(INITIAL_SEED.tenantDomains) : []),
        domainErrorLogs:
          raw.domainErrorLogs ?? (allowSeed ? structuredClone(INITIAL_SEED.domainErrorLogs) : []),
        blogPosts: raw.blogPosts ?? (allowSeed ? structuredClone(INITIAL_SEED.blogPosts) : []),
        blogComments: Array.isArray(raw.blogComments)
          ? raw.blogComments.map((c) => ({ ...c, parentId: c.parentId ?? null }))
          : allowSeed
            ? structuredClone(INITIAL_SEED.blogComments)
            : [],
        blogReactions:
          raw.blogReactions ?? (allowSeed ? structuredClone(INITIAL_SEED.blogReactions) : []),
        blogRatings:
          raw.blogRatings ?? (allowSeed ? structuredClone(INITIAL_SEED.blogRatings) : []),
        supportTickets:
          raw.supportTickets ?? (allowSeed ? structuredClone(INITIAL_SEED.supportTickets) : []),
        ticketMessages:
          raw.ticketMessages ?? (allowSeed ? structuredClone(INITIAL_SEED.ticketMessages) : []),
        kycSubmissions:
          raw.kycSubmissions ?? (allowSeed ? structuredClone(INITIAL_SEED.kycSubmissions) : []),
      };
      if (hydrated.users.length === 0 && allowSeed) {
        hydrated.users = structuredClone(INITIAL_SEED.demoCrewUsers);
        migrated = true;
      }
      if (
        !raw.tenantDomains ||
        !raw.blogPosts ||
        !raw.kycSubmissions ||
        !raw.blogReactions ||
        !raw.blogRatings ||
        !raw.supportTickets ||
        !raw.ticketMessages
      ) {
        migrated = true;
      }
      memoryStore = hydrated;
      const fromStore = extractModeFromDbJson(memoryStore?.platformSettings?.dbEndpointsJson);
      if (fromStore) cachedAppEnvMode = fromStore;
      if (migrated) saveFallbackStore(memoryStore);
      return memoryStore;
    }
  } catch {
    // Initialize fresh fallback store if disk read fails
  }
  memoryStore = allowSeed
    ? {
        users: structuredClone(INITIAL_SEED.demoCrewUsers),
        merchants: structuredClone(INITIAL_SEED.merchants),
        packages: structuredClone(INITIAL_SEED.packages),
        portfolioItems: structuredClone(INITIAL_SEED.portfolioItems),
        bookings: structuredClone(INITIAL_SEED.bookings),
        payments: structuredClone(INITIAL_SEED.payments),
        reviews: structuredClone(INITIAL_SEED.reviews),
        notificationsLog: structuredClone(INITIAL_SEED.notificationsLog),
        platformSettings: structuredClone(INITIAL_SEED.platformSettings),
        auditLogs: structuredClone(INITIAL_SEED.auditLogs),
        tenantDomains: structuredClone(INITIAL_SEED.tenantDomains),
        domainErrorLogs: structuredClone(INITIAL_SEED.domainErrorLogs),
        blogPosts: structuredClone(INITIAL_SEED.blogPosts),
        blogComments: structuredClone(INITIAL_SEED.blogComments),
        blogReactions: structuredClone(INITIAL_SEED.blogReactions),
        blogRatings: structuredClone(INITIAL_SEED.blogRatings),
        supportTickets: structuredClone(INITIAL_SEED.supportTickets),
        ticketMessages: structuredClone(INITIAL_SEED.ticketMessages),
        kycSubmissions: structuredClone(INITIAL_SEED.kycSubmissions),
      }
    : {
        users: [],
        merchants: [],
        packages: [],
        portfolioItems: [],
        bookings: [],
        payments: [],
        reviews: [],
        notificationsLog: [],
        platformSettings: structuredClone(INITIAL_SEED.platformSettings),
        auditLogs: [],
        tenantDomains: [],
        domainErrorLogs: [],
        blogPosts: [],
        blogComments: [],
        blogReactions: [],
        blogRatings: [],
        supportTickets: [],
        ticketMessages: [],
        kycSubmissions: [],
      };
  saveFallbackStore(memoryStore);
  return memoryStore;
}

let fallbackWriteCounter = 0;

function saveFallbackStore(store: FallbackStore) {
  memoryStore = store;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const payload = JSON.stringify(store, null, 2);
    fallbackWriteCounter = (fallbackWriteCounter + 1) % 1_000_000;
    const tempPath = `${STORE_PATH}.${process.pid}.${fallbackWriteCounter}.tmp`;
    fs.writeFileSync(tempPath, payload, 'utf-8');
    fs.renameSync(tempPath, STORE_PATH);
  } catch {
    // Serverless read-only FS fallback keeps state in memoryStore
  }
}

let pgUnavailableUntil = 0;

function extractErrorDetails(error: unknown): string {
  const parts: string[] = [];
  let cur: any = error;
  for (let i = 0; i < 4 && cur; i++) {
    if (cur.code) parts.push(String(cur.code));
    if (cur.message) parts.push(String(cur.message));
    if (Array.isArray(cur.errors)) {
      for (const sub of cur.errors) {
        if (sub?.code) parts.push(String(sub.code));
        if (sub?.message) parts.push(String(sub.message));
      }
    }
    cur = cur.cause;
  }
  return parts.join(' | ');
}

async function withPgOrFallback<T>(
  pgFn: () => Promise<T>,
  fallbackFn: (store: FallbackStore) => T,
  options: { allowUnlockedProductionReadFallback?: boolean } = {}
): Promise<T> {
  const policy = resolveEnvironmentPolicy(getEffectiveAppEnvMode(), lastDbDriverActive);
  const dbPref = resolveConfiguredDbPreference(getEffectiveAdminDbEndpointsJson());
  const requestedDbDriver = normalizeDbDriverSelection(dbPref.configuredDriver);

  if (
    (requestedDbDriver === 'json_fallback' || requestedDbDriver === 'edge_memory') &&
    policy.allowDbFallback
  ) {
    lastDbDriverActive = 'json_fallback';
    return fallbackFn(loadFallbackStore(policy.autoSeedDemoData));
  }

  if (Date.now() < pgUnavailableUntil && policy.allowDbFallback && dbPref.source !== 'admin_ui') {
    lastDbDriverActive = 'json_fallback';
    return fallbackFn(loadFallbackStore(policy.autoSeedDemoData));
  }

  try {
    const result = await pgFn();
    lastDbDriverActive = 'postgresql';
    return result;
  } catch (error) {
    const details = extractErrorDetails(error);
    const isConnectionOrSchemaMissing =
      details.includes('ENOENT') ||
      details.includes('ECONNREFUSED') ||
      details.includes('ETIMEDOUT') ||
      details.includes('ENOTFOUND') ||
      details.includes('EACCES') ||
      details.includes('Connection terminated') ||
      details.includes('does not exist') ||
      details.includes('42P01') ||
      details.includes('3D000') ||
      details.includes('28P01') ||
      details.includes('PERMISSION_DENIED');

    if (isConnectionOrSchemaMissing) {
      lastDbDriverActive = 'json_fallback';
      const canFallback =
        policy.allowDbFallback ||
        (!policy.envLocked && Boolean(options.allowUnlockedProductionReadFallback));

      if (!canFallback) {
        throw new StrictSqlUnavailableError();
      }

      pgUnavailableUntil = Date.now() + 30_000;
      const store = loadFallbackStore(policy.autoSeedDemoData);
      return fallbackFn(store);
    }
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

async function ensurePgSeeded(allowSeed: boolean) {
  const existingSettings = await db.select({ id: platformSettings.id }).from(platformSettings).limit(1);
  if (existingSettings.length === 0) {
    await db.insert(platformSettings).values({
      tenancyMode: INITIAL_SEED.platformSettings.tenancyMode,
      primaryMerchantId: INITIAL_SEED.platformSettings.primaryMerchantId,
      themeMode: INITIAL_SEED.platformSettings.themeMode,
      activeThemeXml: INITIAL_SEED.platformSettings.activeThemeXml,
      customCss: INITIAL_SEED.platformSettings.customCss,
      smtpConfigJson: INITIAL_SEED.platformSettings.smtpConfigJson,
      whatsappConfigJson: INITIAL_SEED.platformSettings.whatsappConfigJson,
      storageConfigJson: INITIAL_SEED.platformSettings.storageConfigJson,
      dbEndpointsJson: INITIAL_SEED.platformSettings.dbEndpointsJson,
      kycConfigJson: INITIAL_SEED.platformSettings.kycConfigJson,
      blogConfigJson: INITIAL_SEED.platformSettings.blogConfigJson,
      paymentConfigJson: INITIAL_SEED.platformSettings.paymentConfigJson,
      aiConfigJson: INITIAL_SEED.platformSettings.aiConfigJson,
      analyticsConfigJson: INITIAL_SEED.platformSettings.analyticsConfigJson,
      apiKeysJson: INITIAL_SEED.platformSettings.apiKeysJson,
      templateVisibilityMode: INITIAL_SEED.platformSettings.templateVisibilityMode,
      updatedBy: 'seed',
    });
  }

  if (!allowSeed) return;

  const existing = await db.select({ id: merchants.id }).from(merchants).limit(1);
  if (existing.length > 0) return;

  for (const m of INITIAL_SEED.merchants) {
    await db.insert(merchants).values({
      ownerUid: m.ownerUid,
      slug: m.slug,
      studioName: m.studioName,
      tagline: m.tagline,
      bio: m.bio,
      city: m.city,
      address: m.address,
      latitude: m.latitude,
      longitude: m.longitude,
      avatarUrl: m.avatarUrl,
      coverUrl: m.coverUrl,
      qrisMerchantId: m.qrisMerchantId,
      qrisMerchantName: m.qrisMerchantName,
      ratingAvg: m.ratingAvg,
      reviewCount: m.reviewCount,
      commissionRateBps: m.commissionRateBps,
      isActive: m.isActive,
    }).onConflictDoNothing();
  }

  for (const p of INITIAL_SEED.packages) {
    await db.insert(packages).values({
      merchantId: p.merchantId,
      title: p.title,
      category: p.category,
      description: p.description,
      durationMinutes: p.durationMinutes,
      priceIdr: p.priceIdr,
      priceUsd: p.priceUsd,
      deliverablesJson: p.deliverablesJson,
      isFeatured: p.isFeatured,
    });
  }

  for (const item of INITIAL_SEED.portfolioItems) {
    await db.insert(portfolioItems).values({
      merchantId: item.merchantId,
      title: item.title,
      category: item.category,
      imageUrl: item.imageUrl,
      aspectRatio: item.aspectRatio,
      cameraModel: item.cameraModel,
      lens: item.lens,
      aperture: item.aperture,
      shutterSpeed: item.shutterSpeed,
      iso: item.iso,
      locationName: item.locationName,
    });
  }
}

export async function upsertUserSession(params: {
  uid: string;
  email: string;
  fullName?: string;
  avatarUrl?: string;
}) {
  return withPgOrFallback(
    async () => {
      const existing = await db.select().from(users).where(eq(users.uid, params.uid)).limit(1);
      const isSuperOwner = params.email.toLowerCase().includes('nabhanraflipratama');
      if (existing.length > 0) {
        const nextRole =
          isSuperOwner && existing[0].role === 'admin' ? 'super_admin' : existing[0].role;
        const [updated] = await db
          .update(users)
          .set({
            email: params.email,
            fullName: params.fullName || existing[0].fullName,
            avatarUrl: params.avatarUrl || existing[0].avatarUrl,
            role: nextRole,
          })
          .where(eq(users.uid, params.uid))
          .returning();
        return { ...updated, createdAt: toIso(updated.createdAt) };
      }
      const [inserted] = await db
        .insert(users)
        .values({
          uid: params.uid,
          email: params.email,
          fullName: params.fullName || params.email.split('@')[0],
          avatarUrl: params.avatarUrl || '',
          role: isSuperOwner ? 'super_admin' : 'customer',
          staffDepartment: '',
          assignedMerchantId: null,
          kycStatus: 'unverified',
          preferredLang: 'id',
          preferredCurrency: 'IDR',
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: { email: params.email },
        })
        .returning();
      return { ...inserted, createdAt: toIso(inserted.createdAt) };
    },
    (store) => {
      const isSuperOwner = params.email.toLowerCase().includes('nabhanraflipratama');
      const idx = store.users.findIndex((u) => u.uid === params.uid);
      if (idx >= 0) {
        const nextRole =
          isSuperOwner && store.users[idx].role === 'admin'
            ? 'super_admin'
            : store.users[idx].role;
        store.users[idx] = {
          ...store.users[idx],
          email: params.email,
          fullName: params.fullName || store.users[idx].fullName,
          avatarUrl: params.avatarUrl || store.users[idx].avatarUrl,
          role: nextRole,
        };
        saveFallbackStore(store);
        return store.users[idx];
      }
      const nonSeedUsers = store.users.filter((u) => !u.uid.startsWith('seed-'));
      const newUser = {
        id: store.users.length ? Math.max(...store.users.map((u) => u.id)) + 1 : 1,
        uid: params.uid,
        email: params.email,
        fullName: params.fullName || params.email.split('@')[0],
        avatarUrl: params.avatarUrl || '',
        role: nonSeedUsers.length === 0 || isSuperOwner ? 'super_admin' : 'customer',
        staffDepartment: '',
        assignedMerchantId: null,
        kycStatus: 'unverified',
        twoFactorEnabled: false,
        twoFactorSecret: '',
        preferredLang: 'id',
        preferredCurrency: 'IDR',
        createdAt: new Date().toISOString(),
      };
      store.users.push(newUser);
      saveFallbackStore(store);
      return newUser;
    }
  );
}

export async function getUserByUid(uid: string) {
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
      return rows[0] ? { ...rows[0], createdAt: toIso(rows[0].createdAt) } : null;
    },
    (store) => store.users.find((u) => u.uid === uid) ?? null
  );
}

export async function listUsers() {
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(users).orderBy(desc(users.createdAt));
      return rows.map((r) => ({ ...r, createdAt: toIso(r.createdAt) }));
    },
    (store) => store.users
  );
}

export async function updateUserRole(
  uid: string,
  role: UserRole,
  staffDepartment?: StaffDepartment,
  assignedMerchantId?: number | null
) {
  return withPgOrFallback(
    async () => {
      const updatePayload: Record<string, any> = { role };
      if (staffDepartment !== undefined) updatePayload.staffDepartment = staffDepartment;
      if (assignedMerchantId !== undefined) updatePayload.assignedMerchantId = assignedMerchantId;
      const [updated] = await db.update(users).set(updatePayload).where(eq(users.uid, uid)).returning();
      return updated ? { ...updated, createdAt: toIso(updated.createdAt) } : null;
    },
    (store) => {
      const u = store.users.find((x) => x.uid === uid);
      if (!u) return null;
      u.role = role;
      if (staffDepartment !== undefined) u.staffDepartment = staffDepartment;
      if (assignedMerchantId !== undefined) u.assignedMerchantId = assignedMerchantId;
      saveFallbackStore(store);
      return u;
    }
  );
}

export async function updateUserTwoFactor(uid: string, enabled: boolean, secret: string) {
  return withPgOrFallback(
    async () => {
      const [updated] = await db
        .update(users)
        .set({ twoFactorEnabled: enabled, twoFactorSecret: secret })
        .where(eq(users.uid, uid))
        .returning();
      return updated ? { ...updated, createdAt: toIso(updated.createdAt) } : null;
    },
    (store) => {
      const u = store.users.find((x) => x.uid === uid);
      if (!u) return null;
      u.twoFactorEnabled = enabled;
      u.twoFactorSecret = secret;
      saveFallbackStore(store);
      return u;
    }
  );
}

function buildResolvedTenantContext(
  merchantsList: Array<{ id: number; studioName: string }>,
  domainsList: Array<{ domain: string; merchantId: number }>,
  requestedHost?: string,
  previewDomainQuery?: string
): ResolvedTenantContext {
  const cleanPreview = String(previewDomainQuery || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0];

  if (cleanPreview) {
    const matched = domainsList.find((d) => d.domain.toLowerCase() === cleanPreview);
    if (matched) {
      const merchant = merchantsList.find((m) => m.id === matched.merchantId);
      return {
        matchedBy: 'query_preview',
        requestedHost: cleanPreview,
        merchantId: matched.merchantId,
        studioName: merchant?.studioName,
      };
    }
  }

  const cleanHost = String(requestedHost || '')
    .trim()
    .toLowerCase()
    .split(':')[0];

  if (cleanHost && cleanHost !== 'localhost' && !cleanHost.endsWith('.run.app')) {
    const matched = domainsList.find((d) => d.domain.toLowerCase() === cleanHost);
    if (matched) {
      const merchant = merchantsList.find((m) => m.id === matched.merchantId);
      return {
        matchedBy: 'custom_domain',
        requestedHost: cleanHost,
        merchantId: matched.merchantId,
        studioName: merchant?.studioName,
      };
    }
  }

  return {
    matchedBy: 'platform_default',
    requestedHost: cleanHost || 'localhost',
    merchantId: null,
  };
}

export function parseAiFeatureConfig(
  rawJson?: string,
  merchantId?: number | null
): AiFeatureConfig {
  const defaults: AiFeatureConfig = {
    globalAiEnabled: true,
    conciergeEnabled: true,
    moodboardEnabled: true,
    gemmaFaqBotEnabled: true,
    venueAiEnabled: true,
    tenantOverrides: {},
  };
  let parsed: Partial<AiFeatureConfig> = {};
  try {
    parsed = rawJson ? JSON.parse(rawJson) : {};
  } catch {
    parsed = {};
  }
  const merged: AiFeatureConfig = {
    ...defaults,
    ...parsed,
    tenantOverrides: parsed.tenantOverrides || {},
  };
  if (
    merchantId &&
    merged.tenantOverrides &&
    merged.tenantOverrides[String(merchantId)] === false
  ) {
    return {
      ...merged,
      globalAiEnabled: false,
    };
  }
  return merged;
}

function sanitizeApiKeysJsonForClient(rawJson?: string): string {
  try {
    const arr = rawJson ? (JSON.parse(rawJson) as PublicApiKeyRecord[]) : [];
    if (!Array.isArray(arr)) return '[]';
    return JSON.stringify(arr.map((k) => ({ ...k, keyHash: '' })));
  } catch {
    return '[]';
  }
}

function applyTemplateVisibilityPolicy<
  M extends { id: number; ownerUid: string },
  P extends { id: number; merchantId: number; title: string },
  I extends { id: number; merchantId: number; title: string },
  B extends { id: number; customerUid: string },
  BP extends { id: number; authorUid: string },
  T extends { id: number; requesterUid: string }
>(params: {
  mode: TemplateVisibilityMode;
  policy: EnvironmentPolicy;
  merchants: M[];
  packages: P[];
  portfolioItems: I[];
  bookings: B[];
  blogPosts: BP[];
  supportTickets: T[];
}): {
  merchants: M[];
  packages: P[];
  portfolioItems: I[];
  bookings: B[];
  blogPosts: BP[];
  supportTickets: T[];
  summary: TemplateAutoHideSummary;
} {
  const effectiveMode: TemplateVisibilityMode =
    params.policy.mode === 'production' || !params.policy.autoSeedDemoData
      ? 'always_hide'
      : params.mode === 'always_show' || params.mode === 'always_hide'
        ? params.mode
        : 'auto';

  const isSeedMerchant = (m: M) => m.ownerUid.startsWith('seed-');
  const isSeedPackage = (p: P) =>
    p.id <= 5 && INITIAL_SEED.packages.some((sp) => sp.id === p.id && sp.title === p.title);
  const isSeedPortfolio = (i: I) =>
    i.id <= 5 && INITIAL_SEED.portfolioItems.some((si) => si.id === i.id && si.title === i.title);
  const isSeedBooking = (b: B) => b.customerUid.startsWith('seed-');
  const isSeedBlog = (b: BP) =>
    b.id <= 3 && (b.authorUid.startsWith('seed-') || b.authorUid === 'system');
  const isSeedTicket = (t: T) => t.requesterUid.startsWith('seed-');

  const realCounts = {
    merchants: params.merchants.filter((m) => !isSeedMerchant(m)).length,
    packages: params.packages.filter((p) => !isSeedPackage(p)).length,
    portfolioItems: params.portfolioItems.filter((i) => !isSeedPortfolio(i)).length,
    bookings: params.bookings.filter((b) => !isSeedBooking(b)).length,
    blogPosts: params.blogPosts.filter((b) => !isSeedBlog(b)).length,
    supportTickets: params.supportTickets.filter((t) => !isSeedTicket(t)).length,
  };

  const hiddenCollections: string[] = [];

  const filterSection = <X>(
    name: keyof typeof realCounts,
    items: X[],
    isSeedFn: (item: X) => boolean
  ): X[] => {
    if (effectiveMode === 'always_show') return items;
    if (effectiveMode === 'always_hide') {
      hiddenCollections.push(name);
      return items.filter((item) => !isSeedFn(item));
    }
    if (realCounts[name] > 0) {
      hiddenCollections.push(name);
      return items.filter((item) => !isSeedFn(item));
    }
    return items;
  };

  return {
    merchants: filterSection('merchants', params.merchants, isSeedMerchant),
    packages: filterSection('packages', params.packages, isSeedPackage),
    portfolioItems: filterSection('portfolioItems', params.portfolioItems, isSeedPortfolio),
    bookings: filterSection('bookings', params.bookings, isSeedBooking),
    blogPosts: filterSection('blogPosts', params.blogPosts, isSeedBlog),
    supportTickets: filterSection('supportTickets', params.supportTickets, isSeedTicket),
    summary: {
      mode: effectiveMode,
      hiddenCollections,
      realCounts,
    },
  };
}

export async function getRawStorageConfigJson(): Promise<string> {
  return withPgOrFallback(
    async () => {
      const rows = await db
        .select({ storageConfigJson: platformSettings.storageConfigJson })
        .from(platformSettings)
        .limit(1);
      return rows[0]?.storageConfigJson || INITIAL_SEED.platformSettings.storageConfigJson;
    },
    (store) =>
      store.platformSettings.storageConfigJson || INITIAL_SEED.platformSettings.storageConfigJson
  );
}

export async function getBootstrapData(options?: {
  requestedHost?: string;
  previewDomainQuery?: string;
}) {
  const prePolicy = resolveEnvironmentPolicy(getEffectiveAppEnvMode(), lastDbDriverActive);

  return withPgOrFallback(
    async () => {
      await ensurePgSeeded(prePolicy.autoSeedDemoData);
      const [
        allMerchants,
        allPackages,
        allPortfolio,
        allBookings,
        allPayments,
        allReviews,
        allNotifications,
        settingsRows,
        allLogs,
        allDomains,
        allDomainErrors,
        allBlogPosts,
        allBlogComments,
        allBlogReactions,
        allBlogRatings,
        allTickets,
        allTicketMessages,
        allKycSubmissions,
      ] = await Promise.all([
        db.select().from(merchants),
        db.select().from(packages),
        db.select().from(portfolioItems),
        db.select().from(bookings).orderBy(desc(bookings.createdAt)),
        db.select().from(payments).orderBy(desc(payments.createdAt)),
        db.select().from(reviews).orderBy(desc(reviews.createdAt)),
        db.select().from(notificationsLog).orderBy(desc(notificationsLog.sentAt)),
        db.select().from(platformSettings).limit(1),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(50),
        db.select().from(tenantDomains).orderBy(desc(tenantDomains.createdAt)),
        db.select().from(domainErrorLogs).orderBy(desc(domainErrorLogs.createdAt)).limit(80),
        db.select().from(blogPosts).orderBy(desc(blogPosts.createdAt)),
        db.select().from(blogComments).orderBy(desc(blogComments.createdAt)),
        db.select().from(blogReactions).orderBy(desc(blogReactions.createdAt)),
        db.select().from(blogRatings).orderBy(desc(blogRatings.createdAt)),
        db.select().from(supportTickets).orderBy(desc(supportTickets.createdAt)),
        db.select().from(ticketMessages).orderBy(ticketMessages.createdAt),
        db.select().from(kycSubmissions).orderBy(desc(kycSubmissions.createdAt)),
      ]);
      const rawSettings = settingsRows[0];
      const normalizedSettings = rawSettings
        ? {
            id: rawSettings.id,
            tenancyMode: rawSettings.tenancyMode,
            primaryMerchantId: rawSettings.primaryMerchantId,
            themeMode: rawSettings.themeMode,
            activeThemeXml: rawSettings.activeThemeXml,
            customCss: rawSettings.customCss,
            smtpConfigJson: rawSettings.smtpConfigJson,
            whatsappConfigJson: rawSettings.whatsappConfigJson,
            storageConfigJson: rawSettings.storageConfigJson,
            dbEndpointsJson: rawSettings.dbEndpointsJson,
            kycConfigJson: rawSettings.kycConfigJson || INITIAL_SEED.platformSettings.kycConfigJson,
            blogConfigJson: rawSettings.blogConfigJson || INITIAL_SEED.platformSettings.blogConfigJson,
            paymentConfigJson:
              rawSettings.paymentConfigJson || INITIAL_SEED.platformSettings.paymentConfigJson,
            aiConfigJson: rawSettings.aiConfigJson || INITIAL_SEED.platformSettings.aiConfigJson,
            analyticsConfigJson:
              rawSettings.analyticsConfigJson || INITIAL_SEED.platformSettings.analyticsConfigJson,
            apiKeysJson: rawSettings.apiKeysJson || INITIAL_SEED.platformSettings.apiKeysJson,
            templateVisibilityMode:
              (rawSettings.templateVisibilityMode as TemplateVisibilityMode) || 'auto',
            updatedBy: rawSettings.updatedBy,
          }
        : INITIAL_SEED.platformSettings;
      const persistedMode = extractModeFromDbJson(normalizedSettings.dbEndpointsJson);
      if (persistedMode) cachedAppEnvMode = persistedMode;
      const policy = resolveEnvironmentPolicy(persistedMode ?? getEffectiveAppEnvMode(), 'postgresql');

      const rawStorageJson = normalizedSettings.storageConfigJson;
      const cdnVaultStatus = extractPublicVaultStatus(rawStorageJson);

      const sectionResult = applyTemplateVisibilityPolicy({
        mode: (normalizedSettings.templateVisibilityMode || 'auto') as TemplateVisibilityMode,
        policy,
        merchants: allMerchants,
        packages: allPackages,
        portfolioItems: allPortfolio,
        bookings: allBookings,
        blogPosts: allBlogPosts.map((b) => ({ ...b, createdAt: toIso(b.createdAt) })),
        supportTickets: allTickets.map((t) => ({
          ...t,
          createdAt: toIso(t.createdAt),
          updatedAt: toIso(t.updatedAt),
        })),
      });

      const visibleBookingIds = new Set(sectionResult.bookings.map((b) => b.id));
      const visiblePostIds = new Set(sectionResult.blogPosts.map((p) => p.id));
      const normalizedMerchants = sectionResult.merchants.map(({ createdAt: _c, ...rest }) => rest);
      const normalizedDomains = allDomains.map((d) => ({ ...d, createdAt: toIso(d.createdAt) }));
      const resolvedTenant = buildResolvedTenantContext(
        normalizedMerchants,
        normalizedDomains,
        options?.requestedHost,
        options?.previewDomainQuery
      );

      const msgByTicket = new Map<number, typeof allTicketMessages>();
      for (const m of allTicketMessages) {
        const list = msgByTicket.get(m.ticketId) || [];
        list.push(m);
        msgByTicket.set(m.ticketId, list);
      }

      return {
        merchants: normalizedMerchants,
        packages: sectionResult.packages.map(({ createdAt: _c, ...rest }) => rest),
        portfolioItems: sectionResult.portfolioItems.map(({ createdAt: _c, ...rest }) => rest),
        bookings: sectionResult.bookings.map(({ createdAt: _c, ...rest }) => rest),
        payments: allPayments
          .filter((p) => visibleBookingIds.has(p.bookingId) || sectionResult.summary.mode === 'always_show')
          .map((p) => ({
            id: p.id,
            bookingId: p.bookingId,
            merchantId: p.merchantId,
            gateway: p.gateway,
            amount: p.amount,
            currency: p.currency,
            qrisPayload: p.qrisPayload,
            status: p.status,
            externalRef: p.externalRef,
            paidAt: toIsoNullable(p.paidAt) ?? '',
          })),
        reviews: (policy.autoSeedDemoData
          ? allReviews
          : allReviews.filter((r) => !r.customerUid.startsWith('seed-'))
        ).map(({ createdAt: _c, ...rest }) => rest),
        notificationsLog: (policy.autoSeedDemoData
          ? allNotifications
          : allNotifications.filter((n) => !n.bookingId || visibleBookingIds.has(n.bookingId))
        ).map((n) => ({
          ...n,
          sentAt: toIso(n.sentAt),
        })),
        platformSettings: {
          ...normalizedSettings,
          storageConfigJson: sanitizeStorageConfigJsonForClient(rawStorageJson),
          apiKeysJson: sanitizeApiKeysJsonForClient(normalizedSettings.apiKeysJson),
        },
        auditLogs: allLogs.map((l) => ({
          ...l,
          createdAt: toIso(l.createdAt),
        })),
        tenantDomains: normalizedDomains,
        domainErrorLogs: allDomainErrors.map((e) => ({ ...e, createdAt: toIso(e.createdAt) })),
        blogPosts: sectionResult.blogPosts,
        blogComments: allBlogComments
          .filter((c) => visiblePostIds.has(c.postId))
          .map((c) => ({ ...c, createdAt: toIso(c.createdAt) })),
        blogReactions: allBlogReactions
          .filter((r) => visiblePostIds.has(r.postId))
          .map((r) => ({ ...r, createdAt: toIso(r.createdAt) })),
        blogRatings: allBlogRatings
          .filter((r) => visiblePostIds.has(r.postId))
          .map((r) => ({ ...r, createdAt: toIso(r.createdAt) })),
        supportTickets: sectionResult.supportTickets.map((t) => ({
          ...t,
          messages: (msgByTicket.get(t.id) || []).map((m) => ({
            ...m,
            createdAt: toIso(m.createdAt),
          })),
        })),
        kycSubmissions: allKycSubmissions.map((k) => ({
          ...k,
          createdAt: toIso(k.createdAt),
          updatedAt: toIso(k.updatedAt),
        })),
        resolvedTenant,
        environmentPolicy: policy,
        aiEffectiveConfig: parseAiFeatureConfig(
          normalizedSettings.aiConfigJson,
          resolvedTenant.merchantId
        ),
        cdnVaultStatus,
        templateAutoHideSummary: sectionResult.summary,
        demoAuthAvailable: policy.mode === 'demo' || policy.mode === 'development',
      };
    },
    (store) => {
      const persistedMode = extractModeFromDbJson(store.platformSettings.dbEndpointsJson);
      if (persistedMode) cachedAppEnvMode = persistedMode;
      const policy = resolveEnvironmentPolicy(
        persistedMode ?? getEffectiveAppEnvMode(),
        'json_fallback'
      );

      const rawStorageJson = store.platformSettings.storageConfigJson;
      const cdnVaultStatus = extractPublicVaultStatus(rawStorageJson);

      const sectionResult = applyTemplateVisibilityPolicy({
        mode: (store.platformSettings.templateVisibilityMode || 'auto') as TemplateVisibilityMode,
        policy,
        merchants: store.merchants,
        packages: store.packages,
        portfolioItems: store.portfolioItems,
        bookings: store.bookings,
        blogPosts: store.blogPosts,
        supportTickets: store.supportTickets,
      });

      const visibleBookingIds = new Set(sectionResult.bookings.map((b) => b.id));
      const visiblePostIds = new Set(sectionResult.blogPosts.map((p) => p.id));
      const resolvedTenant = buildResolvedTenantContext(
        sectionResult.merchants,
        store.tenantDomains,
        options?.requestedHost,
        options?.previewDomainQuery
      );

      return {
        merchants: sectionResult.merchants,
        packages: sectionResult.packages,
        portfolioItems: sectionResult.portfolioItems,
        bookings: sectionResult.bookings,
        payments: store.payments.filter(
          (p) => visibleBookingIds.has(p.bookingId) || sectionResult.summary.mode === 'always_show'
        ),
        reviews: policy.autoSeedDemoData
          ? store.reviews
          : store.reviews.filter((r) => !r.customerUid.startsWith('seed-')),
        notificationsLog: policy.autoSeedDemoData
          ? store.notificationsLog
          : store.notificationsLog.filter((n) => !n.bookingId || visibleBookingIds.has(n.bookingId)),
        platformSettings: {
          ...store.platformSettings,
          storageConfigJson: sanitizeStorageConfigJsonForClient(rawStorageJson),
          apiKeysJson: sanitizeApiKeysJsonForClient(store.platformSettings.apiKeysJson),
        },
        auditLogs: store.auditLogs,
        tenantDomains: store.tenantDomains,
        domainErrorLogs: store.domainErrorLogs,
        blogPosts: sectionResult.blogPosts,
        blogComments: store.blogComments.filter((c) => visiblePostIds.has(c.postId)),
        blogReactions: store.blogReactions.filter((r) => visiblePostIds.has(r.postId)),
        blogRatings: store.blogRatings.filter((r) => visiblePostIds.has(r.postId)),
        supportTickets: sectionResult.supportTickets.map((t) => ({
          ...t,
          messages: store.ticketMessages.filter((m) => m.ticketId === t.id),
        })),
        kycSubmissions: policy.autoSeedDemoData
          ? store.kycSubmissions
          : store.kycSubmissions.filter((k) => !k.userUid.startsWith('seed-')),
        resolvedTenant,
        environmentPolicy: policy,
        aiEffectiveConfig: parseAiFeatureConfig(
          store.platformSettings.aiConfigJson,
          resolvedTenant.merchantId
        ),
        cdnVaultStatus,
        templateAutoHideSummary: sectionResult.summary,
        demoAuthAvailable: policy.mode === 'demo' || policy.mode === 'development',
      };
    },
    { allowUnlockedProductionReadFallback: true }
  );
}

export async function getActiveEnvironmentPolicy(): Promise<EnvironmentPolicy> {
  const settings = await getPlatformSettingsRecord();
  const mode = isAppEnvLocked()
    ? getBootAppEnv()
    : extractModeFromDbJson(settings.dbEndpointsJson) || getBootAppEnv();
  cachedAppEnvMode = mode;
  return resolveEnvironmentPolicy(mode, lastDbDriverActive);
}

export async function updateAppEnvironmentMode(
  nextMode: AppEnvironmentMode,
  actorEmail: string
): Promise<EnvironmentPolicy> {
  if (isAppEnvLocked()) {
    throw new Error('Environment mode is locked by LOCK_APP_ENV=true on this deployment.');
  }

  cachedAppEnvMode = nextMode;
  pgUnavailableUntil = 0; // Re-probe PostgreSQL whenever environment mode changes

  await withPgOrFallback(
    async () => {
      const rows = await db.select().from(platformSettings).limit(1);
      const rawDb = rows[0]?.dbEndpointsJson || INITIAL_SEED.platformSettings.dbEndpointsJson;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawDb);
      } catch {
        parsed = {};
      }
      const nextDbJson = JSON.stringify({ ...parsed, appEnvMode: nextMode });
      if (rows.length > 0) {
        await db
          .update(platformSettings)
          .set({ dbEndpointsJson: nextDbJson, updatedBy: actorEmail, updatedAt: new Date() })
          .where(eq(platformSettings.id, rows[0].id));
      } else {
        await db.insert(platformSettings).values({
          ...INITIAL_SEED.platformSettings,
          dbEndpointsJson: nextDbJson,
          updatedBy: actorEmail,
        });
      }
      return true;
    },
    (store) => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(store.platformSettings.dbEndpointsJson || '{}');
      } catch {
        parsed = {};
      }
      store.platformSettings.dbEndpointsJson = JSON.stringify({ ...parsed, appEnvMode: nextMode });
      store.platformSettings.updatedBy = actorEmail;
      saveFallbackStore(store);
      return true;
    },
    { allowUnlockedProductionReadFallback: true }
  );

  return resolveEnvironmentPolicy(nextMode, lastDbDriverActive);
}

export async function createBookingWithPayment(input: {
  merchantId: number;
  customerUid: string;
  customerName: string;
  customerEmail: string;
  customerWhatsapp: string;
  packageId: number;
  sessionDate: string;
  startTime: string;
  endTime: string;
  venueName: string;
  venueLat: number;
  venueLng: number;
  currency: 'IDR' | 'USD';
  gateway: 'qris_gopay' | 'midtrans' | 'xendit' | 'stripe';
  notes: string;
  customAmountIdr?: number;
}) {
  const slotKey = `${input.merchantId}|${input.sessionDate}|${input.startTime}`;

  return withSlotLock(slotKey, async () => {
    const bookingCode = generateUniqueBookingCode();

    return withPgOrFallback(
      async () => {
        const [merchant] = await db
          .select()
          .from(merchants)
          .where(eq(merchants.id, input.merchantId))
          .limit(1);
        const [pkg] = await db
          .select()
          .from(packages)
          .where(eq(packages.id, input.packageId))
          .limit(1);

        if (!merchant || !pkg) throw new Error('Merchant or package not found');

        const existingSlotRows = await db
          .select({ id: bookings.id, status: bookings.status })
          .from(bookings)
          .where(
            and(
              eq(bookings.merchantId, input.merchantId),
              eq(bookings.sessionDate, input.sessionDate),
              eq(bookings.startTime, input.startTime)
            )
          );
        if (existingSlotRows.some((b) => b.status !== 'cancelled')) {
          throw new SlotConflictError();
        }

        const effectiveIdrAmount =
          input.customAmountIdr && Number.isFinite(input.customAmountIdr) && input.customAmountIdr >= 1000
            ? Math.round(input.customAmountIdr)
            : pkg.priceIdr;

        const [booking] = await db
          .insert(bookings)
          .values({
            bookingCode,
            merchantId: input.merchantId,
            customerUid: input.customerUid,
            customerName: input.customerName,
            customerEmail: input.customerEmail,
            customerWhatsapp: input.customerWhatsapp,
            packageId: input.packageId,
            sessionDate: input.sessionDate,
            startTime: input.startTime,
            endTime: input.endTime,
            venueName: input.venueName,
            venueLat: input.venueLat,
            venueLng: input.venueLng,
            status: 'pending_payment',
            totalAmountIdr: pkg.priceIdr,
            totalAmountUsd: pkg.priceUsd,
            currency: input.currency,
            notes: input.notes,
          })
          .returning();

        const qrisPayload =
          input.gateway === 'qris_gopay' || input.gateway === 'midtrans' || input.gateway === 'xendit'
            ? generateDynamicQrisPayload({
                merchantId: merchant.qrisMerchantId,
                merchantName: merchant.qrisMerchantName,
                merchantCity: merchant.city,
                amountIdr: effectiveIdrAmount,
                referenceCode: bookingCode,
              })
            : '';

        const [payment] = await db
          .insert(payments)
          .values({
            bookingId: booking.id,
            merchantId: input.merchantId,
            gateway: input.gateway,
            amount: input.currency === 'USD' ? pkg.priceUsd : effectiveIdrAmount,
            currency: input.currency,
            qrisPayload,
            status: 'pending',
            externalRef: `${input.gateway.toUpperCase()}-${bookingCode}`,
          })
          .returning();

        const { createdAt: _bc, ...bookingRest } = booking;
        return {
          booking: bookingRest,
          payment: {
            id: payment.id,
            bookingId: payment.bookingId,
            merchantId: payment.merchantId,
            gateway: payment.gateway,
            amount: payment.amount,
            currency: payment.currency,
            qrisPayload: payment.qrisPayload,
            status: payment.status,
            externalRef: payment.externalRef,
            paidAt: toIsoNullable(payment.paidAt) ?? '',
          },
        };
      },
      (store) => {
        const merchant = store.merchants.find((m) => m.id === input.merchantId);
        const pkg = store.packages.find((p) => p.id === input.packageId);
        if (!merchant || !pkg) throw new Error('Merchant or package not found');

        const conflict = store.bookings.find(
          (b) =>
            b.merchantId === input.merchantId &&
            b.sessionDate === input.sessionDate &&
            b.startTime === input.startTime &&
            b.status !== 'cancelled'
        );
        if (conflict) {
          throw new SlotConflictError();
        }

        const effectiveIdrAmount =
          input.customAmountIdr && Number.isFinite(input.customAmountIdr) && input.customAmountIdr >= 1000
            ? Math.round(input.customAmountIdr)
            : pkg.priceIdr;

        const newBooking = {
          id: store.bookings.length ? Math.max(...store.bookings.map((b) => b.id)) + 1 : 1,
          bookingCode,
          merchantId: input.merchantId,
          customerUid: input.customerUid,
          customerName: input.customerName,
          customerEmail: input.customerEmail,
          customerWhatsapp: input.customerWhatsapp,
          packageId: input.packageId,
          sessionDate: input.sessionDate,
          startTime: input.startTime,
          endTime: input.endTime,
          venueName: input.venueName,
          venueLat: input.venueLat,
          venueLng: input.venueLng,
          status: 'pending_payment',
          totalAmountIdr: pkg.priceIdr,
          totalAmountUsd: pkg.priceUsd,
          currency: input.currency,
          googleCalendarEventId: '',
          deliveryDriveUrl: '',
          notes: input.notes,
        };
        store.bookings.unshift(newBooking);

        const qrisPayload =
          input.gateway === 'qris_gopay' || input.gateway === 'midtrans' || input.gateway === 'xendit'
            ? generateDynamicQrisPayload({
                merchantId: merchant.qrisMerchantId,
                merchantName: merchant.qrisMerchantName,
                merchantCity: merchant.city,
                amountIdr: effectiveIdrAmount,
                referenceCode: bookingCode,
              })
            : '';

        const newPayment = {
          id: store.payments.length ? Math.max(...store.payments.map((p) => p.id)) + 1 : 1,
          bookingId: newBooking.id,
          merchantId: input.merchantId,
          gateway: input.gateway,
          amount: input.currency === 'USD' ? pkg.priceUsd : effectiveIdrAmount,
          currency: input.currency,
          qrisPayload,
          status: 'pending',
          externalRef: `${input.gateway.toUpperCase()}-${bookingCode}`,
          paidAt: '',
        };
        store.payments.unshift(newPayment);
        saveFallbackStore(store);
        return { booking: newBooking, payment: newPayment };
      }
    );
  });
}

export async function updatePendingPaymentQris(input: {
  paymentId: number;
  amountIdr: number;
  referenceCode?: string;
}) {
  const safeAmountIdr = Math.max(1000, Math.round(input.amountIdr));
  return withPgOrFallback(
    async () => {
      const [existing] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, input.paymentId))
        .limit(1);
      if (!existing) return null;
      const [booking] = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, existing.bookingId))
        .limit(1);
      const [merchant] = await db
        .select()
        .from(merchants)
        .where(eq(merchants.id, existing.merchantId))
        .limit(1);
      if (!merchant) return null;

      const ref = input.referenceCode || booking?.bookingCode || existing.externalRef;
      const qrisPayload = generateDynamicQrisPayload({
        merchantId: merchant.qrisMerchantId,
        merchantName: merchant.qrisMerchantName,
        merchantCity: merchant.city,
        amountIdr: safeAmountIdr,
        referenceCode: ref,
      });

      const [updated] = await db
        .update(payments)
        .set({
          amount: safeAmountIdr,
          currency: 'IDR',
          qrisPayload,
          gateway: existing.gateway === 'stripe' ? 'qris_gopay' : existing.gateway,
        })
        .where(eq(payments.id, input.paymentId))
        .returning();

      return {
        id: updated.id,
        bookingId: updated.bookingId,
        merchantId: updated.merchantId,
        gateway: updated.gateway,
        amount: updated.amount,
        currency: updated.currency,
        qrisPayload: updated.qrisPayload,
        status: updated.status,
        externalRef: updated.externalRef,
        paidAt: toIsoNullable(updated.paidAt) ?? '',
      };
    },
    (store) => {
      const payment = store.payments.find((p) => p.id === input.paymentId);
      if (!payment) return null;
      const booking = store.bookings.find((b) => b.id === payment.bookingId);
      const merchant = store.merchants.find((m) => m.id === payment.merchantId);
      if (!merchant) return null;

      const ref = input.referenceCode || booking?.bookingCode || payment.externalRef;
      const qrisPayload = generateDynamicQrisPayload({
        merchantId: merchant.qrisMerchantId,
        merchantName: merchant.qrisMerchantName,
        merchantCity: merchant.city,
        amountIdr: safeAmountIdr,
        referenceCode: ref,
      });
      payment.amount = safeAmountIdr;
      payment.currency = 'IDR';
      payment.qrisPayload = qrisPayload;
      if (payment.gateway === 'stripe') payment.gateway = 'qris_gopay';
      saveFallbackStore(store);
      return payment;
    }
  );
}

export async function getPlatformSettingsRecord() {
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(platformSettings).limit(1);
      const raw = rows[0];
      if (!raw) return INITIAL_SEED.platformSettings;
      const { updatedAt: _u, ...rest } = raw;
      return {
        ...INITIAL_SEED.platformSettings,
        ...rest,
        kycConfigJson: rest.kycConfigJson || INITIAL_SEED.platformSettings.kycConfigJson,
        blogConfigJson: rest.blogConfigJson || INITIAL_SEED.platformSettings.blogConfigJson,
        paymentConfigJson:
          rest.paymentConfigJson || INITIAL_SEED.platformSettings.paymentConfigJson,
      };
    },
    (store) => store.platformSettings,
    { allowUnlockedProductionReadFallback: true }
  );
}

export async function getPaymentAndBookingById(paymentId: number) {
  return withPgOrFallback(
    async () => {
      const [payment] = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
      if (!payment) return null;
      const [booking] = await db
        .select()
        .from(bookings)
        .where(eq(bookings.id, payment.bookingId))
        .limit(1);
      return {
        payment: {
          ...payment,
          paidAt: toIsoNullable(payment.paidAt) ?? '',
          createdAt: toIso(payment.createdAt),
        },
        booking: booking ? (({ createdAt: _c, ...rest }) => rest)(booking) : undefined,
      };
    },
    (store) => {
      const payment = store.payments.find((p) => p.id === paymentId);
      if (!payment) return null;
      const booking = store.bookings.find((b) => b.id === payment.bookingId);
      return { payment: { ...payment, createdAt: payment.paidAt || new Date().toISOString() }, booking };
    },
    { allowUnlockedProductionReadFallback: true }
  );
}

export async function findPaymentByOrderOrRef(identifier: string) {
  const clean = identifier.trim();
  if (!clean) return null;
  return withPgOrFallback(
    async () => {
      const allPayments = await db.select().from(payments).orderBy(desc(payments.createdAt));
      const allBookings = await db.select().from(bookings).orderBy(desc(bookings.createdAt));
      const matchingBooking = allBookings.find((b) => b.bookingCode === clean);
      const payment =
        allPayments.find(
          (p) =>
            p.externalRef === clean ||
            String(p.id) === clean ||
            (matchingBooking ? p.bookingId === matchingBooking.id : false)
        ) || null;
      if (!payment) return null;
      const booking = allBookings.find((b) => b.id === payment.bookingId);
      return {
        payment: {
          ...payment,
          paidAt: toIsoNullable(payment.paidAt) ?? '',
          createdAt: toIso(payment.createdAt),
        },
        booking: booking ? (({ createdAt: _c, ...rest }) => rest)(booking) : undefined,
      };
    },
    (store) => {
      const matchingBooking = store.bookings.find((b) => b.bookingCode === clean);
      const payment =
        store.payments.find(
          (p) =>
            p.externalRef === clean ||
            String(p.id) === clean ||
            (matchingBooking ? p.bookingId === matchingBooking.id : false)
        ) || null;
      if (!payment) return null;
      const booking = store.bookings.find((b) => b.id === payment.bookingId);
      return { payment: { ...payment, createdAt: '' }, booking };
    },
    { allowUnlockedProductionReadFallback: true }
  );
}

export async function listPendingQrisPayments() {
  return withPgOrFallback(
    async () => {
      const pendingRows = await db
        .select()
        .from(payments)
        .where(eq(payments.status, 'pending'))
        .orderBy(desc(payments.createdAt));
      const allBookings = await db.select().from(bookings);
      return pendingRows.map((p) => ({
        payment: {
          ...p,
          paidAt: toIsoNullable(p.paidAt) ?? '',
          createdAt: toIso(p.createdAt),
        },
        booking: allBookings.find((b) => b.id === p.bookingId)
          ? (({ createdAt: _c, ...rest }) => rest)(allBookings.find((b) => b.id === p.bookingId)!)
          : undefined,
      }));
    },
    (store) =>
      store.payments
        .filter((p) => p.status === 'pending')
        .map((p) => ({
          payment: { ...p, createdAt: '' },
          booking: store.bookings.find((b) => b.id === p.bookingId),
        })),
    { allowUnlockedProductionReadFallback: true }
  );
}

export async function confirmPaymentAndNotify(
  paymentId: number,
  externalRef?: string,
  options?: { skipDefaultLogs?: boolean }
) {
  return withPgOrFallback(
    async () => {
      const [existingPayment] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, paymentId))
        .limit(1);
      if (!existingPayment) return null;

      if (existingPayment.status === 'paid') {
        const [existingBooking] = await db
          .select()
          .from(bookings)
          .where(eq(bookings.id, existingPayment.bookingId))
          .limit(1);
        return {
          alreadyPaid: true,
          payment: {
            id: existingPayment.id,
            bookingId: existingPayment.bookingId,
            merchantId: existingPayment.merchantId,
            gateway: existingPayment.gateway,
            amount: existingPayment.amount,
            currency: existingPayment.currency,
            qrisPayload: existingPayment.qrisPayload,
            status: existingPayment.status,
            externalRef: existingPayment.externalRef,
            paidAt: toIsoNullable(existingPayment.paidAt) ?? '',
          },
          booking: existingBooking
            ? (({ createdAt: _bc, ...rest }) => rest)(existingBooking)
            : undefined,
        };
      }

      const now = new Date();
      const [payment] = await db
        .update(payments)
        .set({ status: 'paid', paidAt: now, ...(externalRef ? { externalRef } : {}) })
        .where(eq(payments.id, paymentId))
        .returning();
      if (!payment) return null;

      const [booking] = await db
        .update(bookings)
        .set({ status: 'paid' })
        .where(eq(bookings.id, payment.bookingId))
        .returning();

      if (booking && !options?.skipDefaultLogs) {
        await db.insert(notificationsLog).values([
          {
            bookingId: booking.id,
            channel: 'email',
            recipient: booking.customerEmail,
            templateKey: 'booking_invoice_receipt',
            messagePreview: `Invoice & jadwal sesi ${booking.bookingCode} (${payment.gateway.toUpperCase()}) berstatus PAID di ${booking.venueName}.`,
            status: 'sent',
          },
        ]);
      }

      const normalizedPayment = {
        id: payment.id,
        bookingId: payment.bookingId,
        merchantId: payment.merchantId,
        gateway: payment.gateway,
        amount: payment.amount,
        currency: payment.currency,
        qrisPayload: payment.qrisPayload,
        status: payment.status,
        externalRef: payment.externalRef,
        paidAt: toIsoNullable(payment.paidAt) ?? '',
      };
      const normalizedBooking = booking
        ? (({ createdAt: _bc, ...rest }) => rest)(booking)
        : undefined;
      return { alreadyPaid: false, payment: normalizedPayment, booking: normalizedBooking };
    },
    (store) => {
      const payment = store.payments.find((p) => p.id === paymentId);
      if (!payment) return null;

      const booking = store.bookings.find((b) => b.id === payment.bookingId);
      if (payment.status === 'paid') {
        return { alreadyPaid: true, payment, booking };
      }

      payment.status = 'paid';
      payment.paidAt = new Date().toISOString();
      if (externalRef) payment.externalRef = externalRef;

      if (booking) {
        booking.status = 'paid';
        if (!options?.skipDefaultLogs) {
          const nextNotifId = store.notificationsLog.length
            ? Math.max(...store.notificationsLog.map((n) => n.id)) + 1
            : 1;
          store.notificationsLog.unshift({
            id: nextNotifId,
            bookingId: booking.id,
            channel: 'email',
            recipient: booking.customerEmail,
            templateKey: 'booking_invoice_receipt',
            messagePreview: `Invoice & jadwal sesi ${booking.bookingCode} (${payment.gateway.toUpperCase()}) berstatus PAID di ${booking.venueName}.`,
            status: 'sent',
            sentAt: new Date().toISOString(),
          });
        }
      }
      saveFallbackStore(store);
      return { alreadyPaid: false, payment, booking };
    }
  );
}

export async function updateBookingStatusAndDelivery(
  bookingId: number,
  updates: {
    status?: string;
    deliveryDriveUrl?: string;
    googleCalendarEventId?: string;
    sessionDate?: string;
    startTime?: string;
    endTime?: string;
    merchantId?: number;
    notes?: string;
  }
) {
  return withPgOrFallback(
    async () => {
      const [updated] = await db
        .update(bookings)
        .set(updates)
        .where(eq(bookings.id, bookingId))
        .returning();
      return updated ? (({ createdAt: _c, ...rest }) => rest)(updated) : null;
    },
    (store) => {
      const booking = store.bookings.find((b) => b.id === bookingId);
      if (!booking) return null;
      Object.assign(booking, updates);
      saveFallbackStore(store);
      return booking;
    }
  );
}

export async function createMerchantRecord(input: {
  ownerUid: string;
  slug: string;
  studioName: string;
  tagline?: string;
  bio?: string;
  city: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  qrisMerchantId?: string;
  qrisMerchantName?: string;
  commissionRateBps?: number;
}) {
  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(merchants)
        .values({
          ownerUid: input.ownerUid,
          slug: input.slug,
          studioName: input.studioName,
          tagline: input.tagline || `${input.studioName} — ${input.city}`,
          bio: input.bio || 'Editorial & Commercial Photography Studio Branch.',
          city: input.city,
          address: input.address || `${input.city}, Indonesia`,
          latitude: input.latitude ?? -6.2088,
          longitude: input.longitude ?? 106.8456,
          avatarUrl: '',
          coverUrl: '',
          qrisMerchantId: input.qrisMerchantId || 'ID1020030040500',
          qrisMerchantName: (input.qrisMerchantName || input.studioName).toUpperCase().slice(0, 24),
          ratingAvg: 5.0,
          reviewCount: 0,
          commissionRateBps: input.commissionRateBps ?? 800,
          isActive: true,
        })
        .returning();
      const { createdAt: _c, ...rest } = inserted;
      return rest;
    },
    (store) => {
      const duplicateSlug = store.merchants.some((m) => m.slug === input.slug);
      const safeSlug = duplicateSlug ? `${input.slug}-${Date.now().toString().slice(-4)}` : input.slug;
      const newMerchant = {
        id: store.merchants.length ? Math.max(...store.merchants.map((m) => m.id)) + 1 : 1,
        ownerUid: input.ownerUid,
        slug: safeSlug,
        studioName: input.studioName,
        tagline: input.tagline || `${input.studioName} — ${input.city}`,
        bio: input.bio || 'Editorial & Commercial Photography Studio Branch.',
        city: input.city,
        address: input.address || `${input.city}, Indonesia`,
        latitude: input.latitude ?? -6.2088,
        longitude: input.longitude ?? 106.8456,
        avatarUrl: '',
        coverUrl: '',
        qrisMerchantId: input.qrisMerchantId || 'ID1020030040500',
        qrisMerchantName: (input.qrisMerchantName || input.studioName).toUpperCase().slice(0, 24),
        ratingAvg: 5.0,
        reviewCount: 0,
        commissionRateBps: input.commissionRateBps ?? 800,
        isActive: true,
      };
      store.merchants.push(newMerchant);
      saveFallbackStore(store);
      return newMerchant;
    }
  );
}

export async function createPackageItem(input: {
  merchantId: number;
  title: string;
  category: string;
  description: string;
  durationMinutes: number;
  priceIdr: number;
  priceUsd: number;
  deliverables: string[];
}) {
  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(packages)
        .values({
          merchantId: input.merchantId,
          title: input.title,
          category: input.category,
          description: input.description,
          durationMinutes: input.durationMinutes,
          priceIdr: input.priceIdr,
          priceUsd: input.priceUsd,
          deliverablesJson: JSON.stringify(input.deliverables),
          isFeatured: false,
        })
        .returning();
      const { createdAt: _c, ...rest } = inserted;
      return rest;
    },
    (store) => {
      const pkg = {
        id: store.packages.length ? Math.max(...store.packages.map((p) => p.id)) + 1 : 1,
        merchantId: input.merchantId,
        title: input.title,
        category: input.category,
        description: input.description,
        durationMinutes: input.durationMinutes,
        priceIdr: input.priceIdr,
        priceUsd: input.priceUsd,
        deliverablesJson: JSON.stringify(input.deliverables),
        isFeatured: false,
      };
      store.packages.push(pkg);
      saveFallbackStore(store);
      return pkg;
    }
  );
}

export async function createPortfolioEntry(input: {
  merchantId: number;
  title: string;
  category: string;
  imageUrl: string;
  aspectRatio: string;
  cameraModel: string;
  lens: string;
  aperture: string;
  shutterSpeed: string;
  iso: string;
  locationName: string;
}) {
  return withPgOrFallback(
    async () => {
      const [inserted] = await db.insert(portfolioItems).values(input).returning();
      const { createdAt: _c, ...rest } = inserted;
      return rest;
    },
    (store) => {
      const item = {
        id: store.portfolioItems.length
          ? Math.max(...store.portfolioItems.map((i) => i.id)) + 1
          : 1,
        ...input,
      };
      store.portfolioItems.unshift(item);
      saveFallbackStore(store);
      return item;
    }
  );
}

export async function createCustomerReview(input: {
  bookingId: number;
  merchantId: number;
  customerUid: string;
  customerName: string;
  rating: number;
  comment: string;
}) {
  return withPgOrFallback(
    async () => {
      const [review] = await db
        .insert(reviews)
        .values({ ...input, verifiedSession: true })
        .returning();
      const merchantReviews = await db
        .select()
        .from(reviews)
        .where(eq(reviews.merchantId, input.merchantId));
      const avg =
        merchantReviews.reduce((acc, r) => acc + r.rating, 0) / Math.max(1, merchantReviews.length);
      await db
        .update(merchants)
        .set({ ratingAvg: Number(avg.toFixed(1)), reviewCount: merchantReviews.length })
        .where(eq(merchants.id, input.merchantId));
      const { createdAt: _c, ...rest } = review;
      return rest;
    },
    (store) => {
      const review = {
        id: store.reviews.length ? Math.max(...store.reviews.map((r) => r.id)) + 1 : 1,
        ...input,
        verifiedSession: true,
      };
      store.reviews.unshift(review);
      const merchantReviews = store.reviews.filter((r) => r.merchantId === input.merchantId);
      const merchant = store.merchants.find((m) => m.id === input.merchantId);
      if (merchant) {
        const avg =
          merchantReviews.reduce((acc, r) => acc + r.rating, 0) / Math.max(1, merchantReviews.length);
        merchant.ratingAvg = Number(avg.toFixed(1));
        merchant.reviewCount = merchantReviews.length;
      }
      saveFallbackStore(store);
      return review;
    }
  );
}

export async function updatePlatformSettings(
  updates: Partial<{
    tenancyMode: string;
    primaryMerchantId: number;
    themeMode: string;
    activeThemeXml: string;
    customCss: string;
    smtpConfigJson: string;
    whatsappConfigJson: string;
    storageConfigJson: string;
    dbEndpointsJson: string;
    kycConfigJson: string;
    blogConfigJson: string;
    paymentConfigJson: string;
    aiConfigJson: string;
    analyticsConfigJson: string;
    apiKeysJson: string;
    templateVisibilityMode: string;
    updatedBy: string;
  }>
) {
  if (typeof updates.dbEndpointsJson === 'string') {
    cachedAdminDbEndpointsJson = updates.dbEndpointsJson;
    pgUnavailableUntil = 0;
  }
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(platformSettings).limit(1);
      if (rows.length === 0) {
        const [inserted] = await db
          .insert(platformSettings)
          .values({
            ...INITIAL_SEED.platformSettings,
            ...updates,
          })
          .returning();
        const { updatedAt: _u, ...rest } = inserted;
        return rest;
      }
      const [updated] = await db
        .update(platformSettings)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(platformSettings.id, rows[0].id))
        .returning();
      const { updatedAt: _u, ...rest } = updated;
      return rest;
    },
    (store) => {
      store.platformSettings = {
        ...store.platformSettings,
        ...updates,
      };
      saveFallbackStore(store);
      return store.platformSettings;
    }
  );
}

export async function appendAuditLog(entry: {
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
}) {
  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(auditLogs)
        .values({
          actorUid: entry.actorUid,
          actorEmail: entry.actorEmail,
          actorRole: entry.actorRole,
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId ?? '',
          metadataJson: JSON.stringify(entry.metadata ?? {}),
          ipAddress: entry.ipAddress ?? '127.0.0.1',
        })
        .returning();
      return { ...inserted, createdAt: toIso(inserted.createdAt) };
    },
    (store) => {
      const log = {
        id: store.auditLogs.length ? Math.max(...store.auditLogs.map((l) => l.id)) + 1 : 1,
        actorUid: entry.actorUid,
        actorEmail: entry.actorEmail,
        actorRole: entry.actorRole,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? '',
        metadataJson: JSON.stringify(entry.metadata ?? {}),
        ipAddress: entry.ipAddress ?? '127.0.0.1',
        createdAt: new Date().toISOString(),
      };
      store.auditLogs.unshift(log);
      saveFallbackStore(store);
      return log;
    }
  );
}

export async function logNotification(entry: {
  bookingId?: number;
  channel: 'whatsapp' | 'email' | 'google_chat';
  recipient: string;
  templateKey: string;
  messagePreview: string;
  status: string;
}) {
  return withPgOrFallback(
    async () => {
      const [inserted] = await db.insert(notificationsLog).values(entry).returning();
      return {
        ...inserted,
        bookingId: inserted.bookingId ?? 0,
        sentAt: toIso(inserted.sentAt),
      };
    },
    (store) => {
      const notif = {
        id: store.notificationsLog.length
          ? Math.max(...store.notificationsLog.map((n) => n.id)) + 1
          : 1,
        bookingId: entry.bookingId ?? 0,
        channel: entry.channel,
        recipient: entry.recipient,
        templateKey: entry.templateKey,
        messagePreview: entry.messagePreview,
        status: entry.status,
        sentAt: new Date().toISOString(),
      };
      store.notificationsLog.unshift(notif);
      saveFallbackStore(store);
      return notif;
    }
  );
}

export async function restoreFullSnapshot(snapshot: {
  merchants?: typeof INITIAL_SEED.merchants;
  packages?: typeof INITIAL_SEED.packages;
  portfolioItems?: typeof INITIAL_SEED.portfolioItems;
  bookings?: typeof INITIAL_SEED.bookings;
  payments?: typeof INITIAL_SEED.payments;
  reviews?: typeof INITIAL_SEED.reviews;
  notificationsLog?: typeof INITIAL_SEED.notificationsLog;
  platformSettings?: Partial<typeof INITIAL_SEED.platformSettings>;
}) {
  return withPgOrFallback(
    async () => {
      if (snapshot.platformSettings) {
        const rows = await db.select().from(platformSettings).limit(1);
        const safeSettings = {
          tenancyMode: snapshot.platformSettings.tenancyMode,
          primaryMerchantId: snapshot.platformSettings.primaryMerchantId,
          themeMode: snapshot.platformSettings.themeMode,
          activeThemeXml: snapshot.platformSettings.activeThemeXml,
          customCss: snapshot.platformSettings.customCss,
          storageConfigJson: snapshot.platformSettings.storageConfigJson,
          dbEndpointsJson: snapshot.platformSettings.dbEndpointsJson,
          updatedBy: 'backup-restore',
          updatedAt: new Date(),
        };
        if (rows.length > 0) {
          await db.update(platformSettings).set(safeSettings).where(eq(platformSettings.id, rows[0].id));
        }
      }
      return {
        restored: true,
        counts: {
          merchants: snapshot.merchants?.length ?? 0,
          packages: snapshot.packages?.length ?? 0,
          portfolioItems: snapshot.portfolioItems?.length ?? 0,
          bookings: snapshot.bookings?.length ?? 0,
          payments: snapshot.payments?.length ?? 0,
          reviews: snapshot.reviews?.length ?? 0,
        },
      };
    },
    (store) => {
      if (Array.isArray(snapshot.merchants) && snapshot.merchants.length > 0) {
        store.merchants = structuredClone(snapshot.merchants);
      }
      if (Array.isArray(snapshot.packages) && snapshot.packages.length > 0) {
        store.packages = structuredClone(snapshot.packages);
      }
      if (Array.isArray(snapshot.portfolioItems) && snapshot.portfolioItems.length > 0) {
        store.portfolioItems = structuredClone(snapshot.portfolioItems);
      }
      if (Array.isArray(snapshot.bookings)) {
        store.bookings = structuredClone(snapshot.bookings);
      }
      if (Array.isArray(snapshot.payments)) {
        store.payments = structuredClone(snapshot.payments);
      }
      if (Array.isArray(snapshot.reviews)) {
        store.reviews = structuredClone(snapshot.reviews);
      }
      if (Array.isArray(snapshot.notificationsLog)) {
        store.notificationsLog = structuredClone(snapshot.notificationsLog);
      }
      if (snapshot.platformSettings) {
        store.platformSettings = {
          ...store.platformSettings,
          ...snapshot.platformSettings,
          updatedBy: 'backup-restore',
        };
      }
      saveFallbackStore(store);
      return {
        restored: true,
        counts: {
          merchants: store.merchants.length,
          packages: store.packages.length,
          portfolioItems: store.portfolioItems.length,
          bookings: store.bookings.length,
          payments: store.payments.length,
          reviews: store.reviews.length,
        },
      };
    }
  );
}

// ==================== MULTI-TENANT CUSTOM DOMAINS & ERROR LOGS ====================

export async function listTenantDomains() {
  return withPgOrFallback(
    async () => {
      const [domains, logs] = await Promise.all([
        db.select().from(tenantDomains).orderBy(desc(tenantDomains.createdAt)),
        db.select().from(domainErrorLogs).orderBy(desc(domainErrorLogs.createdAt)).limit(80),
      ]);
      return {
        domains: domains.map((d) => ({ ...d, createdAt: toIso(d.createdAt) })),
        errorLogs: logs.map((e) => ({ ...e, createdAt: toIso(e.createdAt) })),
      };
    },
    (store) => ({
      domains: store.tenantDomains,
      errorLogs: store.domainErrorLogs,
    })
  );
}

export async function getTenantDomainById(id: number) {
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(tenantDomains).where(eq(tenantDomains.id, id)).limit(1);
      return rows[0] ? { ...rows[0], createdAt: toIso(rows[0].createdAt) } : null;
    },
    (store) => store.tenantDomains.find((d) => d.id === id) ?? null
  );
}

export async function resolveTenantByDomain(domainHost: string) {
  const clean = domainHost.trim().toLowerCase().split(':')[0];
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(tenantDomains).where(eq(tenantDomains.domain, clean)).limit(1);
      return rows[0] ? { ...rows[0], createdAt: toIso(rows[0].createdAt) } : null;
    },
    (store) => store.tenantDomains.find((d) => d.domain.toLowerCase() === clean) ?? null
  );
}

export async function createTenantDomain(input: {
  merchantId: number;
  domain: string;
  verificationMethod: 'cname_txt' | 'a_record_txt';
  expectedTarget: string;
  isPrimary?: boolean;
}) {
  const token = `lensastudio-verify=${crypto.randomBytes(6).toString('hex')}`;
  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(tenantDomains)
        .values({
          merchantId: input.merchantId,
          domain: input.domain,
          isPrimary: Boolean(input.isPrimary),
          verificationMethod: input.verificationMethod,
          verificationToken: token,
          expectedTarget: input.expectedTarget,
          dnsStatus: 'pending',
          sslStatus: 'pending',
        })
        .returning();
      return { ...inserted, createdAt: toIso(inserted.createdAt) };
    },
    (store) => {
      if (store.tenantDomains.some((d) => d.domain.toLowerCase() === input.domain.toLowerCase())) {
        throw new Error(`Custom domain "${input.domain}" is already registered.`);
      }
      const next = {
        id: store.tenantDomains.length
          ? Math.max(...store.tenantDomains.map((d) => d.id)) + 1
          : 1,
        merchantId: input.merchantId,
        domain: input.domain,
        isPrimary: Boolean(input.isPrimary),
        verificationMethod: input.verificationMethod,
        verificationToken: token,
        expectedTarget: input.expectedTarget,
        dnsStatus: 'pending',
        sslStatus: 'pending',
        sslIssuer: '',
        sslExpiresAt: '',
        propagationJson: '{}',
        lastCheckedAt: '',
        createdAt: new Date().toISOString(),
      };
      store.tenantDomains.unshift(next);
      saveFallbackStore(store);
      return next;
    }
  );
}

export async function saveTenantDomainDiagnostics(
  domainId: number,
  domainName: string,
  payload: {
    dnsStatus: string;
    sslStatus: string;
    sslIssuer: string;
    sslExpiresAt: string;
    propagationJson: string;
    errors: Array<{
      checkStage: string;
      severity: string;
      errorCode: string;
      message: string;
      remediationHint: string;
    }>;
  }
) {
  const nowIso = new Date().toISOString();
  return withPgOrFallback(
    async () => {
      const [updated] = await db
        .update(tenantDomains)
        .set({
          dnsStatus: payload.dnsStatus,
          sslStatus: payload.sslStatus,
          sslIssuer: payload.sslIssuer,
          sslExpiresAt: payload.sslExpiresAt,
          propagationJson: payload.propagationJson,
          lastCheckedAt: nowIso,
        })
        .where(eq(tenantDomains.id, domainId))
        .returning();

      const insertedErrors = [];
      for (const err of payload.errors) {
        const [row] = await db
          .insert(domainErrorLogs)
          .values({
            domainId,
            domain: domainName,
            checkStage: err.checkStage,
            severity: err.severity,
            errorCode: err.errorCode,
            message: err.message,
            remediationHint: err.remediationHint,
          })
          .returning();
        insertedErrors.push({ ...row, createdAt: toIso(row.createdAt) });
      }

      return {
        domain: updated ? { ...updated, createdAt: toIso(updated.createdAt) } : null,
        newErrors: insertedErrors,
      };
    },
    (store) => {
      const idx = store.tenantDomains.findIndex((d) => d.id === domainId);
      if (idx === -1) return { domain: null, newErrors: [] };
      store.tenantDomains[idx] = {
        ...store.tenantDomains[idx],
        dnsStatus: payload.dnsStatus,
        sslStatus: payload.sslStatus,
        sslIssuer: payload.sslIssuer,
        sslExpiresAt: payload.sslExpiresAt,
        propagationJson: payload.propagationJson,
        lastCheckedAt: nowIso,
      };
      const newErrors = payload.errors.map((err, i) => ({
        id:
          (store.domainErrorLogs.length
            ? Math.max(...store.domainErrorLogs.map((l) => l.id))
            : 0) +
          i +
          1,
        domainId,
        domain: domainName,
        checkStage: err.checkStage,
        severity: err.severity,
        errorCode: err.errorCode,
        message: err.message,
        remediationHint: err.remediationHint,
        createdAt: nowIso,
      }));
      store.domainErrorLogs.unshift(...newErrors);
      store.domainErrorLogs = store.domainErrorLogs.slice(0, 120);
      saveFallbackStore(store);
      return { domain: store.tenantDomains[idx], newErrors };
    }
  );
}

export async function deleteTenantDomain(id: number) {
  return withPgOrFallback(
    async () => {
      const [deleted] = await db
        .delete(tenantDomains)
        .where(eq(tenantDomains.id, id))
        .returning();
      return deleted ? { deleted: true, id } : null;
    },
    (store) => {
      const exists = store.tenantDomains.some((d) => d.id === id);
      if (!exists) return null;
      store.tenantDomains = store.tenantDomains.filter((d) => d.id !== id);
      store.domainErrorLogs = store.domainErrorLogs.filter((l) => l.domainId !== id);
      saveFallbackStore(store);
      return { deleted: true, id };
    }
  );
}

// ==================== EDITORIAL BLOG & NEWS + COMMENTS ====================

export async function createBlogPost(input: {
  merchantId?: number | null;
  title: string;
  excerpt: string;
  content: string;
  coverUrl: string;
  category: string;
  authorUid: string;
  authorName: string;
  authorRole: string;
  status: 'draft' | 'published';
}) {
  const baseSlug = input.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 60);
  const slug = `${baseSlug || 'journal'}-${Math.floor(100 + Math.random() * 899)}`;
  const nowIso = new Date().toISOString();

  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(blogPosts)
        .values({
          merchantId: input.merchantId ?? null,
          slug,
          title: input.title,
          excerpt: input.excerpt,
          content: input.content,
          coverUrl: input.coverUrl,
          category: input.category,
          authorUid: input.authorUid,
          authorName: input.authorName,
          authorRole: input.authorRole,
          status: input.status,
          publishedAt: nowIso,
        })
        .returning();
      return { ...inserted, createdAt: toIso(inserted.createdAt) };
    },
    (store) => {
      const post = {
        id: store.blogPosts.length ? Math.max(...store.blogPosts.map((p) => p.id)) + 1 : 1,
        merchantId: input.merchantId ?? null,
        slug,
        title: input.title,
        excerpt: input.excerpt,
        content: input.content,
        coverUrl: input.coverUrl,
        category: input.category,
        authorUid: input.authorUid,
        authorName: input.authorName,
        authorRole: input.authorRole,
        status: input.status,
        publishedAt: nowIso,
        createdAt: nowIso,
      };
      store.blogPosts.unshift(post);
      saveFallbackStore(store);
      return post;
    }
  );
}

export async function updateBlogPostStatus(id: number, status: 'draft' | 'published') {
  return withPgOrFallback(
    async () => {
      const [updated] = await db
        .update(blogPosts)
        .set({ status })
        .where(eq(blogPosts.id, id))
        .returning();
      return updated ? { ...updated, createdAt: toIso(updated.createdAt) } : null;
    },
    (store) => {
      const post = store.blogPosts.find((p) => p.id === id);
      if (!post) return null;
      post.status = status;
      saveFallbackStore(store);
      return post;
    }
  );
}

export async function getBlogPostById(id: number) {
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
      return rows[0] ? { ...rows[0], createdAt: toIso(rows[0].createdAt) } : null;
    },
    (store) => store.blogPosts.find((p) => p.id === id) ?? null
  );
}

export async function createBlogComment(input: {
  postId: number;
  parentId?: number | null;
  authorUid: string;
  authorName: string;
  authorEmail: string;
  authorRole: string;
  content: string;
  status: 'approved' | 'pending';
}) {
  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(blogComments)
        .values({
          postId: input.postId,
          parentId: input.parentId ?? null,
          authorUid: input.authorUid,
          authorName: input.authorName,
          authorEmail: input.authorEmail,
          authorRole: input.authorRole,
          content: input.content,
          status: input.status,
          moderatedBy: input.status === 'approved' ? 'auto_policy' : '',
        })
        .returning();
      return { ...inserted, createdAt: toIso(inserted.createdAt) };
    },
    (store) => {
      const comment = {
        id: store.blogComments.length
          ? Math.max(...store.blogComments.map((c) => c.id)) + 1
          : 1,
        postId: input.postId,
        parentId: input.parentId ?? null,
        authorUid: input.authorUid,
        authorName: input.authorName,
        authorEmail: input.authorEmail,
        authorRole: input.authorRole,
        content: input.content,
        status: input.status,
        moderatedBy: input.status === 'approved' ? 'auto_policy' : '',
        createdAt: new Date().toISOString(),
      };
      store.blogComments.unshift(comment);
      saveFallbackStore(store);
      return comment;
    }
  );
}

export async function toggleBlogReaction(input: {
  postId: number;
  actorUid: string;
  reactionType: BlogReactionType;
}) {
  return withPgOrFallback(
    async () => {
      const existing = await db
        .select()
        .from(blogReactions)
        .where(
          and(
            eq(blogReactions.postId, input.postId),
            eq(blogReactions.actorUid, input.actorUid),
            eq(blogReactions.reactionType, input.reactionType)
          )
        )
        .limit(1);

      if (existing.length > 0) {
        await db.delete(blogReactions).where(eq(blogReactions.id, existing[0].id));
        return { toggled: 'removed' as const, id: existing[0].id };
      }

      const [inserted] = await db
        .insert(blogReactions)
        .values({
          postId: input.postId,
          actorUid: input.actorUid,
          reactionType: input.reactionType,
        })
        .returning();
      return {
        toggled: 'added' as const,
        reaction: { ...inserted, createdAt: toIso(inserted.createdAt) },
      };
    },
    (store) => {
      const idx = store.blogReactions.findIndex(
        (r) =>
          r.postId === input.postId &&
          r.actorUid === input.actorUid &&
          r.reactionType === input.reactionType
      );
      if (idx >= 0) {
        const [removed] = store.blogReactions.splice(idx, 1);
        saveFallbackStore(store);
        return { toggled: 'removed' as const, id: removed.id };
      }
      const next = {
        id: store.blogReactions.length
          ? Math.max(...store.blogReactions.map((r) => r.id)) + 1
          : 1,
        postId: input.postId,
        actorUid: input.actorUid,
        reactionType: input.reactionType,
        createdAt: new Date().toISOString(),
      };
      store.blogReactions.unshift(next);
      saveFallbackStore(store);
      return { toggled: 'added' as const, reaction: next };
    }
  );
}

export async function upsertBlogRating(input: {
  postId: number;
  actorUid: string;
  actorName: string;
  rating: number;
}) {
  const clamped = Math.max(1, Math.min(5, Math.round(input.rating)));
  return withPgOrFallback(
    async () => {
      const existing = await db
        .select()
        .from(blogRatings)
        .where(and(eq(blogRatings.postId, input.postId), eq(blogRatings.actorUid, input.actorUid)))
        .limit(1);

      if (existing.length > 0) {
        const [updated] = await db
          .update(blogRatings)
          .set({ rating: clamped, actorName: input.actorName })
          .where(eq(blogRatings.id, existing[0].id))
          .returning();
        return { ...updated, createdAt: toIso(updated.createdAt) };
      }

      const [inserted] = await db
        .insert(blogRatings)
        .values({
          postId: input.postId,
          actorUid: input.actorUid,
          actorName: input.actorName,
          rating: clamped,
        })
        .returning();
      return { ...inserted, createdAt: toIso(inserted.createdAt) };
    },
    (store) => {
      const existing = store.blogRatings.find(
        (r) => r.postId === input.postId && r.actorUid === input.actorUid
      );
      if (existing) {
        existing.rating = clamped;
        existing.actorName = input.actorName;
        saveFallbackStore(store);
        return existing;
      }
      const next = {
        id: store.blogRatings.length ? Math.max(...store.blogRatings.map((r) => r.id)) + 1 : 1,
        postId: input.postId,
        actorUid: input.actorUid,
        actorName: input.actorName,
        rating: clamped,
        createdAt: new Date().toISOString(),
      };
      store.blogRatings.unshift(next);
      saveFallbackStore(store);
      return next;
    }
  );
}

export async function moderateBlogComment(
  id: number,
  status: 'approved' | 'rejected',
  moderatedBy: string
) {
  return withPgOrFallback(
    async () => {
      const [updated] = await db
        .update(blogComments)
        .set({ status, moderatedBy })
        .where(eq(blogComments.id, id))
        .returning();
      return updated ? { ...updated, createdAt: toIso(updated.createdAt) } : null;
    },
    (store) => {
      const c = store.blogComments.find((x) => x.id === id);
      if (!c) return null;
      c.status = status;
      c.moderatedBy = moderatedBy;
      saveFallbackStore(store);
      return c;
    }
  );
}

export async function deleteBlogComment(id: number) {
  return withPgOrFallback(
    async () => {
      const [deleted] = await db
        .delete(blogComments)
        .where(eq(blogComments.id, id))
        .returning();
      return deleted ? { deleted: true, id } : null;
    },
    (store) => {
      const before = store.blogComments.length;
      store.blogComments = store.blogComments.filter((c) => c.id !== id);
      if (store.blogComments.length === before) return null;
      saveFallbackStore(store);
      return { deleted: true, id };
    }
  );
}

// ==================== EXTERNAL KYC VERIFICATION SUBMISSIONS ====================

export async function listKycSubmissions() {
  return withPgOrFallback(
    async () => {
      const rows = await db.select().from(kycSubmissions).orderBy(desc(kycSubmissions.createdAt));
      return rows.map((k) => ({
        ...k,
        createdAt: toIso(k.createdAt),
        updatedAt: toIso(k.updatedAt),
      }));
    },
    (store) => store.kycSubmissions
  );
}

export async function getKycSubmissionById(id: number) {
  return withPgOrFallback(
    async () => {
      const [row] = await db
        .select()
        .from(kycSubmissions)
        .where(eq(kycSubmissions.id, id))
        .limit(1);
      if (!row) return null;
      return {
        ...row,
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      };
    },
    (store) => store.kycSubmissions.find((k) => k.id === id) || null
  );
}

export async function createKycSubmission(input: {
  userUid: string;
  merchantId?: number | null;
  provider: KycProviderId;
  applicantId: string;
  documentType: 'ktp' | 'passport' | 'sim' | 'npwp';
  maskedIdNumber: string;
  fullName: string;
  submissionMode: 'live_api' | 'sandbox';
  status: 'pending' | 'in_review' | 'verified' | 'rejected';
  riskScore: number;
  checksSummaryJson: string;
  webhookPayloadJson: string;
}) {
  const nowIso = new Date().toISOString();
  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(kycSubmissions)
        .values({
          userUid: input.userUid,
          merchantId: input.merchantId ?? null,
          provider: input.provider,
          applicantId: input.applicantId,
          documentType: input.documentType,
          maskedIdNumber: input.maskedIdNumber,
          fullName: input.fullName,
          submissionMode: input.submissionMode,
          status: input.status,
          riskScore: input.riskScore,
          checksSummaryJson: input.checksSummaryJson,
          webhookPayloadJson: input.webhookPayloadJson,
        })
        .returning();

      const nextUserKycStatus = input.status === 'verified' ? 'verified' : 'pending';
      await db
        .update(users)
        .set({ kycStatus: nextUserKycStatus })
        .where(eq(users.uid, input.userUid));

      return {
        ...inserted,
        createdAt: toIso(inserted.createdAt),
        updatedAt: toIso(inserted.updatedAt),
      };
    },
    (store) => {
      const sub = {
        id: store.kycSubmissions.length
          ? Math.max(...store.kycSubmissions.map((k) => k.id)) + 1
          : 1,
        userUid: input.userUid,
        merchantId: input.merchantId ?? null,
        provider: input.provider,
        applicantId: input.applicantId,
        documentType: input.documentType,
        maskedIdNumber: input.maskedIdNumber,
        fullName: input.fullName,
        submissionMode: input.submissionMode,
        status: input.status,
        riskScore: input.riskScore,
        checksSummaryJson: input.checksSummaryJson,
        webhookPayloadJson: input.webhookPayloadJson,
        reviewedBy: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.kycSubmissions.unshift(sub);
      const u = store.users.find((x) => x.uid === input.userUid);
      if (u) {
        u.kycStatus = input.status === 'verified' ? 'verified' : 'pending';
      }
      saveFallbackStore(store);
      return sub;
    }
  );
}

export async function updateKycSubmissionStatus(params: {
  id?: number;
  applicantId?: string;
  status: 'pending' | 'in_review' | 'verified' | 'rejected';
  reviewedBy: string;
  webhookPayloadJson?: string;
}) {
  const nowIso = new Date().toISOString();
  return withPgOrFallback(
    async () => {
      const targetRows = params.id
        ? await db.select().from(kycSubmissions).where(eq(kycSubmissions.id, params.id)).limit(1)
        : params.applicantId
          ? await db
              .select()
              .from(kycSubmissions)
              .where(eq(kycSubmissions.applicantId, params.applicantId))
              .limit(1)
          : [];
      if (targetRows.length === 0) return null;
      const target = targetRows[0];

      const [updated] = await db
        .update(kycSubmissions)
        .set({
          status: params.status,
          reviewedBy: params.reviewedBy,
          ...(params.webhookPayloadJson ? { webhookPayloadJson: params.webhookPayloadJson } : {}),
          updatedAt: new Date(),
        })
        .where(eq(kycSubmissions.id, target.id))
        .returning();

      const nextUserStatus =
        params.status === 'verified'
          ? 'verified'
          : params.status === 'rejected'
            ? 'rejected'
            : 'pending';
      await db
        .update(users)
        .set({ kycStatus: nextUserStatus })
        .where(eq(users.uid, target.userUid));

      return {
        ...updated,
        createdAt: toIso(updated.createdAt),
        updatedAt: toIso(updated.updatedAt),
      };
    },
    (store) => {
      const target = store.kycSubmissions.find((k) =>
        params.id ? k.id === params.id : k.applicantId === params.applicantId
      );
      if (!target) return null;
      target.status = params.status;
      target.reviewedBy = params.reviewedBy;
      target.updatedAt = nowIso;
      if (params.webhookPayloadJson) {
        target.webhookPayloadJson = params.webhookPayloadJson;
      }
      const u = store.users.find((x) => x.uid === target.userUid);
      if (u) {
        u.kycStatus =
          params.status === 'verified'
            ? 'verified'
            : params.status === 'rejected'
              ? 'rejected'
              : 'pending';
      }
      saveFallbackStore(store);
      return target;
    }
  );
}

// ==================== SUPPORT TICKETS & THREADED MESSAGES ====================

export async function listSupportTickets(filterUid?: string) {
  return withPgOrFallback(
    async () => {
      const tickets = filterUid
        ? await db
            .select()
            .from(supportTickets)
            .where(eq(supportTickets.requesterUid, filterUid))
            .orderBy(desc(supportTickets.createdAt))
        : await db.select().from(supportTickets).orderBy(desc(supportTickets.createdAt));
      const allMsgs = await db.select().from(ticketMessages).orderBy(ticketMessages.createdAt);
      const byTicket = new Map<number, typeof allMsgs>();
      for (const m of allMsgs) {
        const list = byTicket.get(m.ticketId) || [];
        list.push(m);
        byTicket.set(m.ticketId, list);
      }
      return tickets.map((t) => ({
        ...t,
        createdAt: toIso(t.createdAt),
        updatedAt: toIso(t.updatedAt),
        messages: (byTicket.get(t.id) || []).map((m) => ({
          ...m,
          createdAt: toIso(m.createdAt),
        })),
      }));
    },
    (store) => {
      const rows = filterUid
        ? store.supportTickets.filter((t) => t.requesterUid === filterUid)
        : store.supportTickets;
      return rows.map((t) => ({
        ...t,
        messages: store.ticketMessages.filter((m) => m.ticketId === t.id),
      }));
    }
  );
}

export async function createSupportTicket(input: {
  merchantId?: number | null;
  bookingCode?: string;
  requesterUid: string;
  requesterName: string;
  requesterEmail: string;
  subject: string;
  category: SupportTicketCategory;
  priority: SupportTicketPriority;
  initialMessage: string;
  senderRole: string;
}) {
  const ticketCode = `TKT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 8999)}`;
  const nowIso = new Date().toISOString();

  return withPgOrFallback(
    async () => {
      const [inserted] = await db
        .insert(supportTickets)
        .values({
          ticketCode,
          merchantId: input.merchantId ?? null,
          bookingCode: input.bookingCode || '',
          requesterUid: input.requesterUid,
          requesterName: input.requesterName,
          requesterEmail: input.requesterEmail,
          subject: input.subject,
          category: input.category,
          priority: input.priority,
          status: 'open',
        })
        .returning();

      const [msg] = await db
        .insert(ticketMessages)
        .values({
          ticketId: inserted.id,
          senderUid: input.requesterUid,
          senderName: input.requesterName,
          senderRole: input.senderRole,
          message: input.initialMessage,
        })
        .returning();

      return {
        ...inserted,
        createdAt: toIso(inserted.createdAt),
        updatedAt: toIso(inserted.updatedAt),
        messages: [{ ...msg, createdAt: toIso(msg.createdAt) }],
      };
    },
    (store) => {
      const ticketId = store.supportTickets.length
        ? Math.max(...store.supportTickets.map((t) => t.id)) + 1
        : 1;
      const ticket = {
        id: ticketId,
        ticketCode,
        merchantId: input.merchantId ?? null,
        bookingCode: input.bookingCode || '',
        requesterUid: input.requesterUid,
        requesterName: input.requesterName,
        requesterEmail: input.requesterEmail,
        subject: input.subject,
        category: input.category,
        priority: input.priority,
        status: 'open',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const msg = {
        id: store.ticketMessages.length
          ? Math.max(...store.ticketMessages.map((m) => m.id)) + 1
          : 1,
        ticketId,
        senderUid: input.requesterUid,
        senderName: input.requesterName,
        senderRole: input.senderRole,
        message: input.initialMessage,
        createdAt: nowIso,
      };
      store.supportTickets.unshift(ticket);
      store.ticketMessages.push(msg);
      saveFallbackStore(store);
      return { ...ticket, messages: [msg] };
    }
  );
}

export async function addSupportTicketMessage(input: {
  ticketId: number;
  senderUid: string;
  senderName: string;
  senderRole: string;
  message: string;
}) {
  const nowIso = new Date().toISOString();
  return withPgOrFallback(
    async () => {
      const existing = await db
        .select()
        .from(supportTickets)
        .where(eq(supportTickets.id, input.ticketId))
        .limit(1);
      if (existing.length === 0) return null;

      const [msg] = await db
        .insert(ticketMessages)
        .values({
          ticketId: input.ticketId,
          senderUid: input.senderUid,
          senderName: input.senderName,
          senderRole: input.senderRole,
          message: input.message,
        })
        .returning();

      await db
        .update(supportTickets)
        .set({ updatedAt: new Date() })
        .where(eq(supportTickets.id, input.ticketId));

      return { ...msg, createdAt: toIso(msg.createdAt) };
    },
    (store) => {
      const ticket = store.supportTickets.find((t) => t.id === input.ticketId);
      if (!ticket) return null;
      const msg = {
        id: store.ticketMessages.length
          ? Math.max(...store.ticketMessages.map((m) => m.id)) + 1
          : 1,
        ticketId: input.ticketId,
        senderUid: input.senderUid,
        senderName: input.senderName,
        senderRole: input.senderRole,
        message: input.message,
        createdAt: nowIso,
      };
      store.ticketMessages.push(msg);
      ticket.updatedAt = nowIso;
      saveFallbackStore(store);
      return msg;
    }
  );
}

export async function updateSupportTicketStatus(ticketId: number, status: SupportTicketStatus) {
  const nowIso = new Date().toISOString();
  return withPgOrFallback(
    async () => {
      const [updated] = await db
        .update(supportTickets)
        .set({ status, updatedAt: new Date() })
        .where(eq(supportTickets.id, ticketId))
        .returning();
      return updated
        ? { ...updated, createdAt: toIso(updated.createdAt), updatedAt: toIso(updated.updatedAt) }
        : null;
    },
    (store) => {
      const ticket = store.supportTickets.find((t) => t.id === ticketId);
      if (!ticket) return null;
      ticket.status = status;
      ticket.updatedAt = nowIso;
      saveFallbackStore(store);
      return ticket;
    }
  );
}

// ==================== PUBLIC REST API KEYS ====================

export async function getRawApiKeysList(): Promise<PublicApiKeyRecord[]> {
  const settings = await getPlatformSettingsRecord();
  try {
    const arr = settings.apiKeysJson ? JSON.parse(settings.apiKeysJson) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export async function createPublicApiKeyRecord(input: {
  label: string;
  scopes: string[];
  createdBy: string;
}): Promise<{ record: PublicApiKeyRecord; rawSecretKey: string }> {
  const randomToken = crypto.randomBytes(24).toString('hex');
  const rawSecretKey = `lns_live_${randomToken}`;
  const keyHash = crypto.createHash('sha256').update(rawSecretKey).digest('hex');
  const record: PublicApiKeyRecord = {
    id: `key_${crypto.randomBytes(6).toString('hex')}`,
    label: input.label.trim().slice(0, 64) || 'External Client Key',
    prefix: `${rawSecretKey.slice(0, 14)}…`,
    keyHash,
    scopes: input.scopes.length > 0 ? input.scopes : ['read:studios', 'read:packages', 'read:portfolio', 'read:blog'],
    createdBy: input.createdBy,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revoked: false,
  };
  const existing = await getRawApiKeysList();
  const nextList = [record, ...existing];
  await updatePlatformSettings({
    apiKeysJson: JSON.stringify(nextList),
    updatedBy: input.createdBy,
  });
  return {
    record: { ...record, keyHash: '' },
    rawSecretKey,
  };
}

export async function revokePublicApiKeyRecord(id: string, actorEmail: string) {
  const existing = await getRawApiKeysList();
  const target = existing.find((k) => k.id === id);
  if (!target) return null;
  target.revoked = true;
  await updatePlatformSettings({
    apiKeysJson: JSON.stringify(existing),
    updatedBy: actorEmail,
  });
  return { ...target, keyHash: '' };
}

export async function verifyPublicApiKey(rawKey: string, requiredScope: string): Promise<boolean> {
  if (!rawKey || !rawKey.startsWith('lns_live_')) return false;
  const hash = crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
  const keys = await getRawApiKeysList();
  const matched = keys.find((k) => !k.revoked && k.keyHash === hash);
  if (!matched) return false;
  if (!matched.scopes.includes(requiredScope) && !matched.scopes.includes('read:*')) {
    return false;
  }
  matched.lastUsedAt = new Date().toISOString();
  await updatePlatformSettings({
    apiKeysJson: JSON.stringify(keys),
    updatedBy: `api_key:${matched.id}`,
  }).catch(() => {});
  return true;
}


