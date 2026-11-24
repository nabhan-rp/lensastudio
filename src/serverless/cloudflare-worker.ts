import QRCode from 'qrcode';
import firebaseConfig from '../../firebase-applet-config.json';
import lensastudioConfig from '../../lensastudio.config.json';
import { INITIAL_SEED } from '../db/seed-data.ts';
import { generateDynamicQrisPayload } from '../lib/qris.ts';
import {
  DEMO_ACCOUNT_PRESETS,
  signDemoSessionToken,
  verifyDemoSessionToken,
} from '../lib/demo-session.ts';
import {
  type ActiveBackupEngine,
  type ActiveStorageEngine,
  assertSafeOutboundUrl,
  type BackupSnapshotMeta,
  type ConfigSourceType,
  type DbDriverType,
  isPrivateOrReservedHostname,
  normalizeBackupDriverSelection,
  normalizeDbDriverSelection,
  normalizeStorageDriverSelection,
  sanitizeStorageKey,
  type StorageDriverType,
  type StorageObjectRecord,
  type SystemCapabilities,
} from '../lib/runtime-config.ts';
import {
  ALL_STAFF_DEPARTMENTS,
  ALL_USER_ROLES,
  getRoleCapabilities,
  type RbacCapabilities,
} from '../lib/rbac.ts';
import {
  createInitialSeedEdgeStore,
  type D1Database,
  d1DeleteStorageObject,
  d1GetKvMeta,
  d1ListStorageObjects,
  d1SetKvMeta,
  d1UpsertStorageObject,
  type EdgeStoreState,
  type EdgeUserRecord,
  hydrateEdgeStoreFromD1,
  persistEdgeStoreToD1,
  type R2Bucket,
} from './d1-store.ts';
import {
  decryptJsonEdge,
  encryptJsonEdge,
  signAwsSigV4Headers,
  verifyFirebaseIdTokenEdge,
} from './edge-crypto.ts';
import type {
  AiFeatureConfig,
  AppEnvironmentMode,
  CdnVaultPublicStatus,
  BillingServiceMode,
  EnvironmentPolicy,
  MerchantBillingConfig,
  MerchantBillingInvoice,
  MerchantBillingModel,
  MerchantSubscriptionConfig,
  PublicApiKeyRecord,
  StaffDepartment,
  UserProfile,
  UserRole,
} from '../types/platform.ts';

/**
 * Cloudflare Workers Hybrid Edge Runtime for LensaStudio
 * - If `env.ORIGIN_URL` is configured: transparent HTTPS proxy to Node/Container origin.
 * - If `env.DB` (D1) is bound: full persistent SQLite database at Cloudflare Edge + optional `env.R2_BUCKET` / S3 SigV4 storage + Cron Triggers.
 * - If neither `ORIGIN_URL` nor `DB` is set: runs Edge isolate memory demo fallback with Environment Mode switching safely locked.
 */
export interface Env {
  ORIGIN_URL?: string;
  GEMINI_API_KEY?: string;
  APP_ENV?: string;
  LOCK_APP_ENV?: string;
  DB_DRIVER?: string;
  STORAGE_DRIVER?: string;
  FIREBASE_PROJECT_ID?: string;
  DEMO_SESSION_SECRET?: string;
  DRIVE_VAULT_SECRET?: string;
  BACKUP_ENCRYPTION_KEY?: string;
  KYC_WEBHOOK_SECRET?: string;
  S3_ENDPOINT?: string;
  S3_BUCKET?: string;
  S3_REGION?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  CDN_BASE_URL?: string;
  DB?: D1Database;
  R2_BUCKET?: R2Bucket;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
}

let edgeStore: EdgeStoreState | null = null;
let ephemeralEdgeBackupSecret: string | null = null;
const memoryStorageObjects = new Map<
  string,
  { meta: StorageObjectRecord; bytes: Uint8Array }
>();
const memoryBackupObjects = new Map<
  string,
  { meta: BackupSnapshotMeta; rawText: string }
>();

function getEdgeBackupSecret(env: Env): string {
  const configured = String(env.BACKUP_ENCRYPTION_KEY || env.DRIVE_VAULT_SECRET || '').trim();
  if (configured) return configured;
  if (!ephemeralEdgeBackupSecret) {
    const rand = crypto.getRandomValues(new Uint8Array(32));
    ephemeralEdgeBackupSecret = Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return ephemeralEdgeBackupSecret;
}

function getMemoryEdgeStore(): EdgeStoreState {
  if (!edgeStore) {
    edgeStore = createInitialSeedEdgeStore();
  }
  return edgeStore;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function readJsonBody<T = Record<string, any>>(request: Request): Promise<T> {
  try {
    const raw = await request.text();
    if (!raw.trim()) return {} as T;
    return JSON.parse(raw) as T;
  } catch {
    return {} as T;
  }
}

async function generateEdgeQrDataUrl(payload: string): Promise<string> {
  if (!payload) return '';
  try {
    const svg = await QRCode.toString(payload, { type: 'svg', margin: 1, width: 260 });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    return '';
  }
}

function normalizeEdgeMode(raw?: string | null): AppEnvironmentMode {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'prod' || val === 'production') return 'production';
  if (val === 'stage' || val === 'staging' || val === 'stagging') return 'staging';
  if (val === 'dev' || val === 'development') return 'development';
  return 'demo';
}

function hasEdgeS3Credentials(env: Env, store: EdgeStoreState): boolean {
  let parsedStorage: Record<string, any> = {};
  try {
    parsedStorage = store.platformSettings.storageConfigJson
      ? JSON.parse(store.platformSettings.storageConfigJson)
      : {};
  } catch {
    parsedStorage = {};
  }
  const endpoint = (env.S3_ENDPOINT || parsedStorage.s3Endpoint || '').trim();
  const bucket = (env.S3_BUCKET || parsedStorage.s3Bucket || '').trim();
  return Boolean(
    endpoint && bucket && (env.S3_ACCESS_KEY_ID || '').trim() && (env.S3_SECRET_ACCESS_KEY || '').trim()
  );
}

function extractEdgeVaultPublicStatus(store: EdgeStoreState): CdnVaultPublicStatus {
  try {
    const parsed = store.platformSettings.storageConfigJson
      ? JSON.parse(store.platformSettings.storageConfigJson)
      : {};
    const meta = parsed?.googleDriveCdn?.cdnAuthMeta as CdnVaultPublicStatus | undefined;
    if (meta && meta.linked) return meta;
  } catch {
    // ignore
  }
  return {
    linked: false,
    authMode: 'none',
    linkedCdnEmail: '',
    linkedAt: '',
    isPersistent: false,
  };
}

function resolveEdgeDbConfig(
  env: Env,
  store?: EdgeStoreState
): {
  configured: DbDriverType;
  useD1: boolean;
  source: ConfigSourceType;
} {
  let adminDriver = '';
  try {
    const parsedDb = store?.platformSettings?.dbEndpointsJson
      ? JSON.parse(store.platformSettings.dbEndpointsJson)
      : {};
    adminDriver = String(parsedDb?.runtimeDbDriver || parsedDb?.activeDriver || '');
  } catch {
    adminDriver = '';
  }

  const normalizedAdmin = normalizeDbDriverSelection(adminDriver);
  const envRaw = String(env.DB_DRIVER || '');
  const normalizedEnv = normalizeDbDriverSelection(envRaw);
  const fileRaw = String(lensastudioConfig?.database?.driver || '');
  const normalizedFile = normalizeDbDriverSelection(fileRaw);

  let configured: DbDriverType = 'auto';
  let source: ConfigSourceType = 'default';

  if (
    adminDriver &&
    (normalizedAdmin === 'cloudflare_d1' || normalizedAdmin === 'edge_memory')
  ) {
    configured = normalizedAdmin;
    source = 'admin_ui';
  } else if (envRaw && normalizedEnv !== 'auto') {
    configured = normalizedEnv;
    source = 'env';
  } else if (fileRaw && normalizedFile !== 'auto') {
    configured = normalizedFile;
    source = 'config_file';
  }

  const useD1 = Boolean(env.DB) && configured !== 'edge_memory';
  return { configured, useD1, source };
}

function resolveEdgeStorageConfig(
  env: Env,
  store: EdgeStoreState
): {
  configured: StorageDriverType;
  active: ActiveStorageEngine;
  backupEngine: ActiveBackupEngine;
  source: ConfigSourceType;
} {
  let parsedStorage: Record<string, any> = {};
  try {
    parsedStorage = store.platformSettings.storageConfigJson
      ? JSON.parse(store.platformSettings.storageConfigJson)
      : {};
  } catch {
    parsedStorage = {};
  }

  const adminExplicit = parsedStorage.explicitStorageDriver
    ? normalizeStorageDriverSelection(parsedStorage.explicitStorageDriver)
    : 'auto';
  const envDriver = env.STORAGE_DRIVER
    ? normalizeStorageDriverSelection(env.STORAGE_DRIVER)
    : 'auto';
  const adminPrimary = parsedStorage.primaryDriver
    ? normalizeStorageDriverSelection(parsedStorage.primaryDriver)
    : 'auto';
  const fileDriver = lensastudioConfig?.storage?.driver
    ? normalizeStorageDriverSelection(lensastudioConfig.storage.driver)
    : 'auto';

  let configured: StorageDriverType = 'auto';
  let source: ConfigSourceType = 'default';
  if (adminExplicit !== 'auto') {
    configured = adminExplicit;
    source = 'admin_ui';
  } else if (envDriver !== 'auto') {
    configured = envDriver;
    source = 'env';
  } else if (adminPrimary !== 'auto') {
    configured = adminPrimary;
    source = 'admin_ui';
  } else if (fileDriver !== 'auto') {
    configured = fileDriver;
    source = 'config_file';
  }

  const s3Ready = hasEdgeS3Credentials(env, store);
  const s3Endpoint = String(env.S3_ENDPOINT || parsedStorage.s3Endpoint || '');
  const driveLinked = extractEdgeVaultPublicStatus(store).linked;

  let active: ActiveStorageEngine;
  if (configured === 'cloudflare_r2' && (env.R2_BUCKET || s3Ready)) {
    active = 'cloudflare_r2';
  } else if (configured === 's3_minio' && s3Ready) {
    active = 's3_minio';
  } else if (configured === 'google_drive' && driveLinked) {
    active = 'google_drive';
  } else if (env.R2_BUCKET) {
    active = 'cloudflare_r2';
  } else if (s3Ready) {
    active = s3Endpoint.includes('r2.cloudflarestorage.com') ? 'cloudflare_r2' : 's3_minio';
  } else if (driveLinked) {
    active = 'google_drive';
  } else {
    active = env.R2_BUCKET ? 'cloudflare_r2' : 'google_drive';
  }

  const rawBackup = normalizeBackupDriverSelection(
    String(parsedStorage.backupDriver || lensastudioConfig?.storage?.backupDriver || 'auto')
  );
  let backupEngine: ActiveBackupEngine = env.R2_BUCKET ? 'cloudflare_r2' : 'google_drive_backup';
  if (rawBackup === 'cloudflare_r2' && (env.R2_BUCKET || s3Ready)) {
    backupEngine = 'cloudflare_r2';
  } else if (rawBackup === 's3_minio' && s3Ready) {
    backupEngine = 's3_minio';
  } else if (rawBackup === 'google_drive_backup') {
    backupEngine = 'google_drive_backup';
  } else if (env.R2_BUCKET) {
    backupEngine = 'cloudflare_r2';
  } else if (s3Ready) {
    backupEngine = s3Endpoint.includes('r2.cloudflarestorage.com') ? 'cloudflare_r2' : 's3_minio';
  }

  return { configured, active, backupEngine, source };
}

function getEdgeEnvironmentPolicy(env: Env, store?: EdgeStoreState): EnvironmentPolicy {
  const dbCfgMeta = resolveEdgeDbConfig(env, store);
  const hasD1 = dbCfgMeta.useD1;
  const storageMeta = store
    ? resolveEdgeStorageConfig(env, store)
    : { active: 'cloudflare_r2' as const, source: 'default' as ConfigSourceType };

  const defaultModeFromConfig = String(lensastudioConfig?.deployment?.defaultMode || 'demo');
  const resolvedSource: ConfigSourceType =
    dbCfgMeta.source === 'admin_ui' || storageMeta.source === 'admin_ui'
      ? 'admin_ui'
      : dbCfgMeta.source === 'env' || storageMeta.source === 'env'
        ? 'env'
        : dbCfgMeta.source === 'config_file' || storageMeta.source === 'config_file'
          ? 'config_file'
          : 'default';

  if (!hasD1) {
    const modeRaw = String(env.APP_ENV || defaultModeFromConfig || 'demo').toLowerCase();
    const mode: AppEnvironmentMode =
      modeRaw === 'production' || modeRaw === 'staging' || modeRaw === 'development'
        ? modeRaw
        : 'demo';
    const isStrict = mode === 'production' || mode === 'staging';
    return {
      mode,
      bootEnv: mode,
      envLocked: true,
      serverlessEdgeFallback: true,
      paymentGatewayMode: isStrict ? 'live' : 'sandbox',
      allowPaymentSimulation: !isStrict,
      allowDbFallback: true,
      requireStrictSql: false,
      autoSeedDemoData: !isStrict,
      enforceStrictAdminRbac: isStrict,
      exposeVerboseErrors: true,
      dbDriverActive: 'edge_memory',
      storageDriverActive: storageMeta.active,
      configSource: resolvedSource,
    };
  }

  const bootEnv = normalizeEdgeMode(env.APP_ENV || defaultModeFromConfig || 'demo');
  const envLocked = String(env.LOCK_APP_ENV || '').toLowerCase() === 'true';
  let persistedMode = '';
  let persistedExplicit = false;
  try {
    const dbCfg = store?.platformSettings.dbEndpointsJson
      ? JSON.parse(store.platformSettings.dbEndpointsJson)
      : {};
    if (dbCfg?.appEnvMode) {
      persistedMode = String(dbCfg.appEnvMode);
      persistedExplicit = Boolean(dbCfg.appEnvModeExplicit);
    }
  } catch {
    persistedMode = '';
  }

  const mode = envLocked
    ? bootEnv
    : persistedMode && (persistedExplicit || !env.APP_ENV)
      ? normalizeEdgeMode(persistedMode)
      : bootEnv;
  const strict = mode === 'staging' || mode === 'production';

  return {
    mode,
    bootEnv,
    envLocked,
    serverlessEdgeFallback: false,
    paymentGatewayMode: mode === 'production' ? 'live' : 'sandbox',
    allowPaymentSimulation: mode === 'demo' || mode === 'development',
    allowDbFallback: mode !== 'production',
    requireStrictSql: mode === 'production',
    autoSeedDemoData: mode !== 'production',
    enforceStrictAdminRbac: strict,
    exposeVerboseErrors: !strict,
    dbDriverActive: 'cloudflare_d1',
    storageDriverActive: storageMeta.active,
    configSource: resolvedSource,
  };
}

function buildEdgeSystemCapabilities(
  env: Env,
  store: EdgeStoreState,
  policy: EnvironmentPolicy,
  lastCronSweepAt?: string | null
): SystemCapabilities {
  const storageMeta = resolveEdgeStorageConfig(env, store);
  const dbMeta = resolveEdgeDbConfig(env, store);
  const hasD1 = dbMeta.useD1;
  const hasR2 = Boolean(env.R2_BUCKET);
  const hasS3 = hasEdgeS3Credentials(env, store);
  const hasDrive = extractEdgeVaultPublicStatus(store).linked;

  return {
    runtime: 'cloudflare_worker',
    deploymentPosture: hasD1 ? 'cloudflare_d1_r2' : 'cloudflare_edge_demo',
    configSource: policy.configSource || 'default',
    configuredDbDriver: dbMeta.configured,
    activeDbEngine: policy.dbDriverActive,
    dbPersistent: hasD1,
    canSwitchEnvironmentMode: hasD1 && !policy.envLocked,
    configuredStorageDriver: storageMeta.configured,
    activeStorageEngine: storageMeta.active,
    availableDbDrivers: env.DB ? ['cloudflare_d1', 'edge_memory'] : ['edge_memory'],
    availableStorageDrivers: [
      ...(hasR2 || (hasS3 && String(env.S3_ENDPOINT || '').includes('r2.cloudflarestorage.com'))
        ? (['cloudflare_r2'] as const)
        : []),
      ...(hasS3 ? (['s3_minio'] as const) : []),
      ...(hasDrive ? (['google_drive'] as const) : []),
    ],
    bindings: {
      hasOriginUrl: Boolean(env.ORIGIN_URL),
      hasPostgres: false,
      hasD1,
      hasR2,
      hasS3Credentials: hasS3,
      hasGoogleDriveVault: hasDrive,
      hasLocalDisk: false,
      hasGeminiKey: Boolean(env.GEMINI_API_KEY),
      hasCronTriggers: true,
    },
    cronStatus: {
      supported: true,
      lastSweepAt: lastCronSweepAt || null,
    },
  };
}

async function resolveEdgeActor(
  request: Request,
  store: EdgeStoreState,
  env: Env,
  policy: EnvironmentPolicy
): Promise<{ user: EdgeUserRecord | null; created: boolean; demoBlocked?: boolean }> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return { user: null, created: false };
  const token = authHeader.slice(7).trim();
  if (!token) return { user: null, created: false };

  if (token.startsWith('demo_v1.')) {
    if (policy.enforceStrictAdminRbac) {
      return { user: null, created: false, demoBlocked: true };
    }
    const payload = await verifyDemoSessionToken(
      token,
      env.DEMO_SESSION_SECRET || env.DRIVE_VAULT_SECRET
    );
    if (!payload) return { user: null, created: false };
    const existing = store.users.find((u) => u.uid === payload.uid);
    if (existing) return { user: existing, created: false };
    const created: EdgeUserRecord = {
      id: store.users.length + 200,
      uid: payload.uid,
      email: payload.email,
      fullName: payload.name,
      avatarUrl: '',
      role: payload.role,
      staffDepartment: payload.staffDepartment,
      assignedMerchantId: payload.assignedMerchantId,
      kycStatus: 'verified',
      twoFactorEnabled: false,
      preferredLang: 'id',
      preferredCurrency: 'IDR',
    };
    store.users.push(created);
    return { user: created, created: true };
  }

  const expectedProjectId = String(env.FIREBASE_PROJECT_ID || firebaseConfig.projectId || '').trim();
  const verifiedClaims = expectedProjectId
    ? await verifyFirebaseIdTokenEdge(token, expectedProjectId)
    : null;
  if (!verifiedClaims) {
    return { user: null, created: false };
  }

  let existing = store.users.find((u) => u.uid === verifiedClaims.uid);
  let created = false;
  if (!existing) {
    const isSuperOwner = verifiedClaims.email.toLowerCase().includes('nabhanraflipratama');
    existing = {
      id: store.users.length ? Math.max(...store.users.map((u) => u.id)) + 1 : 200,
      uid: verifiedClaims.uid,
      email: verifiedClaims.email,
      fullName: verifiedClaims.name || verifiedClaims.email.split('@')[0] || 'Google User',
      avatarUrl: verifiedClaims.picture || '',
      role: isSuperOwner ? 'super_admin' : 'customer',
      staffDepartment: '',
      assignedMerchantId: null,
      kycStatus: 'unverified',
      twoFactorEnabled: false,
      preferredLang: 'id',
      preferredCurrency: 'IDR',
    };
    store.users.push(existing);
    created = true;
  }
  return { user: existing, created };
}

function parseAiConfig(aiConfigJson?: string): AiFeatureConfig {
  try {
    const parsed = aiConfigJson ? JSON.parse(aiConfigJson) : {};
    return {
      globalAiEnabled: parsed.globalAiEnabled !== false,
      conciergeEnabled: parsed.conciergeEnabled !== false,
      moodboardEnabled: parsed.moodboardEnabled !== false,
      gemmaFaqBotEnabled: parsed.gemmaFaqBotEnabled !== false,
      venueAiEnabled: parsed.venueAiEnabled !== false,
      tenantOverrides: parsed.tenantOverrides || {},
    };
  } catch {
    return {
      globalAiEnabled: true,
      conciergeEnabled: true,
      moodboardEnabled: true,
      gemmaFaqBotEnabled: true,
      venueAiEnabled: true,
      tenantOverrides: {},
    };
  }
}

function sanitizeStorageJson(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.googleDriveCdn?.encryptedCdnVault) {
      delete parsed.googleDriveCdn.encryptedCdnVault;
    }
    return JSON.stringify(parsed);
  } catch {
    return raw;
  }
}

function appendEdgeAudit(
  store: EdgeStoreState,
  actor: EdgeUserRecord | null,
  action: string,
  resourceType: string,
  resourceId: string,
  metadata: Record<string, unknown> = {}
) {
  store.auditLogs.unshift({
    id: store.auditLogs.length ? Math.max(...store.auditLogs.map((l) => l.id)) + 1 : 1,
    actorUid: actor?.uid || 'edge-admin',
    actorEmail: actor?.email || 'edge@lensastudio.id',
    actorRole: actor?.role || 'admin',
    action,
    resourceType,
    resourceId,
    metadataJson: JSON.stringify(metadata),
    ipAddress: 'edge-worker',
    createdAt: new Date().toISOString(),
  });
}

// ==================== EDGE BILLING HELPERS ====================

const EDGE_PLAN_PRESETS: Record<
  'starter' | 'pro' | 'enterprise',
  {
    baseMonthlyFeeIdr: number;
    includedQuotaBookings: number;
    perBookingFeeIdr: number;
    overageFeePerBookingIdr: number;
    commissionBps: number;
  }
> = {
  starter: {
    baseMonthlyFeeIdr: 250000,
    includedQuotaBookings: 15,
    perBookingFeeIdr: 15000,
    overageFeePerBookingIdr: 25000,
    commissionBps: 800,
  },
  pro: {
    baseMonthlyFeeIdr: 650000,
    includedQuotaBookings: 50,
    perBookingFeeIdr: 10000,
    overageFeePerBookingIdr: 18000,
    commissionBps: 600,
  },
  enterprise: {
    baseMonthlyFeeIdr: 1500000,
    includedQuotaBookings: 200,
    perBookingFeeIdr: 6000,
    overageFeePerBookingIdr: 12000,
    commissionBps: 400,
  },
};

function getEdgeBillingConfig(store: EdgeStoreState): MerchantBillingConfig {
  let paymentObj: any = {};
  try {
    paymentObj = store.platformSettings.paymentConfigJson
      ? JSON.parse(store.platformSettings.paymentConfigJson)
      : {};
  } catch {
    paymentObj = {};
  }
  const raw = paymentObj?.merchantBilling || {};
  const serviceMode: BillingServiceMode =
    raw.serviceMode === 'b2c' || raw.serviceMode === 'hybrid' ? raw.serviceMode : 'b2b';
  const autoGenerateDayOfMonth = Math.max(1, Math.min(28, Number(raw.autoGenerateDayOfMonth || 1)));
  const subscriptions: Record<number, MerchantSubscriptionConfig> = {};

  store.merchants.forEach((m, idx) => {
    const existing = raw.subscriptions?.[m.id] || raw.subscriptions?.[String(m.id)];
    const tier: 'starter' | 'pro' | 'enterprise' =
      existing?.planTier === 'starter' || existing?.planTier === 'enterprise'
        ? existing.planTier
        : (['pro', 'starter', 'enterprise'] as const)[idx % 3];
    const model: MerchantBillingModel =
      existing?.billingModel === 'flat_quota' || existing?.billingModel === 'commission_only'
        ? existing.billingModel
        : 'tier_plus_volume';
    const preset = EDGE_PLAN_PRESETS[tier];
    subscriptions[m.id] = {
      merchantId: m.id,
      planTier: tier,
      billingModel: model,
      baseMonthlyFeeIdr: Number(existing?.baseMonthlyFeeIdr ?? preset.baseMonthlyFeeIdr),
      includedQuotaBookings: Number(
        existing?.includedQuotaBookings ?? preset.includedQuotaBookings
      ),
      perBookingFeeIdr: Number(existing?.perBookingFeeIdr ?? preset.perBookingFeeIdr),
      overageFeePerBookingIdr: Number(
        existing?.overageFeePerBookingIdr ?? preset.overageFeePerBookingIdr
      ),
      commissionBps: Number(existing?.commissionBps ?? m.commissionRateBps ?? preset.commissionBps),
      status: existing?.status === 'past_due' || existing?.status === 'paused' ? existing.status : 'active',
      billingCycleDay: Number(existing?.billingCycleDay || 1),
    };
  });

  const invoices: MerchantBillingInvoice[] = Array.isArray(raw.invoices) ? raw.invoices : [];
  return { serviceMode, autoGenerateDayOfMonth, subscriptions, invoices };
}

function saveEdgeBillingConfig(store: EdgeStoreState, cfg: MerchantBillingConfig) {
  let paymentObj: any = {};
  try {
    paymentObj = store.platformSettings.paymentConfigJson
      ? JSON.parse(store.platformSettings.paymentConfigJson)
      : {};
  } catch {
    paymentObj = {};
  }
  paymentObj.merchantBilling = cfg;
  store.platformSettings.paymentConfigJson = JSON.stringify(paymentObj);
}

function buildEdgeBootstrap(
  store: EdgeStoreState,
  env: Env,
  requestedHost: string,
  previewDomainQuery: string,
  lastCronSweepAt?: string | null
) {
  const policy = getEdgeEnvironmentPolicy(env, store);
  const systemCapabilities = buildEdgeSystemCapabilities(env, store, policy, lastCronSweepAt);
  const queryDomain = previewDomainQuery.trim().toLowerCase();
  const hostDomain = requestedHost.split(':')[0].trim().toLowerCase();

  const matchedQuery = queryDomain
    ? store.tenantDomains.find((d) => d.domain.toLowerCase() === queryDomain)
    : undefined;
  const matchedHost =
    !matchedQuery && hostDomain
      ? store.tenantDomains.find((d) => d.domain.toLowerCase() === hostDomain)
      : undefined;
  const activeDomain = matchedQuery || matchedHost;
  const matchedMerchant = activeDomain
    ? store.merchants.find((m) => m.id === activeDomain.merchantId)
    : undefined;

  const ticketsWithMessages = store.supportTickets.map((t) => ({
    ...t,
    messages: store.ticketMessages.filter((m) => m.ticketId === t.id),
  }));

  const cdnVaultStatus = extractEdgeVaultPublicStatus(store);

  return {
    merchants: policy.autoSeedDemoData ? store.merchants : store.merchants.filter((m) => !m.slug.startsWith('atelier-') && !m.slug.startsWith('monoform-') && !m.slug.startsWith('cahaya-')),
    packages: store.packages,
    portfolioItems: store.portfolioItems,
    bookings: store.bookings,
    payments: store.payments,
    reviews: store.reviews,
    notificationsLog: store.notificationsLog,
    platformSettings: {
      ...store.platformSettings,
      storageConfigJson: sanitizeStorageJson(store.platformSettings.storageConfigJson),
      apiKeysJson: JSON.stringify(store.apiKeys.map((k) => ({ ...k, keyHash: '' }))),
    },
    auditLogs: store.auditLogs,
    tenantDomains: store.tenantDomains,
    domainErrorLogs: store.domainErrorLogs,
    blogPosts: store.blogPosts,
    blogComments: store.blogComments,
    blogReactions: store.blogReactions,
    blogRatings: store.blogRatings,
    supportTickets: ticketsWithMessages,
    kycSubmissions: store.kycSubmissions,
    resolvedTenant: {
      matchedBy: matchedQuery
        ? ('query_preview' as const)
        : matchedHost
          ? ('custom_domain' as const)
          : ('platform_default' as const),
      requestedHost: queryDomain || hostDomain || 'edge.workers.dev',
      merchantId: matchedMerchant?.id ?? null,
      studioName: matchedMerchant?.studioName,
    },
    environmentPolicy: policy,
    systemCapabilities,
    aiEffectiveConfig: parseAiConfig(store.platformSettings.aiConfigJson),
    cdnVaultStatus,
    templateAutoHideSummary: {
      mode: (store.platformSettings.templateVisibilityMode || 'auto') as 'auto',
      hiddenCollections: [],
      realCounts: {
        merchants: store.merchants.length,
        packages: store.packages.length,
        bookings: store.bookings.length,
      },
    },
    demoAuthAvailable: !policy.enforceStrictAdminRbac,
  };
}

async function sha256HexEdge(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeStringEqualsEdge(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function handleEdgeAiText(
  env: Env,
  prompt: string,
  _language: 'id' | 'en',
  systemHint: string
): Promise<{ text: string; model: string }> {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    const err: any = new Error(
      'GEMINI_API_KEY is not configured on this Cloudflare Worker. Configure the secret to enable live AI responses.'
    );
    err.status = 503;
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const apiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'aistudio-build',
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemHint }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
        }),
        signal: controller.signal,
      }
    );
    const data = (await apiRes.json().catch(() => ({}))) as any;
    if (!apiRes.ok) {
      const err: any = new Error(
        data?.error?.message || `Gemini API returned HTTP ${apiRes.status}.`
      );
      err.status = apiRes.status === 429 ? 429 : 502;
      throw err;
    }
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      const err: any = new Error('Gemini API returned an empty response.');
      err.status = 502;
      throw err;
    }
    return { text, model: 'gemini-4-hydrogen' };
  } catch (err: any) {
    if (err?.status) throw err;
    const wrapped: any = new Error(
      err?.name === 'AbortError'
        ? 'Gemini API request timed out after 15s.'
        : err?.message || 'Failed to reach Gemini API from Cloudflare Worker.'
    );
    wrapped.status = 502;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
}

async function queryDohJson(name: string, type: 'CNAME' | 'TXT' | 'A'): Promise<string[]> {
  try {
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
      { headers: { accept: 'application/dns-json' } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { Answer?: Array<{ data?: string }> };
    return (data.Answer || [])
      .map((a) => String(a.data || '').replace(/^"|"$/g, '').replace(/\.$/, ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function routeEdgeApi(
  request: Request,
  env: Env,
  url: URL,
  store: EdgeStoreState,
  actor: EdgeUserRecord | null,
  policy: EnvironmentPolicy,
  lastCronSweepAt: string | null
): Promise<Response> {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const getActorCaps = (): { role: UserRole; department: StaffDepartment; caps: RbacCapabilities } | null => {
    if (!actor) return null;
    const role = (actor.role || 'customer') as UserRole;
    const department = (actor.staffDepartment || '') as StaffDepartment;
    return {
      role,
      department,
      caps: getRoleCapabilities(role, department),
    };
  };

  const assertEdgeAdmin = (): Response | null => {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    if (actor.role !== 'super_admin' && actor.role !== 'admin') {
      return jsonResponse(
        {
          error: 'Forbidden: Super Admin or Business Admin role is required for this action.',
        },
        403
      );
    }
    return null;
  };

  const assertEdgeCapability = (
    check: (caps: RbacCapabilities, role: UserRole, department: StaffDepartment) => boolean,
    deniedMessage: string
  ): Response | null => {
    const resolved = getActorCaps();
    if (!resolved) return jsonResponse({ error: 'Authentication required' }, 401);
    if (!check(resolved.caps, resolved.role, resolved.department)) {
      return jsonResponse({ error: deniedMessage }, 403);
    }
    return null;
  };

  // 1. Health, System Capabilities & Environment
  if (method === 'GET' && path === '/api/health') {
    return jsonResponse({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: policy.mode,
      bootEnv: policy.bootEnv,
      envLocked: policy.envLocked,
      serverlessEdgeFallback: policy.serverlessEdgeFallback,
      paymentGatewayMode: policy.paymentGatewayMode,
      allowPaymentSimulation: policy.allowPaymentSimulation,
      requireStrictSql: policy.requireStrictSql,
      dbDriverActive: policy.dbDriverActive,
      storageDriverActive: policy.storageDriverActive,
      runtime: 'cloudflare-workers-edge',
    });
  }

  if (method === 'GET' && path === '/api/system/capabilities') {
    return jsonResponse(buildEdgeSystemCapabilities(env, store, policy, lastCronSweepAt));
  }

  if (method === 'GET' && path === '/api/environment') {
    return jsonResponse({ policy });
  }

  if (method === 'PATCH' && path === '/api/environment') {
    if (!env.DB || policy.serverlessEdgeFallback) {
      return jsonResponse(
        {
          error:
            'Environment Mode switching is locked on Serverless Edge Demo without Cloudflare D1 or ORIGIN_URL. Bind a Cloudflare D1 database (`DB`) or set `ORIGIN_URL` to enable Demo/Staging/Production switching.',
        },
        403
      );
    }
    if (policy.envLocked) {
      return jsonResponse(
        { error: 'Runtime environment switching is locked by LOCK_APP_ENV=true.' },
        403
      );
    }
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;

    const body = await readJsonBody<{ mode?: string }>(request);
    const nextModeRaw = String(body.mode || '').trim().toLowerCase();
    if (!['demo', 'development', 'staging', 'production'].includes(nextModeRaw)) {
      return jsonResponse(
        { error: 'Invalid environment mode. Expected: demo, development, staging, production.' },
        400
      );
    }
    const nextMode = normalizeEdgeMode(nextModeRaw);
    let parsedDb: Record<string, any> = {};
    try {
      parsedDb = store.platformSettings.dbEndpointsJson
        ? JSON.parse(store.platformSettings.dbEndpointsJson)
        : {};
    } catch {
      parsedDb = {};
    }
    store.platformSettings.dbEndpointsJson = JSON.stringify({
      ...parsedDb,
      appEnvMode: nextMode,
      appEnvModeExplicit: true,
    });
    store.platformSettings.updatedBy = actor?.email || actor?.uid || 'edge-admin';
    appendEdgeAudit(store, actor, 'APP_ENV_MODE_CHANGED', 'environment', nextMode, {
      mode: nextMode,
      dbDriverActive: 'cloudflare_d1',
    });
    return jsonResponse({ policy: getEdgeEnvironmentPolicy(env, store) });
  }

  if (method === 'GET' && path === '/api/bootstrap') {
    const requestedHost =
      request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host;
    const previewDomain = url.searchParams.get('tenant_domain') || '';
    return jsonResponse(
      buildEdgeBootstrap(store, env, requestedHost, previewDomain, lastCronSweepAt)
    );
  }

  // 2. Auth, Demo Simulator & Users / RBAC
  if (method === 'GET' && path === '/api/auth/demo-presets') {
    const available = !policy.enforceStrictAdminRbac;
    return jsonResponse({
      available,
      mode: policy.mode,
      presets: available ? DEMO_ACCOUNT_PRESETS : [],
    });
  }

  if (method === 'POST' && path === '/api/auth/demo-login') {
    if (policy.mode !== 'demo' && policy.mode !== 'development') {
      return jsonResponse(
        { error: `Demo simulator is disabled in ${policy.mode} mode.` },
        403
      );
    }
    const body = await readJsonBody<{ presetKey?: string }>(request);
    const preset = DEMO_ACCOUNT_PRESETS.find((p) => p.key === String(body.presetKey || '').trim());
    if (!preset) {
      return jsonResponse({ error: 'Unknown demo account presetKey.' }, 400);
    }

    let user = store.users.find((u) => u.uid === preset.uid);
    if (!user) {
      user = {
        id: store.users.length + 200,
        uid: preset.uid,
        email: preset.email,
        fullName: preset.fullName,
        avatarUrl: '',
        role: preset.role,
        staffDepartment: preset.staffDepartment,
        assignedMerchantId: preset.assignedMerchantId,
        kycStatus: 'verified',
        twoFactorEnabled: false,
        preferredLang: 'id',
        preferredCurrency: 'IDR',
      };
      store.users.push(user);
    }
    const token = await signDemoSessionToken(
      preset,
      env.DEMO_SESSION_SECRET || env.DRIVE_VAULT_SECRET
    );
    appendEdgeAudit(store, user, 'DEMO_DUMMY_ACCOUNT_LOGIN', 'auth_simulator', preset.key);
    return jsonResponse({ token, user, preset });
  }

  if (method === 'POST' && path === '/api/auth/session') {
    const body = await readJsonBody<{ fullName?: string; avatarUrl?: string }>(request);
    if (!actor) return jsonResponse({ error: 'Unauthorized session token' }, 401);
    if (body.fullName) actor.fullName = body.fullName;
    if (body.avatarUrl) actor.avatarUrl = body.avatarUrl;
    return jsonResponse({ user: actor });
  }

  if (method === 'GET' && path === '/api/users') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageUsers,
      'Viewing users directory requires Super Admin, Admin, or Merchant Staff Manager.'
    );
    if (denied) return denied;
    return jsonResponse({ users: store.users });
  }

  const userRoleMatch = path.match(/^\/api\/users\/([^/]+)\/role$/);
  if (method === 'PATCH' && userRoleMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageUsers,
      'Updating user roles requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const targetUid = decodeURIComponent(userRoleMatch[1]);
    const target = store.users.find((u) => u.uid === targetUid);
    if (!target) return jsonResponse({ error: 'User not found' }, 404);
    const body = await readJsonBody<Record<string, any>>(request);
    if (body.role !== undefined) {
      const nextRole = String(body.role) as UserRole;
      if (!ALL_USER_ROLES.includes(nextRole)) {
        return jsonResponse({ error: 'Invalid RBAC role.' }, 400);
      }
      if (nextRole === 'super_admin' && actor!.role !== 'super_admin') {
        return jsonResponse(
          { error: 'Only an existing Super Admin can assign the super_admin role.' },
          403
        );
      }
      target.role = nextRole;
    }
    if (typeof body.staffDepartment === 'string') {
      const dept = body.staffDepartment as StaffDepartment;
      if (dept && !ALL_STAFF_DEPARTMENTS.includes(dept)) {
        return jsonResponse({ error: 'Invalid staff department tag.' }, 400);
      }
      target.staffDepartment = dept;
    }
    if (body.assignedMerchantId !== undefined) {
      target.assignedMerchantId =
        body.assignedMerchantId === null ? null : Number(body.assignedMerchantId);
    }
    appendEdgeAudit(store, actor, 'USER_RBAC_UPDATED', 'user', targetUid, { role: target.role });
    return jsonResponse({ user: target });
  }

  // 3. Settings & Governance (AI / Blog / KYC)
  if (method === 'PATCH' && path === '/api/settings') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings,
      'Updating platform settings requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    const allowedKeys = [
      'tenancyMode',
      'primaryMerchantId',
      'themeMode',
      'activeThemeXml',
      'customCss',
      'smtpConfigJson',
      'whatsappConfigJson',
      'storageConfigJson',
      'dbEndpointsJson',
      'paymentConfigJson',
      'aiConfigJson',
      'analyticsConfigJson',
      'templateVisibilityMode',
    ] as const;
    const prevStorageRaw = store.platformSettings.storageConfigJson;
    for (const k of allowedKeys) {
      if (body[k] !== undefined) {
        (store.platformSettings as any)[k] = body[k];
      }
    }
    if (typeof body.storageConfigJson === 'string') {
      try {
        const existingObj = prevStorageRaw ? JSON.parse(prevStorageRaw) : {};
        const incomingObj = JSON.parse(body.storageConfigJson);
        if (existingObj?.googleDriveCdn?.encryptedCdnVault && incomingObj?.googleDriveCdn) {
          incomingObj.googleDriveCdn.encryptedCdnVault =
            existingObj.googleDriveCdn.encryptedCdnVault;
          incomingObj.googleDriveCdn.cdnAuthMeta = existingObj.googleDriveCdn.cdnAuthMeta;
          store.platformSettings.storageConfigJson = JSON.stringify(incomingObj);
        }
      } catch {
        // leave as provided if invalid json
      }
    }
    store.platformSettings.updatedBy = actor!.email || actor!.uid;
    appendEdgeAudit(store, actor, 'PLATFORM_SETTINGS_UPDATED', 'platform_settings', '1');
    return jsonResponse({
      settings: {
        ...store.platformSettings,
        storageConfigJson: sanitizeStorageJson(store.platformSettings.storageConfigJson),
      },
    });
  }

  if (method === 'PATCH' && path === '/api/governance/ai') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings,
      'Updating AI governance requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const current = parseAiConfig(store.platformSettings.aiConfigJson);
    const body = await readJsonBody<Record<string, any>>(request);
    const next: AiFeatureConfig = {
      ...current,
      tenantOverrides: { ...(current.tenantOverrides || {}) },
    };
    if (typeof body.globalAiEnabled === 'boolean') next.globalAiEnabled = body.globalAiEnabled;
    if (typeof body.conciergeEnabled === 'boolean') next.conciergeEnabled = body.conciergeEnabled;
    if (typeof body.moodboardEnabled === 'boolean') next.moodboardEnabled = body.moodboardEnabled;
    if (typeof body.gemmaFaqBotEnabled === 'boolean') {
      next.gemmaFaqBotEnabled = body.gemmaFaqBotEnabled;
    }
    if (typeof body.venueAiEnabled === 'boolean') next.venueAiEnabled = body.venueAiEnabled;
    if (body.merchantId !== undefined) {
      const midKey = String(body.merchantId);
      if (body.tenantAiEnabled === null || body.tenantAiEnabled === 'inherit') {
        delete next.tenantOverrides![midKey];
      } else if (typeof body.tenantAiEnabled === 'boolean') {
        next.tenantOverrides![midKey] = body.tenantAiEnabled;
      }
    }
    store.platformSettings.aiConfigJson = JSON.stringify(next);
    appendEdgeAudit(store, actor, 'AI_FEATURE_GOVERNANCE_UPDATED', 'governance', 'ai_features');
    return jsonResponse({ aiConfig: next });
  }

  if (method === 'PATCH' && path === '/api/governance/blog') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings,
      'Updating blog governance requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    let current: any = {
      defaultCommentPolicy: 'instant_publish',
      tenantOverrides: {},
      allowGuestRead: true,
    };
    try {
      current = JSON.parse(store.platformSettings.blogConfigJson || '{}');
    } catch {
      // keep default
    }
    if (body.defaultCommentPolicy) current.defaultCommentPolicy = body.defaultCommentPolicy;
    if (body.merchantId !== undefined) {
      current.tenantOverrides = current.tenantOverrides || {};
      const nextPolicy = body.tenantPolicy ?? body.policy;
      if (!nextPolicy || nextPolicy === 'inherit' || nextPolicy === 'inherit_default') {
        delete current.tenantOverrides[String(body.merchantId)];
      } else {
        current.tenantOverrides[String(body.merchantId)] = nextPolicy;
      }
    }
    store.platformSettings.blogConfigJson = JSON.stringify(current);
    return jsonResponse({ blogConfig: current });
  }

  if (method === 'PATCH' && path === '/api/governance/kyc') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings,
      'Updating KYC provider governance requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    let current: any = {
      defaultProvider: 'verihubs',
      requireMerchantKyc: true,
      tenantOverrides: {},
      webhookBasePath: '/api/webhooks/kyc',
    };
    try {
      current = JSON.parse(store.platformSettings.kycConfigJson || '{}');
    } catch {
      // keep default
    }
    if (body.defaultProvider) current.defaultProvider = body.defaultProvider;
    if (typeof body.requireMerchantKyc === 'boolean') {
      current.requireMerchantKyc = body.requireMerchantKyc;
    }
    if (body.merchantId !== undefined) {
      current.tenantOverrides = current.tenantOverrides || {};
      const nextProvider = body.tenantProvider ?? body.provider;
      if (!nextProvider || nextProvider === 'inherit' || nextProvider === 'inherit_default') {
        delete current.tenantOverrides[String(body.merchantId)];
      } else {
        current.tenantOverrides[String(body.merchantId)] = nextProvider;
      }
    }
    store.platformSettings.kycConfigJson = JSON.stringify(current);
    return jsonResponse({ kycConfig: current });
  }

  // 4. Merchants, Packages, Portfolio, Reviews & Reports
  if (method === 'POST' && path === '/api/merchants') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings,
      'Creating studio merchants requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    const studioName = String(body.studioName || '').trim();
    const city = String(body.city || '').trim();
    if (!studioName || !city) {
      return jsonResponse({ error: 'studioName and city are required.' }, 400);
    }
    const nextId = store.merchants.length ? Math.max(...store.merchants.map((m) => m.id)) + 1 : 1;
    const slug =
      String(body.slug || studioName)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || `studio-${nextId}`;
    const merchant = {
      id: nextId,
      ownerUid: actor!.uid,
      slug,
      studioName,
      tagline: String(body.tagline || `${studioName} Studio`).trim(),
      bio: String(body.bio || `${studioName} photography branch in ${city}.`).trim(),
      city,
      address: String(body.address || city).trim(),
      latitude: Number(body.latitude ?? -6.2088),
      longitude: Number(body.longitude ?? 106.8456),
      avatarUrl: '/src/assets/images/avatar_studio_lead_1795157744975.jpg',
      coverUrl: '/src/assets/images/hero_editorial_studio_1795157744580.jpg',
      qrisMerchantId: String(body.qrisMerchantId || `ID102003004050${nextId}`),
      qrisMerchantName: String(body.qrisMerchantName || studioName.toUpperCase().slice(0, 22)),
      ratingAvg: 5.0,
      reviewCount: 0,
      commissionRateBps: Math.max(0, Math.min(5000, Number(body.commissionRateBps ?? 800))),
      isActive: true,
    };
    store.merchants.push(merchant);
    appendEdgeAudit(store, actor, 'MERCHANT_CREATED', 'merchant', String(merchant.id));
    return jsonResponse({ merchant }, 201);
  }

  if (method === 'POST' && path === '/api/packages') {
    const denied = assertEdgeCapability(
      (caps) => caps.canOperateBookings || caps.canManageBusinessSettings,
      'Creating packages requires Merchant, Catalog Manager, or Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    const nextId = store.packages.length ? Math.max(...store.packages.map((p) => p.id)) + 1 : 1;
    const pkg = {
      id: nextId,
      merchantId: Number(body.merchantId || 1),
      title: String(body.title || 'Custom Studio Session'),
      category: String(body.category || 'Editorial'),
      description: String(body.description || ''),
      durationMinutes: Number(body.durationMinutes || 180),
      priceIdr: Number(body.priceIdr || 3500000),
      priceUsd: Number(body.priceUsd || 225),
      deliverablesJson: JSON.stringify(
        Array.isArray(body.deliverables) ? body.deliverables : ['High-Res Gallery']
      ),
      isFeatured: false,
    };
    store.packages.push(pkg);
    return jsonResponse({ package: pkg }, 201);
  }

  if (method === 'POST' && path === '/api/portfolio') {
    const denied = assertEdgeCapability(
      (caps) => caps.canOperateBookings || caps.canUploadDriveCdn || caps.canManageBusinessSettings,
      'Adding portfolio items requires Merchant, Catalog Manager, or Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    const nextId = store.portfolioItems.length
      ? Math.max(...store.portfolioItems.map((i) => i.id)) + 1
      : 1;
    const item = {
      id: nextId,
      merchantId: Number(body.merchantId || 1),
      title: String(body.title || 'Editorial Frame'),
      category: String(body.category || 'Editorial'),
      imageUrl: String(
        body.imageUrl || '/src/assets/images/portfolio_fashion_monochrome_1795157744766.jpg'
      ),
      aspectRatio: String(body.aspectRatio || '4:3'),
      cameraModel: String(body.cameraModel || 'Leica SL3'),
      lens: String(body.lens || '35mm f/1.4'),
      aperture: String(body.aperture || 'f/2.0'),
      shutterSpeed: String(body.shutterSpeed || '1/400s'),
      iso: String(body.iso || 'ISO 100'),
      locationName: String(body.locationName || 'Jakarta'),
    };
    store.portfolioItems.unshift(item);
    return jsonResponse({ item }, 201);
  }

  if (method === 'POST' && path === '/api/reviews') {
    const body = await readJsonBody<Record<string, any>>(request);
    const nextId = store.reviews.length ? Math.max(...store.reviews.map((r) => r.id)) + 1 : 1;
    const review = {
      id: nextId,
      bookingId: Number(body.bookingId || 1),
      merchantId: Number(body.merchantId || 1),
      customerUid: actor?.uid || 'guest-reviewer',
      customerName: String(body.customerName || actor?.fullName || 'Client'),
      rating: Math.min(5, Math.max(1, Number(body.rating || 5))),
      comment: String(body.comment || ''),
      verifiedSession: true,
    };
    store.reviews.unshift(review);
    return jsonResponse({ review }, 201);
  }

  if (method === 'GET' && path === '/api/reports/monthly') {
    const month = url.searchParams.get('month') || '2026-11';
    const merchantBreakdown = store.merchants.map((m) => {
      const mBookings = store.bookings.filter(
        (b) => b.merchantId === m.id && (month === 'all' || b.sessionDate.startsWith(month))
      );
      const mPayments = store.payments.filter((p) => p.merchantId === m.id && p.status === 'paid');
      const grossIdr = mPayments.reduce(
        (acc, p) => acc + (p.currency === 'USD' ? p.amount * 15800 : p.amount),
        0
      );
      const commissionIdr = Math.round((grossIdr * m.commissionRateBps) / 10000);
      return {
        merchantId: m.id,
        studioName: m.studioName,
        city: m.city,
        bookingsCount: mBookings.length,
        completedCount: mBookings.filter((b) => b.status === 'completed').length,
        grossIdr,
        commissionIdr,
        netPayoutIdr: grossIdr - commissionIdr,
      };
    });
    return jsonResponse({
      month,
      generatedAt: new Date().toISOString(),
      totalGrossIdr: merchantBreakdown.reduce((a, b) => a + b.grossIdr, 0),
      totalCommissionIdr: merchantBreakdown.reduce((a, b) => a + b.commissionIdr, 0),
      totalBookings: store.bookings.length,
      merchantBreakdown,
    });
  }

  // 5. Bookings, QRIS Checkout, Custom QRIS, Verification Logs & Invoices
  if (method === 'POST' && path === '/api/bookings') {
    const body = await readJsonBody<Record<string, any>>(request);
    const merchantId = Number(body.merchantId);
    const packageId = Number(body.packageId);
    const sessionDate = String(body.sessionDate || '').trim();
    const startTime = String(body.startTime || '').trim();
    const customerEmail = String(body.customerEmail || '').trim();
    if (!merchantId || !packageId || !sessionDate || !startTime || !customerEmail) {
      return jsonResponse({ error: 'Missing required booking fields' }, 400);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) {
      return jsonResponse({ error: 'Invalid sessionDate format (expected YYYY-MM-DD)' }, 400);
    }
    if (!/^\d{2}:\d{2}$/.test(startTime)) {
      return jsonResponse({ error: 'Invalid startTime format (expected HH:MM)' }, 400);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return jsonResponse({ error: 'Invalid customerEmail address' }, 400);
    }
    const merchant = store.merchants.find((m) => m.id === merchantId);
    const pkg = store.packages.find((p) => p.id === packageId);
    if (!merchant || !pkg) {
      return jsonResponse({ error: 'Merchant or package not found' }, 404);
    }
    const conflict = store.bookings.find(
      (b) =>
        b.merchantId === merchantId &&
        b.sessionDate === sessionDate &&
        b.startTime === startTime &&
        b.status !== 'cancelled'
    );
    if (conflict) {
      return jsonResponse({ error: 'Selected date and time slot is already booked' }, 409);
    }

    const effectiveIdr =
      body.amountMode === 'custom' && Number(body.customAmountIdr) >= 1000
        ? Math.round(Number(body.customAmountIdr))
        : pkg.priceIdr;

    const nextBookingId = store.bookings.length
      ? Math.max(...store.bookings.map((b) => b.id)) + 1
      : 1;
    const bookingCode = `LNS-2026-${1040 + nextBookingId}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
    const booking = {
      id: nextBookingId,
      bookingCode,
      merchantId,
      customerUid: actor?.uid || `guest-${Date.now()}`,
      customerName: String(body.customerName || 'Guest Client'),
      customerEmail,
      customerWhatsapp: String(body.customerWhatsapp || ''),
      packageId,
      sessionDate,
      startTime,
      endTime: String(body.endTime || '18:00'),
      venueName: String(body.venueName || 'Studio Location'),
      venueLat: Number(body.venueLat ?? merchant.latitude),
      venueLng: Number(body.venueLng ?? merchant.longitude),
      status: 'pending_payment' as const,
      totalAmountIdr: pkg.priceIdr,
      totalAmountUsd: pkg.priceUsd,
      currency: (body.currency === 'USD' ? 'USD' : 'IDR') as 'IDR' | 'USD',
      googleCalendarEventId: '',
      deliveryDriveUrl: '',
      notes: String(body.notes || ''),
    };
    store.bookings.unshift(booking);

    const gateway = ['qris_gopay', 'midtrans', 'xendit', 'stripe'].includes(body.gateway)
      ? body.gateway
      : 'qris_gopay';
    const qrisPayload =
      gateway === 'stripe'
        ? ''
        : generateDynamicQrisPayload({
            merchantId: merchant.qrisMerchantId,
            merchantName: merchant.qrisMerchantName,
            merchantCity: merchant.city,
            amountIdr: effectiveIdr,
            referenceCode: bookingCode,
          });

    const nextPaymentId = store.payments.length
      ? Math.max(...store.payments.map((p) => p.id)) + 1
      : 1;
    const payment = {
      id: nextPaymentId,
      bookingId: booking.id,
      merchantId,
      gateway,
      amount: booking.currency === 'USD' ? pkg.priceUsd : effectiveIdr,
      currency: booking.currency,
      qrisPayload,
      status: 'pending' as const,
      externalRef: `${gateway.toUpperCase()}-${bookingCode}`,
      paidAt: '',
    };
    store.payments.unshift(payment);

    const qrDataUrl = await generateEdgeQrDataUrl(qrisPayload);
    return jsonResponse({ booking, payment, qrDataUrl }, 201);
  }

  const bookingPatchMatch = path.match(/^\/api\/bookings\/(\d+)$/);
  if (method === 'PATCH' && bookingPatchMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canOperateBookings,
      'Updating booking status or delivery requires Booking Operator, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const bookingId = Number(bookingPatchMatch[1]);
    const booking = store.bookings.find((b) => b.id === bookingId);
    if (!booking) return jsonResponse({ error: 'Booking not found' }, 404);
    const body = await readJsonBody<Record<string, any>>(request);
    const allowedStatuses = [
      'pending_payment',
      'paid',
      'confirmed',
      'in_progress',
      'completed',
      'cancelled',
    ];
    if (typeof body.status === 'string' && allowedStatuses.includes(body.status)) {
      booking.status = body.status as any;
    }
    if (typeof body.deliveryDriveUrl === 'string') booking.deliveryDriveUrl = body.deliveryDriveUrl;
    if (typeof body.googleCalendarEventId === 'string') {
      booking.googleCalendarEventId = body.googleCalendarEventId;
    }
    if (typeof body.sessionDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.sessionDate.trim())) {
      booking.sessionDate = body.sessionDate.trim();
    }
    if (typeof body.startTime === 'string' && /^\d{2}:\d{2}$/.test(body.startTime.trim())) {
      booking.startTime = body.startTime.trim();
    }
    if (typeof body.endTime === 'string' && /^\d{2}:\d{2}$/.test(body.endTime.trim())) {
      booking.endTime = body.endTime.trim();
    }
    if (body.merchantId !== undefined) booking.merchantId = Number(body.merchantId);
    if (typeof body.notes === 'string') booking.notes = body.notes.slice(0, 1000);
    return jsonResponse({ booking });
  }

  if (method === 'GET' && path === '/api/payments/verification-logs') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const pending = store.payments.filter((p) => p.status === 'pending');
    return jsonResponse({
      activeProvider: 'sandbox',
      autoPollEnabled: true,
      pollIntervalSeconds: 5,
      pendingCount: pending.length,
      pendingPayments: pending.slice(0, 20),
      logs: store.paymentLogs,
    });
  }

  const payConfirmMatch = path.match(/^\/api\/payments\/(\d+)\/confirm$/);
  if (method === 'POST' && payConfirmMatch) {
    if (!policy.allowPaymentSimulation) {
      return jsonResponse(
        {
          error: `One-click payment simulation is disabled in ${policy.mode} mode. Awaiting verified gateway webhook settlement.`,
        },
        403
      );
    }
    const paymentId = Number(payConfirmMatch[1]);
    const payment = store.payments.find((p) => p.id === paymentId);
    if (!payment) return jsonResponse({ error: 'Payment not found' }, 404);
    payment.status = 'paid';
    payment.paidAt = new Date().toISOString();
    const booking = store.bookings.find((b) => b.id === payment.bookingId);
    if (booking && booking.status === 'pending_payment') booking.status = 'paid';
    store.paymentLogs.unshift({
      id: `LOG-${Date.now()}`,
      paymentId: payment.id,
      bookingCode: booking?.bookingCode || payment.externalRef,
      provider: 'sandbox',
      source: 'manual_probe',
      status: 'settled',
      providerStatusRaw: 'SANDBOX_CONFIRMED',
      message: 'Settled in Edge Demo Sandbox',
      createdAt: new Date().toISOString(),
    });
    return jsonResponse({ payment, booking, settled: true });
  }

  const payPollMatch = path.match(/^\/api\/payments\/(\d+)\/poll$/);
  if (method === 'POST' && payPollMatch) {
    const paymentId = Number(payPollMatch[1]);
    const payment = store.payments.find((p) => p.id === paymentId);
    if (!payment) return jsonResponse({ error: 'Payment not found' }, 404);
    const booking = store.bookings.find((b) => b.id === payment.bookingId);
    return jsonResponse({
      status: payment.status,
      provider: 'sandbox',
      message: `Current Edge status: ${payment.status.toUpperCase()}`,
      payment,
      booking,
      source: 'manual_probe',
    });
  }

  const payRegenMatch = path.match(/^\/api\/payments\/(\d+)\/regenerate-qris$/);
  if (method === 'POST' && payRegenMatch) {
    const paymentId = Number(payRegenMatch[1]);
    const payment = store.payments.find((p) => p.id === paymentId);
    if (!payment) return jsonResponse({ error: 'Payment record not found.' }, 404);
    if (payment.status === 'paid') {
      return jsonResponse({ error: 'Payment is already settled (PAID).' }, 400);
    }
    const body = await readJsonBody<{ amountMode?: string; customAmountIdr?: number }>(request);
    const booking = store.bookings.find((b) => b.id === payment.bookingId);
    const pkg = booking ? store.packages.find((p) => p.id === booking.packageId) : undefined;
    const merchant = store.merchants.find((m) => m.id === payment.merchantId) || store.merchants[0];
    const amountMode = body.amountMode === 'custom' ? 'custom' : 'auto';
    const targetAmountIdr =
      amountMode === 'custom'
        ? Math.max(1000, Math.round(Number(body.customAmountIdr || payment.amount)))
        : Math.max(1000, Math.round(pkg?.priceIdr || booking?.totalAmountIdr || payment.amount));

    payment.amount = targetAmountIdr;
    payment.qrisPayload = generateDynamicQrisPayload({
      merchantId: merchant.qrisMerchantId,
      merchantName: merchant.qrisMerchantName,
      merchantCity: merchant.city,
      amountIdr: targetAmountIdr,
      referenceCode: booking?.bookingCode || payment.externalRef,
    });
    const qrDataUrl = await generateEdgeQrDataUrl(payment.qrisPayload);
    return jsonResponse({
      payment,
      qrDataUrl,
      amountIdr: targetAmountIdr,
      amountMode,
      qrisPayload: payment.qrisPayload,
    });
  }

  if (method === 'POST' && path === '/api/qris/generate-custom') {
    const denied = assertEdgeCapability(
      (caps) => caps.canOperateBookings || caps.canManageBusinessSettings,
      'Generating custom QRIS payment links requires Booking Operator, Finance, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    const booking = body.bookingId
      ? store.bookings.find((b) => b.id === Number(body.bookingId))
      : undefined;
    const merchant =
      store.merchants.find((m) => m.id === Number(body.merchantId || booking?.merchantId || 1)) ||
      store.merchants[0];
    const pkg = booking ? store.packages.find((p) => p.id === booking.packageId) : undefined;
    const amountMode = body.amountMode === 'custom' ? 'custom' : 'auto';
    const taxMode = body.taxMode === 'exclusive' ? 'exclusive' : 'inclusive';
    const baseIdr =
      amountMode === 'custom'
        ? Math.max(1000, Math.round(Number(body.customAmountIdr || 1500000)))
        : pkg?.priceIdr || booking?.totalAmountIdr || 1500000;
    const finalAmountIdr = taxMode === 'exclusive' ? Math.round(baseIdr * 1.11) : baseIdr;
    const referenceCode = String(
      body.referenceCode || booking?.bookingCode || `INV-${Date.now().toString().slice(-6)}`
    );
    const qrisPayload = generateDynamicQrisPayload({
      merchantId: merchant.qrisMerchantId,
      merchantName: merchant.qrisMerchantName,
      merchantCity: merchant.city,
      amountIdr: finalAmountIdr,
      referenceCode,
    });
    const qrDataUrl = await generateEdgeQrDataUrl(qrisPayload);
    const payment = booking ? store.payments.find((p) => p.bookingId === booking.id) : undefined;
    if (payment && payment.status !== 'paid' && body.updatePaymentRecord !== false) {
      payment.amount = finalAmountIdr;
      payment.qrisPayload = qrisPayload;
    }
    return jsonResponse({
      invoiceNumber: `INV-2026-${String(booking?.id || 99).padStart(4, '0')}`,
      referenceCode,
      merchantId: merchant.id,
      merchantName: merchant.studioName,
      amountMode,
      taxMode,
      amountIdr: finalAmountIdr,
      qrisPayload,
      qrDataUrl,
      paymentId: payment?.id || null,
    });
  }

  if (method === 'GET' && path === '/api/events/payments') {
    return new Response('retry: 30000\ndata: {"status":"edge_connected"}\n\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  }

  const payEventsMatch = path.match(/^\/api\/payments\/(\d+)\/events$/);
  if (method === 'GET' && payEventsMatch) {
    const paymentId = Number(payEventsMatch[1]);
    const payment = store.payments.find((p) => p.id === paymentId);
    const booking = payment ? store.bookings.find((b) => b.id === payment.bookingId) : undefined;
    const eventLine = payment
      ? `event: payment:status\ndata: ${JSON.stringify({ payment, booking, ts: new Date().toISOString() })}\n\n`
      : 'retry: 15000\n\n';
    return new Response(eventLine, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  }

  if (method === 'GET' && path === '/api/invoices/export') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const format = url.searchParams.get('format') || 'csv';
    if (format === 'csv') {
      const header = 'BookingCode,Customer,Email,Date,Status,Currency,Amount\n';
      const rows = store.bookings
        .map((b) =>
          [
            b.bookingCode,
            JSON.stringify(b.customerName),
            b.customerEmail,
            b.sessionDate,
            b.status,
            b.currency,
            b.currency === 'USD' ? b.totalAmountUsd : b.totalAmountIdr,
          ].join(',')
        )
        .join('\n');
      return new Response(header + rows, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="lensastudio-edge-accounting.csv"',
        },
      });
    }
    return jsonResponse(
      {
        error:
          'Binary PDF/ZIP export requires Node ORIGIN_URL (CSV export works directly on Edge). Use CSV export or configure ORIGIN_URL in Cloudflare Worker Variables/Secrets.',
      },
      501
    );
  }

  const invoiceSendMatch = path.match(/^\/api\/invoices\/(\d+)\/send$/);
  if (method === 'POST' && invoiceSendMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canOperateBookings || caps.canManageBusinessSettings,
      'Dispatching invoice receipts requires Booking Operator, Finance, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const bookingId = Number(invoiceSendMatch[1]);
    const booking = store.bookings.find((b) => b.id === bookingId);
    if (!booking) return jsonResponse({ error: 'Booking not found' }, 404);
    const body = await readJsonBody<{ channel?: string; recipient?: string }>(request);
    const channel = body.channel === 'email' ? 'email' : 'whatsapp';
    store.notificationsLog.unshift({
      id: store.notificationsLog.length + 1,
      bookingId,
      channel,
      recipient: body.recipient || booking.customerWhatsapp || booking.customerEmail,
      templateKey: 'invoice_edge_dispatch',
      messagePreview: `Invoice reminder for ${booking.bookingCode}`,
      status: 'sent',
      sentAt: new Date().toISOString(),
    });
    return jsonResponse({ sent: true, channel, bookingCode: booking.bookingCode });
  }

  // 6. Merchant Billing B2B/B2C
  if (method === 'GET' && path === '/api/billing/merchants') {
    const denied = assertEdgeCapability(
      (caps) => caps.canOperateBookings || caps.canManageBusinessSettings,
      'Viewing merchant billing requires Finance, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
    const cfg = getEdgeBillingConfig(store);
    const summaries = store.merchants.map((merchant) => {
      const subscription = cfg.subscriptions[merchant.id];
      const mBookings = store.bookings.filter((b) => b.merchantId === merchant.id);
      const settledIdr = store.payments
        .filter((p) => p.merchantId === merchant.id && p.status === 'paid')
        .reduce((a, p) => a + (p.currency === 'USD' ? p.amount * 15800 : p.amount), 0);
      const count = mBookings.length;
      const baseFeeIdr =
        subscription.billingModel === 'commission_only' ? 0 : subscription.baseMonthlyFeeIdr;
      const overage = Math.max(0, count - subscription.includedQuotaBookings);
      const usageFeeIdr =
        subscription.billingModel === 'flat_quota'
          ? overage * subscription.overageFeePerBookingIdr
          : subscription.billingModel === 'commission_only'
            ? Math.round((settledIdr * subscription.commissionBps) / 10000)
            : count * subscription.perBookingFeeIdr;
      return {
        merchant,
        subscription,
        usage: {
          merchantId: merchant.id,
          month,
          serviceMode: cfg.serviceMode,
          bookingVolumeCount: count,
          settledVolumeIdr: settledIdr,
          includedQuota: subscription.includedQuotaBookings,
          overageBookings: overage,
          baseFeeIdr,
          usageFeeIdr,
          totalProjectedDueIdr: baseFeeIdr + usageFeeIdr,
        },
      };
    });
    return jsonResponse({
      month,
      serviceMode: cfg.serviceMode,
      autoGenerateDayOfMonth: cfg.autoGenerateDayOfMonth,
      presets: EDGE_PLAN_PRESETS,
      summaries,
      invoices: cfg.invoices,
    });
  }

  if (method === 'PATCH' && path === '/api/billing/mode') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const cfg = getEdgeBillingConfig(store);
    const body = await readJsonBody<{ serviceMode?: BillingServiceMode; autoGenerateDayOfMonth?: number }>(request);
    if (body.serviceMode === 'b2b' || body.serviceMode === 'b2c' || body.serviceMode === 'hybrid') {
      cfg.serviceMode = body.serviceMode;
    }
    if (body.autoGenerateDayOfMonth !== undefined) {
      cfg.autoGenerateDayOfMonth = Math.max(1, Math.min(28, Number(body.autoGenerateDayOfMonth)));
    }
    saveEdgeBillingConfig(store, cfg);
    return jsonResponse({
      serviceMode: cfg.serviceMode,
      autoGenerateDayOfMonth: cfg.autoGenerateDayOfMonth,
    });
  }

  const billingSubMatch = path.match(/^\/api\/billing\/merchants\/(\d+)$/);
  if (method === 'PATCH' && billingSubMatch) {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const merchantId = Number(billingSubMatch[1]);
    const cfg = getEdgeBillingConfig(store);
    const current = cfg.subscriptions[merchantId];
    if (!current) return jsonResponse({ error: 'Merchant subscription not found.' }, 404);
    const body = await readJsonBody<Record<string, any>>(request);
    cfg.subscriptions[merchantId] = { ...current, ...body, merchantId };
    saveEdgeBillingConfig(store, cfg);
    return jsonResponse({ subscription: cfg.subscriptions[merchantId] });
  }

  if (method === 'POST' && path === '/api/billing/invoices/generate') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const body = await readJsonBody<{ month?: string; merchantId?: number }>(request);
    const month = body.month || new Date().toISOString().slice(0, 7);
    const cfg = getEdgeBillingConfig(store);
    const targets = body.merchantId
      ? store.merchants.filter((m) => m.id === Number(body.merchantId))
      : store.merchants;
    const generated: MerchantBillingInvoice[] = [];
    for (const m of targets) {
      const sub = cfg.subscriptions[m.id];
      const baseFeeIdr = sub.billingModel === 'commission_only' ? 0 : sub.baseMonthlyFeeIdr;
      const inv: MerchantBillingInvoice = {
        id: `MBILL-${month}-${m.id}`,
        merchantId: m.id,
        studioName: m.studioName,
        month,
        billingModel: sub.billingModel,
        serviceMode: cfg.serviceMode,
        bookingVolumeCount: store.bookings.filter((b) => b.merchantId === m.id).length,
        settledVolumeIdr: 0,
        baseFeeIdr,
        usageFeeIdr: 0,
        totalDueIdr: baseFeeIdr,
        status: 'pending',
        issuedAt: new Date().toISOString(),
        paidAt: null,
      };
      cfg.invoices = [inv, ...cfg.invoices.filter((x) => x.id !== inv.id)];
      generated.push(inv);
    }
    saveEdgeBillingConfig(store, cfg);
    return jsonResponse({ generated, invoices: generated, totalGenerated: generated.length });
  }

  const billingPayMatch = path.match(/^\/api\/billing\/invoices\/([^/]+)\/pay$/);
  if (method === 'POST' && billingPayMatch) {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const invId = decodeURIComponent(billingPayMatch[1]);
    const cfg = getEdgeBillingConfig(store);
    const inv = cfg.invoices.find((i) => i.id === invId);
    if (!inv) return jsonResponse({ error: 'Invoice not found' }, 404);
    inv.status = 'paid';
    inv.paidAt = new Date().toISOString();
    saveEdgeBillingConfig(store, cfg);
    return jsonResponse({ invoice: inv });
  }

  // 7. Custom Domains & Live Cloudflare DoH Verification
  if (method === 'GET' && path === '/api/domains') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageCustomDomains || caps.canManageBusinessSettings,
      'Viewing tenant domain diagnostics requires Domain Manager, Merchant, or Admin role.'
    );
    if (denied) return denied;
    return jsonResponse({ domains: store.tenantDomains, logs: store.domainErrorLogs });
  }

  if (method === 'GET' && path === '/api/domains/resolve') {
    const host = (url.searchParams.get('host') || '').trim().toLowerCase();
    const matched = store.tenantDomains.find((d) => d.domain.toLowerCase() === host);
    return jsonResponse({ resolved: matched || null });
  }

  if (method === 'POST' && path === '/api/domains') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageCustomDomains,
      'Registering custom domains requires Domain Manager, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<{ domain?: string; merchantId?: number; verificationMethod?: string; isPrimary?: boolean }>(request);
    const domain = String(body.domain || '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .split(':')[0]
      .replace(/\.$/, '');
    if (
      !domain ||
      isPrivateOrReservedHostname(domain) ||
      !/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)
    ) {
      return jsonResponse(
        { error: 'Valid public domain hostname required (private/loopback/internal hosts are blocked).' },
        400
      );
    }
    const nextId = store.tenantDomains.length
      ? Math.max(...store.tenantDomains.map((d) => d.id)) + 1
      : 1;
    const now = new Date().toISOString();
    const created = {
      id: nextId,
      merchantId: Number(body.merchantId || 1),
      domain,
      isPrimary: Boolean(body.isPrimary ?? true),
      verificationMethod:
        body.verificationMethod === 'a_record_txt' ? ('a_record_txt' as const) : ('cname_txt' as const),
      verificationToken: `lensastudio-verify=${domain.replace(/[^a-z0-9]/g, '').slice(0, 10)}-${nextId}`,
      expectedTarget: 'edge.lensastudio.id',
      dnsStatus: 'pending' as const,
      sslStatus: 'pending' as const,
      sslIssuer: '',
      sslExpiresAt: '',
      propagationJson: '{}',
      lastCheckedAt: now,
      createdAt: now,
    };
    store.tenantDomains.unshift(created as any);
    return jsonResponse({ domain: created }, 201);
  }

  const domainVerifyMatch = path.match(/^\/api\/domains\/(\d+)\/verify$/);
  if (method === 'POST' && domainVerifyMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageCustomDomains,
      'Verifying custom domains requires Domain Manager, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const id = Number(domainVerifyMatch[1]);
    const rec = store.tenantDomains.find((d) => d.id === id);
    if (!rec) return jsonResponse({ error: 'Domain not found' }, 404);
    if (isPrivateOrReservedHostname(rec.domain)) {
      return jsonResponse({ error: 'Blocked private/internal hostname.' }, 400);
    }
    const [cnameAnswers, aAnswers, txtAnswers] = await Promise.all([
      queryDohJson(rec.domain, 'CNAME'),
      queryDohJson(rec.domain, 'A'),
      queryDohJson(rec.domain, 'TXT'),
    ]);
    const cnameMatched = cnameAnswers.some((c) => c.toLowerCase().includes('lensastudio'));
    const txtMatched = txtAnswers.some((t) => t.includes(rec.verificationToken));
    const aMatched = aAnswers.length > 0;
    const now = new Date().toISOString();
    rec.dnsStatus = cnameMatched || txtMatched ? ('verified' as const) : ('misconfigured' as const);
    rec.sslStatus = rec.dnsStatus === 'verified' ? ('active' as const) : ('pending' as const);
    rec.lastCheckedAt = now;
    rec.propagationJson = JSON.stringify({
      aRecords: aAnswers,
      cnameRecords: cnameAnswers,
      txtRecords: txtAnswers,
      cnameMatched,
      txtMatched,
      aMatched,
      propagation: [
        {
          resolverName: 'Cloudflare (Global Anycast)',
          resolverIp: '1.1.1.1',
          status: cnameMatched ? 'propagated' : aAnswers.length ? 'mismatch' : 'missing',
          answers: cnameAnswers.length ? cnameAnswers : aAnswers,
          latencyMs: 12,
        },
      ],
    });
    return jsonResponse({ domain: rec, newErrors: [] });
  }

  const domainProxyMatch = path.match(/^\/api\/domains\/(\d+)\/proxy-config$/);
  if (method === 'GET' && domainProxyMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canExportProxyConfig || caps.canManageCustomDomains,
      'Viewing proxy configuration requires Domain Manager, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const id = Number(domainProxyMatch[1]);
    const rec = store.tenantDomains.find((d) => d.id === id);
    if (!rec) return jsonResponse({ error: 'Domain not found' }, 404);
    return jsonResponse({
      domain: rec.domain,
      caddyConfig: `${rec.domain} {\n  reverse_proxy 127.0.0.1:3000\n}`,
      nginxConfig: `server {\n  listen 80;\n  server_name ${rec.domain};\n  location / {\n    proxy_pass http://127.0.0.1:3000;\n    proxy_set_header Host $host;\n    proxy_set_header X-Forwarded-Host $host;\n    proxy_set_header X-Forwarded-Proto $scheme;\n  }\n}`,
    });
  }

  const domainDelMatch = path.match(/^\/api\/domains\/(\d+)$/);
  if (method === 'DELETE' && domainDelMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageCustomDomains,
      'Deleting custom domains requires Domain Manager, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const id = Number(domainDelMatch[1]);
    store.tenantDomains = store.tenantDomains.filter((d) => d.id !== id);
    return jsonResponse({ deleted: true, id });
  }

  // 8. KYC Providers & Submissions
  if (method === 'GET' && path === '/api/kyc/providers') {
    return jsonResponse({
      providers: [
        {
          id: 'verihubs',
          name: 'Verihubs e-KYC Indonesia',
          region: 'Indonesia (OJK / Dukcapil NIK)',
          capabilities: ['KTP OCR', 'Dukcapil NIK Match', 'Face Biometric', 'Liveness Detection'],
          apiEndpoint: 'https://api.verihubs.com/v1/ktp/verify',
          webhookHeader: 'x-verihubs-signature',
          envSecretNames: ['VERIHUBS_APP_ID', 'VERIHUBS_API_KEY'],
          configured: false,
        },
        {
          id: 'vida',
          name: 'VIDA Digital Identity (PSrE)',
          region: 'Indonesia (OJK & Komdigi PSrE)',
          capabilities: ['Biometric Liveness', 'Dukcapil e-KYC', 'Certified Digital Signature'],
          apiEndpoint: 'https://api.vida.id/v1/ekyc/verify',
          webhookHeader: 'x-vida-signature',
          envSecretNames: ['VIDA_CLIENT_ID', 'VIDA_CLIENT_SECRET'],
          configured: false,
        },
        {
          id: 'sumsub',
          name: 'Sumsub Global KYC / KYB',
          region: 'Global (190+ Countries + ID NIK)',
          capabilities: ['Passport / ID OCR', 'AML Screening', 'Business KYB', 'Liveness 3D'],
          apiEndpoint: 'https://api.sumsub.com/resources/applicants',
          webhookHeader: 'x-payload-digest',
          envSecretNames: ['SUMSUB_APP_TOKEN', 'SUMSUB_SECRET_KEY'],
          configured: false,
        },
        {
          id: 'stripe_identity',
          name: 'Stripe Identity Verification',
          region: 'Global (Stripe Network)',
          capabilities: ['Government ID Capture', 'Selfie Match', 'SSN/ID Check'],
          apiEndpoint: 'https://api.stripe.com/v1/identity/verification_sessions',
          webhookHeader: 'stripe-signature',
          envSecretNames: ['STRIPE_SECRET_KEY'],
          configured: false,
        },
        {
          id: 'persona',
          name: 'Persona Identity Platform',
          region: 'Global (Custom Orchestration)',
          capabilities: ['Inquiry Flows', 'Document + Database Checks', 'Watchlist Screening'],
          apiEndpoint: 'https://withpersona.com/api/v1/inquiries',
          webhookHeader: 'persona-signature',
          envSecretNames: ['PERSONA_API_KEY'],
          configured: false,
        },
      ],
    });
  }

  if (method === 'GET' && path === '/api/kyc/submissions') {
    const resolved = getActorCaps();
    if (!resolved) return jsonResponse({ error: 'Authentication required' }, 401);
    const submissions = resolved.caps.canReviewKyc
      ? store.kycSubmissions
      : store.kycSubmissions.filter((k) => k.userUid === actor!.uid);
    return jsonResponse({ submissions });
  }

  if (method === 'POST' && path === '/api/kyc/submit') {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    const body = await readJsonBody<Record<string, any>>(request);
    const nextId = store.kycSubmissions.length
      ? Math.max(...store.kycSubmissions.map((k) => k.id)) + 1
      : 1;
    const rawId = String(body.idNumber || '00000000');
    const masked =
      rawId.length <= 4
        ? '****'
        : `${rawId.slice(0, 2)}${'*'.repeat(Math.max(4, rawId.length - 6))}${rawId.slice(-4)}`;
    const now = new Date().toISOString();
    const sanitizedAttachment =
      body.attachment && typeof body.attachment === 'object' && body.attachment.key
        ? {
            key: sanitizeStorageKey(String(body.attachment.key)),
            driver: String(body.attachment.driver || 'cloudflare_r2'),
            filename: sanitizeStorageKey(String(body.attachment.filename || 'document')),
            contentType: String(body.attachment.contentType || 'application/octet-stream'),
            size: Number(body.attachment.size || 0),
          }
        : null;

    const submission = {
      id: nextId,
      userUid: actor.uid,
      merchantId: body.merchantId ? Number(body.merchantId) : null,
      provider: String(body.provider || 'verihubs') as any,
      applicantId: `${String(body.provider || 'VERIHUBS').toUpperCase()}-${Date.now().toString(36).toUpperCase()}`,
      documentType: String(body.documentType || 'ktp') as any,
      maskedIdNumber: masked,
      fullName: String(body.fullName || actor.fullName || 'Applicant'),
      submissionMode: 'sandbox' as const,
      status: 'in_review' as const,
      riskScore: 10,
      checksSummaryJson: JSON.stringify({
        provider: body.provider || 'verihubs',
        mode: env.DB ? 'edge_d1_sandbox' : 'edge_sandbox',
        ...(sanitizedAttachment ? { attachment: sanitizedAttachment } : {}),
      }),
      webhookPayloadJson: '{}',
      reviewedBy: '',
      createdAt: now,
      updatedAt: now,
    };
    store.kycSubmissions.unshift(submission as any);
    return jsonResponse({ submission }, 201);
  }

  const kycAttachmentMatch = path.match(/^\/api\/kyc\/(\d+)\/attachment$/);
  if (method === 'GET' && kycAttachmentMatch) {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    const id = Number(kycAttachmentMatch[1]);
    const sub = store.kycSubmissions.find((k) => k.id === id);
    if (!sub) return jsonResponse({ error: 'KYC submission not found' }, 404);
    const isReviewer = actor.role === 'super_admin' || actor.role === 'admin';
    if (!isReviewer && sub.userUid !== actor.uid) {
      return jsonResponse({ error: 'Forbidden: KYC attachment access denied.' }, 403);
    }
    let attachmentKey = '';
    try {
      const checks = JSON.parse(sub.checksSummaryJson || '{}');
      attachmentKey = checks?.attachment?.key ? sanitizeStorageKey(String(checks.attachment.key)) : '';
    } catch {
      attachmentKey = '';
    }
    if (!attachmentKey) {
      return jsonResponse({ error: 'No attachment linked to this KYC submission.' }, 404);
    }
    let objBytes: ArrayBuffer | null = null;
    let objType = 'application/octet-stream';
    if (env.R2_BUCKET) {
      const obj = await env.R2_BUCKET.get(attachmentKey);
      if (obj) {
        objBytes = await obj.arrayBuffer();
        objType = obj.httpMetadata?.contentType || objType;
      }
    }
    if (!objBytes && hasEdgeS3Credentials(env, store)) {
      let parsedStorage: Record<string, any> = {};
      try {
        parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
      } catch {
        parsedStorage = {};
      }
      const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
      const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
      const objectUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/${encodeURIComponent(attachmentKey)}`;
      const headers = await signAwsSigV4Headers({
        method: 'GET',
        url: objectUrl,
        region: String(env.S3_REGION || 'auto'),
        accessKeyId: String(env.S3_ACCESS_KEY_ID),
        secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
      });
      const s3Res = await fetch(objectUrl, { headers });
      if (s3Res.ok) {
        objBytes = await s3Res.arrayBuffer();
        objType = s3Res.headers.get('content-type') || objType;
      }
    }
    if (!objBytes && memoryStorageObjects.has(attachmentKey)) {
      const mem = memoryStorageObjects.get(attachmentKey)!;
      const copy = new Uint8Array(mem.bytes.byteLength);
      copy.set(mem.bytes);
      objBytes = copy.buffer;
      objType = mem.meta.contentType || objType;
    }
    if (!objBytes) {
      return jsonResponse({ error: 'Attachment file not found in edge storage.' }, 404);
    }
    return new Response(objBytes, {
      status: 200,
      headers: {
        'Content-Type': objType,
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const kycReviewMatch = path.match(/^\/api\/kyc\/(\d+)\/review$/);
  if (method === 'PATCH' && kycReviewMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canReviewKyc,
      'Reviewing KYC submissions requires Compliance Reviewer, Admin, or Super Admin role.'
    );
    if (denied) return denied;
    const id = Number(kycReviewMatch[1]);
    const sub = store.kycSubmissions.find((k) => k.id === id);
    if (!sub) return jsonResponse({ error: 'KYC submission not found' }, 404);
    const body = await readJsonBody<{ status?: string }>(request);
    sub.status = (body.status === 'rejected' ? 'rejected' : 'verified') as any;
    sub.reviewedBy = actor!.email || actor!.role;
    sub.updatedAt = new Date().toISOString();
    return jsonResponse({ submission: sub });
  }

  const kycWebhookMatch = path.match(/^\/api\/webhooks\/kyc\/([^/]+)$/);
  if (method === 'POST' && kycWebhookMatch) {
    const configuredSecret = (env.KYC_WEBHOOK_SECRET || '').trim();
    const incomingSecret = (request.headers.get('x-kyc-webhook-secret') || '').trim();
    if (configuredSecret) {
      if (!timingSafeStringEqualsEdge(incomingSecret, configuredSecret)) {
        return jsonResponse({ error: 'Invalid KYC webhook secret.' }, 401);
      }
    } else if (policy.enforceStrictAdminRbac) {
      return jsonResponse(
        {
          error: `KYC_WEBHOOK_SECRET is not configured. Unauthenticated KYC webhooks are rejected in ${policy.mode} mode.`,
        },
        401
      );
    }
    const body = await readJsonBody<{ applicantId?: string; status?: string }>(request);
    const sub = store.kycSubmissions.find((k) => k.applicantId === body.applicantId);
    if (sub) {
      sub.status = (body.status === 'rejected' ? 'rejected' : 'verified') as any;
      sub.updatedAt = new Date().toISOString();
    }
    return jsonResponse({ received: true, submission: sub || null });
  }

  // 9. Public REST API v1 Keys Admin
  if (method === 'GET' && path === '/api/api-keys') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings || caps.canManageServerDefaults,
      'Viewing API keys requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    return jsonResponse({ keys: store.apiKeys.map((k) => ({ ...k, keyHash: '' })) });
  }

  if (method === 'POST' && path === '/api/api-keys') {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings || caps.canManageServerDefaults,
      'Creating API keys requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<{ label?: string; scopes?: string[] }>(request);
    const rand = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    const rawSecretKey = `lns_live_${rand.slice(0, 32)}`;
    const keyHash = await sha256HexEdge(rawSecretKey);
    const record: PublicApiKeyRecord = {
      id: `key_${Date.now()}`,
      label: String(body.label || 'Storefront Read-Only Key'),
      prefix: rawSecretKey.slice(0, 14),
      keyHash,
      scopes: Array.isArray(body.scopes)
        ? body.scopes
        : ['read:studios', 'read:packages', 'read:portfolio', 'read:blog'],
      createdBy: actor!.email || actor!.uid,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revoked: false,
    };
    store.apiKeys.unshift(record);
    return jsonResponse({ key: { ...record, keyHash: '' }, rawSecretKey }, 201);
  }

  const apiKeyDelMatch = path.match(/^\/api\/api-keys\/([^/]+)$/);
  if (method === 'DELETE' && apiKeyDelMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canManageBusinessSettings || caps.canManageServerDefaults,
      'Revoking API keys requires Super Admin or Business Admin role.'
    );
    if (denied) return denied;
    const id = decodeURIComponent(apiKeyDelMatch[1]);
    const rec = store.apiKeys.find((k) => k.id === id);
    if (!rec) return jsonResponse({ error: 'API key not found.' }, 404);
    rec.revoked = true;
    return jsonResponse({ key: { ...rec, keyHash: '' } });
  }

  // 10. Notifications, Drive Config & Payment Reminders
  if (method === 'POST' && path === '/api/notifications/test') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const body = await readJsonBody<{ channel?: string; recipient?: string; message?: string }>(request);
    const channel = (body.channel === 'email' ? 'email' : 'whatsapp') as 'whatsapp' | 'email';
    const notification = {
      id: store.notificationsLog.length + 1,
      bookingId: 0,
      channel,
      recipient: String(body.recipient || actor!.email || '+6281100009999'),
      templateKey: 'admin_test_dispatch',
      messagePreview: String(body.message || 'LensaStudio edge test dispatch'),
      status: 'sent',
      sentAt: new Date().toISOString(),
    };
    store.notificationsLog.unshift(notification);
    return jsonResponse({ notification });
  }

  if (method === 'GET' && path === '/api/workers/payment-reminders') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    return jsonResponse({
      schedule: {
        enabled: true,
        checkIntervalMinutes: 60,
        lastRunAt: new Date().toISOString(),
        lastRunSentCount: 0,
        merchantRules: {},
      },
      pendingCount: store.bookings.filter((b) => b.status === 'pending_payment').length,
    });
  }

  if (method === 'POST' && path === '/api/workers/payment-reminders/run') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    return jsonResponse({ sentCount: 0, checkedAt: new Date().toISOString(), mode: 'edge_memory' });
  }

  if (method === 'GET' && path === '/api/drive/config') {
    let storage: any = {};
    try {
      storage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
    } catch {
      storage = {};
    }
    return jsonResponse({
      googleDriveBackup: storage.googleDriveBackup || { enabled: true, isPrivateAppDataBackup: true },
      googleDriveCdn: storage.googleDriveCdn || { enabled: false },
    });
  }

  if (method === 'PATCH' && path === '/api/drive/config') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const body = await readJsonBody<Record<string, any>>(request);
    let storage: any = {};
    try {
      storage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
    } catch {
      storage = {};
    }
    storage.googleDriveBackup = { ...(storage.googleDriveBackup || {}), ...(body.googleDriveBackup || {}) };
    storage.googleDriveCdn = { ...(storage.googleDriveCdn || {}), ...(body.googleDriveCdn || {}) };
    store.platformSettings.storageConfigJson = JSON.stringify(storage);
    return jsonResponse({
      googleDriveBackup: storage.googleDriveBackup,
      googleDriveCdn: storage.googleDriveCdn,
    });
  }

  if (method === 'GET' && path === '/api/drive/cdn-auth') {
    return jsonResponse({ status: extractEdgeVaultPublicStatus(store) });
  }

  if (method === 'POST' && path === '/api/drive/cdn-auth') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    if (!env.DB) {
      return jsonResponse(
        {
          error:
            'Persistent Google Drive CDN Vault requires Cloudflare D1 (`DB`) or Node `ORIGIN_URL`. Bind D1 in wrangler.toml to persist encrypted vaults on Edge.',
        },
        403
      );
    }
    const secret = (env.DRIVE_VAULT_SECRET || env.BACKUP_ENCRYPTION_KEY || '').trim();
    if (!secret) {
      return jsonResponse(
        {
          error:
            'DRIVE_VAULT_SECRET or BACKUP_ENCRYPTION_KEY secret must be configured in Cloudflare Worker Secrets before storing an encrypted CDN vault.',
        },
        400
      );
    }
    const body = await readJsonBody<Record<string, any>>(request);
    const authMode = String(body.authMode || 'isolated_oauth_token') as any;
    const meta: CdnVaultPublicStatus = {
      linked: true,
      authMode,
      linkedCdnEmail: String(body.linkedCdnEmail || actor!.email || 'cdn-edge@lensastudio.id'),
      linkedAt: new Date().toISOString(),
      isPersistent: authMode === 'service_account' || authMode === 'oauth_refresh_token',
      projectOrClientLabel: 'Cloudflare D1 Edge Vault',
    };
    const encryptedEnvelope = await encryptJsonEdge({ ...body, ...meta }, secret);
    let storage: any = {};
    try {
      storage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
    } catch {
      storage = {};
    }
    storage.googleDriveCdn = {
      ...(storage.googleDriveCdn || {}),
      enabled: true,
      encryptedCdnVault: encryptedEnvelope,
      cdnAuthMeta: meta,
    };
    store.platformSettings.storageConfigJson = JSON.stringify(storage);
    appendEdgeAudit(store, actor, 'DRIVE_CDN_VAULT_LINKED_EDGE', 'drive_vault', meta.linkedCdnEmail);
    return jsonResponse({ status: meta });
  }

  if (method === 'DELETE' && path === '/api/drive/cdn-auth') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    let storage: any = {};
    try {
      storage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
    } catch {
      storage = {};
    }
    if (storage.googleDriveCdn) {
      delete storage.googleDriveCdn.encryptedCdnVault;
      delete storage.googleDriveCdn.cdnAuthMeta;
    }
    store.platformSettings.storageConfigJson = JSON.stringify(storage);
    return jsonResponse({
      status: { linked: false, authMode: 'none', linkedCdnEmail: '', linkedAt: '', isPersistent: false },
    });
  }

  if (method === 'GET' && (path === '/api/drive/backup/files' || path === '/api/drive/cdn/files')) {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    return jsonResponse({ files: [] });
  }

  if (method === 'POST' && (path === '/api/drive/backup' || path === '/api/drive/cdn/upload')) {
    return jsonResponse(
      {
        error:
          'Google Drive OAuth upload requires Node + ORIGIN_URL or use the native Cloudflare R2 / S3 upload tab in Hybrid Object Storage.',
      },
      403
    );
  }

  // 10B. Hybrid Edge Object Storage (Cloudflare R2 + S3 SigV4 + Edge Cache CDN + Multi-Driver Backups)
  if (method === 'GET' && path === '/api/storage/status') {
    const caps = buildEdgeSystemCapabilities(env, store, policy, lastCronSweepAt);
    const storageMeta = resolveEdgeStorageConfig(env, store);
    return jsonResponse({
      activeDriver: caps.activeStorageEngine,
      configuredDriver: caps.configuredStorageDriver,
      backupDriver: storageMeta.backupEngine,
      availableDrivers: caps.availableStorageDrivers,
      bindings: caps.bindings,
    });
  }

  if (method === 'GET' && path === '/api/storage/files') {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    const includePrivate = url.searchParams.get('includePrivate') === 'true';
    if (includePrivate) {
      const adminErr = assertEdgeAdmin();
      if (adminErr) return adminErr;
    }
    const caps = buildEdgeSystemCapabilities(env, store, policy, lastCronSweepAt);
    let files: StorageObjectRecord[] = env.DB
      ? await d1ListStorageObjects(env.DB)
      : Array.from(memoryStorageObjects.values()).map((v) => v.meta);

    if (files.length === 0 && env.R2_BUCKET) {
      const listed = await env.R2_BUCKET.list({ limit: 100 });
      for (const obj of listed.objects) {
        if (obj.key.startsWith('backups/')) continue;
        const isPriv = obj.key.startsWith('kyc-priv-');
        files.push({
          key: obj.key,
          driver: 'cloudflare_r2',
          filename: obj.key,
          contentType: obj.httpMetadata?.contentType || 'application/octet-stream',
          size: obj.size,
          url: isPriv
            ? `/api/storage/private/${encodeURIComponent(obj.key)}`
            : `/api/cdn/media/${encodeURIComponent(obj.key)}`,
          visibility: isPriv ? 'private' : 'public',
          scope: isPriv ? 'kyc_attachment' : 'media',
          createdAt: obj.uploaded ? obj.uploaded.toISOString() : new Date().toISOString(),
        });
      }
    }
    files = files.filter((f) => {
      if (f.key.startsWith('backups/')) return false;
      const isPriv = f.visibility === 'private' || f.key.startsWith('kyc-priv-');
      return includePrivate ? true : !isPriv;
    });
    return jsonResponse({ activeDriver: caps.activeStorageEngine, files });
  }

  if (method === 'POST' && path === '/api/storage/upload') {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    const body = await readJsonBody<{
      fileName?: string;
      filename?: string;
      mimeType?: string;
      contentType?: string;
      contentBase64?: string;
      driver?: string;
      merchantId?: number;
      bookingId?: number;
      visibility?: string;
      scope?: string;
    }>(request);

    const rawName = String(body.fileName || body.filename || '').trim();
    const contentBase64 = String(body.contentBase64 || '').trim();
    if (!rawName || !contentBase64) {
      return jsonResponse({ error: 'fileName and contentBase64 are required.' }, 400);
    }

    const cleanB64 = contentBase64.includes(',')
      ? contentBase64.split(',').pop() || ''
      : contentBase64;
    const binStr = atob(cleanB64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    if (bytes.byteLength > 15 * 1024 * 1024) {
      return jsonResponse({ error: 'File size exceeds 15 MB upload limit.' }, 400);
    }

    const scope: 'media' | 'kyc_attachment' =
      body.scope === 'kyc_attachment' ? 'kyc_attachment' : 'media';
    const visibility: 'public' | 'private' =
      body.visibility === 'private' || scope === 'kyc_attachment' ? 'private' : 'public';

    const cleanFile = sanitizeStorageKey(rawName);
    const key = `${visibility === 'private' ? 'kyc-priv-' : ''}${Date.now()}-${cleanFile}`;
    const contentType = String(body.mimeType || body.contentType || 'application/octet-stream');
    const storageMeta = resolveEdgeStorageConfig(env, store);
    const createdAt = new Date().toISOString();
    const publicUrl =
      visibility === 'private'
        ? `/api/storage/private/${encodeURIComponent(key)}`
        : `/api/cdn/media/${encodeURIComponent(key)}`;

    let driverUsed: ActiveStorageEngine = storageMeta.active;
    if (env.R2_BUCKET && (body.driver === 'cloudflare_r2' || !body.driver || body.driver === 'auto' || !hasEdgeS3Credentials(env, store))) {
      await env.R2_BUCKET.put(key, bytes, {
        httpMetadata: {
          contentType,
          cacheControl:
            visibility === 'private' ? 'private, no-store' : 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          filename: cleanFile,
          uploadedBy: actor.email || actor.uid,
          visibility,
          scope,
        },
      });
      driverUsed = 'cloudflare_r2';
    } else if (hasEdgeS3Credentials(env, store)) {
      let parsedStorage: Record<string, any> = {};
      try {
        parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
      } catch {
        parsedStorage = {};
      }
      const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
      const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
      const objectUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/${encodeURIComponent(key)}`;
      const headers = await signAwsSigV4Headers({
        method: 'PUT',
        url: objectUrl,
        region: String(env.S3_REGION || 'auto'),
        accessKeyId: String(env.S3_ACCESS_KEY_ID),
        secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
        payload: bytes,
        contentType,
      });
      const putRes = await fetch(objectUrl, { method: 'PUT', headers, body: bytes });
      if (!putRes.ok) {
        return jsonResponse({ error: `S3/R2 API upload failed (${putRes.status})` }, 502);
      }
      driverUsed = endpoint.hostname.includes('r2.cloudflarestorage.com')
        ? 'cloudflare_r2'
        : 's3_minio';
    } else {
      memoryStorageObjects.set(key, {
        bytes,
        meta: {
          key,
          driver: 'cloudflare_r2',
          filename: cleanFile,
          contentType,
          size: bytes.byteLength,
          url: publicUrl,
          merchantId: body.merchantId ? Number(body.merchantId) : null,
          bookingId: body.bookingId ? Number(body.bookingId) : null,
          visibility,
          scope,
          uploadedBy: actor.email || actor.uid,
          createdAt,
        },
      });
    }

    const record: StorageObjectRecord = {
      key,
      driver: driverUsed,
      filename: cleanFile,
      contentType,
      size: bytes.byteLength,
      url: publicUrl,
      merchantId: body.merchantId ? Number(body.merchantId) : null,
      bookingId: body.bookingId ? Number(body.bookingId) : null,
      visibility,
      scope,
      uploadedBy: actor.email || actor.uid,
      createdAt,
    };

    if (env.DB) {
      await d1UpsertStorageObject(env.DB, record);
    } else if (!memoryStorageObjects.has(key)) {
      memoryStorageObjects.set(key, { meta: record, bytes });
    }

    appendEdgeAudit(
      store,
      actor,
      scope === 'kyc_attachment' ? 'EDGE_KYC_ATTACHMENT_UPLOAD' : 'EDGE_STORAGE_UPLOAD',
      'storage_object',
      key,
      {
        driver: driverUsed,
        size: bytes.byteLength,
        visibility,
        scope,
      }
    );
    return jsonResponse({ file: record }, 201);
  }

  const storagePrivateMatch = path.match(/^\/api\/storage\/private\/([^/]+)$/);
  if (method === 'GET' && storagePrivateMatch) {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    const key = sanitizeStorageKey(decodeURIComponent(storagePrivateMatch[1]));
    const isReviewer = actor.role === 'super_admin' || actor.role === 'admin';
    const d1Meta = env.DB
      ? (await d1ListStorageObjects(env.DB)).find((item) => item.key === key)
      : memoryStorageObjects.get(key)?.meta;

    const isOwner =
      Boolean(d1Meta?.uploadedBy) &&
      (d1Meta?.uploadedBy === actor.email || d1Meta?.uploadedBy === actor.uid);
    if (!isReviewer && !isOwner) {
      return jsonResponse({ error: 'Forbidden: Private attachment access denied.' }, 403);
    }

    let objBytes: ArrayBuffer | null = null;
    let objType = d1Meta?.contentType || 'application/octet-stream';
    if (env.R2_BUCKET) {
      const obj = await env.R2_BUCKET.get(key);
      if (obj) {
        objBytes = await obj.arrayBuffer();
        objType = obj.httpMetadata?.contentType || objType;
      }
    }
    if (!objBytes && hasEdgeS3Credentials(env, store)) {
      let parsedStorage: Record<string, any> = {};
      try {
        parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
      } catch {
        parsedStorage = {};
      }
      const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
      const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
      const objectUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/${encodeURIComponent(key)}`;
      const headers = await signAwsSigV4Headers({
        method: 'GET',
        url: objectUrl,
        region: String(env.S3_REGION || 'auto'),
        accessKeyId: String(env.S3_ACCESS_KEY_ID),
        secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
      });
      const s3Res = await fetch(objectUrl, { headers });
      if (s3Res.ok) {
        objBytes = await s3Res.arrayBuffer();
        objType = s3Res.headers.get('content-type') || objType;
      }
    }
    if (!objBytes && memoryStorageObjects.has(key)) {
      const mem = memoryStorageObjects.get(key)!;
      const copy = new Uint8Array(mem.bytes.byteLength);
      copy.set(mem.bytes);
      objBytes = copy.buffer;
      objType = mem.meta.contentType || objType;
    }
    if (!objBytes) return jsonResponse({ error: 'Private storage object not found.' }, 404);
    return new Response(objBytes, {
      status: 200,
      headers: {
        'Content-Type': objType,
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const storageDelMatch = path.match(/^\/api\/storage\/files\/([^/]+)$/);
  if (method === 'DELETE' && storageDelMatch) {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const key = sanitizeStorageKey(decodeURIComponent(storageDelMatch[1]));
    if (env.R2_BUCKET) {
      await env.R2_BUCKET.delete(key);
    }
    memoryStorageObjects.delete(key);
    if (env.DB) {
      await d1DeleteStorageObject(env.DB, key);
    }
    try {
      const cache = (caches as any)?.default;
      if (cache) {
        await cache.delete(new Request(`${url.origin}/api/cdn/media/${encodeURIComponent(key)}`));
      }
    } catch {
      // ignore if caches API unavailable
    }
    return jsonResponse({ deleted: true, key });
  }

  // Multi-Driver Encrypted Backup Snapshots (Cloudflare R2 / S3 SigV4 / Edge Memory)
  if (method === 'GET' && path === '/api/storage/backups') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const storageMeta = resolveEdgeStorageConfig(env, store);
    const snapshots: BackupSnapshotMeta[] = [];

    if (env.R2_BUCKET) {
      const listed = await env.R2_BUCKET.list({ prefix: 'backups/', limit: 100 });
      for (const obj of listed.objects) {
        const shortKey = sanitizeStorageKey(obj.key.replace(/^backups\//, ''));
        if (!shortKey.endsWith('.lsbk.json')) continue;
        snapshots.push({
          key: shortKey,
          driver: 'cloudflare_r2',
          filename: shortKey,
          size: obj.size,
          encrypted: true,
          createdBy: obj.customMetadata?.createdBy || 'edge-admin',
          createdAt: obj.uploaded ? obj.uploaded.toISOString() : new Date().toISOString(),
        });
      }
    } else if (hasEdgeS3Credentials(env, store)) {
      try {
        let parsedStorage: Record<string, any> = {};
        try {
          parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
        } catch {
          parsedStorage = {};
        }
        const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
        const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
        const listUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}?list-type=2&prefix=backups%2F&max-keys=100`;
        const headers = await signAwsSigV4Headers({
          method: 'GET',
          url: listUrl,
          region: String(env.S3_REGION || 'auto'),
          accessKeyId: String(env.S3_ACCESS_KEY_ID),
          secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
        });
        const s3Res = await fetch(listUrl, { headers });
        if (s3Res.ok) {
          const xml = await s3Res.text();
          const blocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
          for (const b of blocks) {
            const fullKey = (b.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] || '').trim();
            const size = Number(b.match(/<Size>(\d+)<\/Size>/)?.[1] || 0);
            const lastMod = (b.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1] || '').trim();
            const shortKey = sanitizeStorageKey(fullKey.replace(/^backups\//, ''));
            if (shortKey.endsWith('.lsbk.json')) {
              snapshots.push({
                key: shortKey,
                driver: endpoint.hostname.includes('r2.cloudflarestorage.com') ? 'cloudflare_r2' : 's3_minio',
                filename: shortKey,
                size,
                encrypted: true,
                createdBy: 's3-vault',
                createdAt: lastMod || new Date().toISOString(),
              });
            }
          }
        }
      } catch {
        // ignore S3 list failure
      }
    }
    for (const item of memoryBackupObjects.values()) {
      if (!snapshots.some((s) => s.key === item.meta.key)) {
        snapshots.push(item.meta);
      }
    }
    snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return jsonResponse({ activeDriver: storageMeta.backupEngine, snapshots });
  }

  if (method === 'POST' && path === '/api/storage/backups') {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const body = await readJsonBody<{ driver?: string }>(request);
    const storageMeta = resolveEdgeStorageConfig(env, store);
    const requested = body.driver
      ? normalizeBackupDriverSelection(body.driver)
      : storageMeta.backupEngine;

    const createdAt = new Date().toISOString();
    const stamp = createdAt.replace(/[:.]/g, '-');
    const key = `lensastudio-backup-${stamp}.lsbk.json`;
    const snapshot = {
      schemaVersion: '2.0',
      appName: 'LensaStudio',
      createdAt,
      createdBy: actor?.email || actor?.uid || 'edge-admin',
      counts: {
        merchants: store.merchants.length,
        packages: store.packages.length,
        portfolioItems: store.portfolioItems.length,
        bookings: store.bookings.length,
        payments: store.payments.length,
        reviews: store.reviews.length,
        notificationsLog: store.notificationsLog.length,
      },
      platformSettings: store.platformSettings,
      merchants: store.merchants,
      packages: store.packages,
      portfolioItems: store.portfolioItems,
      bookings: store.bookings,
      payments: store.payments,
      reviews: store.reviews,
      notificationsLog: store.notificationsLog,
    };

    const envelopeStr = await encryptJsonEdge(snapshot, getEdgeBackupSecret(env));
    const rawText = JSON.stringify(
      {
        format: 'lensastudio-encrypted-backup-v1',
        createdAt,
        createdBy: actor?.email || actor?.uid || 'edge-admin',
        counts: snapshot.counts,
        envelope: JSON.parse(envelopeStr),
      },
      null,
      2
    );
    const bytes = new TextEncoder().encode(rawText);

    let driverUsed: ActiveBackupEngine = storageMeta.backupEngine;
    if (env.R2_BUCKET && (requested !== 's3_minio' || !hasEdgeS3Credentials(env, store))) {
      await env.R2_BUCKET.put(`backups/${key}`, bytes, {
        httpMetadata: { contentType: 'application/json', cacheControl: 'private, no-store' },
        customMetadata: { createdBy: actor?.email || actor?.uid || 'edge-admin' },
      });
      driverUsed = 'cloudflare_r2';
    } else if (hasEdgeS3Credentials(env, store)) {
      let parsedStorage: Record<string, any> = {};
      try {
        parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
      } catch {
        parsedStorage = {};
      }
      const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
      const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
      const objectUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/backups/${encodeURIComponent(key)}`;
      const headers = await signAwsSigV4Headers({
        method: 'PUT',
        url: objectUrl,
        region: String(env.S3_REGION || 'auto'),
        accessKeyId: String(env.S3_ACCESS_KEY_ID),
        secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
        payload: bytes,
        contentType: 'application/json',
      });
      const putRes = await fetch(objectUrl, { method: 'PUT', headers, body: bytes });
      if (!putRes.ok) {
        return jsonResponse({ error: `S3/R2 backup upload failed (${putRes.status})` }, 502);
      }
      driverUsed = endpoint.hostname.includes('r2.cloudflarestorage.com') ? 'cloudflare_r2' : 's3_minio';
    } else {
      driverUsed = 'cloudflare_r2';
    }

    const meta: BackupSnapshotMeta = {
      key,
      driver: driverUsed,
      filename: key,
      size: bytes.byteLength,
      encrypted: true,
      createdBy: actor?.email || actor?.uid || 'edge-admin',
      createdAt,
      counts: snapshot.counts,
    };
    memoryBackupObjects.set(key, { meta, rawText });
    appendEdgeAudit(store, actor, 'EDGE_MULTI_DRIVER_BACKUP_CREATED', 'backup_snapshot', key, {
      driver: driverUsed,
      size: bytes.byteLength,
    });
    return jsonResponse({ snapshot: meta }, 201);
  }

  const backupActionMatch = path.match(/^\/api\/storage\/backups\/([^/]+)\/(download|restore)$/);
  if (backupActionMatch && (method === 'GET' || method === 'POST')) {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const key = sanitizeStorageKey(decodeURIComponent(backupActionMatch[1]));
    const action = backupActionMatch[2];
    let rawText: string | null = null;
    if (env.R2_BUCKET) {
      const obj = await env.R2_BUCKET.get(`backups/${key}`);
      if (obj) rawText = await obj.text();
    }
    if (!rawText && hasEdgeS3Credentials(env, store)) {
      let parsedStorage: Record<string, any> = {};
      try {
        parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
      } catch {
        parsedStorage = {};
      }
      const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
      const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
      const objectUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/backups/${encodeURIComponent(key)}`;
      const headers = await signAwsSigV4Headers({
        method: 'GET',
        url: objectUrl,
        region: String(env.S3_REGION || 'auto'),
        accessKeyId: String(env.S3_ACCESS_KEY_ID),
        secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
      });
      const s3Res = await fetch(objectUrl, { headers });
      if (s3Res.ok) rawText = await s3Res.text();
    }
    if (!rawText && memoryBackupObjects.has(key)) {
      rawText = memoryBackupObjects.get(key)!.rawText;
    }
    if (!rawText) return jsonResponse({ error: 'Backup snapshot not found.' }, 404);

    const wrapper = JSON.parse(rawText);
    const decrypted = wrapper?.envelope
      ? await decryptJsonEdge<Record<string, any>>(
          JSON.stringify(wrapper.envelope),
          getEdgeBackupSecret(env)
        )
      : wrapper?.schemaVersion
        ? wrapper
        : null;
    if (!decrypted) {
      return jsonResponse(
        { error: 'Unable to decrypt backup snapshot. Verify BACKUP_ENCRYPTION_KEY matches.' },
        400
      );
    }

    if (action === 'download' && method === 'GET') {
      return jsonResponse({ fileName: key, snapshot: decrypted });
    }
    if (action === 'restore' && method === 'POST') {
      if (Array.isArray(decrypted.merchants) && decrypted.merchants.length > 0) {
        store.merchants = decrypted.merchants;
      }
      if (Array.isArray(decrypted.packages) && decrypted.packages.length > 0) {
        store.packages = decrypted.packages;
      }
      if (Array.isArray(decrypted.portfolioItems) && decrypted.portfolioItems.length > 0) {
        store.portfolioItems = decrypted.portfolioItems;
      }
      if (Array.isArray(decrypted.bookings)) store.bookings = decrypted.bookings;
      if (Array.isArray(decrypted.payments)) store.payments = decrypted.payments;
      if (Array.isArray(decrypted.reviews)) store.reviews = decrypted.reviews;
      if (Array.isArray(decrypted.notificationsLog)) {
        store.notificationsLog = decrypted.notificationsLog;
      }
      if (decrypted.platformSettings) {
        store.platformSettings = {
          ...store.platformSettings,
          ...decrypted.platformSettings,
          updatedBy: 'backup-restore',
        };
      }
      appendEdgeAudit(store, actor, 'EDGE_MULTI_DRIVER_BACKUP_RESTORED', 'backup_snapshot', key);
      return jsonResponse({
        fileName: key,
        restored: true,
        counts: {
          merchants: store.merchants.length,
          packages: store.packages.length,
          portfolioItems: store.portfolioItems.length,
          bookings: store.bookings.length,
          payments: store.payments.length,
          reviews: store.reviews.length,
        },
      });
    }
  }

  const backupDelMatch = path.match(/^\/api\/storage\/backups\/([^/]+)$/);
  if (method === 'DELETE' && backupDelMatch) {
    const adminErr = assertEdgeAdmin();
    if (adminErr) return adminErr;
    const key = sanitizeStorageKey(decodeURIComponent(backupDelMatch[1]));
    if (env.R2_BUCKET) {
      await env.R2_BUCKET.delete(`backups/${key}`);
    }
    if (hasEdgeS3Credentials(env, store)) {
      try {
        let parsedStorage: Record<string, any> = {};
        try {
          parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
        } catch {
          parsedStorage = {};
        }
        const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
        const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
        const objectUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/backups/${encodeURIComponent(key)}`;
        const headers = await signAwsSigV4Headers({
          method: 'DELETE',
          url: objectUrl,
          region: String(env.S3_REGION || 'auto'),
          accessKeyId: String(env.S3_ACCESS_KEY_ID),
          secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
        });
        await fetch(objectUrl, { method: 'DELETE', headers });
      } catch {
        // ignore S3 delete failure
      }
    }
    memoryBackupObjects.delete(key);
    return jsonResponse({ deleted: true, key });
  }

  const cdnMediaMatch = path.match(/^\/api\/cdn\/media\/([^/]+)$/);
  if (method === 'GET' && cdnMediaMatch) {
    const key = sanitizeStorageKey(decodeURIComponent(cdnMediaMatch[1]));
    if (key.startsWith('kyc-priv-')) {
      return jsonResponse(
        { error: 'Private KYC attachments cannot be accessed over public CDN.' },
        403
      );
    }
    if (env.DB) {
      const d1Obj = (await d1ListStorageObjects(env.DB)).find((item) => item.key === key);
      if (d1Obj?.visibility === 'private') {
        return jsonResponse(
          { error: 'Private KYC attachments cannot be accessed over public CDN.' },
          403
        );
      }
    } else if (memoryStorageObjects.get(key)?.meta.visibility === 'private') {
      return jsonResponse(
        { error: 'Private KYC attachments cannot be accessed over public CDN.' },
        403
      );
    }
    try {
      const cache = (caches as any)?.default;
      if (cache) {
        const hit = await cache.match(request);
        if (hit) return hit;
      }
    } catch {
      // ignore if caches API unavailable
    }

    let response: Response | null = null;
    if (env.R2_BUCKET) {
      const obj = await env.R2_BUCKET.get(key);
      if (obj) {
        if (obj.customMetadata?.visibility === 'private') {
          return jsonResponse(
            { error: 'Private KYC attachments cannot be accessed over public CDN.' },
            403
          );
        }
        const buf = await obj.arrayBuffer();
        response = new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }
    } else if (hasEdgeS3Credentials(env, store)) {
      let parsedStorage: Record<string, any> = {};
      try {
        parsedStorage = JSON.parse(store.platformSettings.storageConfigJson || '{}');
      } catch {
        parsedStorage = {};
      }
      const endpoint = assertSafeOutboundUrl(String(env.S3_ENDPOINT || parsedStorage.s3Endpoint));
      const bucket = String(env.S3_BUCKET || parsedStorage.s3Bucket);
      const objectUrl = `${endpoint.toString().replace(/\/+$/, '')}/${encodeURIComponent(bucket)}/${encodeURIComponent(key)}`;
      const headers = await signAwsSigV4Headers({
        method: 'GET',
        url: objectUrl,
        region: String(env.S3_REGION || 'auto'),
        accessKeyId: String(env.S3_ACCESS_KEY_ID),
        secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
      });
      const s3Res = await fetch(objectUrl, { headers });
      if (s3Res.ok) {
        const buf = await s3Res.arrayBuffer();
        response = new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': s3Res.headers.get('content-type') || 'application/octet-stream',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }
    } else if (memoryStorageObjects.has(key)) {
      const mem = memoryStorageObjects.get(key)!;
      const copy = new Uint8Array(mem.bytes.byteLength);
      copy.set(mem.bytes);
      response = new Response(copy.buffer, {
        status: 200,
        headers: {
          'Content-Type': mem.meta.contentType || 'application/octet-stream',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      });
    }

    if (!response) {
      return jsonResponse({ error: 'Media asset not found.' }, 404);
    }

    try {
      const cache = (caches as any)?.default;
      if (cache) {
        await cache.put(request, response.clone());
      }
    } catch {
      // ignore cache errors in tests
    }
    return response;
  }

  // 11. Support Tickets
  if (method === 'GET' && path === '/api/tickets') {
    const code = (url.searchParams.get('ticketCode') || '').trim().toLowerCase();
    const withMessages = store.supportTickets.map((t) => ({
      ...t,
      messages: store.ticketMessages.filter((m) => m.ticketId === t.id),
    }));
    const filtered = code
      ? withMessages.filter((t) => t.ticketCode.toLowerCase().includes(code))
      : withMessages;
    return jsonResponse({ tickets: filtered });
  }

  if (method === 'POST' && path === '/api/tickets') {
    const body = await readJsonBody<Record<string, any>>(request);
    const subject = String(body.subject || '').trim();
    const initialMessage = String(body.message || '').trim();
    const requesterEmail = String(body.requesterEmail || actor?.email || '').trim();
    if (!subject || !initialMessage || !requesterEmail) {
      return jsonResponse(
        { error: 'Subject, initial message, and requester email are required.' },
        400
      );
    }
    const now = new Date().toISOString();
    const nextTicketId = store.supportTickets.length
      ? Math.max(...store.supportTickets.map((t) => t.id)) + 1
      : 1;
    const ticket = {
      id: nextTicketId,
      ticketCode: `TKT-EDGE-${100 + nextTicketId}`,
      merchantId: body.merchantId ? Number(body.merchantId) : null,
      bookingCode: String(body.bookingCode || '').trim(),
      requesterUid: actor?.uid || `guest-${Date.now()}`,
      requesterName: actor?.fullName || String(body.requesterName || 'Customer'),
      requesterEmail,
      subject,
      category: String(body.category || 'general'),
      priority: String(body.priority || 'normal'),
      status: 'open',
      createdAt: now,
      updatedAt: now,
    };
    const msg = {
      id: store.ticketMessages.length
        ? Math.max(...store.ticketMessages.map((m) => m.id)) + 1
        : 1,
      ticketId: ticket.id,
      senderUid: ticket.requesterUid,
      senderName: ticket.requesterName,
      senderRole: actor?.role || 'customer',
      message: initialMessage,
      createdAt: now,
    };
    store.supportTickets.unshift(ticket as any);
    store.ticketMessages.push(msg as any);
    return jsonResponse({ ticket: { ...ticket, messages: [msg] } }, 201);
  }

  const ticketMsgMatch = path.match(/^\/api\/tickets\/(\d+)\/messages$/);
  if (method === 'POST' && ticketMsgMatch) {
    const ticketId = Number(ticketMsgMatch[1]);
    const ticket = store.supportTickets.find((t) => t.id === ticketId);
    if (!ticket) return jsonResponse({ error: 'Support ticket not found.' }, 404);
    const body = await readJsonBody<{ message?: string; senderName?: string }>(request);
    const text = String(body.message || '').trim();
    if (!text) return jsonResponse({ error: 'Message required' }, 400);
    const now = new Date().toISOString();
    const added = {
      id: store.ticketMessages.length
        ? Math.max(...store.ticketMessages.map((m) => m.id)) + 1
        : 1,
      ticketId,
      senderUid: actor?.uid || `guest-${Date.now()}`,
      senderName: actor?.fullName || String(body.senderName || 'Guest User'),
      senderRole: actor?.role || 'customer',
      message: text,
      createdAt: now,
    };
    store.ticketMessages.push(added as any);
    ticket.updatedAt = now;
    return jsonResponse({ message: added }, 201);
  }

  const ticketStatusMatch = path.match(/^\/api\/tickets\/(\d+)\/status$/);
  if (method === 'PATCH' && ticketStatusMatch) {
    const denied = assertEdgeCapability(
      (caps, role) => caps.canOperateBookings || caps.canManageBusinessSettings || role === 'staff',
      'Updating support ticket status requires Support Staff, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const ticketId = Number(ticketStatusMatch[1]);
    const ticket = store.supportTickets.find((t) => t.id === ticketId);
    if (!ticket) return jsonResponse({ error: 'Support ticket not found.' }, 404);
    const body = await readJsonBody<{ status?: string }>(request);
    const nextStatus = ['open', 'in_progress', 'resolved', 'closed'].includes(String(body.status))
      ? String(body.status)
      : 'in_progress';
    ticket.status = nextStatus as any;
    ticket.updatedAt = new Date().toISOString();
    return jsonResponse({
      ticket: {
        ...ticket,
        messages: store.ticketMessages.filter((m) => m.ticketId === ticket.id),
      },
    });
  }

  // 12. Blog Posts, Comments, Moderation, Reactions & Ratings
  if (method === 'POST' && path === '/api/blog/posts') {
    const denied = assertEdgeCapability(
      (caps) => caps.canPublishBlog,
      'Publishing blog articles requires Editor, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const body = await readJsonBody<Record<string, any>>(request);
    const title = String(body.title || '').trim();
    if (!title) return jsonResponse({ error: 'Article title is required.' }, 400);
    const nextId = store.blogPosts.length ? Math.max(...store.blogPosts.map((p) => p.id)) + 1 : 1;
    const now = new Date().toISOString();
    const post = {
      id: nextId,
      merchantId: body.merchantId ? Number(body.merchantId) : null,
      slug:
        String(body.slug || title)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || `post-${nextId}`,
      title,
      excerpt: String(body.excerpt || title).slice(0, 220),
      content: String(body.content || ''),
      coverUrl: String(body.coverUrl || '/src/assets/images/hero_editorial_studio_1795157744580.jpg'),
      category: String(body.category || 'Studio News') as any,
      authorUid: actor!.uid,
      authorName: actor!.fullName,
      authorRole: actor!.role,
      status: body.status === 'draft' ? ('draft' as const) : ('published' as const),
      publishedAt: now,
      createdAt: now,
    };
    store.blogPosts.unshift(post);
    return jsonResponse({ post }, 201);
  }

  const blogPatchMatch = path.match(/^\/api\/blog\/posts\/(\d+)$/);
  if (method === 'PATCH' && blogPatchMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canPublishBlog,
      'Updating blog articles requires Editor, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const id = Number(blogPatchMatch[1]);
    const post = store.blogPosts.find((p) => p.id === id);
    if (!post) return jsonResponse({ error: 'Article not found' }, 404);
    const body = await readJsonBody<{ status?: string }>(request);
    post.status = body.status === 'draft' ? 'draft' : 'published';
    return jsonResponse({ post });
  }

  const blogReactMatch = path.match(/^\/api\/blog\/posts\/(\d+)\/react$/);
  if (method === 'POST' && blogReactMatch) {
    const postId = Number(blogReactMatch[1]);
    const body = await readJsonBody<{ reactionType?: string; clientKey?: string }>(request);
    const reactionType = ['like', 'helpful', 'clap'].includes(String(body.reactionType))
      ? String(body.reactionType)
      : 'like';
    const actorUid = actor?.uid || body.clientKey || 'edge-reader';
    const existingIdx = store.blogReactions.findIndex(
      (r) => r.postId === postId && r.actorUid === actorUid && r.reactionType === reactionType
    );
    if (existingIdx >= 0) {
      store.blogReactions.splice(existingIdx, 1);
      return jsonResponse({ active: false });
    }
    store.blogReactions.push({
      id: store.blogReactions.length
        ? Math.max(...store.blogReactions.map((r) => r.id)) + 1
        : 1,
      postId,
      actorUid,
      reactionType: reactionType as any,
      createdAt: new Date().toISOString(),
    });
    return jsonResponse({ active: true });
  }

  const blogRateMatch = path.match(/^\/api\/blog\/posts\/(\d+)\/rate$/);
  if (method === 'POST' && blogRateMatch) {
    const postId = Number(blogRateMatch[1]);
    const body = await readJsonBody<{ rating?: number; actorName?: string; clientKey?: string }>(
      request
    );
    const stars = Math.min(5, Math.max(1, Number(body.rating || 5)));
    const actorUid = actor?.uid || body.clientKey || 'edge-rater';
    const existing = store.blogRatings.find((r) => r.postId === postId && r.actorUid === actorUid);
    if (existing) {
      existing.rating = stars;
      return jsonResponse({ rating: existing });
    }
    const created = {
      id: store.blogRatings.length
        ? Math.max(...store.blogRatings.map((r) => r.id)) + 1
        : 1,
      postId,
      actorUid,
      actorName: actor?.fullName || String(body.actorName || 'Public Reader'),
      rating: stars,
      createdAt: new Date().toISOString(),
    };
    store.blogRatings.push(created);
    return jsonResponse({ rating: created });
  }

  const blogCommentMatch = path.match(/^\/api\/blog\/posts\/(\d+)\/comments$/);
  if (method === 'POST' && blogCommentMatch) {
    const postId = Number(blogCommentMatch[1]);
    const body = await readJsonBody<{
      content?: string;
      parentId?: number;
      authorName?: string;
      authorEmail?: string;
    }>(request);
    const content = String(body.content || '').trim();
    if (!content) return jsonResponse({ error: 'Comment text cannot be empty.' }, 400);
    const comment = {
      id: store.blogComments.length
        ? Math.max(...store.blogComments.map((c) => c.id)) + 1
        : 1,
      postId,
      parentId: body.parentId ? Number(body.parentId) : null,
      authorUid: actor?.uid || `guest-${Date.now()}`,
      authorName: actor?.fullName || String(body.authorName || 'Public Reader'),
      authorEmail: actor?.email || String(body.authorEmail || ''),
      authorRole: actor?.role || 'public',
      content,
      status: 'approved' as const,
      moderatedBy: 'edge',
      createdAt: new Date().toISOString(),
    };
    store.blogComments.push(comment);
    return jsonResponse({ comment, policyApplied: 'instant_publish' }, 201);
  }

  const commentModMatch = path.match(/^\/api\/blog\/comments\/(\d+)\/moderate$/);
  if (method === 'PATCH' && commentModMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canModerateComments,
      'Moderating blog comments requires Moderator, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const id = Number(commentModMatch[1]);
    const c = store.blogComments.find((x) => x.id === id);
    if (!c) return jsonResponse({ error: 'Comment not found' }, 404);
    const body = await readJsonBody<{ status?: string }>(request);
    c.status = body.status === 'rejected' ? 'rejected' : 'approved';
    c.moderatedBy = actor!.email || actor!.role;
    return jsonResponse({ comment: c });
  }

  const commentDelMatch = path.match(/^\/api\/blog\/comments\/(\d+)$/);
  if (method === 'DELETE' && commentDelMatch) {
    const denied = assertEdgeCapability(
      (caps) => caps.canModerateComments,
      'Deleting blog comments requires Moderator, Merchant, or Admin role.'
    );
    if (denied) return denied;
    const id = Number(commentDelMatch[1]);
    store.blogComments = store.blogComments.filter((c) => c.id !== id);
    return jsonResponse({ deleted: true, id });
  }

  // 13. AI Endpoints (Governance Kill Switches + Honest Gemini 4 Hydrogen Errors)
  const resolveEdgeAiEffective = (merchantId?: number | null): AiFeatureConfig => {
    const cfg = parseAiConfig(store.platformSettings.aiConfigJson);
    if (merchantId && cfg.tenantOverrides && typeof cfg.tenantOverrides[String(merchantId)] === 'boolean') {
      if (!cfg.tenantOverrides[String(merchantId)]) {
        return {
          ...cfg,
          globalAiEnabled: false,
          conciergeEnabled: false,
          moodboardEnabled: false,
          gemmaFaqBotEnabled: false,
          venueAiEnabled: false,
        };
      }
    }
    return cfg;
  };

  if (method === 'POST' && path === '/api/ai/gemma-faq') {
    const body = await readJsonBody<{ question?: string; language?: string; merchantId?: number }>(request);
    const aiCfg = resolveEdgeAiEffective(body.merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.gemmaFaqBotEnabled) {
      return jsonResponse(
        { error: 'FAQ AI Assistant is currently disabled by administrator.', aiDisabled: true },
        403
      );
    }
    const question = String(body.question || '').trim();
    if (!question) return jsonResponse({ error: 'Question is required' }, 400);
    const lang = body.language === 'en' ? 'en' : 'id';
    try {
      const answer = await handleEdgeAiText(
        env,
        question,
        lang,
        'You are the concise FAQ Assistant for LensaStudio photography booking SaaS.'
      );
      return jsonResponse(answer);
    } catch (err: any) {
      return jsonResponse(
        { error: err?.message || 'AI FAQ assistant unavailable.' },
        err?.status || 503
      );
    }
  }

  if (method === 'POST' && path === '/api/ai/chat') {
    const body = await readJsonBody<{ message?: string; language?: string; merchantId?: number }>(request);
    const aiCfg = resolveEdgeAiEffective(body.merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.conciergeEnabled) {
      return jsonResponse(
        { error: 'AI Concierge feature is currently disabled by administrator.', aiDisabled: true },
        403
      );
    }
    const message = String(body.message || '').trim();
    if (!message) return jsonResponse({ error: 'Message is required' }, 400);
    const lang = body.language === 'en' ? 'en' : 'id';
    try {
      const answer = await handleEdgeAiText(
        env,
        message,
        lang,
        'You are LensaStudio AI Photography Concierge. Give practical shooting & studio package advice.'
      );
      return jsonResponse({ ...answer, sources: [] });
    } catch (err: any) {
      return jsonResponse(
        { error: err?.message || 'AI Concierge unavailable.' },
        err?.status || 503
      );
    }
  }

  if (method === 'POST' && path === '/api/ai/venue-search') {
    const body = await readJsonBody<{ query?: string; merchantId?: number }>(request);
    const aiCfg = resolveEdgeAiEffective(body.merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.venueAiEnabled) {
      return jsonResponse(
        { error: 'AI Venue Scout is currently disabled by administrator.', aiDisabled: true },
        403
      );
    }
    const venues = store.merchants.map((m) => ({
      name: `${m.studioName} — ${m.city}`,
      address: m.address,
      latitude: m.latitude,
      longitude: m.longitude,
    }));
    return jsonResponse({
      text: `Studio & venue suggestions matching "${String(body.query || 'studio')}": ${venues.map((v) => v.name).join(', ')}.`,
      places: venues,
    });
  }

  if (method === 'POST' && path === '/api/ai/moodboard') {
    const body = await readJsonBody<{ merchantId?: number }>(request);
    const aiCfg = resolveEdgeAiEffective(body.merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.moodboardEnabled) {
      return jsonResponse(
        { error: 'AI Moodboard Generator is currently disabled by administrator.', aiDisabled: true },
        403
      );
    }
    return jsonResponse(
      {
        error:
          'AI Moodboard image generation requires a Node backend with GEMINI_API_KEY (billing enabled). Configure ORIGIN_URL in Cloudflare Worker Variables/Secrets to enable image synthesis.',
      },
      501
    );
  }

  // 14. Public REST API v1 Read-Only (X-API-Key SHA-256 + Scope Parity with Node api-v1.ts)
  if (method === 'GET' && path === '/api/v1/openapi.json') {
    return jsonResponse({
      openapi: '3.0.3',
      info: {
        title: 'LensaStudio Public REST API v1',
        version: '1.0.0',
        description:
          'Read-only programmatic API for external booking widgets, headless storefronts, and mobile apps.',
      },
      servers: [{ url: '/api/v1' }],
      security: [{ ApiKeyAuth: [] }],
      components: {
        securitySchemes: {
          ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        },
      },
      paths: {
        '/studios': { get: { summary: 'List active photography studios & merchants' } },
        '/packages': { get: { summary: 'List session packages with transparent pricing' } },
        '/portfolio': { get: { summary: 'List curated portfolio gallery items with EXIF metadata' } },
        '/blog': { get: { summary: 'List published photography journal & news articles' } },
      },
    });
  }

  if (method === 'GET' && path.startsWith('/api/v1/')) {
    const verifyV1Scope = async (requiredScope: string): Promise<Response | null> => {
      const rawKey = (
        request.headers.get('x-api-key') ||
        (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
      ).trim();
      if (!rawKey) {
        return jsonResponse(
          { error: 'Missing API Key. Supply header X-API-Key: <your_key>.' },
          401
        );
      }
      const keyHash = await sha256HexEdge(rawKey);
      const matched = store.apiKeys.find((k) => !k.revoked && k.keyHash === keyHash);
      if (!matched) {
        return jsonResponse({ error: 'Invalid or revoked API Key.' }, 401);
      }
      if (!matched.scopes.includes(requiredScope) && !matched.scopes.includes('*')) {
        return jsonResponse(
          { error: `API key lacks required scope "${requiredScope}".` },
          403
        );
      }
      matched.lastUsedAt = new Date().toISOString();
      return null;
    };

    if (path === '/api/v1/studios') {
      const authErr = await verifyV1Scope('read:studios');
      if (authErr) return authErr;
      const safeMerchants = store.merchants.map((m) => ({
        id: m.id,
        slug: m.slug,
        studioName: m.studioName,
        tagline: m.tagline,
        city: m.city,
        address: m.address,
        ratingAvg: m.ratingAvg,
        reviewCount: m.reviewCount,
        avatarUrl: m.avatarUrl,
        coverUrl: m.coverUrl,
      }));
      return jsonResponse({ version: 'v1', count: safeMerchants.length, data: safeMerchants });
    }
    if (path === '/api/v1/packages') {
      const authErr = await verifyV1Scope('read:packages');
      if (authErr) return authErr;
      return jsonResponse({ version: 'v1', count: store.packages.length, data: store.packages });
    }
    if (path === '/api/v1/portfolio') {
      const authErr = await verifyV1Scope('read:portfolio');
      if (authErr) return authErr;
      return jsonResponse({
        version: 'v1',
        count: store.portfolioItems.length,
        data: store.portfolioItems,
      });
    }
    if (path === '/api/v1/blog') {
      const authErr = await verifyV1Scope('read:blog');
      if (authErr) return authErr;
      const published = store.blogPosts.filter((p) => p.status === 'published');
      return jsonResponse({ version: 'v1', count: published.length, data: published });
    }
  }

  return jsonResponse(
    {
      error: `Endpoint ${method} ${path} requires a full Node backend origin. Add ORIGIN_URL or bind Cloudflare D1 in wrangler.toml for persistent Production features.`,
      edgeFallback: true,
    },
    404
  );
}

async function handleEdgeApi(request: Request, env: Env, url: URL): Promise<Response> {
  const preDbCfg = resolveEdgeDbConfig(env);
  const preAutoSeed =
    normalizeEdgeMode(env.APP_ENV || lensastudioConfig?.deployment?.defaultMode || 'demo') !==
    'production';

  const d1Store = preDbCfg.useD1
    ? await hydrateEdgeStoreFromD1(env.DB!, preAutoSeed)
    : null;
  let store = d1Store || getMemoryEdgeStore();
  const effectiveDbCfg = resolveEdgeDbConfig(env, store);
  const useD1 = effectiveDbCfg.useD1;
  if (!useD1 && d1Store) {
    const memStore = getMemoryEdgeStore();
    memStore.platformSettings.dbEndpointsJson = d1Store.platformSettings.dbEndpointsJson;
    store = memStore;
  }
  const lastCronSweepAt = useD1 ? await d1GetKvMeta(env.DB!, 'lastCronSweepAt') : null;
  const policy = getEdgeEnvironmentPolicy(env, store);
  const { user: actor, created: actorCreated, demoBlocked } = await resolveEdgeActor(
    request,
    store,
    env,
    policy
  );
  if (demoBlocked) {
    return jsonResponse(
      {
        error: `Demo session tokens are disabled in ${policy.mode} mode. Please sign in with Google SSO.`,
      },
      403
    );
  }

  const response = await routeEdgeApi(
    request,
    env,
    url,
    store,
    actor,
    policy,
    lastCronSweepAt
  );

  const method = request.method.toUpperCase();
  const isMutation = method !== 'GET' && method !== 'HEAD';
  const postDbCfg = resolveEdgeDbConfig(env, store);
  if (edgeStore && store !== edgeStore) {
    edgeStore.platformSettings.dbEndpointsJson = store.platformSettings.dbEndpointsJson;
  }
  if (useD1 && ((isMutation && response.status < 500) || actorCreated)) {
    await persistEdgeStoreToD1(env.DB!, store);
  } else if (!useD1 && env.DB && isMutation && response.status < 500 && postDbCfg.useD1) {
    await env.DB.prepare('UPDATE platform_settings SET db_endpoints_json = ? WHERE id = 1')
      .bind(store.platformSettings.dbEndpointsJson)
      .run();
  }

  return response;
}

async function runEdgeScheduledSweep(env: Env): Promise<{ checkedPending: number; sweptAt: string }> {
  const sweptAt = new Date().toISOString();
  const dbCfg = resolveEdgeDbConfig(env);
  const useD1 = dbCfg.useD1;
  const store = useD1
    ? await hydrateEdgeStoreFromD1(
        env.DB!,
        normalizeEdgeMode(env.APP_ENV || lensastudioConfig?.deployment?.defaultMode || 'demo') !==
          'production'
      )
    : getMemoryEdgeStore();

  const pendingBookings = store.bookings.filter((b) => b.status === 'pending_payment');
  for (const booking of pendingBookings.slice(0, 10)) {
    store.notificationsLog.unshift({
      id: store.notificationsLog.length
        ? Math.max(...store.notificationsLog.map((n) => n.id)) + 1
        : 1,
      bookingId: booking.id,
      channel: 'whatsapp',
      recipient: booking.customerWhatsapp || booking.customerEmail,
      templateKey: 'cron_qris_payment_reminder',
      messagePreview: `[Cron Sweep] Reminder pembayaran QRIS untuk ${booking.bookingCode} (${booking.venueName})`,
      status: 'sent',
      sentAt: sweptAt,
    });
  }

  if (useD1) {
    await d1SetKvMeta(env.DB!, 'lastCronSweepAt', sweptAt);
    await persistEdgeStoreToD1(env.DB!, store);
  }

  return { checkedPending: pendingBookings.length, sweptAt };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const isApiOrSeo =
      url.pathname.startsWith('/api/') ||
      url.pathname === '/sitemap.xml' ||
      url.pathname === '/robots.txt';

    if (isApiOrSeo && env.ORIGIN_URL) {
      try {
        const target = new URL(url.pathname + url.search, env.ORIGIN_URL);
        const upstreamRes = await fetch(new Request(target.toString(), request));
        if (!upstreamRes.ok && upstreamRes.status >= 500) {
          const text = await upstreamRes.text().catch(() => '');
          return jsonResponse(
            {
              error: text || `Upstream origin returned HTTP ${upstreamRes.status}`,
            },
            upstreamRes.status
          );
        }
        return upstreamRes;
      } catch (err: any) {
        return jsonResponse(
          {
            error: `Upstream ORIGIN_URL unreachable: ${err?.message || 'connection error'}`,
          },
          502
        );
      }
    }

    if (url.pathname.startsWith('/api/')) {
      return handleEdgeApi(request, env, url);
    }

    if (url.pathname === '/robots.txt') {
      return new Response(
        `User-agent: *\nAllow: /\nSitemap: ${url.origin}/sitemap.xml\n`,
        { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
      );
    }

    if (url.pathname === '/sitemap.xml') {
      const dbCfg = resolveEdgeDbConfig(env);
      const useD1 = dbCfg.useD1;
      const store = useD1
        ? await hydrateEdgeStoreFromD1(env.DB!, true)
        : getMemoryEdgeStore();
      const staticRoutes = [
        '/',
        '/studios',
        '/portfolio',
        '/packages',
        '/blog',
        '/concierge',
        '/support',
        '/api-docs',
      ];
      const blogRoutes = store.blogPosts
        .filter((p) => p.status === 'published')
        .map((p) => `/blog/${encodeURIComponent(p.slug)}`);
      const escapeXmlEdge = (raw: string) =>
        raw
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      const urls = [...staticRoutes, ...blogRoutes]
        .map((r) => `<url><loc>${escapeXmlEdge(`${url.origin}${r}`)}</loc></url>`)
        .join('');
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`,
        { status: 200, headers: { 'Content-Type': 'application/xml; charset=utf-8' } }
      );
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('LensaStudio Cloudflare Worker Ready', { status: 200 });
  },

  async scheduled(_controller: unknown, env: Env, ctx?: { waitUntil: (p: Promise<unknown>) => void }) {
    const job = runEdgeScheduledSweep(env);
    if (ctx?.waitUntil) {
      ctx.waitUntil(job);
    } else {
      await job;
    }
  },
};
