import QRCode from 'qrcode';
import { INITIAL_SEED } from '../db/seed-data.ts';
import { generateDynamicQrisPayload } from '../lib/qris.ts';
import {
  DEMO_ACCOUNT_PRESETS,
  signDemoSessionToken,
  verifyDemoSessionToken,
} from '../lib/demo-session.ts';
import type {
  AiFeatureConfig,
  AppEnvironmentMode,
  BillingServiceMode,
  EnvironmentPolicy,
  Merchant,
  MerchantBillingConfig,
  MerchantBillingInvoice,
  MerchantBillingModel,
  MerchantSubscriptionConfig,
  PaymentVerificationLog,
  PublicApiKeyRecord,
  UserProfile,
} from '../types/platform.ts';

/**
 * Cloudflare Workers Edge Adapter for LensaStudio
 * - When `env.ORIGIN_URL` is configured: proxies `/api/*`, `/sitemap.xml`, and `/robots.txt` to origin Node/Cloud Run server.
 * - When `env.ORIGIN_URL` is NOT set: runs a full-featured Edge Demo API backed by Worker isolate memory + INITIAL_SEED
 *   across both Storefront and Dashboard admin routes, while locking Environment Mode switching cleanly until `ORIGIN_URL` is set.
 */
export interface Env {
  ORIGIN_URL?: string;
  GEMINI_API_KEY?: string;
  APP_ENV?: string;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
}

interface EdgeUserRecord extends UserProfile {
  twoFactorSecret?: string;
}

interface EdgeStoreState {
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
  blogPosts: Array<
    Omit<(typeof INITIAL_SEED.blogPosts)[number], 'merchantId'> & { merchantId: number | null }
  >;
  blogComments: Array<
    Omit<(typeof INITIAL_SEED.blogComments)[number], 'parentId'> & { parentId: number | null }
  >;
  blogReactions: typeof INITIAL_SEED.blogReactions;
  blogRatings: typeof INITIAL_SEED.blogRatings;
  supportTickets: Array<
    Omit<(typeof INITIAL_SEED.supportTickets)[number], 'merchantId'> & {
      merchantId: number | null;
    }
  >;
  ticketMessages: typeof INITIAL_SEED.ticketMessages;
  kycSubmissions: Array<
    Omit<(typeof INITIAL_SEED.kycSubmissions)[number], 'merchantId'> & {
      merchantId: number | null;
    }
  >;
  users: EdgeUserRecord[];
  apiKeys: PublicApiKeyRecord[];
  paymentLogs: PaymentVerificationLog[];
}

let edgeStore: EdgeStoreState | null = null;

function getEdgeStore(): EdgeStoreState {
  if (!edgeStore) {
    edgeStore = {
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
      users: structuredClone(INITIAL_SEED.demoCrewUsers).map((u) => ({
        id: u.id,
        uid: u.uid,
        email: u.email,
        fullName: u.fullName,
        avatarUrl: u.avatarUrl,
        role: u.role as UserProfile['role'],
        staffDepartment: (u.staffDepartment || '') as UserProfile['staffDepartment'],
        assignedMerchantId: u.assignedMerchantId ?? null,
        kycStatus: (u.kycStatus || 'verified') as UserProfile['kycStatus'],
        twoFactorEnabled: Boolean(u.twoFactorEnabled),
        preferredLang: (u.preferredLang || 'id') as UserProfile['preferredLang'],
        preferredCurrency: (u.preferredCurrency || 'IDR') as UserProfile['preferredCurrency'],
      })),
      apiKeys: [],
      paymentLogs: [],
    };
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

function parseBearerUser(request: Request, store: EdgeStoreState): EdgeUserRecord | null {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  if (token.startsWith('demo_v1.')) {
    const payload = verifyDemoSessionToken(token);
    if (!payload) return null;
    const existing = store.users.find((u) => u.uid === payload.uid);
    if (existing) return existing;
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
    return created;
  }

  const parts = token.split('.');
  if (parts.length === 3) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=');
      const decoded = JSON.parse(atob(padded)) as {
        user_id?: string;
        sub?: string;
        email?: string;
        name?: string;
        picture?: string;
      };
      const uid = decoded.user_id || decoded.sub;
      if (!uid) return null;
      let existing = store.users.find((u) => u.uid === uid);
      if (!existing) {
        existing = {
          id: store.users.length + 200,
          uid,
          email: decoded.email || `${uid}@users.lensastudio.id`,
          fullName: decoded.name || decoded.email?.split('@')[0] || 'Google User',
          avatarUrl: decoded.picture || '',
          role: 'customer',
          staffDepartment: '',
          assignedMerchantId: null,
          kycStatus: 'unverified',
          twoFactorEnabled: false,
          preferredLang: 'id',
          preferredCurrency: 'IDR',
        };
        store.users.push(existing);
      }
      return existing;
    } catch {
      return null;
    }
  }
  return null;
}

function getEdgeEnvironmentPolicy(env: Env): EnvironmentPolicy {
  const modeRaw = String(env.APP_ENV || 'demo').toLowerCase();
  const mode: AppEnvironmentMode = modeRaw === 'development' ? 'development' : 'demo';
  return {
    mode,
    bootEnv: mode,
    envLocked: true,
    serverlessEdgeFallback: true,
    paymentGatewayMode: 'sandbox',
    allowPaymentSimulation: true,
    allowDbFallback: true,
    requireStrictSql: false,
    autoSeedDemoData: true,
    enforceStrictAdminRbac: false,
    exposeVerboseErrors: true,
    dbDriverActive: 'json_fallback',
  };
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
  previewDomainQuery: string
) {
  const policy = getEdgeEnvironmentPolicy(env);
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

  return {
    merchants: store.merchants,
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
    aiEffectiveConfig: parseAiConfig(store.platformSettings.aiConfigJson),
    cdnVaultStatus: {
      linked: false,
      authMode: 'none' as const,
      linkedCdnEmail: '',
      linkedAt: '',
      isPersistent: false,
    },
    templateAutoHideSummary: {
      mode: (store.platformSettings.templateVisibilityMode || 'auto') as 'auto',
      hiddenCollections: [],
      realCounts: {
        merchants: store.merchants.length,
        packages: store.packages.length,
        bookings: store.bookings.length,
      },
    },
    demoAuthAvailable: true,
  };
}

async function handleEdgeAiText(
  env: Env,
  prompt: string,
  language: 'id' | 'en',
  systemHint: string
): Promise<{ text: string; model: string }> {
  if (env.GEMINI_API_KEY) {
    try {
      const apiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemHint }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
          }),
        }
      );
      if (apiRes.ok) {
        const data = (await apiRes.json()) as any;
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          return { text, model: 'gemini-2.5-flash' };
        }
      }
    } catch {
      // fall through to curated edge FAQ answer
    }
  }

  return {
    model: 'edge-studio-faq',
    text:
      language === 'id'
        ? 'LensaStudio menyediakan booking fotografi multi-studio (Atelier Nusantara Bali, Monoform Jakarta, Cahaya Architectural Bandung) dengan DP/pelunasan QRIS dinamis, sinkronisasi Google Calendar opsional, serta dukungan tiket (/support). Klik "Pesan Sesi" untuk melihat jadwal dan nominal paket secara langsung.'
        : 'LensaStudio offers multi-studio photography booking (Atelier Nusantara Bali, Monoform Jakarta, Cahaya Architectural Bandung) with dynamic EMVCo QRIS checkout, optional Google Calendar sync, and live support tickets (/support). Click "Book Session" to inspect packages and available slots.',
  };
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

async function handleEdgeApi(request: Request, env: Env, url: URL): Promise<Response> {
  const store = getEdgeStore();
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const actor = parseBearerUser(request, store);

  // 1. Health & Environment
  if (method === 'GET' && path === '/api/health') {
    const policy = getEdgeEnvironmentPolicy(env);
    return jsonResponse({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: policy.mode,
      bootEnv: policy.bootEnv,
      envLocked: policy.envLocked,
      serverlessEdgeFallback: true,
      paymentGatewayMode: policy.paymentGatewayMode,
      allowPaymentSimulation: policy.allowPaymentSimulation,
      requireStrictSql: false,
      dbDriverActive: 'json_fallback',
      runtime: 'cloudflare-workers-edge',
    });
  }

  if (method === 'GET' && path === '/api/environment') {
    return jsonResponse({ policy: getEdgeEnvironmentPolicy(env) });
  }

  if (method === 'PATCH' && path === '/api/environment') {
    return jsonResponse(
      {
        error:
          'Environment Mode switching is locked on Serverless Edge Demo without ORIGIN_URL. Deploy the Node + PostgreSQL server and set ORIGIN_URL in Cloudflare Worker Variables/Secrets to switch into Staging or Production.',
      },
      403
    );
  }

  if (method === 'GET' && path === '/api/bootstrap') {
    const requestedHost =
      request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host;
    const previewDomain = url.searchParams.get('tenant_domain') || '';
    return jsonResponse(buildEdgeBootstrap(store, env, requestedHost, previewDomain));
  }

  // 2. Auth, Demo Simulator & Users / RBAC
  if (method === 'GET' && path === '/api/auth/demo-presets') {
    const policy = getEdgeEnvironmentPolicy(env);
    return jsonResponse({
      available: true,
      mode: policy.mode,
      presets: DEMO_ACCOUNT_PRESETS,
    });
  }

  if (method === 'POST' && path === '/api/auth/demo-login') {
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
    const token = signDemoSessionToken(preset);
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    return jsonResponse({ users: store.users });
  }

  const userRoleMatch = path.match(/^\/api\/users\/([^/]+)\/role$/);
  if (method === 'PATCH' && userRoleMatch) {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
    const targetUid = decodeURIComponent(userRoleMatch[1]);
    const target = store.users.find((u) => u.uid === targetUid);
    if (!target) return jsonResponse({ error: 'User not found' }, 404);
    const body = await readJsonBody<Record<string, any>>(request);
    if (body.role) target.role = body.role;
    if (typeof body.staffDepartment === 'string') {
      target.staffDepartment = body.staffDepartment as any;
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
    for (const k of allowedKeys) {
      if (body[k] !== undefined) {
        (store.platformSettings as any)[k] = body[k];
      }
    }
    store.platformSettings.updatedBy = actor.email || actor.uid;
    appendEdgeAudit(store, actor, 'PLATFORM_SETTINGS_UPDATED', 'platform_settings', '1');
    return jsonResponse({
      settings: {
        ...store.platformSettings,
        storageConfigJson: sanitizeStorageJson(store.platformSettings.storageConfigJson),
      },
    });
  }

  if (method === 'PATCH' && path === '/api/governance/ai') {
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
      ownerUid: actor.uid,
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
    if (!merchantId || !packageId || !body.sessionDate || !body.startTime || !body.customerEmail) {
      return jsonResponse({ error: 'Missing required booking fields' }, 400);
    }
    const merchant = store.merchants.find((m) => m.id === merchantId);
    const pkg = store.packages.find((p) => p.id === packageId);
    if (!merchant || !pkg) {
      return jsonResponse({ error: 'Merchant or package not found' }, 404);
    }
    const conflict = store.bookings.find(
      (b) =>
        b.merchantId === merchantId &&
        b.sessionDate === body.sessionDate &&
        b.startTime === body.startTime &&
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
    const bookingCode = `LNS-2026-${1040 + nextBookingId}`;
    const booking = {
      id: nextBookingId,
      bookingCode,
      merchantId,
      customerUid: actor?.uid || `guest-${Date.now()}`,
      customerName: String(body.customerName || 'Guest Client'),
      customerEmail: String(body.customerEmail),
      customerWhatsapp: String(body.customerWhatsapp || ''),
      packageId,
      sessionDate: String(body.sessionDate),
      startTime: String(body.startTime),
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
    const bookingId = Number(bookingPatchMatch[1]);
    const booking = store.bookings.find((b) => b.id === bookingId);
    if (!booking) return jsonResponse({ error: 'Booking not found' }, 404);
    const body = await readJsonBody<Record<string, any>>(request);
    if (typeof body.status === 'string') booking.status = body.status as any;
    if (typeof body.deliveryDriveUrl === 'string') booking.deliveryDriveUrl = body.deliveryDriveUrl;
    if (typeof body.googleCalendarEventId === 'string') {
      booking.googleCalendarEventId = body.googleCalendarEventId;
    }
    if (typeof body.sessionDate === 'string') booking.sessionDate = body.sessionDate;
    if (typeof body.startTime === 'string') booking.startTime = body.startTime;
    if (typeof body.endTime === 'string') booking.endTime = body.endTime;
    if (body.merchantId !== undefined) booking.merchantId = Number(body.merchantId);
    if (typeof body.notes === 'string') booking.notes = body.notes;
    return jsonResponse({ booking });
  }

  if (method === 'GET' && path === '/api/payments/verification-logs') {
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
    return jsonResponse({ domains: store.tenantDomains, logs: store.domainErrorLogs });
  }

  if (method === 'GET' && path === '/api/domains/resolve') {
    const host = (url.searchParams.get('host') || '').trim().toLowerCase();
    const matched = store.tenantDomains.find((d) => d.domain.toLowerCase() === host);
    return jsonResponse({ resolved: matched || null });
  }

  if (method === 'POST' && path === '/api/domains') {
    const body = await readJsonBody<{ domain?: string; merchantId?: number; verificationMethod?: string; isPrimary?: boolean }>(request);
    const domain = String(body.domain || '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0];
    if (!domain || !domain.includes('.')) {
      return jsonResponse({ error: 'Valid public domain hostname required.' }, 400);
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
    const id = Number(domainVerifyMatch[1]);
    const rec = store.tenantDomains.find((d) => d.id === id);
    if (!rec) return jsonResponse({ error: 'Domain not found' }, 404);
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
    return jsonResponse({ submissions: store.kycSubmissions });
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
      checksSummaryJson: JSON.stringify({ provider: body.provider || 'verihubs', mode: 'edge_sandbox' }),
      webhookPayloadJson: '{}',
      reviewedBy: '',
      createdAt: now,
      updatedAt: now,
    };
    store.kycSubmissions.unshift(submission as any);
    return jsonResponse({ submission }, 201);
  }

  const kycReviewMatch = path.match(/^\/api\/kyc\/(\d+)\/review$/);
  if (method === 'PATCH' && kycReviewMatch) {
    const id = Number(kycReviewMatch[1]);
    const sub = store.kycSubmissions.find((k) => k.id === id);
    if (!sub) return jsonResponse({ error: 'KYC submission not found' }, 404);
    const body = await readJsonBody<{ status?: string }>(request);
    sub.status = (body.status === 'rejected' ? 'rejected' : 'verified') as any;
    sub.reviewedBy = actor?.email || 'edge-admin';
    sub.updatedAt = new Date().toISOString();
    return jsonResponse({ submission: sub });
  }

  const kycWebhookMatch = path.match(/^\/api\/webhooks\/kyc\/([^/]+)$/);
  if (method === 'POST' && kycWebhookMatch) {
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
    return jsonResponse({ keys: store.apiKeys.map((k) => ({ ...k, keyHash: '' })) });
  }

  if (method === 'POST' && path === '/api/api-keys') {
    const body = await readJsonBody<{ label?: string; scopes?: string[] }>(request);
    const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const rawSecretKey = `lns_live_edge_${rand}`;
    const record: PublicApiKeyRecord = {
      id: `key_${Date.now()}`,
      label: String(body.label || 'Storefront Read-Only Key'),
      prefix: rawSecretKey.slice(0, 14),
      keyHash: 'edge_memory',
      scopes: Array.isArray(body.scopes)
        ? body.scopes
        : ['read:studios', 'read:packages', 'read:portfolio', 'read:blog'],
      createdBy: actor?.email || 'edge-admin',
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revoked: false,
    };
    store.apiKeys.unshift(record);
    return jsonResponse({ key: record, rawSecretKey }, 201);
  }

  const apiKeyDelMatch = path.match(/^\/api\/api-keys\/([^/]+)$/);
  if (method === 'DELETE' && apiKeyDelMatch) {
    const id = decodeURIComponent(apiKeyDelMatch[1]);
    const rec = store.apiKeys.find((k) => k.id === id);
    if (!rec) return jsonResponse({ error: 'API key not found.' }, 404);
    rec.revoked = true;
    return jsonResponse({ key: rec });
  }

  // 10. Notifications, Drive Config & Payment Reminders
  if (method === 'POST' && path === '/api/notifications/test') {
    const body = await readJsonBody<{ channel?: string; recipient?: string; message?: string }>(request);
    const channel = (body.channel === 'email' ? 'email' : 'whatsapp') as 'whatsapp' | 'email';
    const notification = {
      id: store.notificationsLog.length + 1,
      bookingId: 0,
      channel,
      recipient: String(body.recipient || actor?.email || '+6281100009999'),
      templateKey: 'admin_test_dispatch',
      messagePreview: String(body.message || 'LensaStudio edge test dispatch'),
      status: 'sent',
      sentAt: new Date().toISOString(),
    };
    store.notificationsLog.unshift(notification);
    return jsonResponse({ notification });
  }

  if (method === 'GET' && path === '/api/workers/payment-reminders') {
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
    return jsonResponse({
      status: { linked: false, authMode: 'none', linkedCdnEmail: '', linkedAt: '', isPersistent: false },
    });
  }

  if (method === 'POST' && path === '/api/drive/cdn-auth') {
    return jsonResponse(
      {
        error:
          'Persistent Google Drive CDN AES-256-GCM Vault requires Node + PostgreSQL ORIGIN_URL. Edge Demo operates in stateless preview mode.',
      },
      403
    );
  }

  if (method === 'DELETE' && path === '/api/drive/cdn-auth') {
    return jsonResponse({
      status: { linked: false, authMode: 'none', linkedCdnEmail: '', linkedAt: '', isPersistent: false },
    });
  }

  if (method === 'GET' && (path === '/api/drive/backup/files' || path === '/api/drive/cdn/files')) {
    return jsonResponse({ files: [] });
  }

  if (method === 'POST' && (path === '/api/drive/backup' || path === '/api/drive/cdn/upload')) {
    return jsonResponse(
      {
        error:
          'Live Google Drive file uploads require Node + ORIGIN_URL backend. Add ORIGIN_URL in Cloudflare Worker Secrets for persistent CDN uploads.',
      },
      403
    );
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
    if (!actor) return jsonResponse({ error: 'Authentication required' }, 401);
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
      authorUid: actor.uid,
      authorName: actor.fullName,
      authorRole: actor.role,
      status: body.status === 'draft' ? ('draft' as const) : ('published' as const),
      publishedAt: now,
      createdAt: now,
    };
    store.blogPosts.unshift(post);
    return jsonResponse({ post }, 201);
  }

  const blogPatchMatch = path.match(/^\/api\/blog\/posts\/(\d+)$/);
  if (method === 'PATCH' && blogPatchMatch) {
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
    const id = Number(commentModMatch[1]);
    const c = store.blogComments.find((x) => x.id === id);
    if (!c) return jsonResponse({ error: 'Comment not found' }, 404);
    const body = await readJsonBody<{ status?: string }>(request);
    c.status = body.status === 'rejected' ? 'rejected' : 'approved';
    c.moderatedBy = actor?.email || 'edge-mod';
    return jsonResponse({ comment: c });
  }

  const commentDelMatch = path.match(/^\/api\/blog\/comments\/(\d+)$/);
  if (method === 'DELETE' && commentDelMatch) {
    const id = Number(commentDelMatch[1]);
    store.blogComments = store.blogComments.filter((c) => c.id !== id);
    return jsonResponse({ deleted: true, id });
  }

  // 13. AI Endpoints (Optional GEMINI_API_KEY + Graceful Fallback)
  if (method === 'POST' && path === '/api/ai/gemma-faq') {
    const body = await readJsonBody<{ question?: string; language?: string }>(request);
    const question = String(body.question || '').trim();
    if (!question) return jsonResponse({ error: 'Question is required' }, 400);
    const lang = body.language === 'en' ? 'en' : 'id';
    const answer = await handleEdgeAiText(
      env,
      question,
      lang,
      'You are the concise FAQ Assistant for LensaStudio photography booking SaaS.'
    );
    return jsonResponse(answer);
  }

  if (method === 'POST' && path === '/api/ai/chat') {
    const body = await readJsonBody<{ message?: string; language?: string }>(request);
    const message = String(body.message || '').trim();
    if (!message) return jsonResponse({ error: 'Message is required' }, 400);
    const lang = body.language === 'en' ? 'en' : 'id';
    const answer = await handleEdgeAiText(
      env,
      message,
      lang,
      'You are LensaStudio AI Photography Concierge. Give practical shooting & studio package advice.'
    );
    return jsonResponse({ ...answer, sources: [] });
  }

  if (method === 'POST' && path === '/api/ai/venue-search') {
    const body = await readJsonBody<{ query?: string }>(request);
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
    return jsonResponse(
      {
        error:
          'AI Moodboard image generation requires a Node backend with GEMINI_API_KEY (billing enabled). Configure ORIGIN_URL in Cloudflare Worker Variables/Secrets to enable image synthesis.',
      },
      501
    );
  }

  // 14. Public REST API v1 Read-Only
  if (method === 'GET' && path === '/api/v1/studios') {
    return jsonResponse({ version: 'v1', count: store.merchants.length, data: store.merchants });
  }
  if (method === 'GET' && path === '/api/v1/packages') {
    return jsonResponse({ version: 'v1', count: store.packages.length, data: store.packages });
  }
  if (method === 'GET' && path === '/api/v1/portfolio') {
    return jsonResponse({
      version: 'v1',
      count: store.portfolioItems.length,
      data: store.portfolioItems,
    });
  }
  if (method === 'GET' && path === '/api/v1/blog') {
    const published = store.blogPosts.filter((p) => p.status === 'published');
    return jsonResponse({ version: 'v1', count: published.length, data: published });
  }

  return jsonResponse(
    {
      error: `Endpoint ${method} ${path} requires a full Node backend origin. Add ORIGIN_URL in Cloudflare Worker Variables/Secrets for persistent Production features.`,
      edgeFallback: true,
    },
    404
  );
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
      const store = getEdgeStore();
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
      const urls = [...staticRoutes, ...blogRoutes]
        .map((r) => `<url><loc>${url.origin}${r}</loc></url>`)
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
};
