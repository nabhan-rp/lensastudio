import crypto from 'crypto';
import express from 'express';
import QRCode from 'qrcode';
import { optionalAuth, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import {
  SlotConflictError,
  StrictSqlUnavailableError,
  addSupportTicketMessage,
  appendAuditLog,
  confirmPaymentAndNotify,
  createBlogComment,
  createBlogPost,
  createBookingWithPayment,
  createCustomerReview,
  createKycSubmission,
  createMerchantRecord,
  createPackageItem,
  createPortfolioEntry,
  createPublicApiKeyRecord,
  createSupportTicket,
  createTenantDomain,
  deleteBlogComment,
  deleteTenantDomain,
  findPaymentByOrderOrRef,
  getActiveEnvironmentPolicy,
  getBlogPostById,
  getBootstrapData,
  getKycSubmissionById,
  getPaymentAndBookingById,
  getPlatformSettingsRecord,
  getRawApiKeysList,
  getRawStorageConfigJson,
  getTenantDomainById,
  getUserByUid,
  listKycSubmissions,
  listPendingQrisPayments,
  listSupportTickets,
  listTenantDomains,
  listUsers,
  logNotification,
  moderateBlogComment,
  parseAiFeatureConfig,
  resolveTenantByDomain,
  restoreFullSnapshot,
  revokePublicApiKeyRecord,
  saveTenantDomainDiagnostics,
  toggleBlogReaction,
  updateAppEnvironmentMode,
  updateBlogPostStatus,
  updateBookingStatusAndDelivery,
  updateKycSubmissionStatus,
  updatePendingPaymentQris,
  updatePlatformSettings,
  updateSupportTicketStatus,
  updateUserRole,
  updateUserTwoFactor,
  upsertBlogRating,
  upsertUserSession,
} from '../db/repository.ts';
import { generateDynamicQrisPayload } from '../lib/qris.ts';
import {
  attachGlobalPaymentsSseStream,
  attachPaymentSseStream,
  getQrisConfig,
  listPaymentVerificationLogs,
  pollPaymentStatusFromProvider,
  settlePaymentAndBroadcast,
  verifyMidtransSignature,
} from './qris-verifier.ts';
import {
  buildWhatsappBridgeArtifacts,
  dispatchWhatsappMessage,
  parseWhatsappGatewayConfig,
  probeWhatsappGatewayNode,
  renderWhatsappTemplate,
} from './whatsapp-gateway.ts';
import {
  buildSequentialInvoiceNumber,
  buildWhmcsInvoiceRecord,
  generateAccountingCsv,
  generateBatchInvoicesZipBuffer,
  generateBatchMergedPdfBuffer,
  generateSingleInvoicePdfBuffer,
} from './invoice-pdf.ts';
import {
  parsePaymentReminderSchedule,
  runPaymentRemindersSweep,
} from './payment-reminders.ts';
import {
  PLAN_TIER_PRESETS,
  computeMonthlyMerchantUsage,
  generateUsageInvoicesForMonth,
  parseMerchantBillingConfig,
  saveMerchantBillingConfig,
} from './merchant-billing.ts';
import { generateBulkAccountingZip } from './bulk-export.ts';
import {
  VALID_ENV_MODES,
  getBootAppEnv,
  isAppEnvLocked,
  resolveEnvironmentPolicy,
} from '../lib/env-policy.ts';
import type {
  AppEnvironmentMode,
  BlogCommentPolicy,
  InvoiceTaxMode,
  KycProviderId,
  StaffDepartment,
  UserRole,
} from '../types/platform.ts';
import {
  ALL_STAFF_DEPARTMENTS,
  ALL_USER_ROLES,
  getRoleCapabilities,
  type RbacCapabilities,
} from '../lib/rbac.ts';
import {
  generateCaddyfileConfig,
  generateNginxVirtualHostConfig,
  getExpectedAAAARecord,
  getExpectedARecord,
  getExpectedCnameTarget,
  normalizeCustomDomain,
  runFullDomainDiagnostics,
  validateCustomDomainHostname,
} from '../lib/domain-checker.ts';
import {
  dispatchExternalKycVerification,
  listKycProvidersWithStatus,
  maskIdNumber,
  parseBlogGovernanceConfig,
  parseKycGovernanceConfig,
  resolveEffectiveBlogCommentPolicy,
  resolveEffectiveKycProvider,
} from '../lib/kyc-adapters.ts';
import {
  buildFullBackupSnapshot,
  deleteDriveAppFile,
  fetchDriveBackupSnapshotJson,
  getDriveStorageConfig,
  listDriveBackups,
  listDriveCdnFiles,
  runDriveBackupSnapshot,
  uploadFileToDriveCdn,
} from '../lib/google-drive-service.ts';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from '../lib/totp.ts';
import {
  generateMoodboardImage,
  runGemmaFaqChat,
  runPhotographyChat,
  searchShootVenuesWithMaps,
  SUPPORTED_ASPECT_RATIOS,
  type ChatMode,
  type SupportedAspectRatio,
} from '../lib/gemini-server.ts';
import {
  DEMO_ACCOUNT_PRESETS,
  signDemoSessionToken,
} from '../lib/demo-session.ts';
import {
  buildSecurityAuditReport,
  listDevTelemetryLogs,
} from '../lib/dev-diagnostics.ts';
import {
  createEncryptedCdnVaultRecord,
  extractPublicVaultStatus,
  resolveServerCdnAccessToken,
  sanitizeStorageConfigJsonForClient,
} from '../lib/encrypted-vault.ts';
import {
  normalizeDbDriverSelection,
  sanitizeStorageKey,
  type SystemCapabilities,
} from '../lib/runtime-config.ts';
import {
  deleteNodeBackupSnapshot,
  deleteNodeStorageObject,
  listNodeBackupSnapshots,
  listNodeStorageFiles,
  readLensaConfigFile,
  readNodeBackupSnapshot,
  readNodeStorageObject,
  resolveActiveNodeStorageEngine,
  saveNodeBackupSnapshot,
  uploadToNodeStorage,
} from './storage-driver.ts';
import { apiV1Router } from './api-v1.ts';

export const apiRouter = express.Router();

function createRateLimiter(maxRequests: number, windowMs: number, label: string): express.RequestHandler {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const now = Date.now();
    const clientIp =
      String(req.headers['x-forwarded-for'] || req.ip || 'local')
        .split(',')[0]
        .trim() || 'local';
    const key = `${label}:${clientIp}`;
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      if (buckets.size > 2000) buckets.clear();
      buckets.set(key, entry);
    }
    entry.count += 1;
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - entry.count)));
    if (entry.count > maxRequests) {
      return res.status(429).json({
        error: `Rate limit exceeded for ${label}. Please retry shortly.`,
      });
    }
    return next();
  };
}

apiRouter.use('/ai', createRateLimiter(60, 60_000, 'ai'));
apiRouter.use('/auth/demo-login', createRateLimiter(60, 60_000, 'demo_auth'));
apiRouter.use('/v1', apiV1Router);

async function buildNodeSystemCapabilities(): Promise<SystemCapabilities> {
  const [policy, rawStorageJson, platformRow] = await Promise.all([
    getActiveEnvironmentPolicy(),
    getRawStorageConfigJson().catch(() => '{}'),
    getPlatformSettingsRecord().catch(() => null),
  ]);
  const storageMeta = resolveActiveNodeStorageEngine(rawStorageJson);
  const cfgFile = readLensaConfigFile();

  let dbCfgDriver = '';
  try {
    const parsedDb = platformRow?.dbEndpointsJson ? JSON.parse(platformRow.dbEndpointsJson) : {};
    dbCfgDriver = String(parsedDb.activeDriver || '');
  } catch {
    dbCfgDriver = '';
  }

  const envDbDriver = process.env.DB_DRIVER || '';
  const fileDbDriver = cfgFile.database?.driver || '';
  const configuredDbDriver = normalizeDbDriverSelection(
    envDbDriver || dbCfgDriver || fileDbDriver || 'auto'
  );
  const configSource =
    envDbDriver || process.env.STORAGE_DRIVER
      ? 'env'
      : storageMeta.source !== 'default'
        ? storageMeta.source
        : fileDbDriver || cfgFile.storage?.driver
          ? 'config_file'
          : 'default';

  const hasPostgres = policy.dbDriverActive === 'postgresql';
  const hasS3Credentials = Boolean(
    (process.env.S3_ENDPOINT || '').trim() &&
      (process.env.S3_BUCKET || '').trim() &&
      (process.env.S3_ACCESS_KEY_ID || '').trim() &&
      (process.env.S3_SECRET_ACCESS_KEY || '').trim()
  );
  const hasGoogleDriveVault = Boolean(extractPublicVaultStatus(rawStorageJson).linked);

  return {
    runtime: 'node_express',
    deploymentPosture: hasPostgres ? 'node_postgresql' : 'node_json_fallback',
    configSource,
    configuredDbDriver,
    activeDbEngine: policy.dbDriverActive,
    dbPersistent: hasPostgres,
    canSwitchEnvironmentMode: !policy.envLocked,
    configuredStorageDriver: storageMeta.configured,
    activeStorageEngine: storageMeta.active,
    availableDbDrivers: hasPostgres ? ['postgresql', 'json_fallback'] : ['json_fallback'],
    availableStorageDrivers: [
      ...(hasS3Credentials ? (['cloudflare_r2', 's3_minio'] as const) : []),
      ...(hasGoogleDriveVault ? (['google_drive'] as const) : []),
      'local_disk',
    ],
    bindings: {
      hasOriginUrl: false,
      hasPostgres,
      hasD1: false,
      hasR2: false,
      hasS3Credentials,
      hasGoogleDriveVault,
      hasLocalDisk: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      hasCronTriggers: true,
    },
    cronStatus: {
      supported: true,
      lastSweepAt: new Date().toISOString(),
    },
  };
}

function resolveHttpErrorStatus(error: any, defaultStatus = 500): number {
  if (error instanceof StrictSqlUnavailableError || error?.status === 503) return 503;
  if (error instanceof SlotConflictError || error?.status === 409) return 409;
  if (typeof error?.status === 'number' && error.status >= 400 && error.status < 600) {
    return error.status;
  }
  return defaultStatus;
}

function safeSecretEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a || ''), 'utf-8');
  const bufB = Buffer.from(String(b || ''), 'utf-8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function verifyWebhookSecretOrFailClosed(
  configuredSecret: string,
  incomingSecret: string,
  label: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const expected = configuredSecret.trim();
  if (expected) {
    if (!incomingSecret || !safeSecretEquals(incomingSecret.trim(), expected)) {
      return { ok: false, status: 401, error: `Invalid ${label} webhook secret.` };
    }
    return { ok: true };
  }
  const policy = await getActiveEnvironmentPolicy();
  if (policy.enforceStrictAdminRbac) {
    return {
      ok: false,
      status: 401,
      error: `${label} webhook secret is not configured. Unauthenticated webhooks are rejected in ${policy.mode} mode.`,
    };
  }
  return { ok: true };
}

async function getActorWithCapabilities(req: AuthRequest) {
  const dbUser = await getUserByUid(req.user!.uid);
  const role = (dbUser?.role || 'customer') as UserRole;
  const department = (dbUser?.staffDepartment || '') as StaffDepartment;
  return {
    dbUser,
    role,
    department,
    caps: getRoleCapabilities(role, department),
  };
}

async function assertAdminIfStrict(req: AuthRequest): Promise<void> {
  const { role } = await getActorWithCapabilities(req);
  if (role !== 'super_admin' && role !== 'admin') {
    const err: any = new Error(
      'Forbidden: Super Admin or Business Admin role is required for this action.'
    );
    err.status = 403;
    throw err;
  }
}

async function assertCapability(
  req: AuthRequest,
  check: (caps: RbacCapabilities, role: UserRole, department: StaffDepartment) => boolean,
  deniedMessage: string
) {
  const actor = await getActorWithCapabilities(req);
  if (!check(actor.caps, actor.role, actor.department)) {
    const err: any = new Error(deniedMessage);
    err.status = 403;
    throw err;
  }
  return actor;
}

apiRouter.get('/health', async (_req, res) => {
  try {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const policy = await Promise.race([
      getActiveEnvironmentPolicy(),
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Health policy lookup timeout')), 1500);
      }),
    ]).finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    });
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: policy.mode,
      bootEnv: policy.bootEnv,
      envLocked: policy.envLocked,
      paymentGatewayMode: policy.paymentGatewayMode,
      allowPaymentSimulation: policy.allowPaymentSimulation,
      requireStrictSql: policy.requireStrictSql,
      dbDriverActive: policy.dbDriverActive,
    });
  } catch {
    const fallbackPolicy = resolveEnvironmentPolicy(getBootAppEnv(), 'json_fallback');
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: fallbackPolicy.mode,
      bootEnv: fallbackPolicy.bootEnv,
      envLocked: fallbackPolicy.envLocked,
      paymentGatewayMode: fallbackPolicy.paymentGatewayMode,
      allowPaymentSimulation: fallbackPolicy.allowPaymentSimulation,
      requireStrictSql: fallbackPolicy.requireStrictSql,
      dbDriverActive: fallbackPolicy.dbDriverActive,
    });
  }
});

apiRouter.get('/system/capabilities', async (_req, res) => {
  try {
    const capabilities = await buildNodeSystemCapabilities();
    res.json(capabilities);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to inspect system capabilities',
    });
  }
});

apiRouter.get('/environment', async (_req, res) => {
  try {
    const policy = await getActiveEnvironmentPolicy();
    res.json({ policy });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to read runtime environment policy',
    });
  }
});

apiRouter.patch('/environment', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (isAppEnvLocked()) {
      return res.status(403).json({
        error: 'Runtime environment switching is locked by LOCK_APP_ENV=true.',
      });
    }

    const rawMode = String(req.body?.mode || '').trim().toLowerCase() as AppEnvironmentMode;
    if (!VALID_ENV_MODES.includes(rawMode)) {
      return res.status(400).json({
        error: `Invalid environment mode. Expected one of: ${VALID_ENV_MODES.join(', ')}`,
      });
    }

    await assertAdminIfStrict(req);

    const actorEmail = req.user!.email || req.user!.uid;
    const policy = await updateAppEnvironmentMode(rawMode, actorEmail);

    try {
      await appendAuditLog({
        actorUid: req.user!.uid,
        actorEmail,
        actorRole: 'admin',
        action: 'APP_ENV_MODE_CHANGED',
        resourceType: 'environment',
        resourceId: policy.mode,
        metadata: {
          mode: policy.mode,
          paymentGatewayMode: policy.paymentGatewayMode,
          allowPaymentSimulation: policy.allowPaymentSimulation,
          requireStrictSql: policy.requireStrictSql,
          autoSeedDemoData: policy.autoSeedDemoData,
        },
        ipAddress: req.ip,
      });
    } catch {
      // Best-effort audit log when switching into strict production without PG connected
    }

    res.json({ policy });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update runtime environment mode',
    });
  }
});

apiRouter.get('/bootstrap', optionalAuth, async (req, res) => {
  try {
    const requestedHost = String(req.get('x-forwarded-host') || req.get('host') || '');
    const previewDomainQuery = String(req.query.tenant_domain || '');
    const [data, systemCapabilities] = await Promise.all([
      getBootstrapData({ requestedHost, previewDomainQuery }),
      buildNodeSystemCapabilities().catch(() => undefined),
    ]);
    res.json({
      ...data,
      systemCapabilities,
      environmentPolicy: data.environmentPolicy
        ? {
            ...data.environmentPolicy,
            storageDriverActive: systemCapabilities?.activeStorageEngine,
            configSource: systemCapabilities?.configSource,
          }
        : data.environmentPolicy,
    });
  } catch (error: any) {
    console.error('Bootstrap fetch failed:', error);
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to load platform data',
    });
  }
});

apiRouter.post('/auth/session', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email || `${uid}@users.lensastudio.id`;
    const fullName = req.user!.name || req.body?.fullName || email.split('@')[0];
    const avatarUrl = req.user!.picture || req.body?.avatarUrl || '';

    const user = await upsertUserSession({ uid, email, fullName, avatarUrl });
    await appendAuditLog({
      actorUid: uid,
      actorEmail: email,
      actorRole: user.role,
      action: 'USER_GOOGLE_SSO_SIGNIN',
      resourceType: 'user',
      resourceId: uid,
      ipAddress: req.ip,
    });

    res.json({ user });
  } catch (error: any) {
    console.error('Session sync failed:', error);
    res.status(500).json({ error: error.message || 'Session sync failed' });
  }
});

apiRouter.get('/auth/demo-presets', async (_req, res) => {
  try {
    const policy = await getActiveEnvironmentPolicy();
    const available = policy.mode === 'demo' || policy.mode === 'development';
    res.json({
      available,
      mode: policy.mode,
      presets: available ? DEMO_ACCOUNT_PRESETS : [],
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to read demo presets' });
  }
});

apiRouter.post('/auth/demo-login', async (req, res) => {
  try {
    const policy = await getActiveEnvironmentPolicy();
    if (policy.mode !== 'demo' && policy.mode !== 'development') {
      return res.status(403).json({
        error: `Demo dummy account login is automatically disabled in ${policy.mode} mode.`,
      });
    }
    const presetKey = String(req.body?.presetKey || '').trim();
    const preset = DEMO_ACCOUNT_PRESETS.find((p) => p.key === presetKey);
    if (!preset) {
      return res.status(400).json({ error: 'Unknown demo account presetKey.' });
    }

    await upsertUserSession({
      uid: preset.uid,
      email: preset.email,
      fullName: preset.fullName,
      avatarUrl: '',
    });
    const updatedUser = await updateUserRole(
      preset.uid,
      preset.role,
      preset.staffDepartment,
      preset.assignedMerchantId
    );
    const token = await signDemoSessionToken(preset);

    await appendAuditLog({
      actorUid: preset.uid,
      actorEmail: preset.email,
      actorRole: preset.role,
      action: 'DEMO_DUMMY_ACCOUNT_LOGIN',
      resourceType: 'auth_simulator',
      resourceId: preset.key,
      metadata: { envMode: policy.mode, role: preset.role },
      ipAddress: req.ip,
    });

    res.json({ token, user: updatedUser, preset });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to start demo session',
    });
  }
});

apiRouter.post('/auth/2fa/setup', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email || 'studio@lensastudio.id';
    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri(email, secret, 'LensaStudio');
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
    await updateUserTwoFactor(uid, false, secret);
    res.json({ secret, otpauthUri, qrDataUrl });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '2FA setup failed' });
  }
});

apiRouter.post('/auth/2fa/verify', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const code = String(req.body?.code || '');
    const user = await getUserByUid(uid);
    if (!user || !user.twoFactorSecret) {
      return res.status(400).json({ error: '2FA secret not initialized' });
    }
    const valid = verifyTotpCode(user.twoFactorSecret, code);
    if (!valid) {
      return res.status(400).json({ error: 'Invalid 6-digit authenticator code' });
    }
    const updated = await updateUserTwoFactor(uid, true, user.twoFactorSecret);
    await appendAuditLog({
      actorUid: uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'TWO_FACTOR_ENABLED',
      resourceType: 'user',
      resourceId: uid,
      ipAddress: req.ip,
    });
    res.json({ verified: true, user: updated });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '2FA verification failed' });
  }
});

apiRouter.post('/auth/2fa/disable', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const user = await getUserByUid(uid);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const updated = await updateUserTwoFactor(uid, false, '');
    await appendAuditLog({
      actorUid: uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'TWO_FACTOR_DISABLED',
      resourceType: 'user',
      resourceId: uid,
      ipAddress: req.ip,
    });
    res.json({ user: updated });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to disable 2FA' });
  }
});

apiRouter.get('/users', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canManageUsers,
      'Insufficient RBAC role permission to view user directory.'
    );
    const rows = await listUsers();
    res.json({ users: rows });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to fetch users',
    });
  }
});

apiRouter.patch('/users/:uid/role', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canManageUsers,
      'Insufficient RBAC permission to manage user roles.'
    );
    const targetUid = String(req.params.uid);
    const role = req.body?.role as UserRole;
    if (!ALL_USER_ROLES.includes(role)) {
      return res.status(400).json({ error: `Invalid role. Allowed: ${ALL_USER_ROLES.join(', ')}` });
    }
    if (role === 'super_admin' && actor.role !== 'super_admin') {
      return res.status(403).json({
        error: 'Only an existing Super Admin (Server Owner) can promote accounts to super_admin.',
      });
    }

    const staffDepartment =
      typeof req.body?.staffDepartment === 'string'
        ? (req.body.staffDepartment as StaffDepartment)
        : undefined;
    if (staffDepartment && !ALL_STAFF_DEPARTMENTS.includes(staffDepartment)) {
      return res.status(400).json({ error: 'Invalid staff department tag.' });
    }

    const assignedMerchantId =
      req.body?.assignedMerchantId === null
        ? null
        : req.body?.assignedMerchantId !== undefined
          ? Number(req.body.assignedMerchantId)
          : undefined;

    const updated = await updateUserRole(targetUid, role, staffDepartment, assignedMerchantId);
    if (!updated) return res.status(404).json({ error: 'User not found' });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'USER_RBAC_UPDATED',
      resourceType: 'user',
      resourceId: targetUid,
      metadata: {
        newRole: role,
        staffDepartment: staffDepartment ?? updated.staffDepartment,
        assignedMerchantId: assignedMerchantId ?? updated.assignedMerchantId,
      },
      ipAddress: req.ip,
    });
    res.json({ user: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to update user role',
    });
  }
});

apiRouter.post('/bookings', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const merchantId = Number(body.merchantId);
    const packageId = Number(body.packageId);
    const sessionDate = String(body.sessionDate || '').trim();
    const startTime = String(body.startTime || '').trim();
    const customerEmail = String(body.customerEmail || '').trim();
    if (!merchantId || !packageId || !sessionDate || !startTime || !customerEmail) {
      return res.status(400).json({ error: 'Missing required booking fields' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) {
      return res.status(400).json({ error: 'Invalid sessionDate format (expected YYYY-MM-DD)' });
    }
    if (!/^\d{2}:\d{2}$/.test(startTime)) {
      return res.status(400).json({ error: 'Invalid startTime format (expected HH:MM)' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return res.status(400).json({ error: 'Invalid customerEmail address' });
    }

    const customAmountIdr =
      body.amountMode === 'custom' && Number(body.customAmountIdr) >= 1000
        ? Math.round(Number(body.customAmountIdr))
        : undefined;

    const result = await createBookingWithPayment({
      merchantId,
      customerUid: req.user?.uid || `guest-${Date.now()}`,
      customerName: String(body.customerName || 'Guest Client'),
      customerEmail: String(body.customerEmail),
      customerWhatsapp: String(body.customerWhatsapp || ''),
      packageId,
      sessionDate: String(body.sessionDate),
      startTime: String(body.startTime),
      endTime: String(body.endTime || '18:00'),
      venueName: String(body.venueName || 'Studio Location'),
      venueLat: Number(body.venueLat ?? -6.2088),
      venueLng: Number(body.venueLng ?? 106.8456),
      currency: body.currency === 'USD' ? 'USD' : 'IDR',
      gateway: ['qris_gopay', 'midtrans', 'xendit', 'stripe'].includes(body.gateway)
        ? body.gateway
        : 'qris_gopay',
      notes: String(body.notes || ''),
      customAmountIdr,
    });

    const qrDataUrl = result.payment.qrisPayload
      ? await QRCode.toDataURL(result.payment.qrisPayload, { width: 260, margin: 1 })
      : '';

    await appendAuditLog({
      actorUid: req.user?.uid || 'guest',
      actorEmail: String(body.customerEmail),
      actorRole: 'customer',
      action: 'BOOKING_CREATED',
      resourceType: 'booking',
      resourceId: result.booking.bookingCode,
      metadata: { gateway: result.payment.gateway, merchantId },
      ipAddress: req.ip,
    });

    res.status(201).json({ ...result, qrDataUrl });
  } catch (error: any) {
    const status = resolveHttpErrorStatus(error);
    if (status >= 500) {
      console.error('Create booking failed:', error);
    }
    res.status(status).json({
      error: error.message || 'Failed to create booking',
    });
  }
});

apiRouter.get('/events/payments', (_req, res) => {
  attachGlobalPaymentsSseStream(res);
});

apiRouter.get('/payments/:id/events', async (req, res) => {
  try {
    const paymentId = Number(req.params.id);
    const record = await getPaymentAndBookingById(paymentId);
    if (!record) return res.status(404).json({ error: 'Payment not found' });
    attachPaymentSseStream(paymentId, res, {
      payment: record.payment,
      booking: record.booking,
      ts: new Date().toISOString(),
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to open payment stream' });
  }
});

apiRouter.get('/payments/verification-logs', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const pending = await listPendingQrisPayments();
    const config = await getQrisConfig();
    res.json({
      activeProvider: config.activeProvider,
      autoPollEnabled: config.autoPollEnabled,
      pollIntervalSeconds: config.pollIntervalSeconds,
      pendingCount: pending.length,
      pendingPayments: pending.slice(0, 20),
      logs: listPaymentVerificationLogs(),
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to inspect QRIS verification logs',
    });
  }
});

apiRouter.post('/payments/:id/poll', optionalAuth, async (req, res) => {
  try {
    const paymentId = Number(req.params.id);
    if (!paymentId) return res.status(400).json({ error: 'Valid paymentId required' });
    const result = await pollPaymentStatusFromProvider(paymentId, 'manual_probe');
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to poll provider payment status',
    });
  }
});

apiRouter.post('/payments/:id/confirm', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const policy = await getActiveEnvironmentPolicy();
    if (!policy.allowPaymentSimulation) {
      return res.status(403).json({
        error: `One-click payment simulation is disabled in ${policy.mode} mode. Awaiting verified gateway webhook settlement.`,
      });
    }

    const paymentId = Number(req.params.id);
    const result = await settlePaymentAndBroadcast({
      paymentId,
      externalRef: req.body?.externalRef,
      provider: 'sandbox',
      source: 'manual_probe',
      providerStatusRaw: 'SANDBOX_CONFIRMED',
    });
    if (!result) return res.status(404).json({ error: 'Payment not found' });

    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Payment confirmation failed',
    });
  }
});

// Generic QRIS GoPay Webhook
apiRouter.post('/webhooks/qris-gopay', async (req, res) => {
  try {
    const configuredSecret = process.env.PAYMENT_WEBHOOK_SECRET || '';
    const incomingSecret = String(req.headers['x-webhook-secret'] || '');
    const authCheck = await verifyWebhookSecretOrFailClosed(
      configuredSecret,
      incomingSecret,
      'QRIS GoPay'
    );
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ error: authCheck.error });
    }

    let paymentId = Number(req.body?.paymentId || 0);
    if (!paymentId && (req.body?.order_id || req.body?.bookingCode)) {
      const found = await findPaymentByOrderOrRef(
        String(req.body.order_id || req.body.bookingCode)
      );
      if (found) paymentId = found.payment.id;
    }
    const externalRef = String(req.body?.transaction_id || `QRIS-WH-${Date.now()}`);
    if (!paymentId) return res.status(400).json({ error: 'paymentId or order_id required' });
    const result = await settlePaymentAndBroadcast({
      paymentId,
      externalRef,
      provider: String(req.body?.provider || 'qris_gopay'),
      source: 'webhook',
      providerStatusRaw: String(req.body?.transaction_status || 'settlement'),
    });
    if (!result) return res.status(404).json({ error: 'Payment not found' });
    res.json({ received: true, ...result });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Webhook error',
    });
  }
});

// Midtrans Core API Webhook Listener (SHA-512 Signature + Active Status Verification)
apiRouter.post('/webhooks/midtrans', async (req, res) => {
  try {
    const cfg = await getQrisConfig();
    const body = req.body || {};
    const orderId = String(body.order_id || body.bookingCode || '');
    const statusCode = String(body.status_code || '200');
    const grossAmount = String(body.gross_amount || '');
    const signatureKey = String(body.signature_key || '');
    const txStatus = String(body.transaction_status || '').toLowerCase();
    const fraudStatus = String(body.fraud_status || 'accept').toLowerCase();

    if (!orderId) {
      return res.status(400).json({ error: 'order_id required in Midtrans webhook payload' });
    }

    const serverKey = cfg.midtrans.serverKey.trim() || process.env.MIDTRANS_SERVER_KEY || '';
    const testSecret = String(req.headers['x-webhook-secret'] || '');
    if (serverKey) {
      const validSig = verifyMidtransSignature(
        { orderId, statusCode, grossAmount, signatureKey },
        serverKey
      );
      const validTestFallback =
        Boolean(process.env.PAYMENT_WEBHOOK_SECRET) &&
        safeSecretEquals(testSecret, process.env.PAYMENT_WEBHOOK_SECRET || '');
      if (!validSig && !validTestFallback) {
        return res.status(401).json({ error: 'Invalid Midtrans SHA-512 signature_key' });
      }
    } else {
      const strictCheck = await verifyWebhookSecretOrFailClosed('', testSecret, 'Midtrans');
      if (!strictCheck.ok) {
        return res.status(strictCheck.status).json({ error: strictCheck.error });
      }
    }

    const found = await findPaymentByOrderOrRef(orderId);
    if (!found) {
      return res.status(404).json({ error: `Payment not found for order_id ${orderId}` });
    }

    const isSettled =
      txStatus === 'settlement' || (txStatus === 'capture' && fraudStatus !== 'deny');

    if (isSettled) {
      const settled = await settlePaymentAndBroadcast({
        paymentId: found.payment.id,
        externalRef: String(body.transaction_id || orderId),
        provider: 'midtrans',
        source: 'webhook',
        providerStatusRaw: txStatus,
      });
      return res.status(200).json({ received: true, settled: true, ...settled });
    }

    // Active confirmation fallback against Midtrans Status API
    const probed = await pollPaymentStatusFromProvider(found.payment.id, 'webhook' as any);
    return res.status(200).json({ received: true, ...probed });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Midtrans webhook error',
    });
  }
});

// Xendit QRIS v2 Webhook Callback Listener (x-callback-token)
apiRouter.post('/webhooks/xendit', async (req, res) => {
  try {
    const cfg = await getQrisConfig();
    const configuredToken =
      cfg.xendit.webhookCallbackToken.trim() || process.env.XENDIT_CALLBACK_TOKEN || '';
    const incomingToken = String(req.headers['x-callback-token'] || '');
    const authCheck = await verifyWebhookSecretOrFailClosed(configuredToken, incomingToken, 'Xendit');
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ error: authCheck.error });
    }

    const body = req.body || {};
    const payloadData = body.data && typeof body.data === 'object' ? body.data : body;
    const reference = String(
      payloadData.reference_id ||
        payloadData.external_id ||
        payloadData.qr_id ||
        body.order_id ||
        ''
    );
    const xenditStatus = String(payloadData.status || body.status || '').toUpperCase();
    const found = await findPaymentByOrderOrRef(reference);

    if (!found) {
      return res.status(404).json({ error: `Payment not found for Xendit ref ${reference}` });
    }

    if (['COMPLETED', 'SUCCEEDED', 'PAID'].includes(xenditStatus)) {
      const settled = await settlePaymentAndBroadcast({
        paymentId: found.payment.id,
        externalRef: String(payloadData.id || reference),
        provider: 'xendit',
        source: 'webhook',
        providerStatusRaw: xenditStatus,
      });
      return res.status(200).json({ received: true, settled: true, ...settled });
    }

    return res.status(200).json({ received: true, settled: false, status: xenditStatus });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Xendit webhook error',
    });
  }
});

// Unofficial GoBiz / GoPay Merchant Mutation Push Webhook Listener
apiRouter.post('/webhooks/gobiz', async (req, res) => {
  try {
    const cfg = await getQrisConfig();
    const configuredSecret = cfg.gobiz.webhookSecret.trim() || process.env.GOBIZ_WEBHOOK_SECRET || '';
    const incomingSecret = String(
      req.headers['x-gobiz-secret'] || req.headers['x-webhook-secret'] || ''
    );
    const authCheck = await verifyWebhookSecretOrFailClosed(configuredSecret, incomingSecret, 'GoBiz');
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ error: authCheck.error });
    }

    const body = req.body || {};
    const orderRef = String(body.order_id || body.bookingCode || body.paymentId || '');
    const mutationAmount = Number(body.amount ?? body.credit_amount ?? body.gross_amount ?? 0);

    let targetPaymentId = 0;
    if (orderRef) {
      const found = await findPaymentByOrderOrRef(orderRef);
      if (found) targetPaymentId = found.payment.id;
    }

    // Reconcile by exact IDR mutation amount when GoBiz push only contains static QRIS amount
    if (!targetPaymentId && mutationAmount > 0) {
      const pending = await listPendingQrisPayments();
      const exactMatch = pending.find(
        (item) => item.payment.currency === 'IDR' && Number(item.payment.amount) === mutationAmount
      );
      if (exactMatch) targetPaymentId = exactMatch.payment.id;
    }

    if (!targetPaymentId) {
      return res.status(404).json({
        error: 'No matching pending QRIS payment found for GoBiz order_id or exact IDR mutation amount.',
      });
    }

    const settled = await settlePaymentAndBroadcast({
      paymentId: targetPaymentId,
      externalRef: String(body.transaction_id || `GOBIZ-${Date.now()}`),
      provider: 'gobiz_unofficial',
      source: 'webhook',
      providerStatusRaw: String(body.status || 'GOBIZ_QRIS_SETTLEMENT'),
    });
    res.status(200).json({ received: true, settled: true, ...settled });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'GoBiz webhook error',
    });
  }
});

apiRouter.patch('/bookings/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canOperateBookings,
      'Updating booking status or delivery requires Booking Operator, Merchant, or Admin role.'
    );
    const bookingId = Number(req.params.id);
    if (!Number.isFinite(bookingId) || bookingId <= 0) {
      return res.status(400).json({ error: 'Invalid booking id' });
    }
    const updates: Record<string, any> = {};
    const allowedStatuses = [
      'pending_payment',
      'paid',
      'confirmed',
      'in_progress',
      'completed',
      'cancelled',
    ];
    if (typeof req.body?.status === 'string' && allowedStatuses.includes(req.body.status)) {
      updates.status = req.body.status;
    }
    if (typeof req.body?.deliveryDriveUrl === 'string') {
      updates.deliveryDriveUrl = req.body.deliveryDriveUrl;
    }
    if (typeof req.body?.googleCalendarEventId === 'string') {
      updates.googleCalendarEventId = req.body.googleCalendarEventId;
    }
    if (
      typeof req.body?.sessionDate === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(req.body.sessionDate.trim())
    ) {
      updates.sessionDate = req.body.sessionDate.trim();
    }
    if (
      typeof req.body?.startTime === 'string' &&
      /^\d{2}:\d{2}$/.test(req.body.startTime.trim())
    ) {
      updates.startTime = req.body.startTime.trim();
    }
    if (
      typeof req.body?.endTime === 'string' &&
      /^\d{2}:\d{2}$/.test(req.body.endTime.trim())
    ) {
      updates.endTime = req.body.endTime.trim();
    }
    if (req.body?.merchantId !== undefined) {
      const mId = Number(req.body.merchantId);
      if (Number.isFinite(mId) && mId > 0) updates.merchantId = mId;
    }
    if (typeof req.body?.notes === 'string') {
      updates.notes = req.body.notes.slice(0, 1000);
    }

    const updated = await updateBookingStatusAndDelivery(bookingId, updates);
    if (!updated) return res.status(404).json({ error: 'Booking not found' });

    if (updates.status === 'completed' && updates.deliveryDriveUrl) {
      const settings = await getPlatformSettingsRecord();
      const waCfg = parseWhatsappGatewayConfig(settings.whatsappConfigJson);
      const renderedMsg = renderWhatsappTemplate(
        waCfg.messageTemplateReady ||
          'Galeri foto {{bookingCode}} sudah siap di Google Drive & CDN: {{deliveryUrl}}',
        {
          customerName: updated.customerName,
          bookingCode: updated.bookingCode,
          deliveryUrl: updates.deliveryDriveUrl,
        }
      );
      if (waCfg.autoNotifyOnDelivery && updated.customerWhatsapp) {
        await dispatchWhatsappMessage({
          bookingId,
          merchantId: updated.merchantId,
          recipient: updated.customerWhatsapp,
          message: renderedMsg,
          templateKey: 'gallery_ready',
        });
      } else {
        await logNotification({
          bookingId,
          channel: 'whatsapp',
          recipient: updated.customerWhatsapp || updated.customerEmail,
          templateKey: 'gallery_ready',
          messagePreview: renderedMsg,
          status: 'sent',
        });
      }
    }

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'studio',
      actorRole: 'photographer',
      action: 'BOOKING_UPDATED',
      resourceType: 'booking',
      resourceId: updated.bookingCode,
      metadata: updates,
      ipAddress: req.ip,
    });

    res.json({ booking: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Booking update failed',
    });
  }
});

apiRouter.post('/packages', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canOperateBookings || caps.canManageBusinessSettings,
      'Creating photography packages requires Merchant, Staff Catalog Manager, or Admin role.'
    );
    const body = req.body || {};
    const pkg = await createPackageItem({
      merchantId: Number(body.merchantId || 1),
      title: String(body.title),
      category: String(body.category || 'Editorial'),
      description: String(body.description || ''),
      durationMinutes: Number(body.durationMinutes || 180),
      priceIdr: Number(body.priceIdr || 3500000),
      priceUsd: Number(body.priceUsd || 225),
      deliverables: Array.isArray(body.deliverables) ? body.deliverables : ['High-Res Gallery'],
    });
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'photographer',
      actorRole: 'photographer',
      action: 'PACKAGE_CREATED',
      resourceType: 'package',
      resourceId: String(pkg.id),
      ipAddress: req.ip,
    });
    res.status(201).json({ package: pkg });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to create package',
    });
  }
});

apiRouter.post('/portfolio', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canOperateBookings || caps.canUploadDriveCdn || caps.canManageBusinessSettings,
      'Adding portfolio items requires Merchant, Staff Catalog Manager, or Admin role.'
    );
    const body = req.body || {};
    const item = await createPortfolioEntry({
      merchantId: Number(body.merchantId || 1),
      title: String(body.title),
      category: String(body.category || 'Editorial'),
      imageUrl: String(body.imageUrl || '/src/assets/images/portfolio_fashion_monochrome_1795157744766.jpg'),
      aspectRatio: String(body.aspectRatio || '4:3'),
      cameraModel: String(body.cameraModel || 'Leica SL3'),
      lens: String(body.lens || '35mm f/1.4'),
      aperture: String(body.aperture || 'f/2.0'),
      shutterSpeed: String(body.shutterSpeed || '1/400s'),
      iso: String(body.iso || 'ISO 100'),
      locationName: String(body.locationName || 'Jakarta'),
    });
    res.status(201).json({ item });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to add portfolio item',
    });
  }
});

apiRouter.post('/reviews', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const rating = Math.min(5, Math.max(1, Number(body.rating || 5)));
    const review = await createCustomerReview({
      bookingId: Number(body.bookingId),
      merchantId: Number(body.merchantId),
      customerUid: req.user?.uid || 'guest-reviewer',
      customerName: String(body.customerName || 'Client'),
      rating,
      comment: String(body.comment || ''),
    });
    res.status(201).json({ review });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to submit review',
    });
  }
});

apiRouter.patch('/settings', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const body = req.body || {};
    const allowed: Record<string, any> = { updatedBy: req.user!.email || req.user!.uid };
    const keys = [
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
    ];
    for (const k of keys) {
      if (body[k] !== undefined) allowed[k] = body[k];
    }

    // Preserve server-side encrypted CDN vault envelope if client submits sanitized storageConfigJson
    if (typeof allowed.storageConfigJson === 'string') {
      try {
        const rawJson = await getRawStorageConfigJson();
        const existingObj = rawJson ? JSON.parse(rawJson) : {};
        const incomingObj = JSON.parse(allowed.storageConfigJson);
        if (existingObj?.googleDriveCdn?.encryptedCdnVault && incomingObj?.googleDriveCdn) {
          incomingObj.googleDriveCdn.encryptedCdnVault =
            existingObj.googleDriveCdn.encryptedCdnVault;
          incomingObj.googleDriveCdn.cdnAuthMeta = existingObj.googleDriveCdn.cdnAuthMeta;
        }
        allowed.storageConfigJson = JSON.stringify(incomingObj);
      } catch {
        // leave as provided if invalid json
      }
    }

    const updated = await updatePlatformSettings(allowed);
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'PLATFORM_SETTINGS_UPDATED',
      resourceType: 'platform_settings',
      resourceId: '1',
      metadata: { updatedKeys: Object.keys(allowed) },
      ipAddress: req.ip,
    });
    res.json({
      settings: {
        ...updated,
        storageConfigJson: sanitizeStorageConfigJsonForClient(updated.storageConfigJson),
      },
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to update settings',
    });
  }
});

apiRouter.post('/notifications/test', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const channel = (req.body?.channel || 'whatsapp') as 'whatsapp' | 'email' | 'google_chat';
    const recipient = String(req.body?.recipient || req.user?.email || '+6281100009999');
    const messagePreview = String(
      req.body?.message || 'Test notifikasi otomatis LensaStudio: Jadwal sesi & invoice tersinkron.'
    );

    if (channel === 'whatsapp') {
      const dispatch = await dispatchWhatsappMessage({
        recipient,
        message: messagePreview,
        templateKey: 'admin_test_dispatch',
        overrideProvider: req.body?.provider,
      });
      return res.json({ dispatch });
    }

    const logged = await logNotification({
      channel,
      recipient,
      templateKey: 'admin_test_dispatch',
      messagePreview,
      status: 'sent',
    });
    res.json({ notification: logged });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Notification test failed',
    });
  }
});

apiRouter.get('/reports/monthly', optionalAuth, async (req, res) => {
  try {
    const month = String(req.query.month || '2026-11');
    const data = await getBootstrapData();

    const merchantBreakdown = data.merchants.map((m) => {
      const mBookings = data.bookings.filter(
        (b) => b.merchantId === m.id && (b.sessionDate.startsWith(month) || month === 'all')
      );
      const mPayments = data.payments.filter((p) => p.merchantId === m.id && p.status === 'paid');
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

    const totalGrossIdr = merchantBreakdown.reduce((a, b) => a + b.grossIdr, 0);
    const totalCommissionIdr = merchantBreakdown.reduce((a, b) => a + b.commissionIdr, 0);

    res.json({
      month,
      generatedAt: new Date().toISOString(),
      totalGrossIdr,
      totalCommissionIdr,
      totalBookings: data.bookings.length,
      merchantBreakdown,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to generate monthly report' });
  }
});

async function resolveEffectiveAiGuard(merchantId?: number | null) {
  const settings = await getPlatformSettingsRecord();
  return parseAiFeatureConfig(settings.aiConfigJson, merchantId);
}

apiRouter.patch('/governance/ai', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canManageBusinessSettings,
      'Updating AI feature availability requires Super Admin or Business Owner Admin.'
    );
    const settings = await getPlatformSettingsRecord();
    const current = parseAiFeatureConfig(settings.aiConfigJson);
    const body = req.body || {};
    const next = {
      ...current,
      tenantOverrides: { ...(current.tenantOverrides || {}) },
    };
    if (typeof body.globalAiEnabled === 'boolean') next.globalAiEnabled = body.globalAiEnabled;
    if (typeof body.conciergeEnabled === 'boolean') next.conciergeEnabled = body.conciergeEnabled;
    if (typeof body.moodboardEnabled === 'boolean') next.moodboardEnabled = body.moodboardEnabled;
    if (typeof body.gemmaFaqBotEnabled === 'boolean') next.gemmaFaqBotEnabled = body.gemmaFaqBotEnabled;
    if (typeof body.venueAiEnabled === 'boolean') next.venueAiEnabled = body.venueAiEnabled;

    if (body.merchantId !== undefined) {
      const midKey = String(body.merchantId);
      if (body.tenantAiEnabled === null || body.tenantAiEnabled === 'inherit') {
        delete next.tenantOverrides![midKey];
      } else if (typeof body.tenantAiEnabled === 'boolean') {
        next.tenantOverrides![midKey] = body.tenantAiEnabled;
      }
    }

    await updatePlatformSettings({
      aiConfigJson: JSON.stringify(next),
      updatedBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'AI_FEATURE_GOVERNANCE_UPDATED',
      resourceType: 'governance',
      resourceId: 'ai_features',
      metadata: next as unknown as Record<string, unknown>,
      ipAddress: req.ip,
    });

    res.json({ aiConfig: next });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update AI governance settings',
    });
  }
});

apiRouter.post('/ai/chat', async (req, res) => {
  try {
    const merchantId = req.body?.merchantId ? Number(req.body.merchantId) : null;
    const aiCfg = await resolveEffectiveAiGuard(merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.conciergeEnabled) {
      return res.status(403).json({
        error: 'AI Concierge feature is currently disabled by administrator.',
        aiDisabled: true,
      });
    }

    const message = String(req.body?.message || '');
    if (!message.trim()) return res.status(400).json({ error: 'Message is required' });

    const mode = (['fast', 'concierge', 'strategist'].includes(req.body?.mode)
      ? req.body.mode
      : 'concierge') as ChatMode;
    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-10) : [];
    const language = req.body?.language === 'en' ? 'en' : 'id';
    const useSearchGrounding = Boolean(req.body?.useSearchGrounding);

    const result = await runPhotographyChat({
      message,
      history,
      mode,
      language,
      useSearchGrounding,
    });
    res.json(result);
  } catch (error: any) {
    const status = error?.status === 503 ? 503 : error?.status === 429 ? 429 : error?.status === 403 ? 403 : 500;
    if (status === 500) console.error('AI chat error:', error);
    res.status(status).json({
      error:
        error?.message ||
        'AI Concierge unavailable. Verify GEMINI_API_KEY in Settings > Secrets.',
    });
  }
});

apiRouter.post('/ai/venue-search', async (req, res) => {
  try {
    const merchantId = req.body?.merchantId ? Number(req.body.merchantId) : null;
    const aiCfg = await resolveEffectiveAiGuard(merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.venueAiEnabled) {
      return res.status(403).json({
        error: 'AI Venue Scout is currently disabled by administrator.',
        aiDisabled: true,
      });
    }

    const query = String(req.body?.query || '');
    if (!query.trim()) return res.status(400).json({ error: 'Query is required' });
    const result = await searchShootVenuesWithMaps({
      query,
      latitude: typeof req.body?.latitude === 'number' ? req.body.latitude : undefined,
      longitude: typeof req.body?.longitude === 'number' ? req.body.longitude : undefined,
      language: req.body?.language === 'en' ? 'en' : 'id',
    });
    res.json(result);
  } catch (error: any) {
    const status = error?.status === 503 ? 503 : error?.status === 429 ? 429 : error?.status === 403 ? 403 : 500;
    if (status === 500) console.error('Maps grounding error:', error);
    res.status(status).json({ error: error?.message || 'Venue search failed' });
  }
});

apiRouter.post('/ai/moodboard', async (req, res) => {
  try {
    const merchantId = req.body?.merchantId ? Number(req.body.merchantId) : null;
    const aiCfg = await resolveEffectiveAiGuard(merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.moodboardEnabled) {
      return res.status(403).json({
        error: 'AI Moodboard Generator is currently disabled by administrator.',
        aiDisabled: true,
      });
    }

    const prompt = String(req.body?.prompt || '');
    if (!prompt.trim()) return res.status(400).json({ error: 'Prompt is required' });
    const aspectRatio = SUPPORTED_ASPECT_RATIOS.includes(req.body?.aspectRatio)
      ? (req.body.aspectRatio as SupportedAspectRatio)
      : '4:3';
    const highQuality = Boolean(req.body?.highQuality);

    const result = await generateMoodboardImage({ prompt, aspectRatio, highQuality });
    res.json(result);
  } catch (error: any) {
    const msg = error?.message || 'Image generation failed';
    const status =
      error?.status === 503
        ? 503
        : msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('billing')
          ? 403
          : msg.includes('429')
            ? 429
            : 500;
    if (status === 500) console.error('Moodboard generation error:', error);
    res.status(status).json({
      error:
        status === 403 || status === 429
          ? 'Studio image generation requires a billing-enabled Gemini API key in Settings > Secrets.'
          : msg,
    });
  }
});

apiRouter.post('/ai/gemma-faq', async (req, res) => {
  try {
    const merchantId = req.body?.merchantId ? Number(req.body.merchantId) : null;
    const aiCfg = await resolveEffectiveAiGuard(merchantId);
    if (!aiCfg.globalAiEnabled || !aiCfg.gemmaFaqBotEnabled) {
      return res.status(403).json({
        error: 'Gemma 4 FAQ Assistant is currently disabled by administrator.',
        aiDisabled: true,
      });
    }

    const question = String(req.body?.question || '').trim();
    if (!question) return res.status(400).json({ error: 'Question is required' });

    const bootstrap = await getBootstrapData();
    const studioSummary = bootstrap.merchants
      .slice(0, 5)
      .map((m) => `${m.studioName} (${m.city})`)
      .join('; ');
    const pkgSummary = bootstrap.packages
      .slice(0, 6)
      .map((p) => `${p.title} - IDR ${p.priceIdr.toLocaleString('id-ID')} (${p.durationMinutes}m)`)
      .join('; ');

    const result = await runGemmaFaqChat({
      question,
      history: Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [],
      language: req.body?.language === 'en' ? 'en' : 'id',
      detailed: Boolean(req.body?.detailed),
      studioContext: `Studios: ${studioSummary}. Popular Packages: ${pkgSummary}. Support URL: /support`,
    });

    res.json(result);
  } catch (error: any) {
    const status = error?.status === 503 ? 503 : error?.status === 429 ? 429 : error?.status === 403 ? 403 : 500;
    if (status === 500) console.error('Gemma 4 FAQ error:', error);
    res.status(status).json({ error: error?.message || 'Gemma 4 FAQ Assistant failed' });
  }
});

// ==================== SEPARATED GOOGLE DRIVE BACKUP & CDN ROUTES ====================

function extractWorkspaceToken(req: express.Request): string | null {
  const headerToken = req.headers['x-workspace-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  return null;
}

async function resolveDriveAccessToken(
  req: express.Request,
  preferServerCdnVault = true
): Promise<string | null> {
  const headerToken = extractWorkspaceToken(req);
  if (preferServerCdnVault) {
    const rawStorageJson = await getRawStorageConfigJson();
    const resolved = await resolveServerCdnAccessToken(rawStorageJson);
    if (resolved.accessToken) {
      if (resolved.refreshedEnvelope) {
        try {
          const parsed = JSON.parse(rawStorageJson);
          parsed.googleDriveCdn = {
            ...(parsed.googleDriveCdn || {}),
            encryptedCdnVault: resolved.refreshedEnvelope,
            cdnAuthMeta: resolved.publicMeta || parsed.googleDriveCdn?.cdnAuthMeta,
          };
          await updatePlatformSettings({
            storageConfigJson: JSON.stringify(parsed),
            updatedBy: 'cdn-vault-auto-refresh',
          });
        } catch {
          // Non-fatal
        }
      }
      return resolved.accessToken;
    }
  }
  return headerToken;
}

apiRouter.get('/drive/cdn-auth', requireAuth, async (_req, res) => {
  try {
    const rawStorageJson = await getRawStorageConfigJson();
    res.json({ status: extractPublicVaultStatus(rawStorageJson) });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to inspect CDN vault status' });
  }
});

apiRouter.post('/drive/cdn-auth', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const body = req.body || {};
    const authMode = body.authMode;
    if (
      authMode !== 'service_account' &&
      authMode !== 'oauth_refresh_token' &&
      authMode !== 'isolated_oauth_token'
    ) {
      return res.status(400).json({
        error: 'authMode must be service_account, oauth_refresh_token, or isolated_oauth_token',
      });
    }

    const vault = createEncryptedCdnVaultRecord({
      authMode,
      linkedCdnEmail: String(body.linkedCdnEmail || '').trim(),
      serviceAccountJson: body.serviceAccountJson ? String(body.serviceAccountJson) : undefined,
      clientId: body.clientId ? String(body.clientId) : undefined,
      clientSecret: body.clientSecret ? String(body.clientSecret) : undefined,
      refreshToken: body.refreshToken ? String(body.refreshToken) : undefined,
      accessToken: body.accessToken ? String(body.accessToken) : undefined,
      expiresInSeconds: body.expiresInSeconds ? Number(body.expiresInSeconds) : undefined,
    });

    const rawStorageJson = await getRawStorageConfigJson();
    const parsed = rawStorageJson ? JSON.parse(rawStorageJson) : {};
    parsed.googleDriveCdn = {
      ...(parsed.googleDriveCdn || {}),
      enabled: true,
      encryptedCdnVault: vault.encryptedCdnVault,
      cdnAuthMeta: vault.cdnAuthMeta,
    };

    await updatePlatformSettings({
      storageConfigJson: JSON.stringify(parsed),
      updatedBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_CDN_VAULT_LINKED',
      resourceType: 'google_drive_cdn_vault',
      resourceId: vault.cdnAuthMeta.linkedCdnEmail,
      metadata: {
        authMode: vault.cdnAuthMeta.authMode,
        isPersistent: vault.cdnAuthMeta.isPersistent,
      },
      ipAddress: req.ip,
    });

    res.json({ status: vault.cdnAuthMeta });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error, 400)).json({
      error: error?.message || 'Failed to save encrypted CDN credentials',
    });
  }
});

apiRouter.delete('/drive/cdn-auth', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const rawStorageJson = await getRawStorageConfigJson();
    const parsed = rawStorageJson ? JSON.parse(rawStorageJson) : {};
    if (parsed.googleDriveCdn) {
      delete parsed.googleDriveCdn.encryptedCdnVault;
      parsed.googleDriveCdn.cdnAuthMeta = {
        linked: false,
        authMode: 'none',
        linkedCdnEmail: '',
        linkedAt: '',
        isPersistent: false,
      };
    }

    await updatePlatformSettings({
      storageConfigJson: JSON.stringify(parsed),
      updatedBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_CDN_VAULT_UNLINKED',
      resourceType: 'google_drive_cdn_vault',
      resourceId: 'unlinked',
      ipAddress: req.ip,
    });

    res.json({
      status: {
        linked: false,
        authMode: 'none',
        linkedCdnEmail: '',
        linkedAt: '',
        isPersistent: false,
      },
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to unlink Drive CDN account',
    });
  }
});

apiRouter.get('/drive/config', optionalAuth, async (_req, res) => {
  try {
    const rawStorageJson = await getRawStorageConfigJson();
    const config = await getDriveStorageConfig();
    const { encryptedCdnVault: _omit, ...safeCdn } = config.googleDriveCdn as any;
    res.json({
      googleDriveBackup: config.googleDriveBackup,
      googleDriveCdn: {
        ...safeCdn,
        cdnAuthMeta: extractPublicVaultStatus(rawStorageJson),
      },
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to read Google Drive configuration' });
  }
});

apiRouter.patch('/drive/config', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const rawStorageJson = await getRawStorageConfigJson();
    let rawObj: Record<string, any> = {};
    try {
      rawObj = rawStorageJson ? JSON.parse(rawStorageJson) : {};
    } catch {
      rawObj = {};
    }
    const current = await getDriveStorageConfig();
    const body = req.body || {};

    const nextBackup = {
      ...current.googleDriveBackup,
      ...(body.googleDriveBackup || {}),
    };
    if (typeof body.isPrivateAppDataBackup === 'boolean') {
      nextBackup.isPrivateAppDataBackup = body.isPrivateAppDataBackup;
    }
    nextBackup.visibilityMode = nextBackup.isPrivateAppDataBackup
      ? 'private_appdata'
      : 'open_mydrive';
    nextBackup.appManagedOnly = true;

    const { encryptedCdnVault: _ignoreClientVault, ...incomingCdn } = body.googleDriveCdn || {};
    const nextCdn = {
      ...current.googleDriveCdn,
      ...incomingCdn,
      ...(rawObj?.googleDriveCdn?.encryptedCdnVault
        ? {
            encryptedCdnVault: rawObj.googleDriveCdn.encryptedCdnVault,
            cdnAuthMeta: rawObj.googleDriveCdn.cdnAuthMeta,
          }
        : {}),
    };

    const nextStorage = {
      ...current,
      googleDriveBackup: nextBackup,
      googleDriveCdn: nextCdn,
    };

    await updatePlatformSettings({
      storageConfigJson: JSON.stringify(nextStorage),
      updatedBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_SEPARATED_CONFIG_UPDATED',
      resourceType: 'storage_config',
      resourceId: nextBackup.visibilityMode,
      metadata: {
        isPrivateAppDataBackup: nextBackup.isPrivateAppDataBackup,
        backupEnabled: nextBackup.enabled,
        cdnEnabled: nextCdn.enabled,
        cdnAutoShareEveryone: nextCdn.autoShareEveryone,
      },
      ipAddress: req.ip,
    });

    const { encryptedCdnVault: _omit, ...safeCdn } = nextCdn as any;
    res.json({
      googleDriveBackup: nextBackup,
      googleDriveCdn: {
        ...safeCdn,
        cdnAuthMeta: extractPublicVaultStatus(JSON.stringify(nextStorage)),
      },
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to save Google Drive config',
    });
  }
});

apiRouter.get('/drive/backup/files', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Drive token required. Link your Google Drive CDN Vault or sign in with Google.',
      });
    }
    const result = await listDriveBackups(workspaceToken);
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to list Google Drive backups',
    });
  }
});

apiRouter.post('/drive/backup', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Drive token required. Link your Google Drive CDN Vault or sign in with Google.',
      });
    }

    const result = await runDriveBackupSnapshot(
      workspaceToken,
      req.user!.email || req.user!.uid
    );

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: result.isPrivateAppDataBackup
        ? 'DRIVE_BACKUP_PRIVATE_APPDATA'
        : 'DRIVE_BACKUP_OPEN_MYDRIVE',
      resourceType: 'google_drive_backup',
      resourceId: result.file.id,
      metadata: {
        fileName: result.file.name,
        visibilityMode: result.visibilityMode,
        counts: result.counts,
      },
      ipAddress: req.ip,
    });

    res.status(201).json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Google Drive backup failed',
    });
  }
});

apiRouter.get('/drive/backup/:fileId/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Drive access token required.' });
    }
    const { meta, snapshot } = await fetchDriveBackupSnapshotJson(
      workspaceToken,
      String(req.params.fileId)
    );
    res.json({ fileName: meta.name, snapshot });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to download backup snapshot',
    });
  }
});

apiRouter.post('/drive/backup/:fileId/restore', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Drive access token required.' });
    }
    const fileId = String(req.params.fileId);
    const { meta, snapshot } = await fetchDriveBackupSnapshotJson(workspaceToken, fileId);
    const restored = await restoreFullSnapshot(snapshot);

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_BACKUP_SNAPSHOT_RESTORED',
      resourceType: 'google_drive_backup',
      resourceId: fileId,
      metadata: { fileName: meta.name, counts: restored.counts },
      ipAddress: req.ip,
    });

    res.json({ fileName: meta.name, ...restored });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Backup restore failed',
    });
  }
});

apiRouter.delete('/drive/backup/:fileId', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Drive access token required.' });
    }
    const result = await deleteDriveAppFile(workspaceToken, String(req.params.fileId));
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_BACKUP_DELETED',
      resourceType: 'google_drive_backup',
      resourceId: result.id,
      metadata: { fileName: result.name },
      ipAddress: req.ip,
    });
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to delete backup snapshot',
    });
  }
});

apiRouter.get('/drive/cdn/files', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canUploadDriveCdn || caps.canManageBusinessSettings,
      'Listing Google Drive CDN assets requires Merchant, Catalog Manager, or Admin role.'
    );
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Drive CDN account not linked yet. Connect Service Account / Refresh Token or isolated CDN Google account.',
      });
    }
    const result = await listDriveCdnFiles(workspaceToken);
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to list Google Drive CDN files',
    });
  }
});

apiRouter.post('/drive/cdn/upload', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canUploadDriveCdn || caps.canManageBusinessSettings,
      'Uploading to Google Drive CDN requires Merchant, Catalog Manager, or Admin role.'
    );
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Drive CDN account not linked yet. Connect Service Account / Refresh Token or isolated CDN Google account.',
      });
    }

    const { fileName, mimeType, base64Data, merchantId, bookingCode } = req.body || {};
    if (!fileName || !base64Data) {
      return res.status(400).json({ error: 'fileName and base64Data are required' });
    }

    const cleanBase64 = String(base64Data).includes(',')
      ? String(base64Data).split(',')[1]
      : String(base64Data);
    const buffer = Buffer.from(cleanBase64, 'base64');

    const uploaded = await uploadFileToDriveCdn(workspaceToken, {
      fileName: String(fileName),
      mimeType: String(mimeType || 'image/jpeg'),
      buffer,
      merchantId: merchantId ? Number(merchantId) : undefined,
      bookingCode: bookingCode ? String(bookingCode) : undefined,
      actorEmail: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'photographer',
      actorRole: 'photographer',
      action: 'DRIVE_CDN_ASSET_UPLOADED',
      resourceType: 'google_drive_cdn',
      resourceId: uploaded.id,
      metadata: {
        fileName: uploaded.name,
        sharedForEveryone: uploaded.sharedForEveryone,
        directCdnUrl: uploaded.directCdnUrl,
      },
      ipAddress: req.ip,
    });

    res.status(201).json({ file: uploaded });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Google Drive CDN upload failed',
    });
  }
});

apiRouter.delete('/drive/cdn/files/:fileId', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const workspaceToken = await resolveDriveAccessToken(req, true);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Drive CDN token required.' });
    }
    const result = await deleteDriveAppFile(workspaceToken, String(req.params.fileId));
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_CDN_ASSET_DELETED',
      resourceType: 'google_drive_cdn',
      resourceId: result.id,
      metadata: { fileName: result.name },
      ipAddress: req.ip,
    });
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to delete CDN file' });
  }
});

// ==================== HYBRID OBJECT STORAGE (R2 / S3 / MINIO / LOCAL DISK) ====================

apiRouter.get('/storage/status', async (_req, res) => {
  try {
    const capabilities = await buildNodeSystemCapabilities();
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const storageMeta = resolveActiveNodeStorageEngine(rawStorageJson);
    res.json({
      activeDriver: capabilities.activeStorageEngine,
      configuredDriver: capabilities.configuredStorageDriver,
      backupDriver: storageMeta.backupEngine,
      availableDrivers: capabilities.availableStorageDrivers,
      bindings: capabilities.bindings,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to read storage driver status',
    });
  }
});

apiRouter.get('/storage/files', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const includePrivate = req.query.includePrivate === 'true';
    if (includePrivate) {
      await assertAdminIfStrict(req);
    }
    const files = await listNodeStorageFiles(rawStorageJson, { includePrivate });
    const capabilities = await buildNodeSystemCapabilities();
    res.json({
      activeDriver: capabilities.activeStorageEngine,
      files,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to list storage objects',
    });
  }
});

apiRouter.post('/storage/upload', requireAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const fileName = String(body.fileName || body.filename || '').trim();
    const contentBase64 = String(body.contentBase64 || '').trim();
    const mimeType = String(body.mimeType || body.contentType || 'application/octet-stream');
    if (!fileName || !contentBase64) {
      return res.status(400).json({ error: 'fileName and contentBase64 are required.' });
    }
    const cleanBase64 = contentBase64.includes(',')
      ? contentBase64.split(',').pop() || ''
      : contentBase64;
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.byteLength > 15 * 1024 * 1024) {
      return res.status(400).json({ error: 'File size exceeds 15 MB upload limit.' });
    }
    const scope = body.scope === 'kyc_attachment' ? 'kyc_attachment' : 'media';
    const visibility =
      body.visibility === 'private' || scope === 'kyc_attachment' ? 'private' : 'public';

    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const file = await uploadToNodeStorage({
      storageConfigJson: rawStorageJson,
      filename: fileName,
      contentType: mimeType,
      buffer,
      merchantId: body.merchantId ? Number(body.merchantId) : null,
      bookingId: body.bookingId ? Number(body.bookingId) : null,
      uploadedBy: req.user!.email || req.user!.uid,
      preferredDriver: body.driver,
      visibility,
      scope,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'user',
      actorRole: 'admin',
      action: scope === 'kyc_attachment' ? 'KYC_ATTACHMENT_UPLOADED' : 'HYBRID_STORAGE_OBJECT_UPLOADED',
      resourceType: 'storage_object',
      resourceId: file.key,
      metadata: { driver: file.driver, size: file.size, visibility: file.visibility, scope },
      ipAddress: req.ip,
    }).catch(() => {});

    res.status(201).json({ file });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to upload storage object',
    });
  }
});

apiRouter.delete('/storage/files/:key', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const key = sanitizeStorageKey(String(req.params.key || ''));
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const deleted = await deleteNodeStorageObject({
      storageConfigJson: rawStorageJson,
      key,
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Storage object not found.' });
    }
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'HYBRID_STORAGE_OBJECT_DELETED',
      resourceType: 'storage_object',
      resourceId: key,
      ipAddress: req.ip,
    }).catch(() => {});
    res.json({ deleted: true, key });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to delete storage object',
    });
  }
});

apiRouter.get('/storage/private/:key', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await getActorWithCapabilities(req);
    const key = sanitizeStorageKey(String(req.params.key || ''));
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const found = await readNodeStorageObject({ storageConfigJson: rawStorageJson, key });
    if (!found) {
      return res.status(404).json({ error: 'Private storage object not found.' });
    }
    const isOwner =
      Boolean(found.uploadedBy) &&
      (found.uploadedBy === req.user!.email || found.uploadedBy === req.user!.uid);
    if (!actor.caps.canReviewKyc && !isOwner) {
      return res.status(403).json({ error: 'Forbidden: Private attachment access denied.' });
    }
    res.setHeader('Content-Type', found.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeStorageKey(found.filename)}"`);
    res.send(found.buffer);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to read private storage object',
    });
  }
});

apiRouter.get('/storage/backups', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const result = await listNodeBackupSnapshots(rawStorageJson);
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to list backup snapshots',
    });
  }
});

apiRouter.post('/storage/backups', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const snapshot = await buildFullBackupSnapshot(
      req.user!.email || req.user!.uid,
      true
    );
    const meta = await saveNodeBackupSnapshot({
      storageConfigJson: rawStorageJson,
      snapshot,
      actorEmail: req.user!.email || req.user!.uid,
      preferredDriver: req.body?.driver,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'MULTI_DRIVER_BACKUP_CREATED',
      resourceType: 'backup_snapshot',
      resourceId: meta.key,
      metadata: { driver: meta.driver, size: meta.size, encrypted: meta.encrypted },
      ipAddress: req.ip,
    }).catch(() => {});

    res.status(201).json({ snapshot: meta });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to create encrypted backup snapshot',
    });
  }
});

apiRouter.get('/storage/backups/:key/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const key = sanitizeStorageKey(String(req.params.key || ''));
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const found = await readNodeBackupSnapshot({ storageConfigJson: rawStorageJson, key });
    if (!found) {
      return res.status(404).json({ error: 'Backup snapshot not found.' });
    }
    res.json({ fileName: found.meta.filename, meta: found.meta, snapshot: found.snapshot });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to download backup snapshot',
    });
  }
});

apiRouter.post('/storage/backups/:key/restore', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const key = sanitizeStorageKey(String(req.params.key || ''));
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const found = await readNodeBackupSnapshot({ storageConfigJson: rawStorageJson, key });
    if (!found) {
      return res.status(404).json({ error: 'Backup snapshot not found.' });
    }
    const restored = await restoreFullSnapshot(found.snapshot);
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'MULTI_DRIVER_BACKUP_RESTORED',
      resourceType: 'backup_snapshot',
      resourceId: key,
      metadata: { driver: found.meta.driver, counts: restored.counts },
      ipAddress: req.ip,
    }).catch(() => {});
    res.json({ fileName: found.meta.filename, driver: found.meta.driver, ...restored });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Backup restore failed',
    });
  }
});

apiRouter.delete('/storage/backups/:key', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const key = sanitizeStorageKey(String(req.params.key || ''));
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const deleted = await deleteNodeBackupSnapshot({ storageConfigJson: rawStorageJson, key });
    if (!deleted) {
      return res.status(404).json({ error: 'Backup snapshot not found.' });
    }
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'MULTI_DRIVER_BACKUP_DELETED',
      resourceType: 'backup_snapshot',
      resourceId: key,
      ipAddress: req.ip,
    }).catch(() => {});
    res.json({ deleted: true, key });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to delete backup snapshot',
    });
  }
});

apiRouter.get('/cdn/media/:key', async (req, res) => {
  try {
    const key = sanitizeStorageKey(String(req.params.key || ''));
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const found = await readNodeStorageObject({ storageConfigJson: rawStorageJson, key });
    if (!found) {
      return res.status(404).json({ error: 'Media asset not found.' });
    }
    if (found.visibility === 'private' || key.startsWith('kyc-priv-')) {
      return res.status(403).json({
        error: 'Private KYC attachments cannot be accessed over public CDN.',
      });
    }
    res.setHeader('Content-Type', found.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeStorageKey(found.filename)}"`);
    res.send(found.buffer);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to stream media asset' });
  }
});

// ==================== MULTI-TENANT CUSTOM DOMAINS & DIAGNOSTICS ====================

apiRouter.get('/domains', optionalAuth, async (_req, res) => {
  try {
    const result = await listTenantDomains();
    res.json({
      domains: result.domains,
      errorLogs: result.errorLogs,
      expectedCnameTarget: getExpectedCnameTarget(),
      expectedARecord: getExpectedARecord(),
      expectedAAAARecord: getExpectedAAAARecord(),
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to load custom domains',
    });
  }
});

// Caddy v2 On-Demand TLS `ask` endpoint: returns 200 only for registered tenant domains
apiRouter.get('/domains/resolve', async (req, res) => {
  try {
    const domainQuery = normalizeCustomDomain(String(req.query.domain || ''));
    if (!domainQuery) return res.status(400).json({ error: 'domain query param required' });
    const found = await resolveTenantByDomain(domainQuery);
    if (!found) {
      return res.status(404).json({ allowed: false, domain: domainQuery });
    }
    res.json({
      allowed: true,
      domain: found.domain,
      merchantId: found.merchantId,
      dnsStatus: found.dnsStatus,
      sslStatus: found.sslStatus,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Domain resolution lookup failed',
    });
  }
});

apiRouter.post('/domains', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canManageCustomDomains,
      'Custom domain management requires Super Admin, Business Admin, Merchant, or Tech Support Staff.'
    );
    const normalized = normalizeCustomDomain(String(req.body?.domain || ''));
    const validation = validateCustomDomainHostname(normalized);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason });
    }

    const merchantId = Number(req.body?.merchantId || 1);
    const verificationMethod =
      req.body?.verificationMethod === 'a_record_txt' ? 'a_record_txt' : 'cname_txt';
    const expectedTarget =
      verificationMethod === 'cname_txt' ? getExpectedCnameTarget() : getExpectedARecord();

    const created = await createTenantDomain({
      merchantId,
      domain: normalized,
      verificationMethod,
      expectedTarget,
      isPrimary: Boolean(req.body?.isPrimary),
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'CUSTOM_DOMAIN_ADDED',
      resourceType: 'tenant_domain',
      resourceId: created.domain,
      metadata: { merchantId, verificationMethod, expectedTarget },
      ipAddress: req.ip,
    });

    res.status(201).json({ domain: created });
  } catch (error: any) {
    const status = error?.message?.includes('already registered') ? 409 : resolveHttpErrorStatus(error);
    res.status(status).json({ error: error?.message || 'Failed to add custom domain' });
  }
});

apiRouter.post('/domains/:id/verify', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canManageCustomDomains,
      'DNS/SSL diagnostics require Admin, Merchant, or Tech Support Staff permission.'
    );
    const domainId = Number(req.params.id);
    const domainRecord = await getTenantDomainById(domainId);
    if (!domainRecord) return res.status(404).json({ error: 'Custom domain not found' });

    const diagnostics = await runFullDomainDiagnostics(domainRecord as any);
    const saved = await saveTenantDomainDiagnostics(domainId, domainRecord.domain, {
      dnsStatus: diagnostics.dnsStatus,
      sslStatus: diagnostics.sslStatus,
      sslIssuer: diagnostics.sslIssuer,
      sslExpiresAt: diagnostics.sslExpiresAt,
      propagationJson: JSON.stringify(diagnostics.snapshot),
      errors: diagnostics.errors,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'CUSTOM_DOMAIN_VERIFIED',
      resourceType: 'tenant_domain',
      resourceId: domainRecord.domain,
      metadata: {
        dnsStatus: diagnostics.dnsStatus,
        sslStatus: diagnostics.sslStatus,
        errorCount: diagnostics.errors.length,
      },
      ipAddress: req.ip,
    });

    res.json({
      domain: saved.domain,
      snapshot: diagnostics.snapshot,
      newErrors: saved.newErrors,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'DNS/SSL verification run failed',
    });
  }
});

apiRouter.get('/domains/:id/proxy-config', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canExportProxyConfig || caps.canManageCustomDomains,
      'Proxy configuration export requires Admin, Merchant, or Tech Support role.'
    );
    const domainId = Number(req.params.id);
    const domainRecord = await getTenantDomainById(domainId);
    if (!domainRecord) return res.status(404).json({ error: 'Custom domain not found' });

    const upstreamHost = String(req.query.upstream || '127.0.0.1:3000');
    res.json({
      domain: domainRecord.domain,
      nginxConfig: generateNginxVirtualHostConfig(domainRecord as any, upstreamHost),
      caddyConfig: generateCaddyfileConfig(domainRecord as any, upstreamHost),
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to generate proxy configuration',
    });
  }
});

apiRouter.delete('/domains/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canManageCustomDomains,
      'Custom domain deletion requires Admin, Merchant, or Tech Support role.'
    );
    const domainId = Number(req.params.id);
    const existing = await getTenantDomainById(domainId);
    if (!existing) return res.status(404).json({ error: 'Custom domain not found' });

    const result = await deleteTenantDomain(domainId);
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'CUSTOM_DOMAIN_DELETED',
      resourceType: 'tenant_domain',
      resourceId: existing.domain,
      ipAddress: req.ip,
    });
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to delete custom domain',
    });
  }
});

// ==================== BLOG, NEWS & CONFIGURABLE PUBLIC COMMENTS ====================

apiRouter.post('/blog/posts', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canPublishBlog,
      'Publishing Blog & News articles requires Super Admin, Admin, Merchant, Photographer, or Marketing/Operations Staff.'
    );
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const content = String(body.content || '').trim();
    if (!title || !content) {
      return res.status(400).json({ error: 'Article title and content are required.' });
    }

    const post = await createBlogPost({
      merchantId: body.merchantId ? Number(body.merchantId) : null,
      title,
      excerpt: String(body.excerpt || content.slice(0, 160)),
      content,
      coverUrl: String(
        body.coverUrl || '/src/assets/images/blog_lighting_editorial_1795162239941.jpg'
      ),
      category: String(body.category || 'Studio News'),
      authorUid: req.user!.uid,
      authorName: actor.dbUser?.fullName || req.user!.name || req.user!.email || 'Editorial Team',
      authorRole: actor.role,
      status: body.status === 'draft' ? 'draft' : 'published',
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'BLOG_POST_CREATED',
      resourceType: 'blog_post',
      resourceId: post.slug,
      metadata: { category: post.category, status: post.status },
      ipAddress: req.ip,
    });

    res.status(201).json({ post });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to publish article',
    });
  }
});

apiRouter.patch('/blog/posts/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canPublishBlog,
      'Insufficient role to update Blog post status.'
    );
    const postId = Number(req.params.id);
    const status = req.body?.status === 'draft' ? 'draft' : 'published';
    const updated = await updateBlogPostStatus(postId, status);
    if (!updated) return res.status(404).json({ error: 'Article not found' });
    res.json({ post: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update article',
    });
  }
});

apiRouter.post('/blog/posts/:id/comments', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const postId = Number(req.params.id);
    const post = await getBlogPostById(postId);
    if (!post) return res.status(404).json({ error: 'Blog post not found' });

    const bootstrap = await getBootstrapData();
    const policy = resolveEffectiveBlogCommentPolicy(
      bootstrap.platformSettings,
      post.merchantId
    );

    if (policy === 'sso_required' && !req.user) {
      return res.status(401).json({
        error: 'Google SSO Sign-In is required by this studio before submitting public comments.',
        policyApplied: policy,
      });
    }

    const content = String(req.body?.content || '').trim();
    if (!content) {
      return res.status(400).json({ error: 'Comment text cannot be empty.' });
    }

    const actorUser = req.user ? await getUserByUid(req.user.uid) : null;
    const authorName =
      actorUser?.fullName ||
      req.user?.name ||
      String(req.body?.authorName || '').trim() ||
      'Public Reader';
    const authorEmail = actorUser?.email || req.user?.email || String(req.body?.authorEmail || '');
    const authorRole = actorUser?.role || 'public';

    const status = policy === 'approval_required' ? 'pending' : 'approved';
    const parentId =
      req.body?.parentId && Number(req.body.parentId) > 0 ? Number(req.body.parentId) : null;
    const comment = await createBlogComment({
      postId,
      parentId,
      authorUid: req.user?.uid || `guest-${Date.now()}`,
      authorName,
      authorEmail,
      authorRole,
      content,
      status,
    });

    res.status(201).json({ comment, policyApplied: policy });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to post comment',
    });
  }
});

apiRouter.post('/blog/posts/:id/react', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const postId = Number(req.params.id);
    const post = await getBlogPostById(postId);
    if (!post) return res.status(404).json({ error: 'Blog post not found' });

    const reactionType = ['like', 'helpful', 'clap'].includes(req.body?.reactionType)
      ? (req.body.reactionType as 'like' | 'helpful' | 'clap')
      : 'like';
    const actorUid =
      req.user?.uid ||
      String(req.body?.clientKey || '').trim() ||
      `guest-${String(req.ip || 'anon')}`;

    const result = await toggleBlogReaction({ postId, actorUid, reactionType });
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to toggle article reaction',
    });
  }
});

apiRouter.post('/blog/posts/:id/rate', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const postId = Number(req.params.id);
    const post = await getBlogPostById(postId);
    if (!post) return res.status(404).json({ error: 'Blog post not found' });

    const ratingNum = Number(req.body?.rating || 0);
    if (!Number.isFinite(ratingNum) || ratingNum < 1 || ratingNum > 5) {
      return res.status(400).json({ error: 'Rating must be between 1 and 5 stars.' });
    }
    const actorUser = req.user ? await getUserByUid(req.user.uid) : null;
    const actorUid =
      req.user?.uid ||
      String(req.body?.clientKey || '').trim() ||
      `guest-${String(req.ip || 'anon')}`;
    const actorName =
      actorUser?.fullName || req.user?.name || String(req.body?.actorName || 'Public Reader');

    const rating = await upsertBlogRating({
      postId,
      actorUid,
      actorName,
      rating: ratingNum,
    });
    res.json({ rating });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to submit article rating',
    });
  }
});

apiRouter.patch('/blog/comments/:id/moderate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canModerateComments,
      'Moderation requires Admin, Merchant, or Moderator/Marketing Staff role.'
    );
    const commentId = Number(req.params.id);
    const status = req.body?.status === 'rejected' ? 'rejected' : 'approved';
    const updated = await moderateBlogComment(
      commentId,
      status,
      req.user!.email || actor.role
    );
    if (!updated) return res.status(404).json({ error: 'Comment not found' });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'BLOG_COMMENT_MODERATED',
      resourceType: 'blog_comment',
      resourceId: String(commentId),
      metadata: { status },
      ipAddress: req.ip,
    });

    res.json({ comment: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Comment moderation failed',
    });
  }
});

apiRouter.delete('/blog/comments/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canModerateComments,
      'Deleting comments requires Admin, Merchant, or Moderator/Marketing Staff role.'
    );
    const commentId = Number(req.params.id);
    const deleted = await deleteBlogComment(commentId);
    if (!deleted) return res.status(404).json({ error: 'Comment not found' });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'BLOG_COMMENT_DELETED',
      resourceType: 'blog_comment',
      resourceId: String(commentId),
      ipAddress: req.ip,
    });
    res.json(deleted);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to delete comment',
    });
  }
});

apiRouter.patch('/governance/blog', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canManageBusinessSettings,
      'Updating blog comment governance requires Super Admin or Business Admin.'
    );
    const bootstrap = await getBootstrapData();
    const current = parseBlogGovernanceConfig(bootstrap.platformSettings);
    const validPolicies: BlogCommentPolicy[] = [
      'instant_publish',
      'approval_required',
      'sso_required',
    ];

    const next = { ...current, tenantOverrides: { ...current.tenantOverrides } };

    if (req.body?.defaultCommentPolicy !== undefined) {
      if (actor.role !== 'super_admin' && actor.role !== 'admin') {
        return res.status(403).json({ error: 'Only Super Admin or Admin can update global default policy.' });
      }
      const p = String(req.body.defaultCommentPolicy) as BlogCommentPolicy;
      if (!validPolicies.includes(p)) {
        return res.status(400).json({ error: 'Invalid defaultCommentPolicy value.' });
      }
      next.defaultCommentPolicy = p;
    }

    if (typeof req.body?.allowGuestRead === 'boolean') {
      next.allowGuestRead = req.body.allowGuestRead;
    }

    if (req.body?.merchantId && req.body?.tenantPolicy) {
      const tp = String(req.body.tenantPolicy);
      const midKey = String(req.body.merchantId);
      if (tp === 'inherit_default') {
        delete next.tenantOverrides[midKey];
      } else if (validPolicies.includes(tp as BlogCommentPolicy)) {
        next.tenantOverrides[midKey] = tp as BlogCommentPolicy;
      } else {
        return res.status(400).json({ error: 'Invalid tenant comment policy.' });
      }
    }

    await updatePlatformSettings({
      blogConfigJson: JSON.stringify(next),
      updatedBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'BLOG_GOVERNANCE_UPDATED',
      resourceType: 'governance',
      resourceId: 'blog_comments',
      metadata: next as unknown as Record<string, unknown>,
      ipAddress: req.ip,
    });

    res.json({ blogConfig: next });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to save blog governance config',
    });
  }
});

// ==================== EXTERNAL KYC PLATFORM ADAPTERS & WEBHOOKS ====================

apiRouter.get('/kyc/providers', optionalAuth, async (_req, res) => {
  try {
    const bootstrap = await getBootstrapData();
    const governance = parseKycGovernanceConfig(bootstrap.platformSettings);
    res.json({
      providers: listKycProvidersWithStatus(),
      governance,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to read KYC provider descriptors',
    });
  }
});

apiRouter.get('/kyc/submissions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await getActorWithCapabilities(req);
    const all = await listKycSubmissions();
    const visible = actor.caps.canReviewKyc
      ? all
      : all.filter((s) => s.userUid === req.user!.uid);
    res.json({ submissions: visible });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to load KYC submissions',
    });
  }
});

apiRouter.post('/kyc/submit', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canSubmitKyc,
      'Please sign in with an account to submit e-KYC verification.'
    );
    const body = req.body || {};
    const idNumber = String(body.idNumber || '').trim();
    const fullName = String(body.fullName || actor.dbUser?.fullName || '').trim();
    if (!idNumber || !fullName) {
      return res.status(400).json({ error: 'Full legal name and ID/NIK number are required.' });
    }

    const bootstrap = await getBootstrapData();
    const merchantId = body.merchantId ? Number(body.merchantId) : null;
    const validProviders: KycProviderId[] = [
      'verihubs',
      'vida',
      'sumsub',
      'stripe_identity',
      'persona',
    ];
    const provider: KycProviderId = validProviders.includes(body.provider)
      ? body.provider
      : resolveEffectiveKycProvider(bootstrap.platformSettings, merchantId);

    const documentType = ['ktp', 'passport', 'sim', 'npwp'].includes(body.documentType)
      ? body.documentType
      : 'ktp';

    const dispatchResult = await dispatchExternalKycVerification({
      provider,
      userUid: req.user!.uid,
      fullName,
      idNumber,
      documentType,
      dateOfBirth: body.dateOfBirth ? String(body.dateOfBirth) : undefined,
      selfieReference: body.selfieReference ? String(body.selfieReference) : undefined,
    });

    const sanitizedAttachment =
      body.attachment && typeof body.attachment === 'object' && body.attachment.key
        ? {
            key: sanitizeStorageKey(String(body.attachment.key)),
            driver: String(body.attachment.driver || 'local_disk'),
            filename: sanitizeStorageKey(String(body.attachment.filename || 'document')),
            contentType: String(body.attachment.contentType || 'application/octet-stream'),
            size: Number(body.attachment.size || 0),
          }
        : null;

    const submission = await createKycSubmission({
      userUid: req.user!.uid,
      merchantId,
      provider,
      applicantId: dispatchResult.applicantId,
      documentType,
      maskedIdNumber: maskIdNumber(idNumber),
      fullName,
      submissionMode: dispatchResult.submissionMode,
      status: dispatchResult.status,
      riskScore: dispatchResult.riskScore,
      checksSummaryJson: JSON.stringify({
        ...dispatchResult.checksSummary,
        ...(sanitizedAttachment ? { attachment: sanitizedAttachment } : {}),
      }),
      webhookPayloadJson: JSON.stringify(dispatchResult.rawResponsePreview),
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'KYC_VERIFICATION_SUBMITTED',
      resourceType: 'kyc_submission',
      resourceId: submission.applicantId,
      metadata: {
        provider,
        documentType,
        submissionMode: dispatchResult.submissionMode,
        hasAttachment: Boolean(sanitizedAttachment),
      },
      ipAddress: req.ip,
    });

    res.status(201).json({ submission });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'KYC submission failed',
    });
  }
});

apiRouter.get('/kyc/:id/attachment', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await getActorWithCapabilities(req);
    const kycId = Number(req.params.id);
    const sub = await getKycSubmissionById(kycId);
    if (!sub) {
      return res.status(404).json({ error: 'KYC submission not found.' });
    }
    if (!actor.caps.canReviewKyc && sub.userUid !== req.user!.uid) {
      return res.status(403).json({ error: 'Forbidden: KYC attachment access denied.' });
    }
    let attachmentKey = '';
    try {
      const checks = JSON.parse(sub.checksSummaryJson || '{}');
      attachmentKey = checks?.attachment?.key ? sanitizeStorageKey(String(checks.attachment.key)) : '';
    } catch {
      attachmentKey = '';
    }
    if (!attachmentKey) {
      return res.status(404).json({ error: 'No attachment linked to this KYC submission.' });
    }
    const rawStorageJson = await getRawStorageConfigJson().catch(() => '{}');
    const found = await readNodeStorageObject({
      storageConfigJson: rawStorageJson,
      key: attachmentKey,
    });
    if (!found) {
      return res.status(404).json({ error: 'Attachment file not found in storage.' });
    }
    res.setHeader('Content-Type', found.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeStorageKey(found.filename)}"`);
    res.send(found.buffer);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to read KYC attachment',
    });
  }
});

apiRouter.patch('/kyc/:id/review', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canReviewKyc,
      'Manual KYC approval/rejection requires Super Admin or Business Admin role.'
    );
    const kycId = Number(req.params.id);
    const status = req.body?.status === 'rejected' ? 'rejected' : 'verified';
    const updated = await updateKycSubmissionStatus({
      id: kycId,
      status,
      reviewedBy: req.user!.email || actor.role,
    });
    if (!updated) return res.status(404).json({ error: 'KYC submission not found' });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: `KYC_${status.toUpperCase()}`,
      resourceType: 'kyc_submission',
      resourceId: updated.applicantId,
      metadata: { provider: updated.provider, userUid: updated.userUid },
      ipAddress: req.ip,
    });

    res.json({ submission: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to review KYC submission',
    });
  }
});

apiRouter.post('/webhooks/kyc/:provider', async (req, res) => {
  try {
    const configuredSecret = process.env.KYC_WEBHOOK_SECRET || '';
    const incoming = String(req.headers['x-kyc-webhook-secret'] || '');
    const authCheck = await verifyWebhookSecretOrFailClosed(configuredSecret, incoming, 'KYC');
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ error: authCheck.error });
    }

    const provider = String(req.params.provider) as KycProviderId;
    const applicantId = String(
      req.body?.applicantId || req.body?.applicant_id || req.body?.reference_id || ''
    ).trim();
    if (!applicantId) {
      return res.status(400).json({ error: 'applicantId or reference_id required in webhook payload' });
    }

    const rawStatus = String(req.body?.status || 'verified').toLowerCase();
    const mappedStatus: 'pending' | 'in_review' | 'verified' | 'rejected' =
      rawStatus === 'rejected' || rawStatus === 'failed'
        ? 'rejected'
        : rawStatus === 'pending'
          ? 'pending'
          : rawStatus === 'in_review'
            ? 'in_review'
            : 'verified';

    const updated = await updateKycSubmissionStatus({
      applicantId,
      status: mappedStatus,
      reviewedBy: `webhook:${provider}`,
      webhookPayloadJson: JSON.stringify(req.body || {}),
    });

    if (!updated) {
      return res.status(404).json({ error: `KYC applicant "${applicantId}" not found` });
    }

    await appendAuditLog({
      actorUid: 'kyc-webhook',
      actorEmail: `${provider}@webhooks.lensastudio.id`,
      actorRole: 'system',
      action: 'KYC_WEBHOOK_PROCESSED',
      resourceType: 'kyc_submission',
      resourceId: applicantId,
      metadata: { provider, status: mappedStatus },
      ipAddress: req.ip,
    });

    res.json({ received: true, submission: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'KYC webhook processing error',
    });
  }
});

apiRouter.patch('/governance/kyc', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps) => caps.canManageBusinessSettings,
      'Updating KYC provider governance requires Super Admin or Business Admin.'
    );
    const bootstrap = await getBootstrapData();
    const current = parseKycGovernanceConfig(bootstrap.platformSettings);
    const validProviders: KycProviderId[] = [
      'verihubs',
      'vida',
      'sumsub',
      'stripe_identity',
      'persona',
    ];

    const next = { ...current, tenantOverrides: { ...current.tenantOverrides } };

    if (req.body?.defaultProvider !== undefined) {
      const p = String(req.body.defaultProvider) as KycProviderId;
      if (!validProviders.includes(p)) {
        return res.status(400).json({ error: 'Invalid defaultProvider.' });
      }
      next.defaultProvider = p;
    }

    if (typeof req.body?.requireMerchantKyc === 'boolean') {
      next.requireMerchantKyc = req.body.requireMerchantKyc;
    }

    if (req.body?.merchantId && req.body?.tenantProvider) {
      const tp = String(req.body.tenantProvider);
      const midKey = String(req.body.merchantId);
      if (tp === 'inherit_default') {
        delete next.tenantOverrides[midKey];
      } else if (validProviders.includes(tp as KycProviderId)) {
        next.tenantOverrides[midKey] = tp as KycProviderId;
      } else {
        return res.status(400).json({ error: 'Invalid tenantProvider override.' });
      }
    }

    await updatePlatformSettings({
      kycConfigJson: JSON.stringify(next),
      updatedBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'KYC_GOVERNANCE_UPDATED',
      resourceType: 'governance',
      resourceId: 'kyc_providers',
      metadata: next as unknown as Record<string, unknown>,
      ipAddress: req.ip,
    });

    res.json({ kycConfig: next });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update KYC governance config',
    });
  }
});

// ==================== WHATSAPP MULTI-GATEWAY & SELF-HOSTED BRIDGE ====================

apiRouter.post('/whatsapp/probe-node', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const nodeStatus = await probeWhatsappGatewayNode(req.body?.provider);
    res.json({ nodeStatus });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to probe WhatsApp gateway node',
    });
  }
});

apiRouter.get('/whatsapp/deployment-artifacts', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const settings = await getPlatformSettingsRecord();
    const waCfg = parseWhatsappGatewayConfig(settings.whatsappConfigJson);
    const baseUrl = (
      process.env.APP_URL || `${req.protocol}://${req.get('host')}`
    ).replace(/\/$/, '');
    const artifacts = buildWhatsappBridgeArtifacts(baseUrl, waCfg);
    res.json(artifacts);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to generate VPS/Pterodactyl bridge artifacts',
    });
  }
});

apiRouter.get('/webhooks/whatsapp/waba_official', async (req, res) => {
  try {
    const mode = String(req.query['hub.mode'] || '');
    const token = String(req.query['hub.verify_token'] || '');
    const challenge = String(req.query['hub.challenge'] || '');
    const settings = await getPlatformSettingsRecord();
    const waCfg = parseWhatsappGatewayConfig(settings.whatsappConfigJson);

    if (mode === 'subscribe' && token && token === waCfg.waba_official.verifyToken) {
      return res.status(200).type('text/plain').send(challenge);
    }
    return res.status(403).json({ error: 'Meta WABA webhook verify_token mismatch' });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'WABA verification failed' });
  }
});

apiRouter.post('/webhooks/whatsapp/:provider', async (req, res) => {
  try {
    const provider = String(req.params.provider || 'baileys_selfhost');
    const settings = await getPlatformSettingsRecord();
    const waCfg = parseWhatsappGatewayConfig(settings.whatsappConfigJson);

    const incomingSecret = String(
      req.headers['x-bridge-secret'] ||
        req.headers['x-webhook-secret'] ||
        (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    );
    const expectedSecret =
      provider === 'zapo_selfhost'
        ? waCfg.zapo_selfhost.bridgeSecret || waCfg.webhookSharedSecret
        : provider === 'baileys_selfhost'
          ? waCfg.baileys_selfhost.bridgeSecret || waCfg.webhookSharedSecret
          : waCfg.webhookSharedSecret;

    if (provider !== 'waba_official') {
      const authCheck = await verifyWebhookSecretOrFailClosed(
        expectedSecret,
        incomingSecret,
        'WhatsApp bridge'
      );
      if (!authCheck.ok) {
        return res.status(authCheck.status).json({ error: authCheck.error });
      }
    }

    const body = req.body || {};
    const validProvider = [
      'waba_official',
      'fonnte',
      'wablas',
      'starsender',
      'baileys_selfhost',
      'zapo_selfhost',
    ].includes(provider)
      ? (provider as any)
      : waCfg.activeProvider;

    const wabaEntryStatus = body?.entry?.[0]?.changes?.[0]?.value?.statuses?.[0]?.status;
    const nextState =
      body.state === 'connected' || body.event === 'session_connected' || Boolean(wabaEntryStatus)
        ? 'connected'
        : body.state === 'qr_ready' || body.event === 'qr_updated' || body.qr
          ? 'qr_ready'
          : body.state === 'disconnected' || body.event === 'session_disconnected'
            ? 'disconnected'
            : waCfg.nodeStatus?.state || 'connected';

    waCfg.nodeStatus = {
      provider: validProvider,
      state: nextState,
      phoneNumber: String(body.phoneNumber || waCfg.nodeStatus?.phoneNumber || waCfg.senderNumber),
      lastHeartbeatAt: new Date().toISOString(),
      lastQrText: body.qr ? String(body.qr) : undefined,
      lastError: body.lastError ? String(body.lastError) : undefined,
    };

    await updatePlatformSettings({
      whatsappConfigJson: JSON.stringify(waCfg),
      updatedBy: `webhook:${provider}`,
    });

    await appendAuditLog({
      actorUid: 'whatsapp-bridge',
      actorEmail: `${provider}@bridge.lensastudio.id`,
      actorRole: 'system',
      action: 'WHATSAPP_BRIDGE_HEARTBEAT',
      resourceType: 'whatsapp_gateway',
      resourceId: provider,
      metadata: {
        event: body.event || (wabaEntryStatus ? `waba_status_${wabaEntryStatus}` : 'status_sync'),
        state: nextState,
        phoneNumber: waCfg.nodeStatus.phoneNumber,
      },
      ipAddress: req.ip,
    });

    res.status(200).json({ received: true, nodeStatus: waCfg.nodeStatus });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'WhatsApp webhook error',
    });
  }
});

// ==================== WHMCS INVOICE PDF & ACCOUNTING BATCH EXPORTS ====================

apiRouter.get('/invoices/export', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const format = String(req.query.format || 'pdf').toLowerCase();
    const month = String(req.query.month || 'all');
    const merchantFilter = String(req.query.merchantId || 'all');
    const statusFilter = String(req.query.status || 'all').toLowerCase();
    const taxMode: InvoiceTaxMode =
      String(req.query.taxMode || 'inclusive') === 'exclusive' ? 'exclusive' : 'inclusive';

    const data = await getBootstrapData();
    const filteredBookings = data.bookings.filter((b) => {
      if (month !== 'all' && month && !b.sessionDate.startsWith(month)) return false;
      if (merchantFilter !== 'all' && String(b.merchantId) !== merchantFilter) return false;
      if (statusFilter === 'paid') {
        return ['paid', 'confirmed', 'in_progress', 'completed'].includes(b.status);
      }
      if (statusFilter === 'unpaid') {
        return b.status === 'pending_payment';
      }
      return true;
    });

    const invoices = filteredBookings.map((booking) =>
      buildWhmcsInvoiceRecord({
        booking,
        payment: data.payments.find((p) => p.bookingId === booking.id),
        merchant: data.merchants.find((m) => m.id === booking.merchantId),
        pkg: data.packages.find((p) => p.id === booking.packageId),
        taxMode,
      })
    );

    const periodTag = month === 'all' ? 'all-periods' : month;
    const studioObj =
      merchantFilter !== 'all'
        ? data.merchants.find((m) => String(m.id) === merchantFilter)
        : undefined;
    const studioLabel = studioObj ? studioObj.studioName : 'All Merchants';

    if (format === 'csv') {
      const csv = generateAccountingCsv(invoices);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="lensastudio-accounting-${periodTag}.csv"`
      );
      return res.status(200).send(csv);
    }

    if (format === 'zip') {
      const zipBuf = await generateBatchInvoicesZipBuffer(invoices);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="lensastudio-invoices-${periodTag}.zip"`
      );
      return res.status(200).send(zipBuf);
    }

    const pdfBuf = await generateBatchMergedPdfBuffer(invoices, {
      periodLabel: month === 'all' ? 'All Dates' : month,
      studioLabel,
      statusFilter,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="lensastudio-batch-invoices-${periodTag}.pdf"`
    );
    return res.status(200).send(pdfBuf);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Batch invoice export failed',
    });
  }
});

apiRouter.get('/invoices/:bookingId/pdf', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const bookingId = Number(req.params.bookingId);
    const bookingCodeQuery = String(req.query.bookingCode || '').trim();
    const taxMode: InvoiceTaxMode =
      String(req.query.taxMode || 'inclusive') === 'exclusive' ? 'exclusive' : 'inclusive';

    const data = await getBootstrapData();
    const booking = data.bookings.find((b) => b.id === bookingId);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found for invoice PDF.' });
    }

    // Require signed-in user or exact bookingCode possession (prevents sequential ID scraping)
    if (!req.user && bookingCodeQuery !== booking.bookingCode) {
      return res.status(401).json({
        error: 'Provide matching bookingCode or sign in to download this PDF invoice.',
      });
    }

    const inv = buildWhmcsInvoiceRecord({
      booking,
      payment: data.payments.find((p) => p.bookingId === booking.id),
      merchant: data.merchants.find((m) => m.id === booking.merchantId),
      pkg: data.packages.find((p) => p.id === booking.packageId),
      taxMode,
    });

    const pdfBuf = await generateSingleInvoicePdfBuffer(inv);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${inv.invoiceNumber}.pdf"`);
    return res.status(200).send(pdfBuf);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to generate WHMCS invoice PDF',
    });
  }
});

apiRouter.post('/invoices/:bookingId/send', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canOperateBookings || caps.canManageBusinessSettings,
      'Dispatching invoice receipts requires Booking Operator, Finance, Merchant, or Admin role.'
    );
    const bookingId = Number(req.params.bookingId);
    const channel = String(req.body?.channel || 'whatsapp') === 'email' ? 'email' : 'whatsapp';
    const taxMode: InvoiceTaxMode =
      String(req.body?.taxMode || 'inclusive') === 'exclusive' ? 'exclusive' : 'inclusive';

    const data = await getBootstrapData();
    const booking = data.bookings.find((b) => b.id === bookingId);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found for invoice dispatch.' });
    }

    const payment = data.payments.find((p) => p.bookingId === booking.id);
    const merchant = data.merchants.find((m) => m.id === booking.merchantId);
    const pkg = data.packages.find((p) => p.id === booking.packageId);
    const inv = buildWhmcsInvoiceRecord({
      booking,
      payment,
      merchant,
      pkg,
      taxMode,
    });

    const formattedTotal =
      inv.currency === 'USD'
        ? `$${inv.totalAmount.toFixed(2)} USD`
        : `Rp ${Math.round(inv.totalAmount).toLocaleString('id-ID')}`;
    const qrisRef = payment?.externalRef || booking.bookingCode;
    const invoiceSummary =
      `Invoice ${inv.invoiceNumber} (${inv.status}) — ${merchant?.studioName || 'LensaStudio'}\n` +
      `Pelanggan: ${booking.customerName} | Sesi: ${booking.sessionDate} ${booking.startTime}\n` +
      `Total: ${formattedTotal} (PPN 11% ${taxMode}) | Ref: ${qrisRef}`;

    if (channel === 'whatsapp') {
      const dispatch = await dispatchWhatsappMessage({
        bookingId: booking.id,
        merchantId: booking.merchantId,
        recipient: booking.customerWhatsapp,
        message: invoiceSummary,
        templateKey: `invoice_dispatch_${inv.invoiceNumber}`,
      });

      await appendAuditLog({
        actorUid: req.user!.uid,
        actorEmail: req.user!.email || 'admin',
        actorRole: 'admin',
        action: 'INVOICE_SENT_WHATSAPP',
        resourceType: 'invoice',
        resourceId: inv.invoiceNumber,
        metadata: {
          bookingCode: booking.bookingCode,
          merchantId: booking.merchantId,
          provider: dispatch.provider,
          status: dispatch.status,
          recipient: dispatch.recipient,
        },
        ipAddress: req.ip,
      });

      return res.json({
        ok: dispatch.ok,
        channel: 'whatsapp',
        invoiceNumber: inv.invoiceNumber,
        provider: dispatch.provider,
        detail: dispatch.detail,
        recipient: dispatch.recipient,
      });
    }

    await logNotification({
      bookingId: booking.id,
      channel: 'email',
      recipient: booking.customerEmail,
      templateKey: `invoice_dispatch_${inv.invoiceNumber}`,
      messagePreview: invoiceSummary,
      status: 'sent',
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'INVOICE_SENT_EMAIL',
      resourceType: 'invoice',
      resourceId: inv.invoiceNumber,
      metadata: {
        bookingCode: booking.bookingCode,
        merchantId: booking.merchantId,
        recipient: booking.customerEmail,
        taxMode,
      },
      ipAddress: req.ip,
    });

    return res.json({
      ok: true,
      channel: 'email',
      invoiceNumber: inv.invoiceNumber,
      provider: 'smtp',
      detail: `Invoice ${inv.invoiceNumber} emailed to ${booking.customerEmail}.`,
      recipient: booking.customerEmail,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to dispatch invoice receipt',
    });
  }
});

// ==================== DYNAMIC QRIS (AUTO / CUSTOM WHMCS) ====================

apiRouter.post('/payments/:id/regenerate-qris', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const paymentId = Number(req.params.id);
    const amountMode = String(req.body?.amountMode || 'auto') === 'custom' ? 'custom' : 'auto';
    const customAmountIdr = Number(req.body?.customAmountIdr || 0);
    const bookingCodeQuery = String(req.body?.bookingCode || '').trim();

    const record = await getPaymentAndBookingById(paymentId);
    if (!record || !record.payment) {
      return res.status(404).json({ error: 'Payment record not found.' });
    }
    if (!req.user && record.booking && bookingCodeQuery !== record.booking.bookingCode) {
      return res.status(401).json({
        error: 'Provide matching bookingCode or sign in to regenerate dynamic QRIS.',
      });
    }
    if (record.payment.status === 'paid') {
      return res.status(400).json({ error: 'Payment is already settled (PAID).' });
    }

    const data = await getBootstrapData();
    const booking = record.booking || data.bookings.find((b) => b.id === record.payment.bookingId);
    const pkg = booking ? data.packages.find((p) => p.id === booking.packageId) : undefined;
    const baseServiceIdr = pkg?.priceIdr || booking?.totalAmountIdr || record.payment.amount || 100000;

    const targetAmountIdr =
      amountMode === 'custom'
        ? Math.max(1000, Math.round(customAmountIdr))
        : Math.max(1000, Math.round(baseServiceIdr));

    const updatedPayment = await updatePendingPaymentQris({
      paymentId,
      amountIdr: targetAmountIdr,
      referenceCode: booking?.bookingCode || record.payment.externalRef,
    });
    if (!updatedPayment) {
      return res.status(404).json({ error: 'Unable to update pending QRIS payment.' });
    }

    const qrDataUrl = updatedPayment.qrisPayload
      ? await QRCode.toDataURL(updatedPayment.qrisPayload, { width: 280, margin: 1 })
      : '';

    return res.json({
      payment: updatedPayment,
      qrDataUrl,
      amountIdr: targetAmountIdr,
      amountMode,
      qrisPayload: updatedPayment.qrisPayload,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to regenerate dynamic QRIS',
    });
  }
});

apiRouter.post('/qris/generate-custom', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertCapability(
      req,
      (caps) => caps.canOperateBookings || caps.canManageBusinessSettings,
      'Generating custom QRIS payment links requires Booking Operator, Finance, Merchant, or Admin role.'
    );
    const data = await getBootstrapData();
    const bookingId = req.body?.bookingId ? Number(req.body.bookingId) : undefined;
    const amountMode = String(req.body?.amountMode || 'auto') === 'custom' ? 'custom' : 'auto';
    const taxMode: InvoiceTaxMode =
      String(req.body?.taxMode || 'inclusive') === 'exclusive' ? 'exclusive' : 'inclusive';
    const sendWhatsapp = Boolean(req.body?.sendWhatsapp);
    const updatePaymentRecord = req.body?.updatePaymentRecord !== false;

    const booking = bookingId ? data.bookings.find((b) => b.id === bookingId) : undefined;
    const merchantId = Number(req.body?.merchantId || booking?.merchantId || data.merchants[0]?.id || 1);
    const merchant = data.merchants.find((m) => m.id === merchantId) || data.merchants[0];
    if (!merchant) {
      return res.status(404).json({ error: 'Merchant studio not found.' });
    }

    const pkg = booking ? data.packages.find((p) => p.id === booking.packageId) : undefined;
    const rawAutoIdr = pkg?.priceIdr || booking?.totalAmountIdr || 1500000;
    const rawCustomIdr = Number(req.body?.customAmountIdr || rawAutoIdr);
    const baseIdr = amountMode === 'custom' ? Math.max(1000, Math.round(rawCustomIdr)) : rawAutoIdr;
    const finalAmountIdr =
      taxMode === 'exclusive' ? Math.round(baseIdr * 1.11) : Math.round(baseIdr);

    const invoiceNumber = booking
      ? buildSequentialInvoiceNumber(booking)
      : `INV-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 8999))}`;
    const referenceCode = String(req.body?.referenceCode || booking?.bookingCode || invoiceNumber);

    let payment = booking ? data.payments.find((p) => p.bookingId === booking.id) : undefined;
    let qrisPayload = generateDynamicQrisPayload({
      merchantId: merchant.qrisMerchantId,
      merchantName: merchant.qrisMerchantName,
      merchantCity: merchant.city,
      amountIdr: finalAmountIdr,
      referenceCode,
    });

    if (payment && payment.status !== 'paid' && updatePaymentRecord) {
      const updated = await updatePendingPaymentQris({
        paymentId: payment.id,
        amountIdr: finalAmountIdr,
        referenceCode,
      });
      if (updated) {
        payment = updated as any;
        qrisPayload = updated.qrisPayload;
      }
    }

    const qrDataUrl = await QRCode.toDataURL(qrisPayload, { width: 300, margin: 1 });

    let whatsappDispatch: any = null;
    if (sendWhatsapp && booking?.customerWhatsapp) {
      const msg =
        `Tagihan Dynamic QRIS ${invoiceNumber} (${booking.bookingCode}) — ${merchant.studioName}\n` +
        `Nominal: Rp ${finalAmountIdr.toLocaleString('id-ID')} (${
          amountMode === 'custom' ? 'Custom/DP' : 'Auto Harga Jasa'
        }, PPN ${taxMode})\n` +
        `Silakan pindai QRIS atau cek invoice Anda untuk menyelesaikan transaksi.`;
      whatsappDispatch = await dispatchWhatsappMessage({
        bookingId: booking.id,
        merchantId: merchant.id,
        recipient: booking.customerWhatsapp,
        message: msg,
        templateKey: `dynamic_qris_${invoiceNumber}`,
      });
    }

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DYNAMIC_QRIS_GENERATED',
      resourceType: 'qris_invoice',
      resourceId: referenceCode,
      metadata: {
        invoiceNumber,
        merchantId: merchant.id,
        amountMode,
        taxMode,
        finalAmountIdr,
        updatedPayment: Boolean(payment && payment.status !== 'paid' && updatePaymentRecord),
      },
      ipAddress: req.ip,
    });

    return res.json({
      invoiceNumber,
      referenceCode,
      merchantId: merchant.id,
      merchantName: merchant.studioName,
      amountMode,
      taxMode,
      amountIdr: finalAmountIdr,
      qrisPayload,
      qrDataUrl,
      paymentId: payment?.id || null,
      whatsappDispatch,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to generate custom dynamic QRIS',
    });
  }
});

// ==================== PAYMENT REMINDERS BACKGROUND WORKER ====================

apiRouter.get('/workers/payment-reminders', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const data = await getBootstrapData();
    const settings = await getPlatformSettingsRecord();
    const schedule = parsePaymentReminderSchedule(settings.paymentConfigJson, data.merchants);
    const pendingCount = data.bookings.filter((b) => b.status === 'pending_payment').length;
    res.json({ schedule, pendingCount });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to read payment reminder worker status',
    });
  }
});

apiRouter.post('/workers/payment-reminders/run', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const merchantId = req.body?.merchantId ? Number(req.body.merchantId) : undefined;
    const forcePending = Boolean(req.body?.forcePending);
    const result = await runPaymentRemindersSweep({
      trigger: 'manual',
      actorEmail: req.user?.email || req.user?.uid || 'admin',
      merchantId,
      forcePending,
    });
    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to run payment reminder worker sweep',
    });
  }
});

// ==================== MERCHANTS MANAGEMENT (BUSINESS OWNER / SUPER ADMIN) ====================

apiRouter.post('/merchants', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const studioName = String(req.body?.studioName || '').trim();
    const city = String(req.body?.city || '').trim();
    if (!studioName || !city) {
      return res.status(400).json({ error: 'studioName and city are required.' });
    }
    const rawSlug = String(req.body?.slug || studioName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const slug = rawSlug || `studio-${Date.now()}`;
    const commissionRateBps = Math.max(
      0,
      Math.min(5000, Number(req.body?.commissionRateBps ?? 800))
    );

    const merchant = await createMerchantRecord({
      ownerUid: req.user!.uid,
      slug,
      studioName,
      tagline: String(req.body?.tagline || '').trim(),
      bio: String(req.body?.bio || '').trim(),
      city,
      address: String(req.body?.address || '').trim(),
      latitude: req.body?.latitude !== undefined ? Number(req.body.latitude) : undefined,
      longitude: req.body?.longitude !== undefined ? Number(req.body.longitude) : undefined,
      qrisMerchantId: String(req.body?.qrisMerchantId || '').trim() || undefined,
      qrisMerchantName: String(req.body?.qrisMerchantName || '').trim() || undefined,
      commissionRateBps,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'business_owner',
      actorRole: 'admin',
      action: 'MERCHANT_CREATED',
      resourceType: 'merchant',
      resourceId: String(merchant.id),
      metadata: { studioName: merchant.studioName, slug: merchant.slug, city: merchant.city },
      ipAddress: req.ip,
    });

    res.status(201).json({ merchant });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to create merchant branch',
    });
  }
});

// ==================== SUPER-ADMIN MERCHANT BILLING PORTAL (B2B & B2C) ====================

apiRouter.get('/billing/merchants', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const month = String(req.query.month || new Date().toISOString().slice(0, 7));
    const data = await getBootstrapData();
    const settings = await getPlatformSettingsRecord();
    const billingConfig = parseMerchantBillingConfig(settings.paymentConfigJson, data.merchants);

    const summaries = data.merchants.map((merchant) => {
      const subscription = billingConfig.subscriptions[merchant.id];
      const usage = computeMonthlyMerchantUsage({
        merchant,
        subscription,
        month,
        bookings: data.bookings,
        payments: data.payments,
        serviceMode: billingConfig.serviceMode,
      });
      return {
        merchant,
        subscription,
        usage,
      };
    });

    res.json({
      month,
      serviceMode: billingConfig.serviceMode,
      autoGenerateDayOfMonth: billingConfig.autoGenerateDayOfMonth,
      presets: PLAN_TIER_PRESETS,
      summaries,
      invoices: billingConfig.invoices,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to load merchant billing dashboard',
    });
  }
});

apiRouter.patch('/billing/mode', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const data = await getBootstrapData();
    const settings = await getPlatformSettingsRecord();
    const cfg = parseMerchantBillingConfig(settings.paymentConfigJson, data.merchants);

    const nextMode = String(req.body?.serviceMode || cfg.serviceMode);
    if (nextMode === 'b2b' || nextMode === 'b2c' || nextMode === 'hybrid') {
      cfg.serviceMode = nextMode;
    }
    if (req.body?.autoGenerateDayOfMonth !== undefined) {
      cfg.autoGenerateDayOfMonth = Math.max(
        1,
        Math.min(28, Number(req.body.autoGenerateDayOfMonth || 1))
      );
    }

    await saveMerchantBillingConfig(cfg, req.user?.email || req.user?.uid || 'super_admin');
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'super_admin',
      actorRole: 'super_admin',
      action: 'BILLING_SERVICE_MODE_UPDATED',
      resourceType: 'merchant_billing',
      resourceId: cfg.serviceMode,
      metadata: { serviceMode: cfg.serviceMode, autoGenerateDayOfMonth: cfg.autoGenerateDayOfMonth },
      ipAddress: req.ip,
    });

    res.json({
      serviceMode: cfg.serviceMode,
      autoGenerateDayOfMonth: cfg.autoGenerateDayOfMonth,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update billing mode',
    });
  }
});

apiRouter.patch('/billing/merchants/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const merchantId = Number(req.params.id);
    const data = await getBootstrapData();
    const settings = await getPlatformSettingsRecord();
    const cfg = parseMerchantBillingConfig(settings.paymentConfigJson, data.merchants);
    const current = cfg.subscriptions[merchantId];
    if (!current) {
      return res.status(404).json({ error: 'Merchant subscription not found.' });
    }

    const planTier: 'starter' | 'pro' | 'enterprise' =
      req.body?.planTier === 'starter' || req.body?.planTier === 'enterprise'
        ? req.body.planTier
        : req.body?.planTier === 'pro'
        ? 'pro'
        : current.planTier;
    const billingModel =
      req.body?.billingModel === 'flat_quota' ||
      req.body?.billingModel === 'commission_only' ||
      req.body?.billingModel === 'tier_plus_volume'
        ? req.body.billingModel
        : current.billingModel;

    cfg.subscriptions[merchantId] = {
      ...current,
      planTier,
      billingModel,
      baseMonthlyFeeIdr:
        req.body?.baseMonthlyFeeIdr !== undefined
          ? Math.max(0, Number(req.body.baseMonthlyFeeIdr))
          : current.baseMonthlyFeeIdr,
      includedQuotaBookings:
        req.body?.includedQuotaBookings !== undefined
          ? Math.max(0, Number(req.body.includedQuotaBookings))
          : current.includedQuotaBookings,
      perBookingFeeIdr:
        req.body?.perBookingFeeIdr !== undefined
          ? Math.max(0, Number(req.body.perBookingFeeIdr))
          : current.perBookingFeeIdr,
      overageFeePerBookingIdr:
        req.body?.overageFeePerBookingIdr !== undefined
          ? Math.max(0, Number(req.body.overageFeePerBookingIdr))
          : current.overageFeePerBookingIdr,
      commissionBps:
        req.body?.commissionBps !== undefined
          ? Math.max(0, Math.min(5000, Number(req.body.commissionBps)))
          : current.commissionBps,
      status:
        req.body?.status === 'past_due' || req.body?.status === 'paused'
          ? req.body.status
          : req.body?.status === 'active'
          ? 'active'
          : current.status,
    };

    await saveMerchantBillingConfig(cfg, req.user?.email || req.user?.uid || 'super_admin');
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'super_admin',
      actorRole: 'super_admin',
      action: 'MERCHANT_PLAN_UPDATED',
      resourceType: 'merchant_billing',
      resourceId: String(merchantId),
      metadata: { ...cfg.subscriptions[merchantId] },
      ipAddress: req.ip,
    });

    res.json({ subscription: cfg.subscriptions[merchantId] });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update merchant subscription plan',
    });
  }
});

apiRouter.post('/billing/invoices/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const month = String(req.body?.month || new Date().toISOString().slice(0, 7));
    const merchantId = req.body?.merchantId ? Number(req.body.merchantId) : undefined;
    const notifyWhatsapp = Boolean(req.body?.notifyWhatsapp);

    const result = await generateUsageInvoicesForMonth({
      month,
      merchantId,
      actorUid: req.user!.uid,
      actorEmail: req.user?.email || req.user?.uid || 'super_admin',
      notifyWhatsapp,
    });

    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to generate merchant billing invoices',
    });
  }
});

apiRouter.post('/billing/invoices/:id/pay', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const invoiceId = String(req.params.id || '');
    const data = await getBootstrapData();
    const settings = await getPlatformSettingsRecord();
    const cfg = parseMerchantBillingConfig(settings.paymentConfigJson, data.merchants);

    const inv = cfg.invoices.find((i) => i.id === invoiceId);
    if (!inv) {
      return res.status(404).json({ error: 'SaaS billing invoice not found.' });
    }
    inv.status = 'paid';
    inv.paidAt = new Date().toISOString();
    if (cfg.subscriptions[inv.merchantId]?.status === 'past_due') {
      cfg.subscriptions[inv.merchantId].status = 'active';
    }

    await saveMerchantBillingConfig(cfg, req.user?.email || req.user?.uid || 'super_admin');
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'super_admin',
      actorRole: 'super_admin',
      action: 'MERCHANT_USAGE_INVOICE_PAID',
      resourceType: 'merchant_billing',
      resourceId: invoiceId,
      metadata: { merchantId: inv.merchantId, totalDueIdr: inv.totalDueIdr },
      ipAddress: req.ip,
    });

    res.json({ invoice: inv });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to settle merchant invoice',
    });
  }
});

// ==================== BULK ACCOUNTING MIGRATION ZIP ====================

apiRouter.get('/accounting/export-bulk', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const data = await getBootstrapData();
    const month = String(req.query.month || 'all');
    const merchantIdRaw = String(req.query.merchantId || 'all');
    const merchantId = merchantIdRaw === 'all' ? 'all' : Number(merchantIdRaw);
    const status = String(req.query.status || 'all') as 'all' | 'paid' | 'unpaid';
    const taxMode: InvoiceTaxMode =
      String(req.query.taxMode || 'inclusive') === 'exclusive' ? 'exclusive' : 'inclusive';
    const layout = String(req.query.layout || 'flat') === 'per_merchant' ? 'per_merchant' : 'flat';

    const { buffer, filename, manifest } = await generateBulkAccountingZip({
      bookings: data.bookings,
      payments: data.payments,
      merchants: data.merchants,
      packages: data.packages,
      month,
      merchantId,
      status,
      taxMode,
      layout,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'ACCOUNTING_BULK_MIGRATION_EXPORT',
      resourceType: 'accounting_zip',
      resourceId: filename,
      metadata: manifest.counts,
      ipAddress: req.ip,
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to generate bulk accounting migration ZIP',
    });
  }
});

// ==================== SUPPORT TICKETS CENTER ====================

apiRouter.get('/tickets', optionalAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      const code = String(req.query.ticketCode || '').trim();
      const all = await listSupportTickets();
      const visible = code
        ? all.filter((t) => t.ticketCode.toLowerCase() === code.toLowerCase())
        : all.slice(0, 5);
      return res.json({ tickets: visible });
    }
    const actor = await getActorWithCapabilities(req);
    const canSeeAll =
      actor.role === 'super_admin' ||
      actor.role === 'admin' ||
      actor.role === 'merchant' ||
      actor.role === 'photographer' ||
      actor.role === 'staff';
    const code = String(req.query.ticketCode || '').trim();
    const rawTickets = await listSupportTickets(canSeeAll ? undefined : req.user.uid);
    const tickets = code
      ? rawTickets.filter((t) => t.ticketCode.toLowerCase().includes(code.toLowerCase()))
      : rawTickets;
    res.json({ tickets });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to load support tickets',
    });
  }
});

apiRouter.post('/tickets', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const subject = String(body.subject || '').trim();
    const initialMessage = String(body.message || '').trim();
    const requesterEmail = String(body.requesterEmail || req.user?.email || '').trim();
    if (!subject || !initialMessage || !requesterEmail) {
      return res.status(400).json({
        error: 'Subject, initial message, and requester email are required.',
      });
    }
    const actorUser = req.user ? await getUserByUid(req.user.uid) : null;
    const validCategories = ['booking', 'payment_qris', 'domain_ssl', 'cdn_drive', 'technical', 'general'];
    const validPriorities = ['low', 'normal', 'high', 'urgent'];

    const ticket = await createSupportTicket({
      merchantId: body.merchantId ? Number(body.merchantId) : null,
      bookingCode: String(body.bookingCode || '').trim(),
      requesterUid: req.user?.uid || `guest-${Date.now()}`,
      requesterName:
        actorUser?.fullName || req.user?.name || String(body.requesterName || 'Customer'),
      requesterEmail,
      subject,
      category: (validCategories.includes(body.category) ? body.category : 'general') as any,
      priority: (validPriorities.includes(body.priority) ? body.priority : 'normal') as any,
      initialMessage,
      senderRole: actorUser?.role || 'customer',
    });

    await appendAuditLog({
      actorUid: req.user?.uid || 'guest',
      actorEmail: requesterEmail,
      actorRole: actorUser?.role || 'customer',
      action: 'SUPPORT_TICKET_CREATED',
      resourceType: 'support_ticket',
      resourceId: ticket.ticketCode,
      metadata: { category: ticket.category, priority: ticket.priority },
      ipAddress: req.ip,
    });

    res.status(201).json({ ticket });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to submit support ticket',
    });
  }
});

apiRouter.post('/tickets/:id/messages', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const ticketId = Number(req.params.id);
    const message = String(req.body?.message || '').trim();
    if (!ticketId || !message) {
      return res.status(400).json({ error: 'Valid ticketId and non-empty message required.' });
    }
    const actorUser = req.user ? await getUserByUid(req.user.uid) : null;
    const added = await addSupportTicketMessage({
      ticketId,
      senderUid: req.user?.uid || `guest-${Date.now()}`,
      senderName:
        actorUser?.fullName || req.user?.name || String(req.body?.senderName || 'Guest User'),
      senderRole: actorUser?.role || 'customer',
      message,
    });
    if (!added) return res.status(404).json({ error: 'Support ticket not found.' });
    res.status(201).json({ message: added });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to append ticket message',
    });
  }
});

apiRouter.patch('/tickets/:id/status', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = await assertCapability(
      req,
      (caps, role) =>
        caps.canManageBusinessSettings ||
        caps.canOperateBookings ||
        role === 'staff' ||
        role === 'merchant',
      'Updating ticket status requires Admin, Merchant, or Support Staff.'
    );
    const ticketId = Number(req.params.id);
    const nextStatus = ['open', 'in_progress', 'resolved', 'closed'].includes(req.body?.status)
      ? (req.body.status as any)
      : 'in_progress';
    const updated = await updateSupportTicketStatus(ticketId, nextStatus);
    if (!updated) return res.status(404).json({ error: 'Support ticket not found.' });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || actor.role,
      actorRole: actor.role,
      action: 'SUPPORT_TICKET_STATUS_UPDATED',
      resourceType: 'support_ticket',
      resourceId: updated.ticketCode,
      metadata: { status: nextStatus },
      ipAddress: req.ip,
    });

    res.json({ ticket: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update ticket status',
    });
  }
});

// ==================== PUBLIC REST API v1 KEYS ADMIN ====================

apiRouter.get('/api-keys', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const keys = await getRawApiKeysList();
    res.json({ keys: keys.map((k) => ({ ...k, keyHash: '' })) });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to load public API keys',
    });
  }
});

apiRouter.post('/api-keys', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const label = String(req.body?.label || '').trim();
    const scopes = Array.isArray(req.body?.scopes)
      ? req.body.scopes.map((s: any) => String(s))
      : ['read:studios', 'read:packages', 'read:portfolio', 'read:blog'];

    const created = await createPublicApiKeyRecord({
      label: label || 'Storefront Read-Only Key',
      scopes,
      createdBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'PUBLIC_API_KEY_CREATED',
      resourceType: 'api_key',
      resourceId: created.record.id,
      metadata: { label: created.record.label, scopes: created.record.scopes },
      ipAddress: req.ip,
    });

    res.status(201).json({ key: created.record, rawSecretKey: created.rawSecretKey });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to create public API key',
    });
  }
});

apiRouter.delete('/api-keys/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const revoked = await revokePublicApiKeyRecord(
      String(req.params.id),
      req.user!.email || req.user!.uid
    );
    if (!revoked) return res.status(404).json({ error: 'API key not found.' });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'PUBLIC_API_KEY_REVOKED',
      resourceType: 'api_key',
      resourceId: revoked.id,
      ipAddress: req.ip,
    });

    res.json({ key: revoked });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to revoke API key',
    });
  }
});

// ==================== DEVELOPER MODE TELEMETRY & SECURITY AUDIT ====================

apiRouter.get('/dev/diagnostics', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const policy = await getActiveEnvironmentPolicy();
    if (policy.mode !== 'development') {
      return res.status(403).json({
        error: `Developer Mode telemetry & security inspector is locked in ${policy.mode} mode. Switch APP_ENV to development to inspect.`,
      });
    }
    const rawStorageJson = await getRawStorageConfigJson();
    const cdnVault = extractPublicVaultStatus(rawStorageJson);
    const apiKeys = await getRawApiKeysList();
    const checks = buildSecurityAuditReport({
      envMode: policy.mode,
      dbDriver: policy.dbDriverActive,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      hasCustomVaultSecret: Boolean(process.env.DRIVE_VAULT_SECRET),
      cdnVaultPersistent: Boolean(cdnVault.isPersistent),
      strictRbacEnforced: policy.enforceStrictAdminRbac,
      activeApiKeysCount: apiKeys.filter((k) => !k.revoked).length,
    });

    res.json({
      mode: policy.mode,
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      memoryUsageMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      policy,
      cdnVault,
      securityChecks: checks,
      requestLogs: listDevTelemetryLogs(),
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to gather developer diagnostics',
    });
  }
});



