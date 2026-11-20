export type UserRole = 'admin' | 'photographer' | 'customer';
export type TenancyMode = 'saas_multi' | 'single_merchant';
export type ThemeMode = 'system' | 'day' | 'night';
export type AppLanguage = 'id' | 'en';
export type AppCurrency = 'IDR' | 'USD';
export type PaymentGateway = 'qris_gopay' | 'midtrans' | 'xendit' | 'stripe';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  avatarUrl: string;
  role: UserRole;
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
  status: 'pending_payment' | 'confirmed' | 'in_progress' | 'completed' | 'cancelled';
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
}
