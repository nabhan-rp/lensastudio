import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name').notNull().default(''),
  avatarUrl: text('avatar_url').notNull().default(''),
  role: text('role').notNull().default('customer'), // 'super_admin' | 'admin' | 'merchant' | 'photographer' | 'staff' | 'customer' | 'public'
  staffDepartment: text('staff_department').notNull().default(''), // 'helper' | 'marketing' | 'tech_support' | 'operations' | 'moderator'
  assignedMerchantId: integer('assigned_merchant_id'),
  kycStatus: text('kyc_status').notNull().default('unverified'), // 'unverified' | 'pending' | 'verified' | 'rejected'
  twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  twoFactorSecret: text('two_factor_secret').notNull().default(''),
  preferredLang: text('preferred_lang').notNull().default('id'), // 'id' | 'en'
  preferredCurrency: text('preferred_currency').notNull().default('IDR'), // 'IDR' | 'USD'
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const merchants = pgTable('merchants', {
  id: serial('id').primaryKey(),
  ownerUid: text('owner_uid').notNull(),
  slug: text('slug').notNull().unique(),
  studioName: text('studio_name').notNull(),
  tagline: text('tagline').notNull().default(''),
  bio: text('bio').notNull().default(''),
  city: text('city').notNull(),
  address: text('address').notNull().default(''),
  latitude: doublePrecision('latitude').notNull().default(-6.2088),
  longitude: doublePrecision('longitude').notNull().default(106.8456),
  avatarUrl: text('avatar_url').notNull().default(''),
  coverUrl: text('cover_url').notNull().default(''),
  qrisMerchantId: text('qris_merchant_id').notNull().default('ID1020030040500'),
  qrisMerchantName: text('qris_merchant_name').notNull().default('LENSASTUDIO'),
  ratingAvg: doublePrecision('rating_avg').notNull().default(4.9),
  reviewCount: integer('review_count').notNull().default(0),
  commissionRateBps: integer('commission_rate_bps').notNull().default(800),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const packages = pgTable('packages', {
  id: serial('id').primaryKey(),
  merchantId: integer('merchant_id')
    .references(() => merchants.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  category: text('category').notNull(), // 'Wedding' | 'Commercial' | 'Editorial' | 'Architecture' | 'Portrait'
  description: text('description').notNull(),
  durationMinutes: integer('duration_minutes').notNull().default(180),
  priceIdr: integer('price_idr').notNull(),
  priceUsd: integer('price_usd').notNull(),
  deliverablesJson: text('deliverables_json').notNull().default('[]'),
  isFeatured: boolean('is_featured').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const portfolioItems = pgTable('portfolio_items', {
  id: serial('id').primaryKey(),
  merchantId: integer('merchant_id')
    .references(() => merchants.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  category: text('category').notNull(),
  imageUrl: text('image_url').notNull(),
  aspectRatio: text('aspect_ratio').notNull().default('4:3'),
  cameraModel: text('camera_model').notNull().default('Leica SL3'),
  lens: text('lens').notNull().default('35mm f/1.4 APO'),
  aperture: text('aperture').notNull().default('f/1.8'),
  shutterSpeed: text('shutter_speed').notNull().default('1/500s'),
  iso: text('iso').notNull().default('ISO 100'),
  locationName: text('location_name').notNull().default('Jakarta'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const bookings = pgTable('bookings', {
  id: serial('id').primaryKey(),
  bookingCode: text('booking_code').notNull().unique(),
  merchantId: integer('merchant_id')
    .references(() => merchants.id, { onDelete: 'cascade' })
    .notNull(),
  customerUid: text('customer_uid').notNull(),
  customerName: text('customer_name').notNull(),
  customerEmail: text('customer_email').notNull(),
  customerWhatsapp: text('customer_whatsapp').notNull().default(''),
  packageId: integer('package_id')
    .references(() => packages.id, { onDelete: 'cascade' })
    .notNull(),
  sessionDate: text('session_date').notNull(), // YYYY-MM-DD
  startTime: text('start_time').notNull(), // HH:mm
  endTime: text('end_time').notNull(), // HH:mm
  venueName: text('venue_name').notNull(),
  venueLat: doublePrecision('venue_lat').notNull().default(-6.2088),
  venueLng: doublePrecision('venue_lng').notNull().default(106.8456),
  status: text('status').notNull().default('pending_payment'), // 'pending_payment' | 'confirmed' | 'in_progress' | 'completed' | 'cancelled'
  totalAmountIdr: integer('total_amount_idr').notNull(),
  totalAmountUsd: integer('total_amount_usd').notNull(),
  currency: text('currency').notNull().default('IDR'),
  googleCalendarEventId: text('google_calendar_event_id').notNull().default(''),
  deliveryDriveUrl: text('delivery_drive_url').notNull().default(''),
  notes: text('notes').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const payments = pgTable('payments', {
  id: serial('id').primaryKey(),
  bookingId: integer('booking_id')
    .references(() => bookings.id, { onDelete: 'cascade' })
    .notNull(),
  merchantId: integer('merchant_id')
    .references(() => merchants.id, { onDelete: 'cascade' })
    .notNull(),
  gateway: text('gateway').notNull(), // 'qris_gopay' | 'midtrans' | 'xendit' | 'stripe'
  amount: integer('amount').notNull(),
  currency: text('currency').notNull().default('IDR'),
  qrisPayload: text('qris_payload').notNull().default(''),
  status: text('status').notNull().default('pending'), // 'pending' | 'paid' | 'expired' | 'refunded'
  externalRef: text('external_ref').notNull().default(''),
  paidAt: timestamp('paid_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const reviews = pgTable('reviews', {
  id: serial('id').primaryKey(),
  bookingId: integer('booking_id')
    .references(() => bookings.id, { onDelete: 'cascade' })
    .notNull(),
  merchantId: integer('merchant_id')
    .references(() => merchants.id, { onDelete: 'cascade' })
    .notNull(),
  customerUid: text('customer_uid').notNull(),
  customerName: text('customer_name').notNull(),
  rating: integer('rating').notNull(),
  comment: text('comment').notNull(),
  verifiedSession: boolean('verified_session').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const notificationsLog = pgTable('notifications_log', {
  id: serial('id').primaryKey(),
  bookingId: integer('booking_id'),
  channel: text('channel').notNull(), // 'whatsapp' | 'email' | 'google_chat'
  recipient: text('recipient').notNull(),
  templateKey: text('template_key').notNull(),
  messagePreview: text('message_preview').notNull(),
  status: text('status').notNull().default('sent'),
  sentAt: timestamp('sent_at').defaultNow().notNull(),
});

export const platformSettings = pgTable('platform_settings', {
  id: serial('id').primaryKey(),
  tenancyMode: text('tenancy_mode').notNull().default('saas_multi'), // 'saas_multi' | 'single_merchant'
  primaryMerchantId: integer('primary_merchant_id').notNull().default(1),
  themeMode: text('theme_mode').notNull().default('system'), // 'system' | 'day' | 'night'
  activeThemeXml: text('active_theme_xml').notNull().default(''),
  customCss: text('custom_css').notNull().default(''),
  smtpConfigJson: text('smtp_config_json').notNull().default('{}'),
  whatsappConfigJson: text('whatsapp_config_json').notNull().default('{}'),
  storageConfigJson: text('storage_config_json').notNull().default('{}'),
  dbEndpointsJson: text('db_endpoints_json').notNull().default('{}'),
  kycConfigJson: text('kyc_config_json').notNull().default('{}'),
  blogConfigJson: text('blog_config_json').notNull().default('{}'),
  paymentConfigJson: text('payment_config_json').notNull().default('{}'),
  aiConfigJson: text('ai_config_json').notNull().default('{}'),
  analyticsConfigJson: text('analytics_config_json').notNull().default('{}'),
  apiKeysJson: text('api_keys_json').notNull().default('[]'),
  templateVisibilityMode: text('template_visibility_mode').notNull().default('auto'),
  updatedBy: text('updated_by').notNull().default('system'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  actorUid: text('actor_uid').notNull(),
  actorEmail: text('actor_email').notNull(),
  actorRole: text('actor_role').notNull(),
  action: text('action').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: text('resource_id').notNull().default(''),
  metadataJson: text('metadata_json').notNull().default('{}'),
  ipAddress: text('ip_address').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const tenantDomains = pgTable('tenant_domains', {
  id: serial('id').primaryKey(),
  merchantId: integer('merchant_id')
    .references(() => merchants.id, { onDelete: 'cascade' })
    .notNull(),
  domain: text('domain').notNull().unique(),
  isPrimary: boolean('is_primary').notNull().default(false),
  verificationMethod: text('verification_method').notNull().default('cname_txt'),
  verificationToken: text('verification_token').notNull(),
  expectedTarget: text('expected_target').notNull().default('edge.lensastudio.id'),
  dnsStatus: text('dns_status').notNull().default('pending'),
  sslStatus: text('ssl_status').notNull().default('pending'),
  sslIssuer: text('ssl_issuer').notNull().default(''),
  sslExpiresAt: text('ssl_expires_at').notNull().default(''),
  propagationJson: text('propagation_json').notNull().default('{}'),
  lastCheckedAt: text('last_checked_at').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const domainErrorLogs = pgTable('domain_error_logs', {
  id: serial('id').primaryKey(),
  domainId: integer('domain_id')
    .references(() => tenantDomains.id, { onDelete: 'cascade' })
    .notNull(),
  domain: text('domain').notNull(),
  checkStage: text('check_stage').notNull(),
  severity: text('severity').notNull().default('error'),
  errorCode: text('error_code').notNull(),
  message: text('message').notNull(),
  remediationHint: text('remediation_hint').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const blogPosts = pgTable('blog_posts', {
  id: serial('id').primaryKey(),
  merchantId: integer('merchant_id'),
  slug: text('slug').notNull().unique(),
  title: text('title').notNull(),
  excerpt: text('excerpt').notNull(),
  content: text('content').notNull(),
  coverUrl: text('cover_url').notNull(),
  category: text('category').notNull().default('Studio News'),
  authorUid: text('author_uid').notNull(),
  authorName: text('author_name').notNull(),
  authorRole: text('author_role').notNull().default('admin'),
  status: text('status').notNull().default('published'),
  publishedAt: text('published_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const blogComments = pgTable('blog_comments', {
  id: serial('id').primaryKey(),
  postId: integer('post_id')
    .references(() => blogPosts.id, { onDelete: 'cascade' })
    .notNull(),
  parentId: integer('parent_id'),
  authorUid: text('author_uid').notNull().default('public'),
  authorName: text('author_name').notNull(),
  authorEmail: text('author_email').notNull().default(''),
  authorRole: text('author_role').notNull().default('public'),
  content: text('content').notNull(),
  status: text('status').notNull().default('approved'),
  moderatedBy: text('moderated_by').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const blogReactions = pgTable('blog_reactions', {
  id: serial('id').primaryKey(),
  postId: integer('post_id')
    .references(() => blogPosts.id, { onDelete: 'cascade' })
    .notNull(),
  actorUid: text('actor_uid').notNull(),
  reactionType: text('reaction_type').notNull().default('like'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const blogRatings = pgTable('blog_ratings', {
  id: serial('id').primaryKey(),
  postId: integer('post_id')
    .references(() => blogPosts.id, { onDelete: 'cascade' })
    .notNull(),
  actorUid: text('actor_uid').notNull(),
  actorName: text('actor_name').notNull().default('Reader'),
  rating: integer('rating').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const supportTickets = pgTable('support_tickets', {
  id: serial('id').primaryKey(),
  ticketCode: text('ticket_code').notNull().unique(),
  merchantId: integer('merchant_id'),
  bookingCode: text('booking_code').notNull().default(''),
  requesterUid: text('requester_uid').notNull(),
  requesterName: text('requester_name').notNull(),
  requesterEmail: text('requester_email').notNull(),
  subject: text('subject').notNull(),
  category: text('category').notNull().default('general'),
  priority: text('priority').notNull().default('normal'),
  status: text('status').notNull().default('open'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const ticketMessages = pgTable('ticket_messages', {
  id: serial('id').primaryKey(),
  ticketId: integer('ticket_id')
    .references(() => supportTickets.id, { onDelete: 'cascade' })
    .notNull(),
  senderUid: text('sender_uid').notNull(),
  senderName: text('sender_name').notNull(),
  senderRole: text('sender_role').notNull().default('customer'),
  message: text('message').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const kycSubmissions = pgTable('kyc_submissions', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid').notNull(),
  merchantId: integer('merchant_id'),
  provider: text('provider').notNull().default('verihubs'),
  applicantId: text('applicant_id').notNull(),
  documentType: text('document_type').notNull().default('ktp'),
  maskedIdNumber: text('masked_id_number').notNull(),
  fullName: text('full_name').notNull(),
  submissionMode: text('submission_mode').notNull().default('sandbox'),
  status: text('status').notNull().default('in_review'),
  riskScore: integer('risk_score').notNull().default(10),
  checksSummaryJson: text('checks_summary_json').notNull().default('{}'),
  webhookPayloadJson: text('webhook_payload_json').notNull().default('{}'),
  reviewedBy: text('reviewed_by').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const merchantsRelations = relations(merchants, ({ many }) => ({
  packages: many(packages),
  portfolioItems: many(portfolioItems),
  bookings: many(bookings),
  reviews: many(reviews),
}));

export const packagesRelations = relations(packages, ({ one }) => ({
  merchant: one(merchants, {
    fields: [packages.merchantId],
    references: [merchants.id],
  }),
}));

export const portfolioItemsRelations = relations(portfolioItems, ({ one }) => ({
  merchant: one(merchants, {
    fields: [portfolioItems.merchantId],
    references: [merchants.id],
  }),
}));

export const bookingsRelations = relations(bookings, ({ one }) => ({
  merchant: one(merchants, {
    fields: [bookings.merchantId],
    references: [merchants.id],
  }),
  pkg: one(packages, {
    fields: [bookings.packageId],
    references: [packages.id],
  }),
}));
