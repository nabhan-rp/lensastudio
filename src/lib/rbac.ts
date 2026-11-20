import type { AppLanguage, StaffDepartment, UserProfile, UserRole } from '../types/platform.ts';

export const ALL_USER_ROLES: UserRole[] = [
  'super_admin',
  'admin',
  'merchant',
  'photographer',
  'staff',
  'customer',
  'public',
];

export const ALL_STAFF_DEPARTMENTS: Exclude<StaffDepartment, ''>[] = [
  'helper',
  'marketing',
  'tech_support',
  'operations',
  'moderator',
];

export const ROLE_RANK: Record<UserRole, number> = {
  super_admin: 100,
  admin: 80,
  merchant: 65,
  photographer: 50,
  staff: 45,
  customer: 20,
  public: 10,
};

export const ROLE_META: Record<
  UserRole,
  {
    labelEn: string;
    labelId: string;
    scopeEn: string;
    scopeId: string;
  }
> = {
  super_admin: {
    labelEn: 'Super Admin / DevOps (Server Owner)',
    labelId: 'Super Admin / Dev (Pemilik Server)',
    scopeEn: 'Server infra, global KYC & comment defaults, env locks, all domains, full RBAC.',
    scopeId: 'Infrastruktur server, default KYC & komentar global, kunci env, semua domain, RBAC penuh.',
  },
  admin: {
    labelEn: 'Admin (Business Owner)',
    labelId: 'Admin (Pemilik Bisnis)',
    scopeEn: 'Business payouts, tenant KYC/comment overrides, domains, crew & bookings.',
    scopeId: 'Keuangan bisnis, override KYC/komentar tenant, domain, kru & pesanan.',
  },
  merchant: {
    labelEn: 'Merchant (Branch Business)',
    labelId: 'Merchant (Cabang Bisnis)',
    scopeEn: 'Branch studio storefront, branch custom domain, branch bookings & staff.',
    scopeId: 'Cabang studio, custom domain cabang, jadwal pesanan & staf cabang.',
  },
  photographer: {
    labelEn: 'Photographer',
    labelId: 'Fotografer',
    scopeEn: 'Shoot schedule, Drive CDN deliverables, portfolio items, camera packages.',
    scopeId: 'Jadwal sesi, pengiriman CDN Drive, portofolio & paket pemotretan.',
  },
  staff: {
    labelEn: 'Staff / Crew',
    labelId: 'Staf / Kru Studio',
    scopeEn: 'Scoped by department: Helper, Marketing (Blog), Tech Support (DNS/SSL), Moderator.',
    scopeId: 'Sesuai departemen: Helper, Marketing (Blog), Tech Support (DNS/SSL), Moderator.',
  },
  customer: {
    labelEn: 'Consumer / Client',
    labelId: 'Konsumen / Klien',
    scopeEn: 'Personal bookings, QRIS/card checkout, reviews, personal e-KYC verification.',
    scopeId: 'Pemesanan pribadi, pembayaran QRIS/kartu, ulasan & verifikasi e-KYC.',
  },
  public: {
    labelEn: 'Public User / Guest Reader',
    labelId: 'Pengguna Publik / Pembaca Blog',
    scopeEn: 'Browse storefronts, read Blog & News articles, post public comments per policy.',
    scopeId: 'Menjelajah katalog, membaca Blog & Berita, menulis komentar sesuai kebijakan.',
  },
};

export const DEPARTMENT_META: Record<
  Exclude<StaffDepartment, ''>,
  { labelEn: string; labelId: string; capability: string }
> = {
  helper: {
    labelEn: 'Studio Helper / Assistant',
    labelId: 'Helper / Asisten Lapangan',
    capability: 'Check-in logistics & shoot prep checklists',
  },
  marketing: {
    labelEn: 'Marketing & Editorial',
    labelId: 'Marketing & Editorial',
    capability: 'Create & publish Blog/News posts & campaigns',
  },
  tech_support: {
    labelEn: 'Tech Support & DNS Ops',
    labelId: 'Tech Support & DNS Ops',
    capability: 'Inspect Custom Domain DNS, SSL, Propagation & Error Logs',
  },
  operations: {
    labelEn: 'Branch Operations',
    labelId: 'Operasional Cabang',
    capability: 'Manage studio schedule slots & customer support',
  },
  moderator: {
    labelEn: 'Community Moderator',
    labelId: 'Moderator Komentar',
    capability: 'Approve, reject, or delete public blog comments',
  },
};

export interface RbacCapabilities {
  canManageServerDefaults: boolean;
  canManageBusinessSettings: boolean;
  canManageCustomDomains: boolean;
  canExportProxyConfig: boolean;
  canManageUsers: boolean;
  canPublishBlog: boolean;
  canModerateComments: boolean;
  canReviewKyc: boolean;
  canSubmitKyc: boolean;
  canOperateBookings: boolean;
  canUploadDriveCdn: boolean;
}

export function getRoleCapabilities(
  role: UserRole = 'public',
  department: StaffDepartment = ''
): RbacCapabilities {
  const isSuper = role === 'super_admin';
  const isAdmin = role === 'admin';
  const isMerchant = role === 'merchant';
  const isPhotographer = role === 'photographer';
  const isStaff = role === 'staff';

  return {
    canManageServerDefaults: isSuper,
    canManageBusinessSettings: isSuper || isAdmin,
    canManageCustomDomains:
      isSuper || isAdmin || isMerchant || (isStaff && department === 'tech_support'),
    canExportProxyConfig:
      isSuper || isAdmin || (isStaff && department === 'tech_support'),
    canManageUsers: isSuper || isAdmin || isMerchant,
    canPublishBlog:
      isSuper ||
      isAdmin ||
      isMerchant ||
      isPhotographer ||
      (isStaff && (department === 'marketing' || department === 'operations')),
    canModerateComments:
      isSuper ||
      isAdmin ||
      isMerchant ||
      (isStaff && (department === 'moderator' || department === 'marketing')),
    canReviewKyc: isSuper || isAdmin,
    canSubmitKyc: role !== 'public',
    canOperateBookings:
      isSuper ||
      isAdmin ||
      isMerchant ||
      isPhotographer ||
      (isStaff && (department === 'helper' || department === 'operations')),
    canUploadDriveCdn:
      isSuper ||
      isAdmin ||
      isMerchant ||
      isPhotographer ||
      (isStaff && (department === 'helper' || department === 'operations')),
  };
}

export function formatRoleBadge(user: UserProfile | null, lang: AppLanguage = 'en'): string {
  if (!user) return lang === 'id' ? 'Publik (Tamu)' : 'Public Guest';
  const meta = ROLE_META[user.role] || ROLE_META.customer;
  const base = lang === 'id' ? meta.labelId : meta.labelEn;
  if (user.role === 'staff' && user.staffDepartment) {
    const dep = DEPARTMENT_META[user.staffDepartment];
    return `${base} · ${dep ? (lang === 'id' ? dep.labelId : dep.labelEn) : user.staffDepartment}`;
  }
  return base;
}
