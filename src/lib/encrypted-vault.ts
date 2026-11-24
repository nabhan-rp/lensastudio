import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { CdnVaultAuthMode, CdnVaultPublicStatus } from '../types/platform.ts';
import { assertSafeOutboundUrl } from './runtime-config.ts';

interface StoredVaultSecretPayload {
  authMode: Exclude<CdnVaultAuthMode, 'none'>;
  linkedCdnEmail: string;
  linkedAt: string;
  // Service Account fields
  clientEmail?: string;
  privateKey?: string;
  tokenUri?: string;
  projectId?: string;
  // OAuth2 Refresh Token fields
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  // Transient isolated OAuth access token cache
  accessToken?: string;
  accessTokenExpiresAt?: number;
}

const LOCAL_VAULT_KEY_PATH = path.resolve(process.cwd(), '.data', '.vault-key');
let cachedVaultKey: Buffer | null = null;

function resolveServerVaultKey(): Buffer {
  if (cachedVaultKey) return cachedVaultKey;

  const envSecret =
    process.env.DRIVE_VAULT_SECRET?.trim() ||
    process.env.BACKUP_ENCRYPTION_KEY?.trim() ||
    process.env.JWT_SECRET?.trim();

  if (envSecret) {
    cachedVaultKey = crypto.scryptSync(envSecret, 'lensastudio-cdn-vault-salt-v1', 32);
    return cachedVaultKey;
  }

  try {
    const dir = path.dirname(LOCAL_VAULT_KEY_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    if (fs.existsSync(LOCAL_VAULT_KEY_PATH)) {
      const existing = fs.readFileSync(LOCAL_VAULT_KEY_PATH, 'utf-8').trim();
      if (/^[a-f0-9]{64}$/i.test(existing)) {
        cachedVaultKey = Buffer.from(existing, 'hex');
        return cachedVaultKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(LOCAL_VAULT_KEY_PATH, generated.toString('hex'), { mode: 0o600 });
    cachedVaultKey = generated;
    return cachedVaultKey;
  } catch {
    cachedVaultKey = crypto.randomBytes(32);
    return cachedVaultKey;
  }
}

function deriveAesKey(): Buffer {
  return resolveServerVaultKey();
}

export function encryptVaultPayload(payload: StoredVaultSecretPayload): string {
  const key = deriveAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(payload), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  });
}

export function decryptVaultPayload(rawEnvelope?: string): StoredVaultSecretPayload | null {
  if (!rawEnvelope) return null;
  try {
    const parsed = JSON.parse(rawEnvelope);
    if (!parsed?.iv || !parsed?.tag || !parsed?.ciphertext) return null;
    const key = deriveAesKey();
    const iv = Buffer.from(parsed.iv, 'base64');
    const tag = Buffer.from(parsed.tag, 'base64');
    const ciphertext = Buffer.from(parsed.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf-8')) as StoredVaultSecretPayload;
  } catch {
    return null;
  }
}

export function extractPublicVaultStatus(storageConfigJson?: string): CdnVaultPublicStatus {
  try {
    const parsed = storageConfigJson ? JSON.parse(storageConfigJson) : {};
    const cdn = parsed?.googleDriveCdn || {};
    const meta = cdn?.cdnAuthMeta as CdnVaultPublicStatus | undefined;
    if (meta && meta.linked) {
      return meta;
    }
    const decrypted = decryptVaultPayload(cdn?.encryptedCdnVault);
    if (decrypted) {
      return {
        linked: true,
        authMode: decrypted.authMode,
        linkedCdnEmail: decrypted.linkedCdnEmail,
        linkedAt: decrypted.linkedAt,
        isPersistent:
          decrypted.authMode === 'service_account' || decrypted.authMode === 'oauth_refresh_token',
        tokenExpiresAt: decrypted.accessTokenExpiresAt
          ? new Date(decrypted.accessTokenExpiresAt).toISOString()
          : undefined,
        projectOrClientLabel: decrypted.projectId || (decrypted.clientId ? 'OAuth2 Client' : undefined),
      };
    }
  } catch {
    // ignore malformed json
  }
  return {
    linked: false,
    authMode: 'none',
    linkedCdnEmail: '',
    linkedAt: '',
    isPersistent: false,
  };
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function mintServiceAccountAccessToken(secret: StoredVaultSecretPayload): Promise<{
  accessToken: string;
  expiresAt: number;
}> {
  if (!secret.clientEmail || !secret.privateKey) {
    throw new Error('Encrypted Service Account vault is missing client_email or private_key.');
  }
  const rawTokenUri = secret.tokenUri || 'https://oauth2.googleapis.com/token';
  const safeTokenUrl = assertSafeOutboundUrl(rawTokenUri, { allowHttp: false });
  const tokenUri = safeTokenUrl.toString();
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: secret.clientEmail,
      scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata',
      aud: tokenUri,
      exp: nowSec + 3600,
      iat: nowSec,
    })
  );
  const signingInput = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(secret.privateKey));
  const assertion = `${signingInput}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let res: Response;
  try {
    res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json();
  if (!res.ok || !data?.access_token) {
    throw new Error(
      data?.error_description || data?.error || 'Failed to exchange Google Service Account JWT.'
    );
  }
  const expiresIn = Number(data.expires_in || 3500);
  return {
    accessToken: String(data.access_token),
    expiresAt: Date.now() + (expiresIn - 60) * 1000,
  };
}

async function refreshOAuthVaultToken(secret: StoredVaultSecretPayload): Promise<{
  accessToken: string;
  expiresAt: number;
}> {
  if (!secret.clientId || !secret.clientSecret || !secret.refreshToken) {
    throw new Error('Encrypted OAuth Refresh Vault is missing clientId, clientSecret, or refreshToken.');
  }
  const body = new URLSearchParams({
    client_id: secret.clientId,
    client_secret: secret.clientSecret,
    refresh_token: secret.refreshToken,
    grant_type: 'refresh_token',
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let res: Response;
  try {
    res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json();
  if (!res.ok || !data?.access_token) {
    throw new Error(
      data?.error_description || data?.error || 'Failed to refresh encrypted Google Drive OAuth token.'
    );
  }
  const expiresIn = Number(data.expires_in || 3500);
  return {
    accessToken: String(data.access_token),
    expiresAt: Date.now() + (expiresIn - 60) * 1000,
  };
}

export async function resolveServerCdnAccessToken(storageConfigJson?: string): Promise<{
  accessToken: string | null;
  refreshedEnvelope?: string;
  publicMeta?: CdnVaultPublicStatus;
}> {
  let parsed: Record<string, any> = {};
  try {
    parsed = storageConfigJson ? JSON.parse(storageConfigJson) : {};
  } catch {
    return { accessToken: null };
  }
  const rawEnvelope = parsed?.googleDriveCdn?.encryptedCdnVault;
  const secret = decryptVaultPayload(rawEnvelope);
  if (!secret) return { accessToken: null };

  const now = Date.now();
  if (secret.accessToken && secret.accessTokenExpiresAt && secret.accessTokenExpiresAt > now + 30_000) {
    return { accessToken: secret.accessToken };
  }

  if (secret.authMode === 'service_account') {
    const minted = await mintServiceAccountAccessToken(secret);
    const updatedSecret: StoredVaultSecretPayload = {
      ...secret,
      accessToken: minted.accessToken,
      accessTokenExpiresAt: minted.expiresAt,
    };
    return {
      accessToken: minted.accessToken,
      refreshedEnvelope: encryptVaultPayload(updatedSecret),
      publicMeta: {
        linked: true,
        authMode: 'service_account',
        linkedCdnEmail: secret.linkedCdnEmail,
        linkedAt: secret.linkedAt,
        isPersistent: true,
        tokenExpiresAt: new Date(minted.expiresAt).toISOString(),
        projectOrClientLabel: secret.projectId || 'Google Service Account',
      },
    };
  }

  if (secret.authMode === 'oauth_refresh_token') {
    const minted = await refreshOAuthVaultToken(secret);
    const updatedSecret: StoredVaultSecretPayload = {
      ...secret,
      accessToken: minted.accessToken,
      accessTokenExpiresAt: minted.expiresAt,
    };
    return {
      accessToken: minted.accessToken,
      refreshedEnvelope: encryptVaultPayload(updatedSecret),
      publicMeta: {
        linked: true,
        authMode: 'oauth_refresh_token',
        linkedCdnEmail: secret.linkedCdnEmail,
        linkedAt: secret.linkedAt,
        isPersistent: true,
        tokenExpiresAt: new Date(minted.expiresAt).toISOString(),
        projectOrClientLabel: 'Encrypted OAuth2 Refresh Vault',
      },
    };
  }

  return { accessToken: secret.accessToken || null };
}

export function createEncryptedCdnVaultRecord(input: {
  authMode: Exclude<CdnVaultAuthMode, 'none'>;
  linkedCdnEmail: string;
  serviceAccountJson?: string;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  accessToken?: string;
  expiresInSeconds?: number;
}): {
  encryptedCdnVault: string;
  cdnAuthMeta: CdnVaultPublicStatus;
} {
  const linkedAt = new Date().toISOString();

  if (input.authMode === 'service_account') {
    let sa: Record<string, any>;
    try {
      sa = JSON.parse(input.serviceAccountJson || '{}');
    } catch {
      throw new Error('Invalid Service Account JSON file or text.');
    }
    if (!sa.client_email || !sa.private_key) {
      throw new Error('Service Account JSON must contain client_email and private_key.');
    }
    const normalizedPrivateKey = String(sa.private_key).replace(/\\n/g, '\n');
    const payload: StoredVaultSecretPayload = {
      authMode: 'service_account',
      linkedCdnEmail: input.linkedCdnEmail || String(sa.client_email),
      linkedAt,
      clientEmail: String(sa.client_email),
      privateKey: normalizedPrivateKey,
      tokenUri: String(sa.token_uri || 'https://oauth2.googleapis.com/token'),
      projectId: String(sa.project_id || ''),
    };
    return {
      encryptedCdnVault: encryptVaultPayload(payload),
      cdnAuthMeta: {
        linked: true,
        authMode: 'service_account',
        linkedCdnEmail: payload.linkedCdnEmail,
        linkedAt,
        isPersistent: true,
        projectOrClientLabel: payload.projectId || 'Google Service Account',
      },
    };
  }

  if (input.authMode === 'oauth_refresh_token') {
    if (!input.clientId || !input.clientSecret || !input.refreshToken) {
      throw new Error('clientId, clientSecret, and refreshToken are required for persistent OAuth vault.');
    }
    const payload: StoredVaultSecretPayload = {
      authMode: 'oauth_refresh_token',
      linkedCdnEmail: input.linkedCdnEmail || 'cdn-oauth@gmail.com',
      linkedAt,
      clientId: input.clientId.trim(),
      clientSecret: input.clientSecret.trim(),
      refreshToken: input.refreshToken.trim(),
    };
    return {
      encryptedCdnVault: encryptVaultPayload(payload),
      cdnAuthMeta: {
        linked: true,
        authMode: 'oauth_refresh_token',
        linkedCdnEmail: payload.linkedCdnEmail,
        linkedAt,
        isPersistent: true,
        projectOrClientLabel: 'OAuth2 Refresh Token Vault',
      },
    };
  }

  if (!input.accessToken) {
    throw new Error('Access token is required to vault isolated Google CDN session.');
  }
  const expMs = Date.now() + Math.max(300, Number(input.expiresInSeconds || 3300)) * 1000;
  const payload: StoredVaultSecretPayload = {
    authMode: 'isolated_oauth_token',
    linkedCdnEmail: input.linkedCdnEmail || 'cdn-linked@gmail.com',
    linkedAt,
    accessToken: input.accessToken.trim(),
    accessTokenExpiresAt: expMs,
  };
  return {
    encryptedCdnVault: encryptVaultPayload(payload),
    cdnAuthMeta: {
      linked: true,
      authMode: 'isolated_oauth_token',
      linkedCdnEmail: payload.linkedCdnEmail,
      linkedAt,
      isPersistent: false,
      tokenExpiresAt: new Date(expMs).toISOString(),
      projectOrClientLabel: 'Isolated Secondary Google Account',
    },
  };
}

export function sanitizeStorageConfigJsonForClient(rawJson?: string): string {
  try {
    const parsed = rawJson ? JSON.parse(rawJson) : {};
    if (parsed?.googleDriveCdn) {
      const publicMeta = extractPublicVaultStatus(rawJson);
      const { encryptedCdnVault: _omitSecret, ...restCdn } = parsed.googleDriveCdn;
      parsed.googleDriveCdn = {
        ...restCdn,
        cdnAuthMeta: publicMeta,
      };
    }
    return JSON.stringify(parsed);
  } catch {
    return rawJson || '{}';
  }
}
