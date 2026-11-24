import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  assertSafeOutboundUrl,
  normalizeBackupDriverSelection,
  normalizeDbDriverSelection,
  normalizeStorageDriverSelection,
  sanitizeStorageKey,
  type ActiveBackupEngine,
  type ActiveStorageEngine,
  type BackupSnapshotMeta,
  type ConfigSourceType,
  type LensaConfigFileShape,
  type StorageDriverType,
  type StorageObjectRecord,
} from '../lib/runtime-config.ts';
import {
  decryptJsonEdge,
  encryptJsonEdge,
  signAwsSigV4Headers,
} from '../serverless/edge-crypto.ts';

let cachedConfigFile: { mtimeMs: number; data: LensaConfigFileShape } | null = null;
let ephemeralBackupSecret: string | null = null;
let atomicWriteCounter = 0;

function writeFileAtomicSync(targetPath: string, data: Buffer | string, encoding?: BufferEncoding) {
  atomicWriteCounter = (atomicWriteCounter + 1) % 1_000_000;
  const tempPath = `${targetPath}.${process.pid}.${atomicWriteCounter}.tmp`;
  if (typeof data === 'string') {
    fs.writeFileSync(tempPath, data, encoding || 'utf-8');
  } else {
    fs.writeFileSync(tempPath, data);
  }
  fs.renameSync(tempPath, targetPath);
}

async function fetchS3WithTimeout(url: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
  assertSafeOutboundUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function getBackupEncryptionSecret(): string {
  const configured = (
    process.env.BACKUP_ENCRYPTION_KEY ||
    process.env.DRIVE_VAULT_SECRET ||
    ''
  ).trim();
  if (configured) return configured;
  if (!ephemeralBackupSecret) {
    ephemeralBackupSecret = crypto.randomBytes(32).toString('base64url');
  }
  return ephemeralBackupSecret;
}

export function readLensaConfigFile(): LensaConfigFileShape {
  const configPath = path.resolve(process.cwd(), 'lensastudio.config.json');
  try {
    const stat = fs.statSync(configPath);
    if (cachedConfigFile && cachedConfigFile.mtimeMs === stat.mtimeMs) {
      return cachedConfigFile.data;
    }
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as LensaConfigFileShape;
    cachedConfigFile = { mtimeMs: stat.mtimeMs, data: parsed };
    return parsed;
  } catch {
    return {};
  }
}

export function resolveConfiguredDbPreference(dbEndpointsJson?: string): {
  configuredDriver: ReturnType<typeof normalizeDbDriverSelection>;
  source: ConfigSourceType;
} {
  let adminDriver = '';
  try {
    const parsed = dbEndpointsJson ? JSON.parse(dbEndpointsJson) : {};
    adminDriver = String(parsed?.runtimeDbDriver || parsed?.activeDriver || '');
  } catch {
    adminDriver = '';
  }

  const normalizedAdmin = normalizeDbDriverSelection(adminDriver);
  if (adminDriver && normalizedAdmin !== 'auto') {
    return { configuredDriver: normalizedAdmin, source: 'admin_ui' };
  }

  if (process.env.DB_DRIVER && normalizeDbDriverSelection(process.env.DB_DRIVER) !== 'auto') {
    return {
      configuredDriver: normalizeDbDriverSelection(process.env.DB_DRIVER),
      source: 'env',
    };
  }

  const fileCfg = readLensaConfigFile();
  if (
    fileCfg.database?.driver &&
    normalizeDbDriverSelection(fileCfg.database.driver) !== 'auto'
  ) {
    return {
      configuredDriver: normalizeDbDriverSelection(fileCfg.database.driver),
      source: 'config_file',
    };
  }

  return { configuredDriver: 'auto', source: 'default' };
}

export interface NodeStorageResolvedConfig {
  configuredDriver: StorageDriverType;
  activeEngine: ActiveStorageEngine;
  backupEngine: ActiveBackupEngine;
  source: ConfigSourceType;
  localUploadDir: string;
  localBackupDir: string;
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  cdnBaseUrl: string;
  hasS3Credentials: boolean;
  hasGoogleDriveVault: boolean;
}

export function resolveNodeStorageConfig(storageConfigJson?: string): NodeStorageResolvedConfig {
  let adminCfg: Record<string, any> = {};
  try {
    adminCfg = storageConfigJson ? JSON.parse(storageConfigJson) : {};
  } catch {
    adminCfg = {};
  }
  const fileCfg = readLensaConfigFile();

  const rawAdminDriver = String(
    adminCfg.explicitStorageDriver || adminCfg.primaryDriver || ''
  );
  const envDriver = String(process.env.STORAGE_DRIVER || '');
  const fileDriver = String(fileCfg.storage?.driver || '');

  let configuredDriver: StorageDriverType = 'auto';
  let source: ConfigSourceType = 'default';

  const normalizedAdmin = normalizeStorageDriverSelection(rawAdminDriver);
  const normalizedEnv = normalizeStorageDriverSelection(envDriver);
  const normalizedFile = normalizeStorageDriverSelection(fileDriver);

  if (rawAdminDriver && normalizedAdmin !== 'auto') {
    configuredDriver = normalizedAdmin;
    source = 'admin_ui';
  } else if (envDriver && normalizedEnv !== 'auto') {
    configuredDriver = normalizedEnv;
    source = 'env';
  } else if (fileDriver && normalizedFile !== 'auto') {
    configuredDriver = normalizedFile;
    source = 'config_file';
  }

  const s3Endpoint = String(
    process.env.S3_ENDPOINT || adminCfg.s3Endpoint || ''
  ).trim();
  const s3Bucket = String(process.env.S3_BUCKET || adminCfg.s3Bucket || '').trim();
  const s3Region = String(process.env.S3_REGION || 'auto').trim();
  const s3AccessKeyId = String(process.env.S3_ACCESS_KEY_ID || '').trim();
  const s3SecretAccessKey = String(process.env.S3_SECRET_ACCESS_KEY || '').trim();
  const hasS3Credentials = Boolean(
    s3Endpoint && s3Bucket && s3AccessKeyId && s3SecretAccessKey
  );
  const hasGoogleDriveVault = Boolean(adminCfg?.googleDriveCdn?.cdnAuthMeta?.linked);

  const rawLocalUploadDir =
    process.env.LOCAL_STORAGE_DIR || fileCfg.storage?.localUploadDir || 'data/uploads';
  const rawLocalBackupDir =
    process.env.LOCAL_BACKUP_DIR || fileCfg.storage?.localBackupDir || 'data/backups';

  const localUploadDir = path.resolve(process.cwd(), rawLocalUploadDir);
  const localBackupDir = path.resolve(process.cwd(), rawLocalBackupDir);

  let activeEngine: ActiveStorageEngine;
  if (configuredDriver === 'local_disk') {
    activeEngine = 'local_disk';
  } else if (configuredDriver === 'cloudflare_r2' && hasS3Credentials) {
    activeEngine = 'cloudflare_r2';
  } else if (configuredDriver === 's3_minio' && hasS3Credentials) {
    activeEngine = 's3_minio';
  } else if (configuredDriver === 'google_drive' && hasGoogleDriveVault) {
    activeEngine = 'google_drive';
  } else if (hasS3Credentials) {
    activeEngine = s3Endpoint.includes('r2.cloudflarestorage.com')
      ? 'cloudflare_r2'
      : 's3_minio';
  } else if (hasGoogleDriveVault) {
    activeEngine = 'google_drive';
  } else {
    activeEngine = 'local_disk';
  }

  const rawBackupDriver = normalizeBackupDriverSelection(
    String(adminCfg.backupDriver || fileCfg.storage?.backupDriver || 'auto')
  );
  let backupEngine: ActiveBackupEngine = 'local_disk';
  if (rawBackupDriver === 'cloudflare_r2' && hasS3Credentials) {
    backupEngine = 'cloudflare_r2';
  } else if (rawBackupDriver === 's3_minio' && hasS3Credentials) {
    backupEngine = 's3_minio';
  } else if (rawBackupDriver === 'google_drive_backup') {
    backupEngine = 'google_drive_backup';
  } else if (rawBackupDriver === 'local_disk') {
    backupEngine = 'local_disk';
  } else if (hasS3Credentials) {
    backupEngine = s3Endpoint.includes('r2.cloudflarestorage.com')
      ? 'cloudflare_r2'
      : 's3_minio';
  }

  return {
    configuredDriver,
    activeEngine,
    backupEngine,
    source,
    localUploadDir,
    localBackupDir,
    s3Endpoint,
    s3Bucket,
    s3Region,
    s3AccessKeyId,
    s3SecretAccessKey,
    cdnBaseUrl: String(
      process.env.CDN_BASE_URL || adminCfg.cdnBaseUrl || fileCfg.storage?.cdnBaseUrl || ''
    ).trim(),
    hasS3Credentials,
    hasGoogleDriveVault,
  };
}

export function resolveActiveNodeStorageEngine(storageConfigJson?: string): {
  active: ActiveStorageEngine;
  configured: StorageDriverType;
  backupEngine: ActiveBackupEngine;
  source: ConfigSourceType;
} {
  const cfg = resolveNodeStorageConfig(storageConfigJson);
  return {
    active: cfg.activeEngine,
    configured: cfg.configuredDriver,
    backupEngine: cfg.backupEngine,
    source: cfg.source,
  };
}

function resolveConfinedPath(baseDir: string, unsafeKey: string): string {
  const safeName = sanitizeStorageKey(unsafeKey);
  const resolvedBase = path.resolve(baseDir);
  if (!fs.existsSync(resolvedBase)) {
    fs.mkdirSync(resolvedBase, { recursive: true });
  }
  const resolvedFile = path.resolve(resolvedBase, safeName);
  if (resolvedFile !== resolvedBase && !resolvedFile.startsWith(resolvedBase + path.sep)) {
    throw new Error('Blocked invalid storage path outside confined directory.');
  }
  return resolvedFile;
}

function buildS3ObjectUrl(endpoint: string, bucket: string, key: string): string {
  const base = assertSafeOutboundUrl(endpoint);
  const trimmedPath = base.pathname.replace(/\/+$/, '');
  const encodedPath = key
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${base.origin}${trimmedPath}/${encodeURIComponent(bucket)}/${encodedPath}`;
}

export async function uploadToNodeStorage(params: {
  storageConfigJson?: string;
  filename: string;
  contentType: string;
  buffer: Buffer;
  merchantId?: number | null;
  bookingId?: number | null;
  uploadedBy?: string;
  preferredDriver?: string;
  visibility?: 'public' | 'private';
  scope?: 'media' | 'kyc_attachment';
}): Promise<StorageObjectRecord> {
  const cfg = resolveNodeStorageConfig(params.storageConfigJson);
  const requestedEngine = params.preferredDriver
    ? normalizeStorageDriverSelection(params.preferredDriver)
    : cfg.activeEngine;
  const targetEngine: ActiveStorageEngine =
    requestedEngine === 'cloudflare_r2' || requestedEngine === 's3_minio'
      ? cfg.hasS3Credentials
        ? requestedEngine
        : 'local_disk'
      : requestedEngine === 'local_disk'
        ? 'local_disk'
        : cfg.activeEngine === 'google_drive'
          ? 'local_disk'
          : cfg.activeEngine;

  const visibility: 'public' | 'private' =
    params.visibility === 'private' || params.scope === 'kyc_attachment' ? 'private' : 'public';
  const scope: 'media' | 'kyc_attachment' =
    params.scope === 'kyc_attachment' ? 'kyc_attachment' : 'media';

  const cleanName = sanitizeStorageKey(params.filename);
  const prefix = visibility === 'private' ? 'kyc-priv-' : '';
  const key = `${prefix}${Date.now()}-${cleanName}`;
  const contentType = params.contentType || 'application/octet-stream';
  const createdAt = new Date().toISOString();
  const hasCustomExternalCdn =
    Boolean(cfg.cdnBaseUrl) &&
    cfg.cdnBaseUrl !== 'https://cdn.lensastudio.id' &&
    targetEngine !== 'local_disk';
  const publicUrl =
    visibility === 'private'
      ? `/api/storage/private/${encodeURIComponent(key)}`
      : hasCustomExternalCdn
        ? `${cfg.cdnBaseUrl.replace(/\/+$/, '')}/${key}`
        : `/api/cdn/media/${encodeURIComponent(key)}`;
  const bytes = new Uint8Array(params.buffer);

  if ((targetEngine === 's3_minio' || targetEngine === 'cloudflare_r2') && cfg.hasS3Credentials) {
    const objectUrl = buildS3ObjectUrl(cfg.s3Endpoint, cfg.s3Bucket, key);
    const headers = await signAwsSigV4Headers({
      method: 'PUT',
      url: objectUrl,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
      payload: bytes,
      contentType,
    });
    const putRes = await fetchS3WithTimeout(objectUrl, {
      method: 'PUT',
      headers,
      body: bytes,
    });
    if (!putRes.ok) {
      const errText = await putRes.text().catch(() => '');
      throw new Error(`S3/R2 upload failed (${putRes.status}): ${errText.slice(0, 180)}`);
    }
    return {
      key,
      driver: targetEngine,
      filename: cleanName,
      contentType,
      size: bytes.byteLength,
      url: publicUrl,
      merchantId: params.merchantId ?? null,
      bookingId: params.bookingId ?? null,
      visibility,
      scope,
      uploadedBy: params.uploadedBy || 'system',
      createdAt,
    };
  }

  const filePath = resolveConfinedPath(cfg.localUploadDir, key);
  const metaPath = resolveConfinedPath(cfg.localUploadDir, `${key}.meta.json`);
  writeFileAtomicSync(filePath, params.buffer);
  const record: StorageObjectRecord = {
    key,
    driver: 'local_disk',
    filename: cleanName,
    contentType,
    size: params.buffer.byteLength,
    url: publicUrl,
    merchantId: params.merchantId ?? null,
    bookingId: params.bookingId ?? null,
    visibility,
    scope,
    uploadedBy: params.uploadedBy || 'system',
    createdAt,
  };
  writeFileAtomicSync(metaPath, JSON.stringify(record, null, 2), 'utf-8');
  return record;
}

export async function listNodeStorageFiles(
  storageConfigJson?: string,
  options?: { includePrivate?: boolean }
): Promise<StorageObjectRecord[]> {
  const cfg = resolveNodeStorageConfig(storageConfigJson);
  const combined: StorageObjectRecord[] = [];
  const includePrivate = Boolean(options?.includePrivate);

  if ((cfg.activeEngine === 's3_minio' || cfg.activeEngine === 'cloudflare_r2') && cfg.hasS3Credentials) {
    try {
      const base = assertSafeOutboundUrl(cfg.s3Endpoint);
      const trimmedPath = base.pathname.replace(/\/+$/, '');
      const listUrl = `${base.origin}${trimmedPath}/${encodeURIComponent(cfg.s3Bucket)}?list-type=2&max-keys=100`;
      const headers = await signAwsSigV4Headers({
        method: 'GET',
        url: listUrl,
        region: cfg.s3Region,
        accessKeyId: cfg.s3AccessKeyId,
        secretAccessKey: cfg.s3SecretAccessKey,
      });
      const res = await fetchS3WithTimeout(listUrl, { method: 'GET', headers });
      if (res.ok) {
        const xml = await res.text();
        const contentsMatches = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
        for (const block of contentsMatches) {
          const key = (block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] || '').trim();
          const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1] || 0);
          const lastMod = (block.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1] || '').trim();
          if (key && !key.startsWith('backups/')) {
            const isPriv = key.startsWith('kyc-priv-');
            if (!includePrivate && isPriv) continue;
            combined.push({
              key,
              driver: cfg.activeEngine,
              filename: key.replace(/^(kyc-priv-)?\d+-/, ''),
              contentType: 'application/octet-stream',
              size,
              url: isPriv
                ? `/api/storage/private/${encodeURIComponent(key)}`
                : `/api/cdn/media/${encodeURIComponent(key)}`,
              visibility: isPriv ? 'private' : 'public',
              scope: isPriv ? 'kyc_attachment' : 'media',
              createdAt: lastMod || new Date().toISOString(),
            });
          }
        }
        return combined;
      }
    } catch {
      // Fallback to local disk entries if S3 endpoint is temporarily unreachable
    }
  }

  if (fs.existsSync(cfg.localUploadDir)) {
    const entries = fs.readdirSync(cfg.localUploadDir);
    for (const entry of entries) {
      if (!entry.endsWith('.meta.json')) continue;
      try {
        const metaFile = resolveConfinedPath(cfg.localUploadDir, entry);
        const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) as StorageObjectRecord;
        if (parsed?.key) {
          if (!includePrivate && (parsed.visibility === 'private' || parsed.key.startsWith('kyc-priv-'))) {
            continue;
          }
          combined.push(parsed);
        }
      } catch {
        // ignore corrupted sidecar
      }
    }
  }
  combined.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return combined;
}

export async function readNodeStorageObject(params: {
  storageConfigJson?: string;
  key: string;
}): Promise<{
  buffer: Buffer;
  contentType: string;
  filename: string;
  visibility: 'public' | 'private';
  uploadedBy?: string;
} | null> {
  const cfg = resolveNodeStorageConfig(params.storageConfigJson);
  const key = sanitizeStorageKey(params.key);
  const keyIsPrivate = key.startsWith('kyc-priv-');

  try {
    const filePath = resolveConfinedPath(cfg.localUploadDir, key);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const metaPath = resolveConfinedPath(cfg.localUploadDir, `${key}.meta.json`);
      let contentType = 'application/octet-stream';
      let filename = key;
      let visibility: 'public' | 'private' = keyIsPrivate ? 'private' : 'public';
      let uploadedBy: string | undefined;
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as StorageObjectRecord;
          contentType = meta.contentType || contentType;
          filename = meta.filename || filename;
          visibility = meta.visibility === 'private' || keyIsPrivate ? 'private' : 'public';
          uploadedBy = meta.uploadedBy;
        } catch {
          // ignore
        }
      }
      return {
        buffer: fs.readFileSync(filePath),
        contentType,
        filename,
        visibility,
        uploadedBy,
      };
    }
  } catch {
    // ignore local error and check S3/R2
  }

  if (cfg.hasS3Credentials) {
    const objectUrl = buildS3ObjectUrl(cfg.s3Endpoint, cfg.s3Bucket, key);
    const headers = await signAwsSigV4Headers({
      method: 'GET',
      url: objectUrl,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
    });
    const res = await fetchS3WithTimeout(objectUrl, { method: 'GET', headers });
    if (res.ok) {
      const buf = await res.arrayBuffer();
      return {
        buffer: Buffer.from(buf),
        contentType: res.headers.get('content-type') || 'application/octet-stream',
        filename: key.replace(/^(kyc-priv-)?\d+-/, ''),
        visibility: keyIsPrivate ? 'private' : 'public',
      };
    }
  }

  return null;
}

export async function deleteNodeStorageObject(params: {
  storageConfigJson?: string;
  key: string;
}): Promise<boolean> {
  const cfg = resolveNodeStorageConfig(params.storageConfigJson);
  const key = sanitizeStorageKey(params.key);
  let removed = false;

  try {
    const filePath = resolveConfinedPath(cfg.localUploadDir, key);
    const metaPath = resolveConfinedPath(cfg.localUploadDir, `${key}.meta.json`);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      removed = true;
    }
    if (fs.existsSync(metaPath)) {
      fs.unlinkSync(metaPath);
      removed = true;
    }
  } catch {
    // ignore
  }

  if (cfg.hasS3Credentials) {
    const objectUrl = buildS3ObjectUrl(cfg.s3Endpoint, cfg.s3Bucket, key);
    const headers = await signAwsSigV4Headers({
      method: 'DELETE',
      url: objectUrl,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
    });
    const res = await fetchS3WithTimeout(objectUrl, { method: 'DELETE', headers });
    if (res.ok || res.status === 204) {
      removed = true;
    }
  }

  return removed;
}

// ==================== MULTI-DRIVER ENCRYPTED BACKUP SNAPSHOTS ====================

export async function saveNodeBackupSnapshot(params: {
  storageConfigJson?: string;
  snapshot: Record<string, any>;
  actorEmail: string;
  preferredDriver?: string;
}): Promise<BackupSnapshotMeta> {
  const cfg = resolveNodeStorageConfig(params.storageConfigJson);
  const requested = params.preferredDriver
    ? normalizeBackupDriverSelection(params.preferredDriver)
    : cfg.backupEngine;

  let targetEngine: ActiveBackupEngine = 'local_disk';
  if ((requested === 'cloudflare_r2' || requested === 's3_minio') && cfg.hasS3Credentials) {
    targetEngine = requested;
  } else if (requested === 'local_disk') {
    targetEngine = 'local_disk';
  } else if (cfg.backupEngine === 'cloudflare_r2' || cfg.backupEngine === 's3_minio') {
    targetEngine = cfg.hasS3Credentials ? cfg.backupEngine : 'local_disk';
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const key = `lensastudio-backup-${stamp}.lsbk.json`;
  const createdAt = new Date().toISOString();
  const envelopeStr = await encryptJsonEdge(params.snapshot, getBackupEncryptionSecret());
  const payloadStr = JSON.stringify(
    {
      format: 'lensastudio-encrypted-backup-v1',
      createdAt,
      createdBy: params.actorEmail,
      counts: params.snapshot.counts || {},
      envelope: JSON.parse(envelopeStr),
    },
    null,
    2
  );
  const buffer = Buffer.from(payloadStr, 'utf-8');

  if ((targetEngine === 'cloudflare_r2' || targetEngine === 's3_minio') && cfg.hasS3Credentials) {
    const s3Key = `backups/${key}`;
    const objectUrl = buildS3ObjectUrl(cfg.s3Endpoint, cfg.s3Bucket, s3Key);
    const bytes = new Uint8Array(buffer);
    const headers = await signAwsSigV4Headers({
      method: 'PUT',
      url: objectUrl,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
      payload: bytes,
      contentType: 'application/json',
    });
    const res = await fetchS3WithTimeout(objectUrl, { method: 'PUT', headers, body: bytes });
    if (!res.ok) {
      throw new Error(`Backup upload to ${targetEngine} failed (${res.status})`);
    }
  } else {
    targetEngine = 'local_disk';
    const filePath = resolveConfinedPath(cfg.localBackupDir, key);
    const metaPath = resolveConfinedPath(cfg.localBackupDir, `${key}.meta.json`);
    writeFileAtomicSync(filePath, buffer);
    const meta: BackupSnapshotMeta = {
      key,
      driver: 'local_disk',
      filename: key,
      size: buffer.byteLength,
      encrypted: true,
      createdBy: params.actorEmail,
      createdAt,
      counts: params.snapshot.counts || {},
    };
    writeFileAtomicSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
    return meta;
  }

  return {
    key,
    driver: targetEngine,
    filename: key,
    size: buffer.byteLength,
    encrypted: true,
    createdBy: params.actorEmail,
    createdAt,
    counts: params.snapshot.counts || {},
  };
}

export async function listNodeBackupSnapshots(
  storageConfigJson?: string
): Promise<{ activeDriver: ActiveBackupEngine; snapshots: BackupSnapshotMeta[] }> {
  const cfg = resolveNodeStorageConfig(storageConfigJson);
  const snapshots: BackupSnapshotMeta[] = [];

  if (cfg.hasS3Credentials) {
    try {
      const base = assertSafeOutboundUrl(cfg.s3Endpoint);
      const trimmedPath = base.pathname.replace(/\/+$/, '');
      const listUrl = `${base.origin}${trimmedPath}/${encodeURIComponent(cfg.s3Bucket)}?list-type=2&prefix=backups%2F&max-keys=100`;
      const headers = await signAwsSigV4Headers({
        method: 'GET',
        url: listUrl,
        region: cfg.s3Region,
        accessKeyId: cfg.s3AccessKeyId,
        secretAccessKey: cfg.s3SecretAccessKey,
      });
      const res = await fetchS3WithTimeout(listUrl, { method: 'GET', headers });
      if (res.ok) {
        const xml = await res.text();
        const contentsMatches = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
        for (const block of contentsMatches) {
          const fullKey = (block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] || '').trim();
          const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1] || 0);
          const lastMod = (block.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1] || '').trim();
          const shortKey = sanitizeStorageKey(fullKey.replace(/^backups\//, ''));
          if (shortKey && shortKey.endsWith('.lsbk.json')) {
            snapshots.push({
              key: shortKey,
              driver: cfg.s3Endpoint.includes('r2.cloudflarestorage.com') ? 'cloudflare_r2' : 's3_minio',
              filename: shortKey,
              size,
              encrypted: true,
              createdBy: 'server-vault',
              createdAt: lastMod || new Date().toISOString(),
            });
          }
        }
      }
    } catch {
      // Fallback to local disk backup listing
    }
  }

  if (fs.existsSync(cfg.localBackupDir)) {
    const entries = fs.readdirSync(cfg.localBackupDir);
    for (const entry of entries) {
      if (!entry.endsWith('.meta.json')) continue;
      try {
        const metaFile = resolveConfinedPath(cfg.localBackupDir, entry);
        const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) as BackupSnapshotMeta;
        if (parsed?.key && !snapshots.some((s) => s.key === parsed.key)) {
          snapshots.push(parsed);
        }
      } catch {
        // ignore corrupted meta
      }
    }
  }

  snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { activeDriver: cfg.backupEngine, snapshots };
}

export async function readNodeBackupSnapshot(params: {
  storageConfigJson?: string;
  key: string;
}): Promise<{ meta: BackupSnapshotMeta; snapshot: Record<string, any> } | null> {
  const cfg = resolveNodeStorageConfig(params.storageConfigJson);
  const key = sanitizeStorageKey(params.key);
  let rawText: string | null = null;
  let driver: ActiveBackupEngine = 'local_disk';
  let size = 0;

  try {
    const filePath = resolveConfinedPath(cfg.localBackupDir, key);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const buf = fs.readFileSync(filePath);
      rawText = buf.toString('utf-8');
      size = buf.byteLength;
    }
  } catch {
    // try S3/R2
  }

  if (!rawText && cfg.hasS3Credentials) {
    const objectUrl = buildS3ObjectUrl(cfg.s3Endpoint, cfg.s3Bucket, `backups/${key}`);
    const headers = await signAwsSigV4Headers({
      method: 'GET',
      url: objectUrl,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
    });
    const res = await fetchS3WithTimeout(objectUrl, { method: 'GET', headers });
    if (res.ok) {
      rawText = await res.text();
      size = Buffer.byteLength(rawText, 'utf-8');
      driver = cfg.s3Endpoint.includes('r2.cloudflarestorage.com') ? 'cloudflare_r2' : 's3_minio';
    }
  }

  if (!rawText) return null;

  const wrapper = JSON.parse(rawText);
  let snapshot: Record<string, any> | null = null;
  if (wrapper?.envelope) {
    snapshot = await decryptJsonEdge<Record<string, any>>(
      JSON.stringify(wrapper.envelope),
      getBackupEncryptionSecret()
    );
  } else if (wrapper?.v === 2 && wrapper?.ciphertext) {
    snapshot = await decryptJsonEdge<Record<string, any>>(rawText, getBackupEncryptionSecret());
  } else if (wrapper?.schemaVersion) {
    snapshot = wrapper;
  }

  if (!snapshot) {
    throw new Error(
      'Unable to decrypt backup snapshot. Verify BACKUP_ENCRYPTION_KEY or DRIVE_VAULT_SECRET matches.'
    );
  }

  return {
    meta: {
      key,
      driver,
      filename: key,
      size,
      encrypted: true,
      createdBy: wrapper?.createdBy || 'admin',
      createdAt: wrapper?.createdAt || new Date().toISOString(),
      counts: wrapper?.counts || snapshot?.counts || {},
    },
    snapshot,
  };
}

export async function deleteNodeBackupSnapshot(params: {
  storageConfigJson?: string;
  key: string;
}): Promise<boolean> {
  const cfg = resolveNodeStorageConfig(params.storageConfigJson);
  const key = sanitizeStorageKey(params.key);
  let removed = false;

  try {
    const filePath = resolveConfinedPath(cfg.localBackupDir, key);
    const metaPath = resolveConfinedPath(cfg.localBackupDir, `${key}.meta.json`);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      removed = true;
    }
    if (fs.existsSync(metaPath)) {
      fs.unlinkSync(metaPath);
      removed = true;
    }
  } catch {
    // ignore
  }

  if (cfg.hasS3Credentials) {
    const objectUrl = buildS3ObjectUrl(cfg.s3Endpoint, cfg.s3Bucket, `backups/${key}`);
    const headers = await signAwsSigV4Headers({
      method: 'DELETE',
      url: objectUrl,
      region: cfg.s3Region,
      accessKeyId: cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
    });
    const res = await fetchS3WithTimeout(objectUrl, { method: 'DELETE', headers });
    if (res.ok || res.status === 204) {
      removed = true;
    }
  }

  return removed;
}
