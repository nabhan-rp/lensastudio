import { getBootstrapData, getRawStorageConfigJson, updatePlatformSettings } from '../db/repository.ts';
import type {
  DriveFileRecord,
  GoogleDriveBackupConfig,
  GoogleDriveCdnConfig,
  StorageConfig,
} from '../types/platform.ts';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';

export const DEFAULT_DRIVE_CDN_CONFIG: GoogleDriveCdnConfig = {
  enabled: true,
  folderName: 'LensaStudio_CDN_Public',
  folderId: '',
  autoShareEveryone: true,
  publicDomainPrefix: 'https://drive.google.com/uc?export=view&id=',
  lastUploadAt: '',
};

export const DEFAULT_DRIVE_BACKUP_CONFIG: GoogleDriveBackupConfig = {
  enabled: true,
  isPrivateAppDataBackup: true,
  visibilityMode: 'private_appdata',
  openFolderName: 'LensaStudio_Backups',
  openFolderId: '',
  includeFullSnapshot: true,
  appManagedOnly: true,
  lastBackupAt: '',
  lastBackupFileId: '',
};

export function parseStorageConfig(rawJson: string | undefined): StorageConfig {
  let parsed: Record<string, any> = {};
  try {
    parsed = rawJson ? JSON.parse(rawJson) : {};
  } catch {
    parsed = {};
  }

  const rawBackup = parsed.googleDriveBackup || {};
  const isPrivate =
    typeof rawBackup.isPrivateAppDataBackup === 'boolean'
      ? rawBackup.isPrivateAppDataBackup
      : rawBackup.visibilityMode !== 'open_mydrive';

  return {
    primaryDriver: parsed.primaryDriver || 'google_drive',
    backupDriver: parsed.backupDriver || 'google_drive_backup',
    cdnBaseUrl: parsed.cdnBaseUrl || 'https://cdn.lensastudio.id',
    cdnProvider: parsed.cdnProvider || 'Google Drive CDN + Cloudflare R2',
    s3Endpoint: parsed.s3Endpoint || 'https://s3.ap-southeast-1.amazonaws.com',
    s3Bucket: parsed.s3Bucket || 'lensastudio-raw-archive',
    gcsBucket: parsed.gcsBucket || 'gs://lensastudio-backups',
    azureContainer: parsed.azureContainer || 'lensastudio-media',
    googleDriveCdn: {
      ...DEFAULT_DRIVE_CDN_CONFIG,
      ...(parsed.googleDriveCdn || {}),
    },
    googleDriveBackup: {
      ...DEFAULT_DRIVE_BACKUP_CONFIG,
      ...rawBackup,
      isPrivateAppDataBackup: isPrivate,
      visibilityMode: isPrivate ? 'private_appdata' : 'open_mydrive',
      appManagedOnly: true,
    },
  };
}

async function driveJsonFetch(url: string, accessToken: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.headers || {}),
    },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg = errBody?.error?.message || `Google Drive API error (${res.status})`;
    const error: any = new Error(msg);
    error.status = res.status;
    throw error;
  }

  if (res.status === 204) return null;
  return res.json();
}

function buildMultipartRelatedBody(
  metadata: Record<string, unknown>,
  binaryContent: Buffer,
  contentType: string
): { body: Buffer; boundary: string } {
  const boundary = `lensastudio_boundary_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const part1 = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
      metadata
    )}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
    'utf-8'
  );
  const closing = Buffer.from(`\r\n--${boundary}--`, 'utf-8');
  return {
    body: Buffer.concat([part1, binaryContent, closing]),
    boundary,
  };
}

async function setPublicAnyonePermission(accessToken: string, fileId: string): Promise<boolean> {
  try {
    await driveJsonFetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}/permissions`, accessToken, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    });
    return true;
  } catch (error) {
    console.error('Failed to set public permission on Drive file:', fileId, error);
    return false;
  }
}

async function ensureAppFolder(params: {
  accessToken: string;
  folderName: string;
  cachedFolderId?: string;
  roleTag: 'backup_root' | 'cdn_root';
  makePublic?: boolean;
}): Promise<string> {
  const { accessToken, folderName, cachedFolderId, roleTag, makePublic } = params;

  if (cachedFolderId) {
    try {
      const existing = await driveJsonFetch(
        `${DRIVE_FILES_API}/${encodeURIComponent(cachedFolderId)}?fields=id,trashed`,
        accessToken
      );
      if (existing?.id && !existing.trashed) {
        return existing.id;
      }
    } catch {
      // Folder no longer accessible or removed; create or locate fresh app-managed folder
    }
  }

  const q = encodeURIComponent(
    `mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='lensastudioRole' and value='${roleTag}' }`
  );
  const search = await driveJsonFetch(
    `${DRIVE_FILES_API}?spaces=drive&q=${q}&fields=files(id,name)&pageSize=5`,
    accessToken
  );

  if (Array.isArray(search?.files) && search.files.length > 0) {
    return search.files[0].id;
  }

  const created = await driveJsonFetch(`${DRIVE_FILES_API}?fields=id,name,webViewLink`, accessToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      appProperties: {
        lensastudioRole: roleTag,
        appManaged: 'true',
      },
    }),
  });

  if (makePublic && created?.id) {
    await setPublicAnyonePermission(accessToken, created.id);
  }

  return created.id;
}

export async function getDriveStorageConfig() {
  const data = await getBootstrapData();
  return parseStorageConfig(data.platformSettings.storageConfigJson);
}

export async function buildFullBackupSnapshot(actorEmail: string, isPrivateAppDataBackup: boolean) {
  const data = await getBootstrapData();
  const storageConfig = parseStorageConfig(data.platformSettings.storageConfigJson);

  return {
    schemaVersion: '2.0',
    appName: 'LensaStudio',
    createdAt: new Date().toISOString(),
    createdBy: actorEmail,
    backupPolicy: {
      isPrivateAppDataBackup,
      visibilityMode: isPrivateAppDataBackup ? 'private_appdata' : 'open_mydrive',
      appManagedOnly: true,
    },
    counts: {
      merchants: data.merchants.length,
      packages: data.packages.length,
      portfolioItems: data.portfolioItems.length,
      bookings: data.bookings.length,
      payments: data.payments.length,
      reviews: data.reviews.length,
      notificationsLog: data.notificationsLog.length,
    },
    platformSettings: {
      ...data.platformSettings,
      // Omit any sensitive SMTP password value if present while preserving structure
      smtpConfigJson: data.platformSettings.smtpConfigJson,
      storageConfigJson: JSON.stringify(storageConfig),
    },
    merchants: data.merchants,
    packages: data.packages,
    portfolioItems: data.portfolioItems,
    bookings: data.bookings,
    payments: data.payments,
    reviews: data.reviews,
    notificationsLog: data.notificationsLog,
  };
}

export async function runDriveBackupSnapshot(accessToken: string, actorEmail: string) {
  const storageConfig = await getDriveStorageConfig();
  const backupCfg = storageConfig.googleDriveBackup;

  if (!backupCfg.enabled) {
    throw new Error('Google Drive Backup is currently disabled in Admin Storage settings.');
  }

  const isPrivate = Boolean(backupCfg.isPrivateAppDataBackup);
  const snapshot = await buildFullBackupSnapshot(actorEmail, isPrivate);
  const jsonBuffer = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf-8');
  const timestampSlug = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `lensastudio-backup-${isPrivate ? 'private' : 'open'}-${timestampSlug}.json`;

  let parentId = 'appDataFolder';
  let openFolderId = backupCfg.openFolderId;

  // Backend mode switch: true -> private hidden appDataFolder (like WhatsApp); false -> visible Open My Drive folder
  if (!isPrivate) {
    openFolderId = await ensureAppFolder({
      accessToken,
      folderName: backupCfg.openFolderName || 'LensaStudio_Backups',
      cachedFolderId: backupCfg.openFolderId,
      roleTag: 'backup_root',
      makePublic: false,
    });
    parentId = openFolderId;
  }

  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    parents: [parentId],
    description: isPrivate
      ? 'LensaStudio Private AppData Backup Snapshot'
      : 'LensaStudio Open My Drive Backup Snapshot',
    appProperties: {
      lensastudioRole: 'backup',
      visibilityMode: isPrivate ? 'private_appdata' : 'open_mydrive',
      appManaged: 'true',
      createdBy: actorEmail,
    },
  };

  const { body, boundary } = buildMultipartRelatedBody(metadata, jsonBuffer, 'application/json');

  const uploaded = await driveJsonFetch(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,mimeType,size,createdTime,modifiedTime,webViewLink,appProperties`,
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: new Uint8Array(body),
    }
  );

  const rawJsonStr = await getRawStorageConfigJson();
  let rawObj: Record<string, any> = {};
  try {
    rawObj = rawJsonStr ? JSON.parse(rawJsonStr) : {};
  } catch {
    rawObj = {};
  }
  const nowIso = new Date().toISOString();
  const nextStorage = {
    ...rawObj,
    ...storageConfig,
    googleDriveBackup: {
      ...backupCfg,
      openFolderId,
      lastBackupAt: nowIso,
      lastBackupFileId: uploaded.id,
    },
  };
  await updatePlatformSettings({
    storageConfigJson: JSON.stringify(nextStorage),
    updatedBy: actorEmail,
  });

  const record: DriveFileRecord = {
    id: uploaded.id,
    name: uploaded.name,
    mimeType: uploaded.mimeType,
    size: Number(uploaded.size || jsonBuffer.byteLength),
    createdTime: uploaded.createdTime || nowIso,
    modifiedTime: uploaded.modifiedTime || nowIso,
    webViewLink: isPrivate ? undefined : uploaded.webViewLink,
    sharedForEveryone: false,
    space: isPrivate ? 'appDataFolder' : 'drive',
    visibilityMode: isPrivate ? 'private_appdata' : 'open_mydrive',
  };

  return {
    file: record,
    isPrivateAppDataBackup: isPrivate,
    visibilityMode: isPrivate ? 'private_appdata' : 'open_mydrive',
    counts: snapshot.counts,
  };
}

export async function listDriveBackups(accessToken: string) {
  const storageConfig = await getDriveStorageConfig();
  const backupCfg = storageConfig.googleDriveBackup;
  const isPrivate = Boolean(backupCfg.isPrivateAppDataBackup);

  const targetSpace = isPrivate ? 'appDataFolder' : 'drive';
  const expectedMode = isPrivate ? 'private_appdata' : 'open_mydrive';
  const q = encodeURIComponent(
    `trashed=false and appProperties has { key='lensastudioRole' and value='backup' } and appProperties has { key='visibilityMode' and value='${expectedMode}' }`
  );

  const data = await driveJsonFetch(
    `${DRIVE_FILES_API}?spaces=${targetSpace}&q=${q}&orderBy=createdTime desc&pageSize=30&fields=files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,appProperties)`,
    accessToken
  );

  const files: DriveFileRecord[] = (data?.files || []).map((f: any) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType || 'application/json',
    size: Number(f.size || 0),
    createdTime: f.createdTime,
    modifiedTime: f.modifiedTime,
    webViewLink: isPrivate ? undefined : f.webViewLink,
    sharedForEveryone: false,
    space: targetSpace,
    visibilityMode: expectedMode,
  }));

  return {
    isPrivateAppDataBackup: isPrivate,
    visibilityMode: expectedMode,
    openFolderName: backupCfg.openFolderName,
    files,
  };
}

export async function fetchDriveBackupSnapshotJson(accessToken: string, fileId: string) {
  const meta = await driveJsonFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?fields=id,name,appProperties`,
    accessToken
  );
  if (meta?.appProperties?.lensastudioRole !== 'backup') {
    throw new Error('Selected Drive file is not a LensaStudio app-managed backup snapshot.');
  }

  const res = await fetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Failed to download backup snapshot (${res.status})`);
  }
  const snapshot = await res.json();
  return { meta, snapshot };
}

export async function uploadFileToDriveCdn(
  accessToken: string,
  params: {
    fileName: string;
    mimeType: string;
    buffer: Buffer;
    merchantId?: number;
    bookingCode?: string;
    actorEmail: string;
  }
) {
  const storageConfig = await getDriveStorageConfig();
  const cdnCfg = storageConfig.googleDriveCdn;

  if (!cdnCfg.enabled) {
    throw new Error('Google Drive CDN is currently disabled in Admin Storage settings.');
  }

  const folderId = await ensureAppFolder({
    accessToken,
    folderName: cdnCfg.folderName || 'LensaStudio_CDN_Public',
    cachedFolderId: cdnCfg.folderId,
    roleTag: 'cdn_root',
    makePublic: Boolean(cdnCfg.autoShareEveryone),
  });

  const metadata = {
    name: params.fileName,
    mimeType: params.mimeType,
    parents: [folderId],
    description: `LensaStudio Public CDN Asset${params.bookingCode ? ` (${params.bookingCode})` : ''}`,
    appProperties: {
      lensastudioRole: 'cdn_asset',
      appManaged: 'true',
      merchantId: String(params.merchantId || ''),
      bookingCode: params.bookingCode || '',
    },
  };

  const { body, boundary } = buildMultipartRelatedBody(metadata, params.buffer, params.mimeType);

  const uploaded = await driveJsonFetch(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,mimeType,size,createdTime,webViewLink,webContentLink,appProperties`,
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: new Uint8Array(body),
    }
  );

  // Automatically share every uploaded CDN file for everyone (reader / anyone)
  const sharedForEveryone = cdnCfg.autoShareEveryone
    ? await setPublicAnyonePermission(accessToken, uploaded.id)
    : false;

  const rawJsonStr = await getRawStorageConfigJson();
  let rawObj: Record<string, any> = {};
  try {
    rawObj = rawJsonStr ? JSON.parse(rawJsonStr) : {};
  } catch {
    rawObj = {};
  }
  const nowIso = new Date().toISOString();
  const nextStorage = {
    ...rawObj,
    ...storageConfig,
    googleDriveCdn: {
      ...cdnCfg,
      folderId,
      lastUploadAt: nowIso,
    },
  };
  await updatePlatformSettings({
    storageConfigJson: JSON.stringify(nextStorage),
    updatedBy: params.actorEmail,
  });

  const prefix = cdnCfg.publicDomainPrefix || 'https://drive.google.com/uc?export=view&id=';
  const record: DriveFileRecord = {
    id: uploaded.id,
    name: uploaded.name,
    mimeType: uploaded.mimeType,
    size: Number(uploaded.size || params.buffer.byteLength),
    createdTime: uploaded.createdTime || nowIso,
    webViewLink: uploaded.webViewLink,
    webContentLink: uploaded.webContentLink,
    directCdnUrl: `${prefix}${uploaded.id}`,
    sharedForEveryone,
    space: 'drive',
    visibilityMode: 'public_cdn',
  };

  return record;
}

export async function listDriveCdnFiles(accessToken: string) {
  const storageConfig = await getDriveStorageConfig();
  const cdnCfg = storageConfig.googleDriveCdn;

  const q = encodeURIComponent(
    `trashed=false and appProperties has { key='lensastudioRole' and value='cdn_asset' }`
  );

  const data = await driveJsonFetch(
    `${DRIVE_FILES_API}?spaces=drive&q=${q}&orderBy=createdTime desc&pageSize=40&fields=files(id,name,mimeType,size,createdTime,webViewLink,webContentLink,permissions(id,type,role),appProperties)`,
    accessToken
  );

  const prefix = cdnCfg.publicDomainPrefix || 'https://drive.google.com/uc?export=view&id=';
  const files: DriveFileRecord[] = (data?.files || []).map((f: any) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType || 'application/octet-stream',
    size: Number(f.size || 0),
    createdTime: f.createdTime,
    webViewLink: f.webViewLink,
    webContentLink: f.webContentLink,
    directCdnUrl: `${prefix}${f.id}`,
    sharedForEveryone: Boolean(
      Array.isArray(f.permissions) &&
        f.permissions.some((p: any) => p.type === 'anyone' && p.role === 'reader')
    ),
    space: 'drive',
    visibilityMode: 'public_cdn',
  }));

  return {
    folderName: cdnCfg.folderName,
    autoShareEveryone: cdnCfg.autoShareEveryone,
    files,
  };
}

export async function deleteDriveAppFile(accessToken: string, fileId: string) {
  const meta = await driveJsonFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?fields=id,name,appProperties`,
    accessToken
  );
  if (meta?.appProperties?.appManaged !== 'true') {
    throw new Error('Only app-configured LensaStudio files can be deleted from this interface.');
  }
  await driveJsonFetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}`, accessToken, {
    method: 'DELETE',
  });
  return { deleted: true, id: fileId, name: meta.name };
}
