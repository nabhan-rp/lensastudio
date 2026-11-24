import { INITIAL_SEED } from '../db/seed-data.ts';
import type { StorageObjectRecord } from '../lib/runtime-config.ts';
import type {
  PaymentVerificationLog,
  PublicApiKeyRecord,
  UserProfile,
} from '../types/platform.ts';

/**
 * Minimal structural typings for Cloudflare D1 & R2 so strict TypeScript compilation
 * succeeds without requiring `@cloudflare/workers-types` to be installed.
 */
export interface D1PreparedStatement {
  bind: (...values: unknown[]) => D1PreparedStatement;
  first: <T = Record<string, unknown>>(colName?: string) => Promise<T | null>;
  run: <T = Record<string, unknown>>() => Promise<{ success: boolean; results?: T[]; meta?: Record<string, unknown> }>;
  all: <T = Record<string, unknown>>() => Promise<{ success: boolean; results: T[]; meta?: Record<string, unknown> }>;
}

export interface D1Database {
  prepare: (query: string) => D1PreparedStatement;
  batch: <T = unknown>(statements: D1PreparedStatement[]) => Promise<T[]>;
  exec: (query: string) => Promise<unknown>;
}

export interface R2ObjectMeta {
  key: string;
  size: number;
  etag?: string;
  uploaded?: Date;
  httpMetadata?: { contentType?: string; cacheControl?: string };
  customMetadata?: Record<string, string>;
}

export interface R2ObjectBody extends R2ObjectMeta {
  body: ReadableStream | null;
  arrayBuffer: () => Promise<ArrayBuffer>;
  text: () => Promise<string>;
}

export interface R2Bucket {
  get: (key: string) => Promise<R2ObjectBody | null>;
  put: (
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string | Blob,
    options?: {
      httpMetadata?: { contentType?: string; cacheControl?: string };
      customMetadata?: Record<string, string>;
    }
  ) => Promise<R2ObjectMeta | null>;
  delete: (keys: string | string[]) => Promise<void>;
  list: (options?: { prefix?: string; limit?: number; cursor?: string }) => Promise<{
    objects: R2ObjectMeta[];
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface EdgeUserRecord extends UserProfile {
  twoFactorSecret?: string;
}

export interface EdgeStoreState {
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

export function createInitialSeedEdgeStore(allowDemoSeed = true): EdgeStoreState {
  if (!allowDemoSeed) {
    return {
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
      users: [],
      apiKeys: [],
      paymentLogs: [],
    };
  }

  return {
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

const D1_CREATE_TABLES_SQL: string[] = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, email TEXT NOT NULL, full_name TEXT NOT NULL DEFAULT '', avatar_url TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'customer', staff_department TEXT NOT NULL DEFAULT '', assigned_merchant_id INTEGER, kyc_status TEXT NOT NULL DEFAULT 'unverified', two_factor_enabled INTEGER NOT NULL DEFAULT 0, two_factor_secret TEXT NOT NULL DEFAULT '', preferred_lang TEXT NOT NULL DEFAULT 'id', preferred_currency TEXT NOT NULL DEFAULT 'IDR', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS merchants (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_uid TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, studio_name TEXT NOT NULL, tagline TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', city TEXT NOT NULL, address TEXT NOT NULL DEFAULT '', latitude REAL NOT NULL DEFAULT -6.2088, longitude REAL NOT NULL DEFAULT 106.8456, avatar_url TEXT NOT NULL DEFAULT '', cover_url TEXT NOT NULL DEFAULT '', qris_merchant_id TEXT NOT NULL DEFAULT 'ID1020030040500', qris_merchant_name TEXT NOT NULL DEFAULT 'LENSASTUDIO', rating_avg REAL NOT NULL DEFAULT 4.9, review_count INTEGER NOT NULL DEFAULT 0, commission_rate_bps INTEGER NOT NULL DEFAULT 800, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS packages (id INTEGER PRIMARY KEY AUTOINCREMENT, merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE, title TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL, duration_minutes INTEGER NOT NULL DEFAULT 180, price_idr INTEGER NOT NULL, price_usd INTEGER NOT NULL, deliverables_json TEXT NOT NULL DEFAULT '[]', is_featured INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS portfolio_items (id INTEGER PRIMARY KEY AUTOINCREMENT, merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE, title TEXT NOT NULL, category TEXT NOT NULL, image_url TEXT NOT NULL, aspect_ratio TEXT NOT NULL DEFAULT '4:3', camera_model TEXT NOT NULL DEFAULT 'Leica SL3', lens TEXT NOT NULL DEFAULT '35mm f/1.4 APO', aperture TEXT NOT NULL DEFAULT 'f/1.8', shutter_speed TEXT NOT NULL DEFAULT '1/500s', iso TEXT NOT NULL DEFAULT 'ISO 100', location_name TEXT NOT NULL DEFAULT 'Jakarta', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_code TEXT NOT NULL UNIQUE, merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE, customer_uid TEXT NOT NULL, customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, customer_whatsapp TEXT NOT NULL DEFAULT '', package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE, session_date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, venue_name TEXT NOT NULL, venue_lat REAL NOT NULL DEFAULT -6.2088, venue_lng REAL NOT NULL DEFAULT 106.8456, status TEXT NOT NULL DEFAULT 'pending_payment', total_amount_idr INTEGER NOT NULL, total_amount_usd INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'IDR', google_calendar_event_id TEXT NOT NULL DEFAULT '', delivery_drive_url TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE, merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE, gateway TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'IDR', qris_payload TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', external_ref TEXT NOT NULL DEFAULT '', paid_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE, merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE, customer_uid TEXT NOT NULL, customer_name TEXT NOT NULL, rating INTEGER NOT NULL, comment TEXT NOT NULL, verified_session INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS notifications_log (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER, channel TEXT NOT NULL, recipient TEXT NOT NULL, template_key TEXT NOT NULL, message_preview TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'sent', sent_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS platform_settings (id INTEGER PRIMARY KEY AUTOINCREMENT, tenancy_mode TEXT NOT NULL DEFAULT 'saas_multi', primary_merchant_id INTEGER NOT NULL DEFAULT 1, theme_mode TEXT NOT NULL DEFAULT 'system', active_theme_xml TEXT NOT NULL DEFAULT '', custom_css TEXT NOT NULL DEFAULT '', smtp_config_json TEXT NOT NULL DEFAULT '{}', whatsapp_config_json TEXT NOT NULL DEFAULT '{}', storage_config_json TEXT NOT NULL DEFAULT '{}', db_endpoints_json TEXT NOT NULL DEFAULT '{}', kyc_config_json TEXT NOT NULL DEFAULT '{}', blog_config_json TEXT NOT NULL DEFAULT '{}', payment_config_json TEXT NOT NULL DEFAULT '{}', ai_config_json TEXT NOT NULL DEFAULT '{}', analytics_config_json TEXT NOT NULL DEFAULT '{}', api_keys_json TEXT NOT NULL DEFAULT '[]', template_visibility_mode TEXT NOT NULL DEFAULT 'auto', updated_by TEXT NOT NULL DEFAULT 'system', updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_uid TEXT NOT NULL, actor_email TEXT NOT NULL, actor_role TEXT NOT NULL, action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT NOT NULL DEFAULT '', metadata_json TEXT NOT NULL DEFAULT '{}', ip_address TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS tenant_domains (id INTEGER PRIMARY KEY AUTOINCREMENT, merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE, domain TEXT NOT NULL UNIQUE, is_primary INTEGER NOT NULL DEFAULT 0, verification_method TEXT NOT NULL DEFAULT 'cname_txt', verification_token TEXT NOT NULL, expected_target TEXT NOT NULL DEFAULT 'edge.lensastudio.id', dns_status TEXT NOT NULL DEFAULT 'pending', ssl_status TEXT NOT NULL DEFAULT 'pending', ssl_issuer TEXT NOT NULL DEFAULT '', ssl_expires_at TEXT NOT NULL DEFAULT '', propagation_json TEXT NOT NULL DEFAULT '{}', last_checked_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS domain_error_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, domain_id INTEGER NOT NULL REFERENCES tenant_domains(id) ON DELETE CASCADE, domain TEXT NOT NULL, check_stage TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'error', error_code TEXT NOT NULL, message TEXT NOT NULL, remediation_hint TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS blog_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, merchant_id INTEGER, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, excerpt TEXT NOT NULL, content TEXT NOT NULL, cover_url TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Studio News', author_uid TEXT NOT NULL, author_name TEXT NOT NULL, author_role TEXT NOT NULL DEFAULT 'admin', status TEXT NOT NULL DEFAULT 'published', published_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS blog_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE, parent_id INTEGER, author_uid TEXT NOT NULL DEFAULT 'public', author_name TEXT NOT NULL, author_email TEXT NOT NULL DEFAULT '', author_role TEXT NOT NULL DEFAULT 'public', content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'approved', moderated_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS blog_reactions (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE, actor_uid TEXT NOT NULL, reaction_type TEXT NOT NULL DEFAULT 'like', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS blog_ratings (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE, actor_uid TEXT NOT NULL, actor_name TEXT NOT NULL DEFAULT 'Reader', rating INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS support_tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_code TEXT NOT NULL UNIQUE, merchant_id INTEGER, booking_code TEXT NOT NULL DEFAULT '', requester_uid TEXT NOT NULL, requester_name TEXT NOT NULL, requester_email TEXT NOT NULL, subject TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general', priority TEXT NOT NULL DEFAULT 'normal', status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS ticket_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE, sender_uid TEXT NOT NULL, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL DEFAULT 'customer', message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS kyc_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_uid TEXT NOT NULL, merchant_id INTEGER, provider TEXT NOT NULL DEFAULT 'verihubs', applicant_id TEXT NOT NULL, document_type TEXT NOT NULL DEFAULT 'ktp', masked_id_number TEXT NOT NULL, full_name TEXT NOT NULL, submission_mode TEXT NOT NULL DEFAULT 'sandbox', status TEXT NOT NULL DEFAULT 'in_review', risk_score INTEGER NOT NULL DEFAULT 10, checks_summary_json TEXT NOT NULL DEFAULT '{}', webhook_payload_json TEXT NOT NULL DEFAULT '{}', reviewed_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS storage_objects (key TEXT PRIMARY KEY, driver TEXT NOT NULL DEFAULT 'cloudflare_r2', filename TEXT NOT NULL, content_type TEXT NOT NULL DEFAULT 'application/octet-stream', size INTEGER NOT NULL DEFAULT 0, merchant_id INTEGER, booking_id INTEGER, visibility TEXT NOT NULL DEFAULT 'public', url TEXT NOT NULL DEFAULT '', uploaded_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS edge_kv_meta (meta_key TEXT PRIMARY KEY, value_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
];

let d1SchemaReady = false;

export async function ensureD1Initialized(db: D1Database, allowSeed = true): Promise<void> {
  if (!d1SchemaReady) {
    await db.batch(D1_CREATE_TABLES_SQL.map((sql) => db.prepare(sql)));
    d1SchemaReady = true;
  }

  const settingsCount = await db
    .prepare('SELECT COUNT(*) AS cnt FROM platform_settings')
    .first<{ cnt: number }>();
  const merchantCount = await db
    .prepare('SELECT COUNT(*) AS cnt FROM merchants')
    .first<{ cnt: number }>();

  if (!settingsCount || Number(settingsCount.cnt) === 0) {
    const seed = createInitialSeedEdgeStore(allowSeed);
    await persistEdgeStoreToD1(db, seed);
    return;
  }

  if (allowSeed && (!merchantCount || Number(merchantCount.cnt) === 0)) {
    const seed = createInitialSeedEdgeStore(true);
    await persistEdgeStoreToD1(db, seed);
  }
}

export async function hydrateEdgeStoreFromD1(
  db: D1Database,
  allowSeed = true
): Promise<EdgeStoreState> {
  await ensureD1Initialized(db, allowSeed);
  const [
    usersRes,
    merchantsRes,
    packagesRes,
    portfolioRes,
    bookingsRes,
    paymentsRes,
    reviewsRes,
    notificationsRes,
    settingsRes,
    auditRes,
    domainsRes,
    domainErrorsRes,
    blogPostsRes,
    blogCommentsRes,
    blogReactionsRes,
    blogRatingsRes,
    ticketsRes,
    ticketMessagesRes,
    kycRes,
    kvRes,
  ] = await Promise.all([
    db.prepare('SELECT * FROM users ORDER BY id ASC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM merchants ORDER BY id ASC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM packages ORDER BY id ASC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM portfolio_items ORDER BY id ASC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM bookings ORDER BY created_at DESC, id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM payments ORDER BY created_at DESC, id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM reviews ORDER BY created_at DESC, id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM notifications_log ORDER BY sent_at DESC, id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM platform_settings ORDER BY id ASC LIMIT 1').all<Record<string, any>>(),
    db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all<Record<string, any>>(),
    db.prepare('SELECT * FROM tenant_domains ORDER BY id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM domain_error_logs ORDER BY id DESC LIMIT 100').all<Record<string, any>>(),
    db.prepare('SELECT * FROM blog_posts ORDER BY id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM blog_comments ORDER BY id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM blog_reactions ORDER BY id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM blog_ratings ORDER BY id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM support_tickets ORDER BY id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM ticket_messages ORDER BY id ASC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM kyc_submissions ORDER BY id DESC').all<Record<string, any>>(),
    db.prepare('SELECT * FROM edge_kv_meta').all<Record<string, any>>(),
  ]);

  const rawSettings = settingsRes.results[0];
  let apiKeys: PublicApiKeyRecord[] = [];
  if (rawSettings?.api_keys_json) {
    try {
      const parsed = JSON.parse(String(rawSettings.api_keys_json));
      if (Array.isArray(parsed)) apiKeys = parsed;
    } catch {
      apiKeys = [];
    }
  }

  let paymentLogs: PaymentVerificationLog[] = [];
  const paymentLogsRow = kvRes.results.find((r) => r.meta_key === 'payment_logs');
  if (paymentLogsRow?.value_json) {
    try {
      const parsed = JSON.parse(String(paymentLogsRow.value_json));
      if (Array.isArray(parsed)) paymentLogs = parsed;
    } catch {
      paymentLogs = [];
    }
  }

  return {
    users: usersRes.results.map((u) => ({
      id: Number(u.id),
      uid: String(u.uid),
      email: String(u.email),
      fullName: String(u.full_name || ''),
      avatarUrl: String(u.avatar_url || ''),
      role: String(u.role || 'customer') as UserProfile['role'],
      staffDepartment: String(u.staff_department || '') as UserProfile['staffDepartment'],
      assignedMerchantId: u.assigned_merchant_id != null ? Number(u.assigned_merchant_id) : null,
      kycStatus: String(u.kyc_status || 'unverified') as UserProfile['kycStatus'],
      twoFactorEnabled: Boolean(u.two_factor_enabled),
      twoFactorSecret: String(u.two_factor_secret || ''),
      preferredLang: (u.preferred_lang === 'en' ? 'en' : 'id') as UserProfile['preferredLang'],
      preferredCurrency: (u.preferred_currency === 'USD' ? 'USD' : 'IDR') as UserProfile['preferredCurrency'],
    })),
    merchants: merchantsRes.results.map((m) => ({
      id: Number(m.id),
      ownerUid: String(m.owner_uid),
      slug: String(m.slug),
      studioName: String(m.studio_name),
      tagline: String(m.tagline || ''),
      bio: String(m.bio || ''),
      city: String(m.city),
      address: String(m.address || ''),
      latitude: Number(m.latitude ?? -6.2088),
      longitude: Number(m.longitude ?? 106.8456),
      avatarUrl: String(m.avatar_url || ''),
      coverUrl: String(m.cover_url || ''),
      qrisMerchantId: String(m.qris_merchant_id || 'ID1020030040500'),
      qrisMerchantName: String(m.qris_merchant_name || 'LENSASTUDIO'),
      ratingAvg: Number(m.rating_avg ?? 4.9),
      reviewCount: Number(m.review_count ?? 0),
      commissionRateBps: Number(m.commission_rate_bps ?? 800),
      isActive: Boolean(m.is_active),
    })),
    packages: packagesRes.results.map((p) => ({
      id: Number(p.id),
      merchantId: Number(p.merchant_id),
      title: String(p.title),
      category: String(p.category) as any,
      description: String(p.description || ''),
      durationMinutes: Number(p.duration_minutes ?? 180),
      priceIdr: Number(p.price_idr ?? 0),
      priceUsd: Number(p.price_usd ?? 0),
      deliverablesJson: String(p.deliverables_json || '[]'),
      isFeatured: Boolean(p.is_featured),
    })),
    portfolioItems: portfolioRes.results.map((item) => ({
      id: Number(item.id),
      merchantId: Number(item.merchant_id),
      title: String(item.title),
      category: String(item.category),
      imageUrl: String(item.image_url),
      aspectRatio: String(item.aspect_ratio || '4:3'),
      cameraModel: String(item.camera_model || 'Leica SL3'),
      lens: String(item.lens || '35mm f/1.4 APO'),
      aperture: String(item.aperture || 'f/1.8'),
      shutterSpeed: String(item.shutter_speed || '1/500s'),
      iso: String(item.iso || 'ISO 100'),
      locationName: String(item.location_name || 'Jakarta'),
    })),
    bookings: bookingsRes.results.map((b) => ({
      id: Number(b.id),
      bookingCode: String(b.booking_code),
      merchantId: Number(b.merchant_id),
      customerUid: String(b.customer_uid),
      customerName: String(b.customer_name),
      customerEmail: String(b.customer_email),
      customerWhatsapp: String(b.customer_whatsapp || ''),
      packageId: Number(b.package_id),
      sessionDate: String(b.session_date),
      startTime: String(b.start_time),
      endTime: String(b.end_time),
      venueName: String(b.venue_name),
      venueLat: Number(b.venue_lat ?? -6.2088),
      venueLng: Number(b.venue_lng ?? 106.8456),
      status: String(b.status || 'pending_payment') as any,
      totalAmountIdr: Number(b.total_amount_idr ?? 0),
      totalAmountUsd: Number(b.total_amount_usd ?? 0),
      currency: String(b.currency || 'IDR') as any,
      googleCalendarEventId: String(b.google_calendar_event_id || ''),
      deliveryDriveUrl: String(b.delivery_drive_url || ''),
      notes: String(b.notes || ''),
    })),
    payments: paymentsRes.results.map((p) => ({
      id: Number(p.id),
      bookingId: Number(p.booking_id),
      merchantId: Number(p.merchant_id),
      gateway: String(p.gateway) as any,
      amount: Number(p.amount ?? 0),
      currency: String(p.currency || 'IDR') as any,
      qrisPayload: String(p.qris_payload || ''),
      status: String(p.status || 'pending') as any,
      externalRef: String(p.external_ref || ''),
      paidAt: String(p.paid_at || ''),
    })),
    reviews: reviewsRes.results.map((r) => ({
      id: Number(r.id),
      bookingId: Number(r.booking_id),
      merchantId: Number(r.merchant_id),
      customerUid: String(r.customer_uid),
      customerName: String(r.customer_name),
      rating: Number(r.rating ?? 5),
      comment: String(r.comment || ''),
      verifiedSession: Boolean(r.verified_session),
    })),
    notificationsLog: notificationsRes.results.map((n) => ({
      id: Number(n.id),
      bookingId: n.booking_id != null ? Number(n.booking_id) : 0,
      channel: String(n.channel || 'whatsapp') as any,
      recipient: String(n.recipient),
      templateKey: String(n.template_key),
      messagePreview: String(n.message_preview),
      status: String(n.status || 'sent'),
      sentAt: String(n.sent_at || new Date().toISOString()),
    })),
    platformSettings: rawSettings
      ? {
          id: Number(rawSettings.id),
          tenancyMode: String(rawSettings.tenancy_mode || 'saas_multi') as any,
          primaryMerchantId: Number(rawSettings.primary_merchant_id ?? 1),
          themeMode: String(rawSettings.theme_mode || 'system') as any,
          activeThemeXml: String(rawSettings.active_theme_xml || ''),
          customCss: String(rawSettings.custom_css || ''),
          smtpConfigJson: String(rawSettings.smtp_config_json || '{}'),
          whatsappConfigJson: String(rawSettings.whatsapp_config_json || '{}'),
          storageConfigJson: String(rawSettings.storage_config_json || '{}'),
          dbEndpointsJson: String(rawSettings.db_endpoints_json || '{}'),
          kycConfigJson: String(rawSettings.kyc_config_json || '{}'),
          blogConfigJson: String(rawSettings.blog_config_json || '{}'),
          paymentConfigJson: String(rawSettings.payment_config_json || '{}'),
          aiConfigJson: String(rawSettings.ai_config_json || '{}'),
          analyticsConfigJson: String(rawSettings.analytics_config_json || '{}'),
          apiKeysJson: String(rawSettings.api_keys_json || '[]'),
          templateVisibilityMode: String(rawSettings.template_visibility_mode || 'auto') as any,
          updatedBy: String(rawSettings.updated_by || 'd1'),
        }
      : structuredClone(INITIAL_SEED.platformSettings),
    auditLogs: auditRes.results.map((l) => ({
      id: Number(l.id),
      actorUid: String(l.actor_uid),
      actorEmail: String(l.actor_email),
      actorRole: String(l.actor_role),
      action: String(l.action),
      resourceType: String(l.resource_type),
      resourceId: String(l.resource_id || ''),
      metadataJson: String(l.metadata_json || '{}'),
      ipAddress: String(l.ip_address || ''),
      createdAt: String(l.created_at || new Date().toISOString()),
    })),
    tenantDomains: domainsRes.results.map((d) => ({
      id: Number(d.id),
      merchantId: Number(d.merchant_id),
      domain: String(d.domain),
      isPrimary: Boolean(d.is_primary),
      verificationMethod: String(d.verification_method || 'cname_txt') as any,
      verificationToken: String(d.verification_token),
      expectedTarget: String(d.expected_target || 'edge.lensastudio.id'),
      dnsStatus: String(d.dns_status || 'pending') as any,
      sslStatus: String(d.ssl_status || 'pending') as any,
      sslIssuer: String(d.ssl_issuer || ''),
      sslExpiresAt: String(d.ssl_expires_at || ''),
      propagationJson: String(d.propagation_json || '{}'),
      lastCheckedAt: String(d.last_checked_at || ''),
      createdAt: String(d.created_at || new Date().toISOString()),
    })),
    domainErrorLogs: domainErrorsRes.results.map((e) => ({
      id: Number(e.id),
      domainId: Number(e.domain_id),
      domain: String(e.domain),
      checkStage: String(e.check_stage) as any,
      severity: String(e.severity || 'error') as any,
      errorCode: String(e.error_code),
      message: String(e.message),
      remediationHint: String(e.remediation_hint || ''),
      createdAt: String(e.created_at || new Date().toISOString()),
    })),
    blogPosts: blogPostsRes.results.map((p) => ({
      id: Number(p.id),
      merchantId: p.merchant_id != null ? Number(p.merchant_id) : null,
      slug: String(p.slug),
      title: String(p.title),
      excerpt: String(p.excerpt),
      content: String(p.content),
      coverUrl: String(p.cover_url),
      category: String(p.category || 'Studio News'),
      authorUid: String(p.author_uid),
      authorName: String(p.author_name),
      authorRole: String(p.author_role || 'admin'),
      status: String(p.status || 'published') as any,
      publishedAt: String(p.published_at),
      createdAt: String(p.created_at || p.published_at),
    })),
    blogComments: blogCommentsRes.results.map((c) => ({
      id: Number(c.id),
      postId: Number(c.post_id),
      parentId: c.parent_id != null ? Number(c.parent_id) : null,
      authorUid: String(c.author_uid || 'public'),
      authorName: String(c.author_name),
      authorEmail: String(c.author_email || ''),
      authorRole: String(c.author_role || 'public'),
      content: String(c.content),
      status: String(c.status || 'approved') as any,
      moderatedBy: String(c.moderated_by || ''),
      createdAt: String(c.created_at || new Date().toISOString()),
    })),
    blogReactions: blogReactionsRes.results.map((r) => ({
      id: Number(r.id),
      postId: Number(r.post_id),
      actorUid: String(r.actor_uid),
      reactionType: String(r.reaction_type || 'like') as any,
      createdAt: String(r.created_at || new Date().toISOString()),
    })),
    blogRatings: blogRatingsRes.results.map((r) => ({
      id: Number(r.id),
      postId: Number(r.post_id),
      actorUid: String(r.actor_uid),
      actorName: String(r.actor_name || 'Reader'),
      rating: Number(r.rating ?? 5),
      createdAt: String(r.created_at || new Date().toISOString()),
    })),
    supportTickets: ticketsRes.results.map((t) => ({
      id: Number(t.id),
      ticketCode: String(t.ticket_code),
      merchantId: t.merchant_id != null ? Number(t.merchant_id) : null,
      bookingCode: String(t.booking_code || ''),
      requesterUid: String(t.requester_uid),
      requesterName: String(t.requester_name),
      requesterEmail: String(t.requester_email),
      subject: String(t.subject),
      category: String(t.category || 'general') as any,
      priority: String(t.priority || 'normal') as any,
      status: String(t.status || 'open') as any,
      createdAt: String(t.created_at || new Date().toISOString()),
      updatedAt: String(t.updated_at || new Date().toISOString()),
    })),
    ticketMessages: ticketMessagesRes.results.map((m) => ({
      id: Number(m.id),
      ticketId: Number(m.ticket_id),
      senderUid: String(m.sender_uid),
      senderName: String(m.sender_name),
      senderRole: String(m.sender_role || 'customer'),
      message: String(m.message),
      createdAt: String(m.created_at || new Date().toISOString()),
    })),
    kycSubmissions: kycRes.results.map((k) => ({
      id: Number(k.id),
      userUid: String(k.user_uid),
      merchantId: k.merchant_id != null ? Number(k.merchant_id) : null,
      provider: String(k.provider || 'verihubs') as any,
      applicantId: String(k.applicant_id),
      documentType: String(k.document_type || 'ktp') as any,
      maskedIdNumber: String(k.masked_id_number),
      fullName: String(k.full_name),
      submissionMode: String(k.submission_mode || 'sandbox') as any,
      status: String(k.status || 'in_review') as any,
      riskScore: Number(k.risk_score ?? 10),
      checksSummaryJson: String(k.checks_summary_json || '{}'),
      webhookPayloadJson: String(k.webhook_payload_json || '{}'),
      reviewedBy: String(k.reviewed_by || ''),
      createdAt: String(k.created_at || new Date().toISOString()),
      updatedAt: String(k.updated_at || new Date().toISOString()),
    })),
    apiKeys,
    paymentLogs,
  };
}

/**
 * Atomic, strictly parameterized D1 state sync inside `db.batch([...])`.
 * Deletes leaf tables first and inserts parent tables first so FK constraints remain consistent.
 */
export async function persistEdgeStoreToD1(db: D1Database, store: EdgeStoreState): Promise<void> {
  const stmts: D1PreparedStatement[] = [
    db.prepare('DELETE FROM domain_error_logs'),
    db.prepare('DELETE FROM tenant_domains'),
    db.prepare('DELETE FROM ticket_messages'),
    db.prepare('DELETE FROM support_tickets'),
    db.prepare('DELETE FROM blog_comments'),
    db.prepare('DELETE FROM blog_reactions'),
    db.prepare('DELETE FROM blog_ratings'),
    db.prepare('DELETE FROM blog_posts'),
    db.prepare('DELETE FROM reviews'),
    db.prepare('DELETE FROM payments'),
    db.prepare('DELETE FROM bookings'),
    db.prepare('DELETE FROM portfolio_items'),
    db.prepare('DELETE FROM packages'),
    db.prepare('DELETE FROM notifications_log'),
    db.prepare('DELETE FROM kyc_submissions'),
    db.prepare('DELETE FROM audit_logs'),
    db.prepare('DELETE FROM platform_settings'),
    db.prepare('DELETE FROM merchants'),
    db.prepare('DELETE FROM users'),
  ];

  for (const u of store.users) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO users (id, uid, email, full_name, avatar_url, role, staff_department, assigned_merchant_id, kyc_status, two_factor_enabled, two_factor_secret, preferred_lang, preferred_currency)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          u.id,
          u.uid,
          u.email,
          u.fullName || '',
          u.avatarUrl || '',
          u.role,
          u.staffDepartment || '',
          u.assignedMerchantId ?? null,
          u.kycStatus || 'unverified',
          u.twoFactorEnabled ? 1 : 0,
          u.twoFactorSecret || '',
          u.preferredLang || 'id',
          u.preferredCurrency || 'IDR'
        )
    );
  }

  for (const m of store.merchants) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO merchants (id, owner_uid, slug, studio_name, tagline, bio, city, address, latitude, longitude, avatar_url, cover_url, qris_merchant_id, qris_merchant_name, rating_avg, review_count, commission_rate_bps, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          m.id,
          m.ownerUid,
          m.slug,
          m.studioName,
          m.tagline || '',
          m.bio || '',
          m.city,
          m.address || '',
          m.latitude,
          m.longitude,
          m.avatarUrl || '',
          m.coverUrl || '',
          m.qrisMerchantId || 'ID1020030040500',
          m.qrisMerchantName || 'LENSASTUDIO',
          m.ratingAvg,
          m.reviewCount,
          m.commissionRateBps,
          m.isActive ? 1 : 0
        )
    );
  }

  for (const p of store.packages) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO packages (id, merchant_id, title, category, description, duration_minutes, price_idr, price_usd, deliverables_json, is_featured)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          p.id,
          p.merchantId,
          p.title,
          p.category,
          p.description || '',
          p.durationMinutes,
          p.priceIdr,
          p.priceUsd,
          p.deliverablesJson || '[]',
          p.isFeatured ? 1 : 0
        )
    );
  }

  for (const item of store.portfolioItems) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO portfolio_items (id, merchant_id, title, category, image_url, aspect_ratio, camera_model, lens, aperture, shutter_speed, iso, location_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          item.id,
          item.merchantId,
          item.title,
          item.category,
          item.imageUrl,
          item.aspectRatio || '4:3',
          item.cameraModel || '',
          item.lens || '',
          item.aperture || '',
          item.shutterSpeed || '',
          item.iso || '',
          item.locationName || ''
        )
    );
  }

  for (const b of store.bookings) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO bookings (id, booking_code, merchant_id, customer_uid, customer_name, customer_email, customer_whatsapp, package_id, session_date, start_time, end_time, venue_name, venue_lat, venue_lng, status, total_amount_idr, total_amount_usd, currency, google_calendar_event_id, delivery_drive_url, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          b.id,
          b.bookingCode,
          b.merchantId,
          b.customerUid,
          b.customerName,
          b.customerEmail,
          b.customerWhatsapp || '',
          b.packageId,
          b.sessionDate,
          b.startTime,
          b.endTime,
          b.venueName,
          b.venueLat,
          b.venueLng,
          b.status,
          b.totalAmountIdr,
          b.totalAmountUsd,
          b.currency,
          b.googleCalendarEventId || '',
          b.deliveryDriveUrl || '',
          b.notes || ''
        )
    );
  }

  for (const p of store.payments) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO payments (id, booking_id, merchant_id, gateway, amount, currency, qris_payload, status, external_ref, paid_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          p.id,
          p.bookingId,
          p.merchantId,
          p.gateway,
          p.amount,
          p.currency,
          p.qrisPayload || '',
          p.status,
          p.externalRef || '',
          p.paidAt || null
        )
    );
  }

  for (const r of store.reviews) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO reviews (id, booking_id, merchant_id, customer_uid, customer_name, rating, comment, verified_session)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          r.id,
          r.bookingId,
          r.merchantId,
          r.customerUid,
          r.customerName,
          r.rating,
          r.comment,
          r.verifiedSession ? 1 : 0
        )
    );
  }

  for (const n of store.notificationsLog) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO notifications_log (id, booking_id, channel, recipient, template_key, message_preview, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          n.id,
          n.bookingId || null,
          n.channel,
          n.recipient,
          n.templateKey,
          n.messagePreview,
          n.status,
          n.sentAt || new Date().toISOString()
        )
    );
  }

  const ps = store.platformSettings;
  const apiKeysSerialized = JSON.stringify(store.apiKeys || []);
  stmts.push(
    db
      .prepare(
        `INSERT INTO platform_settings (id, tenancy_mode, primary_merchant_id, theme_mode, active_theme_xml, custom_css, smtp_config_json, whatsapp_config_json, storage_config_json, db_endpoints_json, kyc_config_json, blog_config_json, payment_config_json, ai_config_json, analytics_config_json, api_keys_json, template_visibility_mode, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        ps.id || 1,
        ps.tenancyMode,
        ps.primaryMerchantId,
        ps.themeMode,
        ps.activeThemeXml || '',
        ps.customCss || '',
        ps.smtpConfigJson || '{}',
        ps.whatsappConfigJson || '{}',
        ps.storageConfigJson || '{}',
        ps.dbEndpointsJson || '{}',
        ps.kycConfigJson || '{}',
        ps.blogConfigJson || '{}',
        ps.paymentConfigJson || '{}',
        ps.aiConfigJson || '{}',
        ps.analyticsConfigJson || '{}',
        apiKeysSerialized,
        ps.templateVisibilityMode || 'auto',
        ps.updatedBy || 'edge',
        new Date().toISOString()
      )
  );

  for (const l of store.auditLogs.slice(0, 100)) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO audit_logs (id, actor_uid, actor_email, actor_role, action, resource_type, resource_id, metadata_json, ip_address, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          l.id,
          l.actorUid,
          l.actorEmail,
          l.actorRole,
          l.action,
          l.resourceType,
          l.resourceId || '',
          l.metadataJson || '{}',
          l.ipAddress || '',
          l.createdAt || new Date().toISOString()
        )
    );
  }

  for (const d of store.tenantDomains) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO tenant_domains (id, merchant_id, domain, is_primary, verification_method, verification_token, expected_target, dns_status, ssl_status, ssl_issuer, ssl_expires_at, propagation_json, last_checked_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          d.id,
          d.merchantId,
          d.domain,
          d.isPrimary ? 1 : 0,
          d.verificationMethod,
          d.verificationToken,
          d.expectedTarget,
          d.dnsStatus,
          d.sslStatus,
          d.sslIssuer || '',
          d.sslExpiresAt || '',
          d.propagationJson || '{}',
          d.lastCheckedAt || '',
          d.createdAt || new Date().toISOString()
        )
    );
  }

  for (const e of store.domainErrorLogs.slice(0, 100)) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO domain_error_logs (id, domain_id, domain, check_stage, severity, error_code, message, remediation_hint, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          e.id,
          e.domainId,
          e.domain,
          e.checkStage,
          e.severity,
          e.errorCode,
          e.message,
          e.remediationHint || '',
          e.createdAt || new Date().toISOString()
        )
    );
  }

  for (const p of store.blogPosts) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO blog_posts (id, merchant_id, slug, title, excerpt, content, cover_url, category, author_uid, author_name, author_role, status, published_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          p.id,
          p.merchantId ?? null,
          p.slug,
          p.title,
          p.excerpt,
          p.content,
          p.coverUrl,
          p.category,
          p.authorUid,
          p.authorName,
          p.authorRole,
          p.status,
          p.publishedAt,
          p.createdAt || p.publishedAt
        )
    );
  }

  for (const c of store.blogComments) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO blog_comments (id, post_id, parent_id, author_uid, author_name, author_email, author_role, content, status, moderated_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          c.id,
          c.postId,
          c.parentId ?? null,
          c.authorUid,
          c.authorName,
          c.authorEmail || '',
          c.authorRole || 'public',
          c.content,
          c.status,
          c.moderatedBy || '',
          c.createdAt || new Date().toISOString()
        )
    );
  }

  for (const r of store.blogReactions) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO blog_reactions (id, post_id, actor_uid, reaction_type, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(r.id, r.postId, r.actorUid, r.reactionType, r.createdAt || new Date().toISOString())
    );
  }

  for (const r of store.blogRatings) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO blog_ratings (id, post_id, actor_uid, actor_name, rating, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(
          r.id,
          r.postId,
          r.actorUid,
          r.actorName || 'Reader',
          r.rating,
          r.createdAt || new Date().toISOString()
        )
    );
  }

  for (const t of store.supportTickets) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO support_tickets (id, ticket_code, merchant_id, booking_code, requester_uid, requester_name, requester_email, subject, category, priority, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          t.id,
          t.ticketCode,
          t.merchantId ?? null,
          t.bookingCode || '',
          t.requesterUid,
          t.requesterName,
          t.requesterEmail,
          t.subject,
          t.category,
          t.priority,
          t.status,
          t.createdAt || new Date().toISOString(),
          t.updatedAt || new Date().toISOString()
        )
    );
  }

  for (const m of store.ticketMessages) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO ticket_messages (id, ticket_id, sender_uid, sender_name, sender_role, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          m.id,
          m.ticketId,
          m.senderUid,
          m.senderName,
          m.senderRole,
          m.message,
          m.createdAt || new Date().toISOString()
        )
    );
  }

  for (const k of store.kycSubmissions) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO kyc_submissions (id, user_uid, merchant_id, provider, applicant_id, document_type, masked_id_number, full_name, submission_mode, status, risk_score, checks_summary_json, webhook_payload_json, reviewed_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          k.id,
          k.userUid,
          k.merchantId ?? null,
          k.provider,
          k.applicantId,
          k.documentType,
          k.maskedIdNumber,
          k.fullName,
          k.submissionMode,
          k.status,
          k.riskScore,
          k.checksSummaryJson || '{}',
          k.webhookPayloadJson || '{}',
          k.reviewedBy || '',
          k.createdAt || new Date().toISOString(),
          k.updatedAt || new Date().toISOString()
        )
    );
  }

  stmts.push(
    db
      .prepare(
        `INSERT OR REPLACE INTO edge_kv_meta (meta_key, value_json, updated_at) VALUES (?, ?, ?)`
      )
      .bind('payment_logs', JSON.stringify((store.paymentLogs || []).slice(0, 100)), new Date().toISOString())
  );

  await db.batch(stmts);
}

export async function d1UpsertStorageObject(
  db: D1Database,
  record: StorageObjectRecord
): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO storage_objects (key, driver, filename, content_type, size, merchant_id, booking_id, visibility, url, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      record.key,
      record.driver,
      record.filename,
      record.contentType,
      record.size,
      record.merchantId ?? null,
      record.bookingId ?? null,
      record.visibility || 'public',
      record.url,
      record.uploadedBy || '',
      record.createdAt || new Date().toISOString()
    )
    .run();
}

export async function d1ListStorageObjects(db: D1Database): Promise<StorageObjectRecord[]> {
  const res = await db
    .prepare('SELECT * FROM storage_objects ORDER BY created_at DESC LIMIT 200')
    .all<Record<string, any>>();
  return res.results.map((r) => ({
    key: String(r.key),
    driver: (String(r.driver || 'cloudflare_r2') as any),
    filename: String(r.filename),
    contentType: String(r.content_type || 'application/octet-stream'),
    size: Number(r.size || 0),
    merchantId: r.merchant_id != null ? Number(r.merchant_id) : null,
    bookingId: r.booking_id != null ? Number(r.booking_id) : null,
    visibility: r.visibility === 'private' ? 'private' : 'public',
    url: String(r.url || ''),
    uploadedBy: String(r.uploaded_by || ''),
    createdAt: String(r.created_at || new Date().toISOString()),
  }));
}

export async function d1DeleteStorageObject(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM storage_objects WHERE key = ?').bind(key).run();
}

export async function d1SetKvMeta(db: D1Database, key: string, value: unknown): Promise<void> {
  await db
    .prepare(
      'INSERT OR REPLACE INTO edge_kv_meta (meta_key, value_json, updated_at) VALUES (?, ?, ?)'
    )
    .bind(key, JSON.stringify(value), new Date().toISOString())
    .run();
}

export async function d1GetKvMeta<T = string>(db: D1Database, key: string): Promise<T | null> {
  const row = await db
    .prepare('SELECT value_json FROM edge_kv_meta WHERE meta_key = ?')
    .bind(key)
    .first<{ value_json?: string }>();
  if (!row?.value_json) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}
