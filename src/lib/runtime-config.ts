/**
 * Isomorphic runtime configuration normalization shared between:
 * - Browser Admin Console
 * - Node.js / Express Origin Server
 * - Cloudflare Workers Edge Runtime
 */

export type DbDriverType =
  | 'auto'
  | 'postgresql'
  | 'cloudflare_d1'
  | 'json_fallback'
  | 'edge_memory';

export type ActiveDbEngine =
  | 'postgresql'
  | 'cloudflare_d1'
  | 'json_fallback'
  | 'edge_memory';

export type StorageDriverType =
  | 'auto'
  | 'cloudflare_r2'
  | 's3_minio'
  | 'google_drive'
  | 'local_disk';

export type ActiveStorageEngine =
  | 'cloudflare_r2'
  | 's3_minio'
  | 'google_drive'
  | 'local_disk';

export type BackupDriverType =
  | 'auto'
  | 'google_drive_backup'
  | 'cloudflare_r2'
  | 's3_minio'
  | 'local_disk';

export type ActiveBackupEngine =
  | 'google_drive_backup'
  | 'cloudflare_r2'
  | 's3_minio'
  | 'local_disk';

export type ConfigSourceType = 'env' | 'config_file' | 'admin_ui' | 'default';

export interface LensaConfigFileShape {
  appName?: string;
  deployment?: {
    target?: string;
    defaultMode?: string;
  };
  database?: {
    driver?: string;
    fallbackDriver?: string;
    strictSqlInProduction?: boolean;
  };
  storage?: {
    driver?: string;
    backupDriver?: string;
    localUploadDir?: string;
    localBackupDir?: string;
    cdnBaseUrl?: string;
  };
}

export interface StorageObjectRecord {
  key: string;
  driver: ActiveStorageEngine;
  filename: string;
  contentType: string;
  size: number;
  url: string;
  merchantId?: number | null;
  bookingId?: number | null;
  visibility?: 'public' | 'private';
  scope?: 'media' | 'kyc_attachment';
  uploadedBy?: string;
  createdAt: string;
}

export interface BackupSnapshotMeta {
  key: string;
  driver: ActiveBackupEngine;
  filename: string;
  size: number;
  encrypted: boolean;
  createdBy: string;
  createdAt: string;
  counts?: Record<string, number>;
}

export interface SystemCapabilities {
  runtime: 'node_express' | 'cloudflare_worker';
  deploymentPosture:
    | 'cloudflare_d1_r2'
    | 'cloudflare_origin_proxy'
    | 'cloudflare_edge_demo'
    | 'node_postgresql'
    | 'node_json_fallback';
  configSource: ConfigSourceType;
  configuredDbDriver: DbDriverType;
  activeDbEngine: ActiveDbEngine;
  dbPersistent: boolean;
  canSwitchEnvironmentMode: boolean;
  configuredStorageDriver: StorageDriverType;
  activeStorageEngine: ActiveStorageEngine;
  availableDbDrivers: ActiveDbEngine[];
  availableStorageDrivers: ActiveStorageEngine[];
  bindings: {
    hasOriginUrl: boolean;
    hasPostgres: boolean;
    hasD1: boolean;
    hasR2: boolean;
    hasS3Credentials: boolean;
    hasGoogleDriveVault: boolean;
    hasLocalDisk: boolean;
    hasGeminiKey: boolean;
    hasCronTriggers: boolean;
  };
  cronStatus: {
    supported: boolean;
    lastSweepAt?: string | null;
  };
}

export function normalizeDbDriverSelection(raw?: string | null): DbDriverType {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'postgresql' || val === 'postgres' || val === 'cloudsql_postgresql' || val === 'neon_serverless' || val === 'supabase_pooler' || val === 'aws_rds_aurora') {
    return 'postgresql';
  }
  if (val === 'cloudflare_d1' || val === 'd1' || val === 'sqlite') {
    return 'cloudflare_d1';
  }
  if (val === 'json_fallback' || val === 'local_json' || val === 'json') {
    return 'json_fallback';
  }
  if (val === 'edge_memory' || val === 'memory') {
    return 'edge_memory';
  }
  return 'auto';
}

export function normalizeStorageDriverSelection(raw?: string | null): StorageDriverType {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'cloudflare_r2' || val === 'r2' || val === 's3_compatible_r2') {
    return 'cloudflare_r2';
  }
  if (val === 's3_minio' || val === 'aws_s3' || val === 's3' || val === 'minio') {
    return 's3_minio';
  }
  if (val === 'google_drive' || val === 'google_drive_cdn' || val === 'drive') {
    return 'google_drive';
  }
  if (val === 'local_disk' || val === 'local' || val === 'disk' || val === 'filesystem') {
    return 'local_disk';
  }
  return 'auto';
}

export function normalizeBackupDriverSelection(raw?: string | null): BackupDriverType {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'google_drive_backup' || val === 'google_drive' || val === 'drive') {
    return 'google_drive_backup';
  }
  if (val === 'cloudflare_r2' || val === 'r2') {
    return 'cloudflare_r2';
  }
  if (val === 's3_minio' || val === 'aws_s3' || val === 's3' || val === 'minio') {
    return 's3_minio';
  }
  if (val === 'local_disk' || val === 'local' || val === 'disk' || val === 'filesystem') {
    return 'local_disk';
  }
  return 'auto';
}

export function sanitizeStorageKey(rawName: string): string {
  const base = String(rawName || 'asset')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .pop() || 'asset';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_');
  return cleaned.slice(0, 120) || 'asset';
}

export function assertValidHttpUrl(rawUrl: string): URL {
  const trimmed = String(rawUrl || '').trim();
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Endpoint URL must use http:// or https:// scheme.');
  }
  return parsed;
}

function normalizeHostCandidate(rawHost: string): string {
  return String(rawHost || '')
    .trim()
    .toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .replace(/\.$/, '');
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = normalizeHostCandidate(rawIp).split('%')[0];
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (mapped.includes('.')) {
      return isPrivateOrReservedIp(mapped);
    }
    const hexParts = mapped.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIp(ipv4);
      }
    }
    return true;
  }

  // IPv4 dotted quad
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (ipv4Match) {
    const [a, b, c, d] = ipv4Match.slice(1).map((n) => Number(n));
    if ([a, b, c, d].some((octet) => octet < 0 || octet > 255)) return true;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // Integer / hex / octal single-number IP encodings (e.g. 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(ip)) {
    return true;
  }

  // IPv6 checks
  if (ip.includes(':')) {
    if (ip === '::' || ip === '::1') return true;
    if (/^0*:0*:0*:0*:0*:0*:0*:0*1?$/.test(ip)) return true;
    const firstHextet = ip.split(':')[0];
    const val = parseInt(firstHextet || '0', 16);
    if (!Number.isNaN(val)) {
      // fc00::/7 Unique local address
      if ((val & 0xfe00) === 0xfc00) return true;
      // fe80::/10 Link-local
      if ((val & 0xffc0) === 0xfe80) return true;
      // ff00::/8 Multicast
      if ((val & 0xff00) === 0xff00) return true;
    }
    return false;
  }

  return false;
}

export function isPrivateOrReservedHostname(rawHostname: string): boolean {
  const host = normalizeHostCandidate(rawHostname);
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === 'instance-data' ||
    host === '0.0.0.0'
  ) {
    return true;
  }

  if (isPrivateOrReservedIp(host)) {
    return true;
  }

  // Block bare single-label internal hostnames (e.g. "redis", "postgres", "metadata")
  if (!host.includes('.')) {
    return true;
  }

  return false;
}

export function assertSafeOutboundUrl(
  rawUrl: string,
  options?: { allowHttp?: boolean; allowedProtocols?: string[] }
): URL {
  const parsed = assertValidHttpUrl(rawUrl);
  const allowHttp = options?.allowHttp !== false;
  const allowedProtocols = options?.allowedProtocols || (allowHttp ? ['https:', 'http:'] : ['https:']);

  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(`Outbound URL must use ${allowedProtocols.join(' or ')} scheme.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Outbound URL must not embed credentials.');
  }

  if (isPrivateOrReservedHostname(parsed.hostname)) {
    throw new Error(
      `Blocked outbound request to private, loopback, or metadata host (${parsed.hostname}).`
    );
  }

  return parsed;
}

