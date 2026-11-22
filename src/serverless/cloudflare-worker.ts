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
  EnvironmentPolicy,
  UserProfile,
} from '../types/platform.ts';

/**
 * Cloudflare Workers Edge Adapter for LensaStudio
 * - When `env.ORIGIN_URL` is configured: proxies `/api/*`, `/sitemap.xml`, and `/robots.txt` to origin Node/Cloud Run server.
 * - When `env.ORIGIN_URL` is NOT set: runs a full-featured, zero-config Edge API fallback backed by isolate memory + INITIAL_SEED
 *   so `/api/bootstrap`, demo login, QRIS booking checkout, blog interactions, tickets, and AI FAQ work out of the box on *.workers.dev.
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
    return {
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
  }

  // Decode standard Firebase ID JWT payload for Edge demo continuity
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
  const mode: AppEnvironmentMode =
    modeRaw === 'production' || modeRaw === 'staging' || modeRaw === 'development'
      ? modeRaw
      : 'demo';
  return {
    mode,
    bootEnv: mode,
    envLocked: false,
    paymentGatewayMode: mode === 'production' ? 'live' : 'sandbox',
    allowPaymentSimulation: mode === 'demo' || mode === 'development',
    allowDbFallback: true,
    requireStrictSql: false,
    autoSeedDemoData: true,
    enforceStrictAdminRbac: mode === 'staging' || mode === 'production',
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
      apiKeysJson: '[]',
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
    demoAuthAvailable: policy.mode === 'demo' || policy.mode === 'development',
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

async function handleEdgeApi(request: Request, env: Env, url: URL): Promise<Response> {
  const store = getEdgeStore();
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // Health & Environment
  if (method === 'GET' && path === '/api/health') {
    const policy = getEdgeEnvironmentPolicy(env);
    return jsonResponse({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: policy.mode,
      bootEnv: policy.bootEnv,
      envLocked: policy.envLocked,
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

  if (method === 'GET' && path === '/api/bootstrap') {
    const requestedHost =
      request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host;
    const previewDomain = url.searchParams.get('tenant_domain') || '';
    return jsonResponse(buildEdgeBootstrap(store, env, requestedHost, previewDomain));
  }

  // Auth & Demo Simulator
  if (method === 'GET' && path === '/api/auth/demo-presets') {
    const policy = getEdgeEnvironmentPolicy(env);
    const available = policy.mode === 'demo' || policy.mode === 'development';
    return jsonResponse({
      available,
      mode: policy.mode,
      presets: available ? DEMO_ACCOUNT_PRESETS : [],
    });
  }

  if (method === 'POST' && path === '/api/auth/demo-login') {
    const policy = getEdgeEnvironmentPolicy(env);
    if (policy.mode !== 'demo' && policy.mode !== 'development') {
      return jsonResponse(
        { error: `Demo login disabled in ${policy.mode} mode.` },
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
    const token = signDemoSessionToken(preset);
    return jsonResponse({ token, user, preset });
  }

  if (method === 'POST' && path === '/api/auth/session') {
    const body = await readJsonBody<{ fullName?: string; avatarUrl?: string }>(request);
    const user = parseBearerUser(request, store);
    if (!user) {
      return jsonResponse({ error: 'Unauthorized session token' }, 401);
    }
    if (body.fullName) user.fullName = body.fullName;
    if (body.avatarUrl) user.avatarUrl = body.avatarUrl;
    return jsonResponse({ user });
  }

  // Bookings & QRIS Checkout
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

    const actor = parseBearerUser(request, store);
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
    if (typeof body.notes === 'string') booking.notes = body.notes;
    return jsonResponse({ booking });
  }

  // Payments Confirm / Poll / Regenerate / SSE
  const payConfirmMatch = path.match(/^\/api\/payments\/(\d+)\/confirm$/);
  if (method === 'POST' && payConfirmMatch) {
    const paymentId = Number(payConfirmMatch[1]);
    const payment = store.payments.find((p) => p.id === paymentId);
    if (!payment) return jsonResponse({ error: 'Payment not found' }, 404);
    payment.status = 'paid';
    payment.paidAt = new Date().toISOString();
    const booking = store.bookings.find((b) => b.id === payment.bookingId);
    if (booking && booking.status === 'pending_payment') {
      booking.status = 'paid';
    }
    return jsonResponse({ payment, booking, settled: true });
  }

  const payPollMatch = path.match(/^\/api\/payments\/(\d+)\/poll$/);
  if (method === 'POST' && payPollMatch) {
    const paymentId = Number(payPollMatch[1]);
    const payment = store.payments.find((p) => p.id === paymentId);
    if (!payment) return jsonResponse({ error: 'Payment not found' }, 404);
    const booking = store.bookings.find((b) => b.id === payment.bookingId);
    return jsonResponse({ status: payment.status, payment, booking, source: 'edge_memory' });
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

  // Support Tickets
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
    const actor = parseBearerUser(request, store);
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
    const actor = parseBearerUser(request, store);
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

  // Blog Interactions
  const blogReactMatch = path.match(/^\/api\/blog\/posts\/(\d+)\/react$/);
  if (method === 'POST' && blogReactMatch) {
    const postId = Number(blogReactMatch[1]);
    const body = await readJsonBody<{ reactionType?: string; clientKey?: string }>(request);
    const reactionType = ['like', 'helpful', 'clap'].includes(String(body.reactionType))
      ? String(body.reactionType)
      : 'like';
    const actor = parseBearerUser(request, store);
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
    const actor = parseBearerUser(request, store);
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
    const actor = parseBearerUser(request, store);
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

  // AI Endpoints (Optional GEMINI_API_KEY + Graceful FAQ fallback)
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

  // Public REST API v1 Read-Only Fallback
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
      error: `Endpoint ${method} ${path} requires a full Node backend origin. Configure ORIGIN_URL in Cloudflare Worker Variables/Secrets to enable this operation.`,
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
