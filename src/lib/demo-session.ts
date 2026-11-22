import crypto from 'crypto';
import type { StaffDepartment, UserRole } from '../types/platform.ts';

export interface DemoAccountPreset {
  key: string;
  labelId: string;
  labelEn: string;
  uid: string;
  email: string;
  fullName: string;
  role: UserRole;
  staffDepartment: StaffDepartment;
  assignedMerchantId: number | null;
  summary: string;
}

export const DEMO_ACCOUNT_PRESETS: DemoAccountPreset[] = [
  {
    key: 'demo_customer',
    labelId: 'Pelanggan Demo',
    labelEn: 'Demo Customer',
    uid: 'demo-sim-customer',
    email: 'nadia.demo@lensastudio.id',
    fullName: 'Nadia Kusuma (Demo Client)',
    role: 'customer',
    staffDepartment: '',
    assignedMerchantId: null,
    summary: 'View bookings, QRIS invoices, Google Calendar sync, Support Tickets & verified reviews.',
  },
  {
    key: 'demo_photographer',
    labelId: 'Fotografer / Merchant Demo',
    labelEn: 'Demo Photographer / Merchant',
    uid: 'demo-sim-merchant',
    email: 'rama.demo@ateliernusantara.id',
    fullName: 'Rama Wijaya (Atelier Nusantara)',
    role: 'merchant',
    staffDepartment: '',
    assignedMerchantId: 1,
    summary: 'Manage studio queue, create packages, upload Google Drive CDN assets & reply to tickets.',
  },
  {
    key: 'demo_tech_support',
    labelId: 'Staf Tech Support Demo',
    labelEn: 'Demo Tech Support Staff',
    uid: 'demo-sim-tech',
    email: 'fajar.demo@lensastudio.id',
    fullName: 'Fajar Pratama (Tech Support)',
    role: 'staff',
    staffDepartment: 'tech_support',
    assignedMerchantId: null,
    summary: 'Triage support tickets, inspect DNS/SSL diagnostics, and moderate community discussions.',
  },
  {
    key: 'demo_business_owner',
    labelId: 'Admin / Pemilik Bisnis Demo',
    labelEn: 'Demo Business Owner Admin',
    uid: 'demo-sim-owner',
    email: 'owner.demo@lensastudio.id',
    fullName: 'Aulia Mahendra (Business Owner)',
    role: 'admin',
    staffDepartment: '',
    assignedMerchantId: null,
    summary: 'Oversee all branches, create merchants, export accounting ZIPs & manage AI toggles.',
  },
  {
    key: 'demo_super_admin',
    labelId: 'Super Admin / Server Demo',
    labelEn: 'Demo Super Admin',
    uid: 'demo-sim-superadmin',
    email: 'superadmin.demo@lensastudio.id',
    fullName: 'Root Architect (Super Admin)',
    role: 'super_admin',
    staffDepartment: '',
    assignedMerchantId: null,
    summary: 'Full access: Merchant Billing (B2B/B2C), Encrypted Drive CDN Vault, Public API v1 & Env Mode.',
  },
];

const DEMO_HMAC_SECRET =
  (typeof process !== 'undefined' ? process.env?.DEMO_SESSION_SECRET : undefined) ||
  (typeof process !== 'undefined' ? process.env?.DRIVE_VAULT_SECRET : undefined) ||
  `lensastudio-demo-hmac-${typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : 'edge'}`;

export interface DemoTokenPayload {
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  staffDepartment: StaffDepartment;
  assignedMerchantId: number | null;
  exp: number;
}

export function signDemoSessionToken(preset: DemoAccountPreset): string {
  const payload: DemoTokenPayload = {
    uid: preset.uid,
    email: preset.email,
    name: preset.fullName,
    role: preset.role,
    staffDepartment: preset.staffDepartment,
    assignedMerchantId: preset.assignedMerchantId,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', DEMO_HMAC_SECRET)
    .update(encoded)
    .digest('base64url');
  return `demo_v1.${encoded}.${sig}`;
}

export function verifyDemoSessionToken(token: string): DemoTokenPayload | null {
  if (!token.startsWith('demo_v1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', DEMO_HMAC_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as DemoTokenPayload;
    if (!parsed?.uid || !parsed?.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}
