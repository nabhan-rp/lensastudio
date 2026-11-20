export type UserRole =
  | 'super_admin'
  | 'admin'
  | 'merchant'
  | 'photographer'
  | 'staff'
  | 'customer'
  | 'public';

export type StaffDepartment =
  | 'helper'
  | 'marketing'
  | 'tech_support'
  | 'operations'
  | 'moderator'
  | '';

export type TenancyMode = 'saas_multi' | 'single_merchant';
export type ThemeMode = 'system' | 'day' | 'night';
export type AppLanguage = 'id' | 'en';
export type AppCurrency = 'IDR' | 'USD';
export type PaymentGateway = 'qris_gopay' | 'midtrans' | 'xendit' | 'stripe';

export type KycProviderId =
  | 'verihubs'
  | 'vida'
  | 'sumsub'
  | 'stripe_identity'
  | 'persona';

export type BlogCommentPolicy =
  | 'instant_publish'
  | 'approval_required'
  | 'sso_required';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  avatarUrl: string;
  role: UserRole;
  staffDepartment?: StaffDepartment;
  assignedMerchantId?: number | null;
  kycStatus?: 'unverified' | 'pending' | 'verified' | 'rejected';
  twoFactorEnabled: boolean;
  preferredLang: AppLanguage;
  preferredCurrency: AppCurrency;
}

export interface Merchant {
  id: number;
  ownerUid: string;
  slug: string;
  studioName: string;
  tagline: string;
  bio: string;
  city: string;
  address: string;
  latitude: number;
  longitude: number;
  avatarUrl: string;
  coverUrl: string;
  qrisMerchantId: string;
  qrisMerchantName: string;
  ratingAvg: number;
  reviewCount: number;
  commissionRateBps: number;
  isActive: boolean;
}

export interface PackageItem {
  id: number;
  merchantId: number;
  title: string;
  category: string;
  description: string;
  durationMinutes: number;
  priceIdr: number;
  priceUsd: number;
  deliverablesJson: string;
  isFeatured: boolean;
}

export interface PortfolioItem {
  id: number;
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
}

export interface Booking {
  id: number;
  bookingCode: string;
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
  status: 'pending_payment' | 'paid' | 'confirmed' | 'in_progress' | 'completed' | 'cancelled';
  totalAmountIdr: number;
  totalAmountUsd: number;
  currency: AppCurrency;
  googleCalendarEventId: string;
  deliveryDriveUrl: string;
  notes: string;
}

export interface Payment {
  id: number;
  bookingId: number;
  merchantId: number;
  gateway: PaymentGateway;
  amount: number;
  currency: AppCurrency;
  qrisPayload: string;
  status: 'pending' | 'paid' | 'expired' | 'refunded';
  externalRef: string;
  paidAt?: string | null;
}

export type QrisProviderId = 'midtrans' | 'xendit' | 'gobiz_unofficial' | 'sandbox';

export interface QrisPaymentVerificationConfig {
  activeProvider: QrisProviderId;
  autoPollEnabled: boolean;
  pollIntervalSeconds: number;
  pollWindowMinutes: number;
  midtrans: {
    isSandbox: boolean;
    merchantId: string;
    clientKey: string;
    serverKey: string;
  };
  xendit: {
    isSandbox: boolean;
    secretKey: string;
    webhookCallbackToken: string;
  };
  gobiz: {
    apiBaseUrl: string;
    merchantId: string;
    outletId: string;
    bearerToken: string;
    sessionCookie: string;
    useUniqueAmountCode: boolean;
    webhookSecret: string;
  };
}

export interface PaymentVerificationLog {
  id: string;
  paymentId: number | null;
  bookingCode: string;
  provider: string;
  source: 'webhook' | 'poller' | 'manual_probe';
  status: 'settled' | 'pending' | 'ignored' | 'error';
  providerStatusRaw: string;
  message: string;
  createdAt: string;
}

export type WhatsappProviderId =
  | 'waba_official'
  | 'fonnte'
  | 'wablas'
  | 'starsender'
  | 'baileys_selfhost'
  | 'zapo_selfhost';

export type SecondaryWhatsappProviderId = Exclude<WhatsappProviderId, 'waba_official'>;

export interface MerchantWhatsappOverride {
  metaWabaEnabled: boolean;
  secondaryProvider: SecondaryWhatsappProviderId;
  autoFailover: boolean;
}

export type InvoiceTaxMode = 'inclusive' | 'exclusive';

export interface WhatsappGatewayConfig {
  activeProvider: WhatsappProviderId;
  senderNumber: string;
  autoNotifyOnPaid: boolean;
  autoNotifyOnDelivery: boolean;
  webhookSharedSecret: string;
  messageTemplatePaid: string;
  messageTemplateReady: string;
  merchantOverrides?: Record<number, MerchantWhatsappOverride>;
  waba_official: {
    graphApiVersion: string;
    phoneNumberId: string;
    wabaId: string;
    accessToken: string;
    verifyToken: string;
    appSecret: string;
    useTemplate: boolean;
    templateName: string;
    templateLanguage: string;
  };
  fonnte: {
    endpointUrl: string;
    deviceToken: string;
    countryCode: string;
  };
  wablas: {
    endpointUrl: string;
    apiToken: string;
    secretKey: string;
  };
  starsender: {
    endpointUrl: string;
    apiKey: string;
    deviceId: string;
  };
  baileys_selfhost: {
    bridgeBaseUrl: string;
    sessionId: string;
    bridgeSecret: string;
    vpsHostLabel: string;
  };
  zapo_selfhost: {
    bridgeBaseUrl: string;
    sessionId: string;
    bridgeSecret: string;
    vpsHostLabel: string;
  };
  nodeStatus?: {
    provider: WhatsappProviderId;
    state: 'connected' | 'qr_ready' | 'disconnected' | 'unknown';
    phoneNumber?: string;
    lastHeartbeatAt?: string;
    lastQrText?: string;
    lastError?: string;
  };
}

export interface Review {
  id: number;
  bookingId: number;
  merchantId: number;
  customerUid: string;
  customerName: string;
  rating: number;
  comment: string;
  verifiedSession: boolean;
}

export interface NotificationLog {
  id: number;
  bookingId?: number | null;
  channel: 'whatsapp' | 'email' | 'google_chat';
  recipient: string;
  templateKey: string;
  messagePreview: string;
  status: string;
  sentAt: string;
}

export interface PlatformSettings {
  id: number;
  tenancyMode: TenancyMode;
  primaryMerchantId: number;
  themeMode: ThemeMode;
  activeThemeXml: string;
  customCss: string;
  smtpConfigJson: string;
  whatsappConfigJson: string;
  storageConfigJson: string;
  dbEndpointsJson: string;
  kycConfigJson?: string;
  blogConfigJson?: string;
  paymentConfigJson?: string;
  updatedBy: string;
}

export interface AuditLog {
  id: number;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadataJson: string;
  ipAddress: string;
  createdAt: string;
}

export interface GoogleDriveBackupConfig {
  enabled: boolean;
  isPrivateAppDataBackup: boolean;
  visibilityMode: 'private_appdata' | 'open_mydrive';
  openFolderName: string;
  openFolderId: string;
  includeFullSnapshot: boolean;
  appManagedOnly: boolean;
  lastBackupAt: string;
  lastBackupFileId: string;
}

export interface GoogleDriveCdnConfig {
  enabled: boolean;
  folderName: string;
  folderId: string;
  autoShareEveryone: boolean;
  publicDomainPrefix: string;
  lastUploadAt: string;
}

export interface StorageConfig {
  primaryDriver: string;
  backupDriver: string;
  cdnBaseUrl: string;
  cdnProvider: string;
  s3Endpoint: string;
  s3Bucket: string;
  gcsBucket: string;
  azureContainer: string;
  googleDriveCdn: GoogleDriveCdnConfig;
  googleDriveBackup: GoogleDriveBackupConfig;
}

export interface DriveFileRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  createdTime: string;
  modifiedTime?: string;
  webViewLink?: string;
  webContentLink?: string;
  directCdnUrl?: string;
  sharedForEveryone?: boolean;
  space?: 'appDataFolder' | 'drive';
  visibilityMode?: 'private_appdata' | 'open_mydrive' | 'public_cdn';
}

export type AppEnvironmentMode = 'demo' | 'development' | 'staging' | 'production';

export interface EnvironmentPolicy {
  mode: AppEnvironmentMode;
  bootEnv: AppEnvironmentMode;
  envLocked: boolean;
  paymentGatewayMode: 'sandbox' | 'live';
  allowPaymentSimulation: boolean;
  allowDbFallback: boolean;
  requireStrictSql: boolean;
  autoSeedDemoData: boolean;
  enforceStrictAdminRbac: boolean;
  exposeVerboseErrors: boolean;
  dbDriverActive: 'postgresql' | 'json_fallback';
}

export interface DomainPropagationResolverResult {
  resolverName: string;
  resolverIp: string;
  status: 'propagated' | 'mismatch' | 'missing' | 'error';
  answers: string[];
  latencyMs: number;
  error?: string;
}

export interface DomainDiagnosticsSnapshot {
  aRecords: string[];
  aaaaRecords: string[];
  cnameRecords: string[];
  txtRecords: string[];
  cnameMatched: boolean;
  txtMatched: boolean;
  aMatched: boolean;
  tlsProtocol?: string;
  tlsAuthorized?: boolean;
  tlsIssuer?: string;
  tlsSubjectCN?: string;
  tlsValidTo?: string;
  tlsDaysRemaining?: number;
  propagation: DomainPropagationResolverResult[];
}

export interface TenantDomain {
  id: number;
  merchantId: number;
  domain: string;
  isPrimary: boolean;
  verificationMethod: 'cname_txt' | 'a_record_txt';
  verificationToken: string;
  expectedTarget: string;
  dnsStatus: 'pending' | 'verified' | 'misconfigured' | 'failed';
  sslStatus: 'pending' | 'active' | 'expiring_soon' | 'error';
  sslIssuer: string;
  sslExpiresAt: string;
  propagationJson: string;
  lastCheckedAt: string;
  createdAt: string;
}

export interface DomainErrorLog {
  id: number;
  domainId: number;
  domain: string;
  checkStage:
    | 'dns_a'
    | 'dns_cname'
    | 'dns_txt'
    | 'ssl_handshake'
    | 'propagation'
    | 'http_routing';
  severity: 'warning' | 'error';
  errorCode: string;
  message: string;
  remediationHint: string;
  createdAt: string;
}

export interface BlogPost {
  id: number;
  merchantId?: number | null;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  coverUrl: string;
  category: 'Studio News' | 'Gear & Lighting' | 'Client Stories' | 'Platform Updates';
  authorUid: string;
  authorName: string;
  authorRole: string;
  status: 'draft' | 'published';
  publishedAt: string;
  createdAt: string;
}

export interface BlogComment {
  id: number;
  postId: number;
  authorUid: string;
  authorName: string;
  authorEmail: string;
  authorRole: string;
  content: string;
  status: 'approved' | 'pending' | 'rejected';
  moderatedBy: string;
  createdAt: string;
}

export interface KycSubmission {
  id: number;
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
  reviewedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface KycGovernanceConfig {
  defaultProvider: KycProviderId;
  requireMerchantKyc: boolean;
  tenantOverrides: Record<string, KycProviderId>;
  webhookBasePath: string;
}

export interface BlogGovernanceConfig {
  defaultCommentPolicy: BlogCommentPolicy;
  tenantOverrides: Record<string, BlogCommentPolicy>;
  allowGuestRead: boolean;
}

export interface ResolvedTenantContext {
  matchedBy: 'custom_domain' | 'query_preview' | 'platform_default';
  requestedHost: string;
  merchantId?: number | null;
  studioName?: string;
}

export interface BootstrapPayload {
  merchants: Merchant[];
  packages: PackageItem[];
  portfolioItems: PortfolioItem[];
  bookings: Booking[];
  payments: Payment[];
  reviews: Review[];
  notificationsLog: NotificationLog[];
  platformSettings: PlatformSettings;
  auditLogs: AuditLog[];
  environmentPolicy?: EnvironmentPolicy;
  tenantDomains?: TenantDomain[];
  domainErrorLogs?: DomainErrorLog[];
  blogPosts?: BlogPost[];
  blogComments?: BlogComment[];
  kycSubmissions?: KycSubmission[];
  resolvedTenant?: ResolvedTenantContext;
}
