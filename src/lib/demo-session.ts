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

let ephemeralDemoSecret: Uint8Array | null = null;

function getEphemeralSecretBytes(): Uint8Array {
  if (!ephemeralDemoSecret) {
    ephemeralDemoSecret = crypto.getRandomValues(new Uint8Array(32));
  }
  return ephemeralDemoSecret;
}

function resolveDemoHmacSecretBytes(secretOverride?: string): Uint8Array {
  const envSecret =
    (secretOverride || '').trim() ||
    (typeof process !== 'undefined' ? process.env?.DEMO_SESSION_SECRET : undefined)?.trim() ||
    (typeof process !== 'undefined' ? process.env?.DRIVE_VAULT_SECRET : undefined)?.trim();

  if (envSecret) {
    return new TextEncoder().encode(envSecret);
  }
  return getEphemeralSecretBytes();
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64Url: string): Uint8Array {
  const b64 = b64Url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function importHmacKey(secretBytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    toArrayBuffer(secretBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function computeHmacBase64Url(data: string, secretOverride?: string): Promise<string> {
  const key = await importHmacKey(resolveDemoHmacSecretBytes(secretOverride));
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    toArrayBuffer(new TextEncoder().encode(data))
  );
  return bytesToBase64Url(new Uint8Array(sigBuf));
}

export interface DemoTokenPayload {
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  staffDepartment: StaffDepartment;
  assignedMerchantId: number | null;
  exp: number;
}

export async function signDemoSessionToken(
  preset: DemoAccountPreset,
  secretOverride?: string
): Promise<string> {
  const payload: DemoTokenPayload = {
    uid: preset.uid,
    email: preset.email,
    name: preset.fullName,
    role: preset.role,
    staffDepartment: preset.staffDepartment,
    assignedMerchantId: preset.assignedMerchantId,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  const encoded = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await computeHmacBase64Url(encoded, secretOverride);
  return `demo_v1.${encoded}.${sig}`;
}

export async function verifyDemoSessionToken(
  token: string,
  secretOverride?: string
): Promise<DemoTokenPayload | null> {
  if (!token.startsWith('demo_v1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;

  try {
    const expectedSig = await computeHmacBase64Url(encoded, secretOverride);
    const sigBytes = new TextEncoder().encode(sig);
    const expectedBytes = new TextEncoder().encode(expectedSig);
    if (!constantTimeEqual(sigBytes, expectedBytes)) {
      return null;
    }

    const decodedJson = new TextDecoder().decode(base64UrlToBytes(encoded));
    const parsed = JSON.parse(decodedJson) as DemoTokenPayload;
    if (!parsed?.uid || !parsed?.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}
