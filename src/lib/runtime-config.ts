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
