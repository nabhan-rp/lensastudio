/**
 * Pure WebCrypto Edge Security & S3 SigV4 Utilities for Cloudflare Workers.
 * Uses only Web Standard APIs (`crypto.subtle`, `TextEncoder`, `fetch`).
 * Zero Node.js `crypto` / `fs` / `Buffer` dependencies.
 */

export interface VerifiedEdgeFirebaseClaims {
  uid: string;
  email: string;
  name?: string;
  picture?: string;
  iss: string;
  aud: string;
  exp: number;
}

interface JwkEntry {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  n: string;
  e: string;
}

let cachedJwks: { keys: JwkEntry[]; expiresAt: number } | null = null;

function base64UrlToUint8Array(b64Url: string): Uint8Array {
  const b64 = b64Url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function decodeJwtPart<T = Record<string, any>>(segment: string): T {
  const bytes = base64UrlToUint8Array(segment);
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json) as T;
}

async function fetchGoogleFirebaseJwks(): Promise<JwkEntry[]> {
  const now = Date.now();
  if (cachedJwks && cachedJwks.expiresAt > now) {
    return cachedJwks.keys;
  }

  const res = await fetch(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase JWK keys (${res.status})`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 1800_000;
  const payload = (await res.json()) as { keys?: JwkEntry[] };
  const keys = Array.isArray(payload.keys) ? payload.keys : [];
  cachedJwks = { keys, expiresAt: now + Math.max(60_000, maxAgeMs) };
  return keys;
}

/**
 * Cryptographically verifies a Firebase ID token JWT using Google public JWKs + RS256 WebCrypto.
 */
export async function verifyFirebaseIdTokenEdge(
  token: string,
  expectedProjectId: string
): Promise<VerifiedEdgeFirebaseClaims | null> {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) return null;

  try {
    const header = decodeJwtPart<{ alg?: string; kid?: string }>(parts[0]);
    if (header.alg !== 'RS256' || !header.kid) {
      return null;
    }

    const claims = decodeJwtPart<{
      iss?: string;
      aud?: string;
      sub?: string;
      user_id?: string;
      email?: string;
      name?: string;
      picture?: string;
      exp?: number;
      iat?: number;
    }>(parts[1]);

    const nowSec = Math.floor(Date.now() / 1000);
    const uid = String(claims.user_id || claims.sub || '').trim();
    const expectedIss = `https://securetoken.google.com/${expectedProjectId}`;

    if (
      !uid ||
      !claims.exp ||
      claims.exp <= nowSec - 60 ||
      claims.aud !== expectedProjectId ||
      claims.iss !== expectedIss
    ) {
      return null;
    }

    const keys = await fetchGoogleFirebaseJwks();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlToUint8Array(parts[2]);

    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      toArrayBuffer(signature),
      toArrayBuffer(signingInput)
    );

    if (!valid) return null;

    return {
      uid,
      email: claims.email || `${uid}@users.lensastudio.id`,
      name: claims.name,
      picture: claims.picture,
      iss: claims.iss,
      aud: claims.aud,
      exp: claims.exp,
    };
  } catch {
    return null;
  }
}

/**
 * WebCrypto PBKDF2 + AES-256-GCM encryption/decryption for Edge secret vaults.
 */
async function deriveEdgeAesKey(secret: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(secret || 'lensastudio-edge-vault-fallback')),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptJsonEdge(payload: unknown, secret: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveEdgeAesKey(secret, salt);
  const plainBytes = new TextEncoder().encode(JSON.stringify(payload));
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(plainBytes)
  );
  return JSON.stringify({
    v: 2,
    alg: 'aes-256-gcm-pbkdf2',
    salt: uint8ArrayToBase64(salt),
    iv: uint8ArrayToBase64(iv),
    ciphertext: uint8ArrayToBase64(new Uint8Array(encryptedBuf)),
  });
}

export async function decryptJsonEdge<T = Record<string, any>>(
  rawEnvelope: string | undefined,
  secret: string
): Promise<T | null> {
  if (!rawEnvelope) return null;
  try {
    const parsed = JSON.parse(rawEnvelope);
    if (parsed?.v !== 2 || !parsed?.salt || !parsed?.iv || !parsed?.ciphertext) {
      return null;
    }
    const salt = base64ToUint8Array(parsed.salt);
    const iv = base64ToUint8Array(parsed.iv);
    const ciphertext = base64ToUint8Array(parsed.ciphertext);
    const key = await deriveEdgeAesKey(secret, salt);
    const decryptedBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext)
    );
    return JSON.parse(new TextDecoder().decode(decryptedBuf)) as T;
  } catch {
    return null;
  }
}

/**
 * Pure WebCrypto AWS Signature Version 4 (SigV4) signer.
 * Works identically on Cloudflare Workers (Edge) and Node.js 20+ for S3 / MinIO / Cloudflare R2 S3-API.
 */
function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i++) {
    out += view[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return toHex(hash);
}

async function hmacSha256(key: ArrayBuffer | Uint8Array | string, message: string): Promise<ArrayBuffer> {
  const rawKey =
    typeof key === 'string'
      ? new TextEncoder().encode(key)
      : key instanceof Uint8Array
        ? key
        : new Uint8Array(key);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(rawKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    toArrayBuffer(new TextEncoder().encode(message))
  );
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export async function signAwsSigV4Headers(params: {
  method: string;
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payload?: Uint8Array | string;
  contentType?: string;
}): Promise<Record<string, string>> {
  const target = new URL(params.url);
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    throw new Error('S3/R2 endpoint must use http:// or https://');
  }

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = params.region || 'auto';
  const service = 's3';

  const payloadHash =
    params.payload !== undefined ? await sha256Hex(params.payload) : await sha256Hex('');

  const canonicalUri = target.pathname
    .split('/')
    .map((seg) => encodeRfc3986(decodeURIComponent(seg)))
    .join('/') || '/';

  const queryPairs: Array<[string, string]> = [];
  target.searchParams.forEach((value, key) => {
    queryPairs.push([encodeRfc3986(key), encodeRfc3986(value)]);
  });
  queryPairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');

  const headerMap: Record<string, string> = {
    host: target.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) {
    headerMap['content-type'] = params.contentType;
  }

  const sortedHeaderKeys = Object.keys(headerMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Authorization: authorization,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
  };
  if (params.contentType) {
    headers['Content-Type'] = params.contentType;
  }
  return headers;
}
