import React from 'react';
import {
  AppLanguage,
  Booking,
  CdnVaultPublicStatus,
  DriveFileRecord,
  GoogleDriveBackupConfig,
  GoogleDriveCdnConfig,
  Merchant,
  StorageConfig,
} from '../types/platform.ts';
import {
  authorizeWorkspaceScopes,
  clearIsolatedCdnSession,
  DRIVE_BACKUP_SCOPES,
  getFirebaseIdToken,
  getFriendlyAuthErrorMessage,
  getIsolatedCdnAccessToken,
  getWorkspaceAccessToken,
  isFirebaseAuthCancellation,
  signInWithGoogleForCdnOnly,
} from '../lib/firebase.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import type { BackupSnapshotMeta, StorageObjectRecord } from '../lib/runtime-config.ts';
import {
  Check,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Unlink,
} from 'lucide-react';

interface DriveBackupAndCdnPanelProps {
  mode: 'admin' | 'photographer';
  language: AppLanguage;
  storageConfigJson: string;
  cdnVaultStatus?: CdnVaultPublicStatus;
  ssoUserEmail?: string;
  selectedMerchant?: Merchant;
  merchantBookings?: Booking[];
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
  onAttachBookingCdnUrl?: (booking: Booking, cdnUrl: string) => Promise<void>;
  onPublishPortfolioCdnUrl?: (title: string, cdnUrl: string) => Promise<void>;
}

interface PendingConfirm {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
}

function parseLocalStorageConfig(rawJson: string): StorageConfig {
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
      enabled: true,
      folderName: 'LensaStudio_CDN_Public',
      folderId: '',
      autoShareEveryone: true,
      publicDomainPrefix: 'https://drive.google.com/uc?export=view&id=',
      lastUploadAt: '',
      ...(parsed.googleDriveCdn || {}),
    },
    googleDriveBackup: {
      enabled: true,
      openFolderName: 'LensaStudio_Backups',
      openFolderId: '',
      includeFullSnapshot: true,
      lastBackupAt: '',
      lastBackupFileId: '',
      ...rawBackup,
      isPrivateAppDataBackup: isPrivate,
      visibilityMode: isPrivate ? 'private_appdata' : 'open_mydrive',
      appManagedOnly: true,
    },
  };
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

export const DriveBackupAndCdnPanel: React.FC<DriveBackupAndCdnPanelProps> = ({
  mode,
  language,
  storageConfigJson,
  cdnVaultStatus,
  ssoUserEmail,
  selectedMerchant,
  merchantBookings = [],
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
  onAttachBookingCdnUrl,
  onPublishPortfolioCdnUrl,
}) => {
  const initialParsed = React.useMemo(
    () => parseLocalStorageConfig(storageConfigJson),
    [storageConfigJson]
  );

  const [backupConfig, setBackupConfig] = React.useState<GoogleDriveBackupConfig>(
    initialParsed.googleDriveBackup
  );
  const [cdnConfig, setCdnConfig] = React.useState<GoogleDriveCdnConfig>(
    initialParsed.googleDriveCdn
  );

  const effectiveVaultStatus: CdnVaultPublicStatus = React.useMemo(() => {
    if (cdnVaultStatus) return cdnVaultStatus;
    if (initialParsed.googleDriveCdn.cdnAuthMeta) return initialParsed.googleDriveCdn.cdnAuthMeta;
    return {
      linked: false,
      authMode: 'none',
      linkedCdnEmail: '',
      linkedAt: '',
      isPersistent: false,
    };
  }, [cdnVaultStatus, initialParsed]);

  const [hybridStatus, setHybridStatus] = React.useState<{
    activeDriver: string;
    backupDriver?: string;
    availableDrivers: string[];
    bindings?: Record<string, boolean>;
  } | null>(null);
  const [hybridFiles, setHybridFiles] = React.useState<StorageObjectRecord[]>([]);
  const [hybridSelectedFile, setHybridSelectedFile] = React.useState<File | null>(null);
  const [hybridTargetDriver, setHybridTargetDriver] = React.useState<string>('auto');
  const [uploadingHybrid, setUploadingHybrid] = React.useState(false);
  const [loadingHybrid, setLoadingHybrid] = React.useState(false);

  const [multiBackups, setMultiBackups] = React.useState<BackupSnapshotMeta[]>([]);
  const [multiBackupDriver, setMultiBackupDriver] = React.useState<string>('auto');
  const [creatingMultiBackup, setCreatingMultiBackup] = React.useState(false);
  const [loadingMultiBackups, setLoadingMultiBackups] = React.useState(false);

  const loadHybridStorage = React.useCallback(async () => {
    setLoadingHybrid(true);
    if (mode === 'admin') setLoadingMultiBackups(true);
    try {
      const statusRes = await fetch('/api/storage/status');
      const { data: statusData } = await safeParseJsonResponse<any>(statusRes);
      if (statusRes.ok && statusData) {
        setHybridStatus(statusData);
      }
      const idToken = await getFirebaseIdToken();
      if (idToken) {
        const filesRes = await fetch('/api/storage/files', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const { data: filesData } = await safeParseJsonResponse<{ files?: StorageObjectRecord[] }>(
          filesRes
        );
        if (filesRes.ok && filesData?.files) {
          setHybridFiles(filesData.files);
        }
        if (mode === 'admin') {
          const backupsRes = await fetch('/api/storage/backups', {
            headers: { Authorization: `Bearer ${idToken}` },
          });
          const { data: backupsData } = await safeParseJsonResponse<{
            snapshots?: BackupSnapshotMeta[];
          }>(backupsRes);
          if (backupsRes.ok && Array.isArray(backupsData?.snapshots)) {
            setMultiBackups(backupsData.snapshots);
          }
        }
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingHybrid(false);
      if (mode === 'admin') setLoadingMultiBackups(false);
    }
  }, [mode]);

  React.useEffect(() => {
    loadHybridStorage();
  }, [loadHybridStorage]);

  const handleCreateMultiBackup = async () => {
    setCreatingMultiBackup(true);
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) {
        throw new Error(
          language === 'id' ? 'Silakan login terlebih dahulu.' : 'Sign-in required.'
        );
      }
      const res = await fetch('/api/storage/backups', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ driver: multiBackupDriver }),
      });
      const { data, errorMessage } = await safeParseJsonResponse<{ snapshot?: BackupSnapshotMeta }>(
        res
      );
      if (!res.ok || !data?.snapshot) {
        throw new Error(errorMessage || 'Encrypted backup snapshot failed');
      }
      onNotifyOk(
        language === 'id'
          ? `Snapshot backup terenkripsi "${data.snapshot.filename}" berhasil disimpan ke ${data.snapshot.driver.toUpperCase()}.`
          : `Encrypted backup "${data.snapshot.filename}" saved to ${data.snapshot.driver.toUpperCase()}.`
      );
      await loadHybridStorage();
    } catch (err: any) {
      onNotifyErr(err?.message || 'Backup snapshot failed');
    } finally {
      setCreatingMultiBackup(false);
    }
  };

  const handleDownloadMultiBackup = async (snap: BackupSnapshotMeta) => {
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) throw new Error('Sign-in required.');
      const res = await fetch(
        `/api/storage/backups/${encodeURIComponent(snap.key)}/download?driver=${encodeURIComponent(snap.driver)}`,
        { headers: { Authorization: `Bearer ${idToken}` } }
      );
      if (!res.ok) {
        const { errorMessage } = await safeParseJsonResponse(res);
        throw new Error(errorMessage || 'Failed to decrypt backup snapshot');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = snap.filename.replace(/\.lsbk\.json$/i, '.json');
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotifyOk(
        language === 'id'
          ? `Snapshot "${snap.filename}" didekripsi & diunduh.`
          : `Decrypted & downloaded "${snap.filename}".`
      );
    } catch (err: any) {
      onNotifyErr(err?.message || 'Download failed');
    }
  };

  const handleRestoreMultiBackup = (snap: BackupSnapshotMeta) => {
    setPendingConfirm({
      title:
        language === 'id'
          ? 'Pulihkan Snapshot Backup Terenkripsi?'
          : 'Restore Encrypted Multi-Driver Backup?',
      description:
        language === 'id'
          ? `Snapshot "${snap.filename}" dari ${snap.driver.toUpperCase()} akan didekripsi dan dipulihkan ke database aktif.`
          : `Snapshot "${snap.filename}" from ${snap.driver.toUpperCase()} will be decrypted and restored into the active database.`,
      confirmLabel: language === 'id' ? 'Ya, Pulihkan Snapshot' : 'Confirm Restore',
      danger: true,
      run: async () => {
        const idToken = await getFirebaseIdToken();
        if (!idToken) throw new Error('Sign-in required.');
        const res = await fetch(
          `/api/storage/backups/${encodeURIComponent(snap.key)}/restore`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${idToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ driver: snap.driver }),
          }
        );
        const { errorMessage } = await safeParseJsonResponse(res);
        if (!res.ok) throw new Error(errorMessage || 'Restore failed');
        await onRefreshData();
        onNotifyOk(
          language === 'id'
            ? `Database berhasil dipulihkan dari "${snap.filename}" (${snap.driver.toUpperCase()}).`
            : `Database restored from "${snap.filename}" (${snap.driver.toUpperCase()}).`
        );
      },
    });
  };

  const handleDeleteMultiBackup = (snap: BackupSnapshotMeta) => {
    setPendingConfirm({
      title: language === 'id' ? 'Hapus Snapshot Backup?' : 'Delete Backup Snapshot?',
      description:
        language === 'id'
          ? `Hapus permanen snapshot "${snap.filename}" dari ${snap.driver.toUpperCase()}?`
          : `Permanently delete snapshot "${snap.filename}" from ${snap.driver.toUpperCase()}?`,
      confirmLabel: language === 'id' ? 'Hapus Permanen' : 'Delete Snapshot',
      danger: true,
      run: async () => {
        const idToken = await getFirebaseIdToken();
        if (!idToken) throw new Error('Sign-in required.');
        const res = await fetch(
          `/api/storage/backups/${encodeURIComponent(snap.key)}?driver=${encodeURIComponent(snap.driver)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${idToken}` },
          }
        );
        const { errorMessage } = await safeParseJsonResponse(res);
        if (!res.ok) throw new Error(errorMessage || 'Delete failed');
        onNotifyOk(
          language === 'id'
            ? `Snapshot "${snap.filename}" dihapus.`
            : `Snapshot "${snap.filename}" deleted.`
        );
        await loadHybridStorage();
      },
    });
  };

  const handleHybridUpload = async () => {
    if (!hybridSelectedFile) return;
    setUploadingHybrid(true);
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) {
        throw new Error(
          language === 'id' ? 'Silakan login terlebih dahulu.' : 'Sign-in required.'
        );
      }
      const contentBase64 = await readFileAsBase64(hybridSelectedFile);
      const res = await fetch('/api/storage/upload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fileName: hybridSelectedFile.name,
          mimeType: hybridSelectedFile.type || 'application/octet-stream',
          contentBase64,
          driver: hybridTargetDriver,
          merchantId: selectedMerchant?.id,
        }),
      });
      const { data, errorMessage } = await safeParseJsonResponse<{ file?: StorageObjectRecord }>(res);
      if (!res.ok || !data?.file) {
        throw new Error(errorMessage || 'Upload failed');
      }
      setHybridSelectedFile(null);
      onNotifyOk(
        language === 'id'
          ? `Asset "${data.file.filename}" berhasil diunggah ke ${data.file.driver.toUpperCase()}.`
          : `Asset "${data.file.filename}" uploaded to ${data.file.driver.toUpperCase()}.`
      );
      await loadHybridStorage();
    } catch (err: any) {
      onNotifyErr(err?.message || 'Upload failed');
    } finally {
      setUploadingHybrid(false);
    }
  };

  const handleDeleteHybridFile = async (key: string) => {
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) throw new Error('Sign-in required.');
      const res = await fetch(`/api/storage/files/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const { errorMessage } = await safeParseJsonResponse(res);
      if (!res.ok) throw new Error(errorMessage || 'Delete failed');
      onNotifyOk(language === 'id' ? `File "${key}" dihapus.` : `Deleted "${key}".`);
      await loadHybridStorage();
    } catch (err: any) {
      onNotifyErr(err?.message || 'Delete failed');
    }
  };

  React.useEffect(() => {
    setBackupConfig(initialParsed.googleDriveBackup);
    setCdnConfig(initialParsed.googleDriveCdn);
  }, [initialParsed]);

  const [workspaceReady, setWorkspaceReady] = React.useState<boolean>(() =>
    Boolean(getWorkspaceAccessToken() || getIsolatedCdnAccessToken() || effectiveVaultStatus.linked)
  );
  const [connectingGoogle, setConnectingGoogle] = React.useState(false);

  // Separated CDN Vault linking form state
  const [vaultLinkTab, setVaultLinkTab] = React.useState<
    'service_account' | 'oauth_refresh_token' | 'isolated_oauth_token'
  >('service_account');
  const [saJsonText, setSaJsonText] = React.useState('');
  const [saEmailHint, setSaEmailHint] = React.useState('');
  const [oauthClientId, setOauthClientId] = React.useState('');
  const [oauthClientSecret, setOauthClientSecret] = React.useState('');
  const [oauthRefreshToken, setOauthRefreshToken] = React.useState('');
  const [oauthCdnEmail, setOauthCdnEmail] = React.useState('');
  const [savingVault, setSavingVault] = React.useState(false);

  const [backupFiles, setBackupFiles] = React.useState<DriveFileRecord[]>([]);
  const [loadingBackups, setLoadingBackups] = React.useState(false);

  const [cdnFiles, setCdnFiles] = React.useState<DriveFileRecord[]>([]);
  const [loadingCdn, setLoadingCdn] = React.useState(false);

  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [targetBookingId, setTargetBookingId] = React.useState<string>('');
  const [portfolioTitle, setPortfolioTitle] = React.useState<string>('');
  const [copiedId, setCopiedId] = React.useState<string>('');

  const [pendingConfirm, setPendingConfirm] = React.useState<PendingConfirm | null>(null);
  const [runningConfirm, setRunningConfirm] = React.useState(false);

  const isId = language === 'id';
  const cdnReady = Boolean(
    effectiveVaultStatus.linked || getWorkspaceAccessToken() || getIsolatedCdnAccessToken()
  );

  const getAuthHeaders = React.useCallback(async () => {
    const idToken = await getFirebaseIdToken();
    const wsToken = getIsolatedCdnAccessToken() || getWorkspaceAccessToken();
    if (!idToken) {
      throw new Error(
        isId
          ? 'Silakan login SSO terlebih dahulu untuk mengakses endpoint Google Drive.'
          : 'Please sign in first to access Google Drive endpoints.'
      );
    }
    if (!wsToken && !effectiveVaultStatus.linked) {
      setWorkspaceReady(false);
      throw new Error(
        isId
          ? 'Silakan hubungkan akun Google Drive CDN atau vault terenkripsi terlebih dahulu.'
          : 'Please connect Google Drive CDN or configure the encrypted server vault first.'
      );
    }
    setWorkspaceReady(true);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    };
    if (wsToken) {
      headers['X-Workspace-Token'] = wsToken;
    }
    return headers;
  }, [isId, effectiveVaultStatus.linked]);

  const handleGoogleConnect = async () => {
    setConnectingGoogle(true);
    try {
      const res = await authorizeWorkspaceScopes(DRIVE_BACKUP_SCOPES);
      await fetch('/api/auth/session', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${res.idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: res.user.displayName,
          avatarUrl: res.user.photoURL,
        }),
      });
      setWorkspaceReady(Boolean(res.workspaceAccessToken || effectiveVaultStatus.linked));
      if (res.fallbackBasicOnly || !res.workspaceAccessToken) {
        onNotifyErr(
          isId
            ? 'Login Google SSO berhasil, namun izin Drive Workspace belum disetujui.'
            : 'Signed in with basic Google SSO, but Workspace Drive permissions were declined.'
        );
      } else {
        onNotifyOk(
          isId
            ? 'Akun Google SSO & Backup Drive terhubung (drive.file + appDataFolder).'
            : 'Google SSO & Backup Drive connected (app-managed files & private AppData).'
        );
      }
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(getFriendlyAuthErrorMessage(err, language));
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleLinkIsolatedCdnAccount = async () => {
    setSavingVault(true);
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) {
        throw new Error(
          isId
            ? 'Login sebagai Admin terlebih dahulu sebelum menautkan akun Google CDN terpisah.'
            : 'Please sign in as Admin before linking a separated CDN Google account.'
        );
      }
      const cdnAuthResult = await signInWithGoogleForCdnOnly();
      const res = await fetch('/api/drive/cdn-auth', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          authMode: 'isolated_oauth_token',
          linkedCdnEmail: cdnAuthResult.email,
          accessToken: cdnAuthResult.accessToken,
          expiresInSeconds: 3500,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save isolated CDN token');
      onNotifyOk(
        isId
          ? `Akun CDN terpisah (${cdnAuthResult.email}) tertaut ke server vault tanpa mengubah akun SSO (${ssoUserEmail || 'SSO'}).`
          : `Isolated CDN account (${cdnAuthResult.email}) saved to server vault without altering SSO (${ssoUserEmail || 'SSO'}).`
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(
        isFirebaseAuthCancellation(err)
          ? getFriendlyAuthErrorMessage(err, language)
          : err?.message || 'Isolated CDN Google Sign-In failed'
      );
    } finally {
      setSavingVault(false);
    }
  };

  const handleSaveServiceAccountVault = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingVault(true);
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) throw new Error('Admin sign-in required.');
      const res = await fetch('/api/drive/cdn-auth', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          authMode: 'service_account',
          linkedCdnEmail: saEmailHint.trim(),
          serviceAccountJson: saJsonText.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to encrypt Service Account');
      setSaJsonText('');
      onNotifyOk(
        isId
          ? `Service Account CDN (${data.status.linkedCdnEmail}) dienkripsi AES-256-GCM permanen di server.`
          : `Service Account (${data.status.linkedCdnEmail}) encrypted with AES-256-GCM permanently on server.`
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err?.message || 'Service account link failed');
    } finally {
      setSavingVault(false);
    }
  };

  const handleSaveRefreshTokenVault = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingVault(true);
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) throw new Error('Admin sign-in required.');
      const res = await fetch('/api/drive/cdn-auth', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          authMode: 'oauth_refresh_token',
          linkedCdnEmail: oauthCdnEmail.trim(),
          clientId: oauthClientId.trim(),
          clientSecret: oauthClientSecret.trim(),
          refreshToken: oauthRefreshToken.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save Refresh Token vault');
      setOauthClientSecret('');
      setOauthRefreshToken('');
      onNotifyOk(
        isId
          ? `OAuth2 Refresh Token CDN (${data.status.linkedCdnEmail}) tersimpan permanen & terenkripsi.`
          : `OAuth2 Refresh Token (${data.status.linkedCdnEmail}) saved encrypted on server.`
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err?.message || 'OAuth Refresh Token link failed');
    } finally {
      setSavingVault(false);
    }
  };

  const handleUnlinkCdnVault = async () => {
    setSavingVault(true);
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) throw new Error('Admin sign-in required.');
      const res = await fetch('/api/drive/cdn-auth', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to unlink CDN vault');
      await clearIsolatedCdnSession();
      onNotifyOk(isId ? 'Tautan akun CDN Google Drive dilepas.' : 'Drive CDN vault unlinked.');
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err?.message || 'Unlink failed');
    } finally {
      setSavingVault(false);
    }
  };

  const loadBackupFiles = React.useCallback(async () => {
    if (!getWorkspaceAccessToken() && !effectiveVaultStatus.linked) return;
    setLoadingBackups(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/drive/backup/files', { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load backup files');
      setBackupFiles(data.files || []);
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setLoadingBackups(false);
    }
  }, [getAuthHeaders, onNotifyErr, effectiveVaultStatus.linked]);

  const loadCdnFiles = React.useCallback(async () => {
    if (!getWorkspaceAccessToken() && !getIsolatedCdnAccessToken() && !effectiveVaultStatus.linked) {
      return;
    }
    setLoadingCdn(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/drive/cdn/files', { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load Drive CDN files');
      setCdnFiles(data.files || []);
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setLoadingCdn(false);
    }
  }, [getAuthHeaders, onNotifyErr, effectiveVaultStatus.linked]);

  React.useEffect(() => {
    const ready = Boolean(
      getWorkspaceAccessToken() || getIsolatedCdnAccessToken() || effectiveVaultStatus.linked
    );
    setWorkspaceReady(ready);
    if (ready) {
      if (mode === 'admin') {
        loadBackupFiles();
      }
      loadCdnFiles();
    }
  }, [mode, loadBackupFiles, loadCdnFiles, effectiveVaultStatus.linked]);

  const persistDriveConfig = async (
    updates: {
      googleDriveBackup?: GoogleDriveBackupConfig;
      googleDriveCdn?: GoogleDriveCdnConfig;
      isPrivateAppDataBackup?: boolean;
    },
    successMessage: string
  ) => {
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) {
        throw new Error(
          isId
            ? 'Silakan login dengan Google SSO terlebih dahulu untuk mengubah konfigurasi.'
            : 'Please sign in with Google SSO first to update configuration.'
        );
      }
      const res = await fetch('/api/drive/config', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(updates),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save Google Drive config');
      setBackupConfig(data.googleDriveBackup);
      setCdnConfig(data.googleDriveCdn);
      onNotifyOk(successMessage);
      await onRefreshData();
      if (getWorkspaceAccessToken() && updates.googleDriveBackup) {
        await loadBackupFiles();
      }
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const handleSwitchBackupVisibility = async (isPrivate: boolean) => {
    const updatedBackup: GoogleDriveBackupConfig = {
      ...backupConfig,
      isPrivateAppDataBackup: isPrivate,
      visibilityMode: isPrivate ? 'private_appdata' : 'open_mydrive',
      appManagedOnly: true,
    };
    setBackupConfig(updatedBackup);
    await persistDriveConfig(
      {
        googleDriveBackup: updatedBackup,
        isPrivateAppDataBackup: isPrivate,
      },
      isPrivate
        ? isId
          ? 'Mode Backup Private (appDataFolder tersembunyi seperti WhatsApp) aktif di backend.'
          : 'Backend switched to Private Hidden Backup (appDataFolder).'
        : isId
          ? 'Mode Backup Open (terlihat di folder My Drive, hanya file app ini) aktif di backend.'
          : 'Backend switched to Open My Drive Backup Folder (app-created files only).'
    );
  };

  const handleTriggerBackup = () => {
    const modeDesc = backupConfig.isPrivateAppDataBackup
      ? isId
        ? 'Private tersembunyi (appDataFolder — tidak bisa dilihat di browser My Drive, seperti backup WhatsApp)'
        : 'Private Hidden AppData (appDataFolder — hidden from My Drive)'
      : isId
        ? `Open di My Drive (folder "${backupConfig.openFolderName}" — hanya file konfigurasi LensaStudio)`
        : `Open My Drive Folder ("${backupConfig.openFolderName}" — app-configured files only)`;

    setPendingConfirm({
      title: isId ? 'Jalankan Backup JSON Penuh ke Google Drive?' : 'Create Full JSON Backup on Google Drive?',
      description: isId
        ? `Snapshot penuh (booking, pembayaran, paket, portofolio, ulasan, pengaturan) akan diunggah ke ruang ${modeDesc}.`
        : `A complete JSON snapshot of bookings, payments, packages, portfolio metadata, reviews, and settings will be uploaded to ${modeDesc}.`,
      confirmLabel: isId ? 'Unggah Backup Sekarang' : 'Upload Backup Now',
      run: async () => {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/drive/backup', {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Backup upload failed');
        onNotifyOk(
          isId
            ? `Backup "${data.file.name}" berhasil disimpan (${data.visibilityMode}).`
            : `Backup "${data.file.name}" saved (${data.visibilityMode}).`
        );
        await onRefreshData();
        await loadBackupFiles();
      },
    });
  };

  const handleDownloadBackup = async (file: DriveFileRecord) => {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/drive/backup/${encodeURIComponent(file.id)}/download`, {
        headers,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Backup download failed');
      const blob = new Blob([JSON.stringify(data.snapshot, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.fileName || file.name;
      a.click();
      URL.revokeObjectURL(url);
      onNotifyOk(`Downloaded ${file.name}`);
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const handleRestoreBackup = (file: DriveFileRecord) => {
    setPendingConfirm({
      title: isId ? 'Pulihkan Data dari Backup Ini?' : 'Restore Platform Data from Snapshot?',
      description: isId
        ? `Apakah Anda yakin ingin memulihkan seluruh data aplikasi dari "${file.name}"? Data booking, paket, dan pengaturan saat ini akan diperbarui.`
        : `Restore platform merchants, packages, bookings, payments, reviews, and settings from "${file.name}"?`,
      confirmLabel: isId ? 'Pulihkan Snapshot' : 'Confirm Restore',
      danger: true,
      run: async () => {
        const headers = await getAuthHeaders();
        const res = await fetch(`/api/drive/backup/${encodeURIComponent(file.id)}/restore`, {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Snapshot restore failed');
        onNotifyOk(
          isId
            ? `Data dipulihkan dari "${data.fileName}" (${data.counts?.bookings ?? 0} booking).`
            : `Restored "${data.fileName}" (${data.counts?.bookings ?? 0} bookings).`
        );
        await onRefreshData();
      },
    });
  };

  const handleDeleteFile = (file: DriveFileRecord, kind: 'backup' | 'cdn') => {
    setPendingConfirm({
      title:
        kind === 'backup'
          ? isId
            ? 'Hapus File Backup dari Google Drive?'
            : 'Delete Backup Snapshot from Google Drive?'
          : isId
            ? 'Hapus Asset CDN dari Google Drive?'
            : 'Delete Public CDN Asset from Google Drive?',
      description: isId
        ? `File "${file.name}" akan dihapus permanen dari ruang Google Drive terkelola aplikasi. Tindakan ini tidak dapat dibatalkan.`
        : `Permanently delete "${file.name}" from app-managed Google Drive storage? This action cannot be undone.`,
      confirmLabel: isId ? 'Hapus Permanen' : 'Delete File',
      danger: true,
      run: async () => {
        const headers = await getAuthHeaders();
        const endpoint =
          kind === 'backup'
            ? `/api/drive/backup/${encodeURIComponent(file.id)}`
            : `/api/drive/cdn/files/${encodeURIComponent(file.id)}`;
        const res = await fetch(endpoint, { method: 'DELETE', headers });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Delete failed');
        onNotifyOk(`Deleted "${file.name}"`);
        if (kind === 'backup') {
          await loadBackupFiles();
        } else {
          await loadCdnFiles();
        }
      },
    });
  };

  const handleUploadCdnFile = () => {
    if (!selectedFile) {
      onNotifyErr(isId ? 'Pilih file gambar atau media terlebih dahulu.' : 'Please select a file first.');
      return;
    }

    const shareNotice = cdnConfig.autoShareEveryone
      ? isId
        ? 'Izin sharing file akan otomatis disetel ke "Anyone with the link (Reader)" agar bisa diakses publik via CDN.'
        : 'Sharing permission will automatically be set to "Anyone with the link (Reader)" for public CDN delivery.'
      : isId
        ? 'Sharing otomatis sedang nonaktif.'
        : 'Auto public sharing is currently off.';

    setPendingConfirm({
      title: isId ? 'Unggah Media ke Google Drive CDN?' : 'Upload Asset to Google Drive CDN?',
      description: `${selectedFile.name} (${formatBytes(selectedFile.size)}) -> Folder "${cdnConfig.folderName}". ${shareNotice}`,
      confirmLabel: isId ? 'Unggah & Bagikan Publik' : 'Upload to Drive CDN',
      run: async () => {
        const headers = await getAuthHeaders();
        const base64Data = await readFileAsBase64(selectedFile);
        const targetBooking = merchantBookings.find((b) => String(b.id) === targetBookingId);

        const res = await fetch('/api/drive/cdn/upload', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            fileName: selectedFile.name,
            mimeType: selectedFile.type || 'image/jpeg',
            base64Data,
            merchantId: selectedMerchant?.id,
            bookingCode: targetBooking?.bookingCode,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'CDN upload failed');

        const uploaded: DriveFileRecord = data.file;
        if (targetBooking && onAttachBookingCdnUrl && uploaded.webViewLink) {
          await onAttachBookingCdnUrl(targetBooking, uploaded.directCdnUrl || uploaded.webViewLink);
        }
        if (portfolioTitle.trim() && onPublishPortfolioCdnUrl && uploaded.directCdnUrl) {
          await onPublishPortfolioCdnUrl(portfolioTitle.trim(), uploaded.directCdnUrl);
          setPortfolioTitle('');
        }

        setSelectedFile(null);
        onNotifyOk(
          isId
            ? `File "${uploaded.name}" diunggah ke Google Drive CDN (For Everyone: ${uploaded.sharedForEveryone ? 'Aktif' : 'Off'}).`
            : `Uploaded "${uploaded.name}" to Google Drive CDN (Public Everyone: ${uploaded.sharedForEveryone ? 'Enabled' : 'Off'}).`
        );
        await onRefreshData();
        await loadCdnFiles();
      },
    });
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 1500);
  };

  const executePending = async () => {
    if (!pendingConfirm) return;
    setRunningConfirm(true);
    try {
      await pendingConfirm.run();
      setPendingConfirm(null);
    } catch (err: any) {
      onNotifyErr(err.message);
      setPendingConfirm(null);
    } finally {
      setRunningConfirm(false);
    }
  };

  const renderGoogleSignInPrompt = () => (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3">
      <p className="text-xs text-[var(--text-muted)]">
        {isId
          ? 'Hubungkan akun Google Anda untuk mengaktifkan unggahan Google Drive Backup & Drive CDN (akses terbatas hanya ke file/folder yang dibuat aplikasi ini).'
          : 'Connect your Google account to enable Google Drive Backup & Public Drive CDN uploads (least-privilege app-managed files & AppData only).'}
      </p>
      <button
        type="button"
        onClick={handleGoogleConnect}
        disabled={connectingGoogle}
        className="inline-flex items-center gap-2.5 rounded-md border border-[#747775] bg-white px-4 py-2 text-xs font-medium text-[#1f1f1f] hover:bg-neutral-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
          <path
            fill="#EA4335"
            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
          />
          <path
            fill="#4285F4"
            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
          />
          <path
            fill="#FBBC05"
            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
          />
          <path
            fill="#34A853"
            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
          />
        </svg>
        <span>{connectingGoogle ? 'Connecting...' : 'Sign in with Google'}</span>
      </button>
    </div>
  );

  return (
    <div className="space-y-6 text-xs">
      {/* Explicit Confirmation Modal for Google Drive Mutations */}
      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
            <h4 className="font-display text-base font-semibold text-[var(--text-primary)]">
              {pendingConfirm.title}
            </h4>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              {pendingConfirm.description}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                disabled={runningConfirm}
                className="px-4 py-2 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
              >
                {isId ? 'Batal' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={executePending}
                disabled={runningConfirm}
                className={`px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                  pendingConfirm.danger
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                }`}
              >
                {runningConfirm ? 'Processing...' : pendingConfirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== HYBRID OBJECT STORAGE (R2 / S3 / MINIO / LOCAL DISK) ==================== */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
              <CloudUpload className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {isId
                  ? 'Hybrid Object Storage (Cloudflare R2 / S3 / MinIO / Disk Lokal)'
                  : 'Hybrid Object Storage (Cloudflare R2 / S3 / MinIO / Local Disk)'}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              {isId
                ? 'Unggah media portofolio atau aset sesi langsung ke Cloudflare R2 native binding, S3/MinIO, atau Disk Lokal terkurung (`data/uploads`) dan sajikan lewat Edge Cache `/api/cdn/media/:key`.'
                : 'Upload portfolio media directly to native Cloudflare R2 binding, S3/MinIO, or confined Local Disk (`data/uploads`) and stream via `/api/cdn/media/:key` Edge Cache.'}
            </p>
          </div>
          <div className="flex items-center gap-2 font-mono-tabular">
            <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 font-semibold uppercase">
              ACTIVE: {hybridStatus?.activeDriver || 'detecting'}
            </span>
            <button
              type="button"
              onClick={loadHybridStorage}
              disabled={loadingHybrid}
              className="p-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              title="Refresh Storage Objects"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingHybrid ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <label className="block text-[var(--text-muted)] mb-1">
              {isId ? 'Pilih File Media / Dokumen (Maks 15MB)' : 'Select Media / Document (Max 15MB)'}
            </label>
            <input
              type="file"
              onChange={(e) => setHybridSelectedFile(e.target.files?.[0] || null)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs file:mr-3 file:rounded file:border-0 file:bg-[var(--bg-subtle)] file:px-2.5 file:py-1 file:text-xs"
            />
          </div>
          <div className="md:col-span-4">
            <label className="block text-[var(--text-muted)] mb-1">
              {isId ? 'Target Storage Driver' : 'Target Storage Driver'}
            </label>
            <select
              value={hybridTargetDriver}
              onChange={(e) => setHybridTargetDriver(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="auto">Auto (Active Runtime Default)</option>
              <option value="cloudflare_r2">Cloudflare R2 (Native / S3 API)</option>
              <option value="s3_minio">S3 / MinIO</option>
              <option value="local_disk">Local Disk (Node Self-Host)</option>
            </select>
          </div>
          <div className="md:col-span-3">
            <button
              type="button"
              onClick={handleHybridUpload}
              disabled={!hybridSelectedFile || uploadingHybrid}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer disabled:opacity-50"
            >
              <CloudUpload className="w-3.5 h-3.5" />
              <span>{uploadingHybrid ? 'Uploading...' : isId ? 'Unggah Asset' : 'Upload Object'}</span>
            </button>
          </div>
        </div>

        {hybridFiles.length > 0 && (
          <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                <tr>
                  <th className="px-3 py-2">Object Key</th>
                  <th className="px-3 py-2">Driver</th>
                  <th className="px-3 py-2 text-right">Size</th>
                  <th className="px-3 py-2 text-right">CDN URL & Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {hybridFiles.map((obj) => (
                  <tr key={obj.key}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-[var(--text-primary)]">{obj.filename}</div>
                      <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">{obj.key}</div>
                    </td>
                    <td className="px-3 py-2 font-mono-tabular uppercase text-[11px]">{obj.driver}</td>
                    <td className="px-3 py-2 text-right font-mono-tabular">{formatBytes(obj.size)}</td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopy(obj.key, obj.url)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                        >
                          {copiedId === obj.key ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedId === obj.key ? 'Copied' : 'Copy CDN'}</span>
                        </button>
                        <a
                          href={obj.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)]"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Open</span>
                        </a>
                        {mode === 'admin' && (
                          <button
                            type="button"
                            onClick={() => handleDeleteHybridFile(obj.key)}
                            className="p-1 text-red-600 hover:bg-red-500/10 rounded cursor-pointer"
                            title="Delete object"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ==================== MULTI-DRIVER ENCRYPTED BACKUP SNAPSHOTS (R2 / S3 / MINIO / LOCAL DISK) ==================== */}
      {mode === 'admin' && (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
                <ShieldCheck className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>
                  {isId
                    ? 'Multi-Driver Encrypted Backup Snapshots (R2 / S3 / MinIO / Disk Lokal)'
                    : 'Multi-Driver Encrypted Backup Snapshots (R2 / S3 / MinIO / Local Disk)'}
                </span>
              </div>
              <p className="text-[var(--text-muted)]">
                {isId
                  ? 'Ekspor & pulihkan snapshot JSON terenkripsi AES-256-GCM ke Cloudflare R2 (`backups/`), S3/MinIO, atau Disk Lokal (`data/backups`) tanpa bergantung pada OAuth Google Drive.'
                  : 'Create, decrypt-download, and restore AES-256-GCM encrypted JSON snapshots directly on Cloudflare R2 (`backups/`), S3/MinIO, or Local Disk (`data/backups`) without Google Drive OAuth.'}
              </p>
            </div>
            <div className="flex items-center gap-2 font-mono-tabular">
              <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 font-semibold uppercase">
                BACKUP: {hybridStatus?.backupDriver || 'auto'}
              </span>
              <button
                type="button"
                onClick={loadHybridStorage}
                disabled={loadingMultiBackups}
                className="p-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                title="Refresh Multi-Driver Snapshots"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingMultiBackups ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-7">
              <label className="block text-[var(--text-muted)] mb-1">
                {isId ? 'Target Driver Penyimpanan Snapshot' : 'Snapshot Storage Target'}
              </label>
              <select
                value={multiBackupDriver}
                onChange={(e) => setMultiBackupDriver(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
              >
                <option value="auto">
                  Auto ({hybridStatus?.backupDriver === 'google_drive_backup' ? 'Runtime Default / R2 / Local' : hybridStatus?.backupDriver || 'Runtime Default'})
                </option>
                <option value="cloudflare_r2">Cloudflare R2 (backups/ prefix)</option>
                <option value="s3_minio">AWS S3 / MinIO (backups/ prefix)</option>
                <option value="local_disk">Local Disk (data/backups)</option>
              </select>
            </div>
            <div className="md:col-span-5">
              <button
                type="button"
                onClick={handleCreateMultiBackup}
                disabled={creatingMultiBackup}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer disabled:opacity-50"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>
                  {creatingMultiBackup
                    ? 'Encrypting Snapshot...'
                    : isId
                      ? 'Buat Snapshot Terenkripsi Sekarang'
                      : 'Create Encrypted Backup Snapshot'}
                </span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                <tr>
                  <th className="px-3 py-2">Encrypted Snapshot</th>
                  <th className="px-3 py-2">Driver</th>
                  <th className="px-3 py-2 text-right">Size</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {multiBackups.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-[var(--text-muted)]">
                      {isId
                        ? 'Belum ada snapshot terenkripsi di R2, S3/MinIO, atau Disk Lokal.'
                        : 'No encrypted snapshots stored yet in R2, S3/MinIO, or Local Disk.'}
                    </td>
                  </tr>
                ) : (
                  multiBackups.map((snap) => (
                    <tr key={`${snap.driver}:${snap.key}`}>
                      <td className="px-3 py-2">
                        <div className="font-mono-tabular font-medium text-[var(--text-primary)]">
                          {snap.filename}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                          AES-256-GCM · {new Date(snap.createdAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono-tabular uppercase text-[11px]">
                        {snap.driver}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-tabular">
                        {formatBytes(snap.size)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleDownloadMultiBackup(snap)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>JSON</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRestoreMultiBackup(snap)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Restore</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteMultiBackup(snap)}
                            className="p-1 text-red-600 hover:bg-red-500/10 rounded cursor-pointer"
                            title="Delete backup snapshot"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!workspaceReady && renderGoogleSignInPrompt()}

      {/* ==================== ISOLATED GOOGLE SSO vs PERMANENT ENCRYPTED DRIVE CDN VAULT ==================== */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
              <KeyRound className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {isId
                  ? 'Isolasi Akun Google SSO vs. CDN Vault Terenkripsi (Server-Side Permanen)'
                  : 'Isolated Google SSO vs. Permanent Encrypted Drive CDN Vault'}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              {isId
                ? 'Kredensial Google Drive CDN disimpan terenkripsi AES-256-GCM di server agar tetap aktif permanen meski hapus cookie, incognito, atau beda perangkat — tanpa mengubah akun Google SSO Anda.'
                : 'CDN Drive credentials are encrypted with AES-256-GCM on the server so uploads remain active across incognito windows, cookie clears, and devices without altering your Google SSO identity.'}
            </p>
          </div>

          {effectiveVaultStatus.linked && mode === 'admin' && (
            <button
              type="button"
              onClick={handleUnlinkCdnVault}
              disabled={savingVault}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10 font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <Unlink className="w-3.5 h-3.5" />
              <span>{isId ? 'Putuskan Tautan CDN' : 'Unlink CDN Vault'}</span>
            </button>
          )}
        </div>

        {/* Live Session Boundary Readout */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 font-mono-tabular">
          <div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {isId ? 'Akun Google SSO Aktif' : 'Active Google SSO Identity'}
            </div>
            <div className="mt-1 font-semibold text-[var(--text-primary)] truncate">
              {ssoUserEmail || (isId ? 'Belum login SSO' : 'Not signed in')}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {isId ? 'Akun Google Drive CDN' : 'Linked Drive CDN Account'}
            </div>
            <div className="mt-1 font-semibold text-[var(--text-primary)] truncate">
              {effectiveVaultStatus.linked
                ? effectiveVaultStatus.linkedCdnEmail || 'Configured'
                : isId
                  ? 'Mengikuti Sesi Browser'
                  : 'Fallback to Browser Workspace'}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {isId ? 'Persistensi Auth Server' : 'Server Auth Persistence'}
            </div>
            <div className="mt-1 font-semibold text-[var(--text-primary)]">
              {effectiveVaultStatus.linked
                ? `${effectiveVaultStatus.authMode} · ${
                    effectiveVaultStatus.isPersistent ? 'Permanent Vault' : 'Isolated Session'
                  }`
                : 'Unlinked'}
            </div>
          </div>
        </div>

        {mode === 'admin' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] w-fit">
              {(
                [
                  { id: 'service_account', label: '1. Service Account JSON (Permanent)' },
                  { id: 'oauth_refresh_token', label: '2. OAuth2 Refresh Token (Permanent)' },
                  { id: 'isolated_oauth_token', label: '3. Isolated Google Popup (No SSO Clash)' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setVaultLinkTab(tab.id)}
                  className={`px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    vaultLinkTab === tab.id
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {vaultLinkTab === 'service_account' && (
              <form onSubmit={handleSaveServiceAccountVault} className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">
                      {isId ? 'Upload File Key JSON Service Account' : 'Upload Service Account JSON File'}
                    </label>
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const text = await file.text();
                        setSaJsonText(text);
                      }}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 file:mr-3 file:rounded file:border-0 file:bg-[var(--bg-subtle)] file:px-2.5 file:py-1"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">
                      {isId ? 'Label Email CDN (Opsional)' : 'CDN Email Label (Optional)'}
                    </label>
                    <input
                      type="email"
                      placeholder="cdn-storage@yourstudio.iam.gserviceaccount.com"
                      value={saEmailHint}
                      onChange={(e) => setSaEmailHint(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                    />
                  </div>
                </div>
                <textarea
                  rows={3}
                  required
                  placeholder='{"type":"service_account","project_id":"...","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                  value={saJsonText}
                  onChange={(e) => setSaJsonText(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono-tabular text-[11px]"
                />
                <button
                  type="submit"
                  disabled={savingVault}
                  className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                >
                  {savingVault
                    ? 'Encrypting...'
                    : isId
                      ? 'Simpan & Enkripsi Service Account Permanen'
                      : 'Encrypt & Save Permanent Service Account'}
                </button>
              </form>
            )}

            {vaultLinkTab === 'oauth_refresh_token' && (
              <form onSubmit={handleSaveRefreshTokenVault} className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <input
                    type="email"
                    required
                    placeholder="Linked Drive Email (e.g. cdnsaya@gmail.com)"
                    value={oauthCdnEmail}
                    onChange={(e) => setOauthCdnEmail(e.target.value)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Google OAuth Client ID"
                    value={oauthClientId}
                    onChange={(e) => setOauthClientId(e.target.value)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Google OAuth Client Secret"
                    value={oauthClientSecret}
                    onChange={(e) => setOauthClientSecret(e.target.value)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Offline Refresh Token (1//0...)"
                    value={oauthRefreshToken}
                    onChange={(e) => setOauthRefreshToken(e.target.value)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingVault}
                  className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                >
                  {savingVault
                    ? 'Saving...'
                    : isId
                      ? 'Simpan & Enkripsi Refresh Token Permanen'
                      : 'Encrypt & Save Permanent Refresh Token'}
                </button>
              </form>
            )}

            {vaultLinkTab === 'isolated_oauth_token' && (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
                <p className="text-[var(--text-muted)] max-w-xl leading-relaxed">
                  {isId
                    ? 'Membuka jendela pemilihan akun Google terisolasi khusus untuk CDN Drive (lensastudio-cdn-auth). Login akun cdnsaya@gmail.com di sini tidak akan mengganggu atau me-logout akun SSO akunsaya@gmail.com.'
                    : 'Opens an isolated Google account picker dedicated strictly to Drive CDN (lensastudio-cdn-auth). Signing into cdnsaya@gmail.com here will never alter or sign out your primary Google SSO identity.'}
                </p>
                <button
                  type="button"
                  onClick={handleLinkIsolatedCdnAccount}
                  disabled={savingVault}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>
                    {savingVault
                      ? 'Authorizing CDN...'
                      : isId
                        ? 'Login Akun Google Khusus CDN'
                        : 'Authorize Isolated CDN Google Account'}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ==================== SECTION A (ADMIN ONLY): GOOGLE DRIVE BACKUP (SEPARATED) ==================== */}
      {mode === 'admin' && (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
                <Lock className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>
                  {isId
                    ? 'Konfigurasi Google Drive Backup (Terpisah · Khusus File App)'
                    : 'Google Drive Backup Configuration (Isolated · App-Scoped Only)'}
                </span>
              </div>
              <p className="text-[var(--text-muted)]">
                {isId
                  ? 'Hanya mengakses file backup yang dibuat oleh LensaStudio (drive.file & appDataFolder). Tidak membaca file pribadi lain di Drive.'
                  : 'Accesses only backup snapshots created by LensaStudio (drive.file & appDataFolder). Never reads unrelated Drive files.'}
              </p>
            </div>

            <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={backupConfig.enabled}
                onChange={(e) => {
                  const next = { ...backupConfig, enabled: e.target.checked };
                  setBackupConfig(next);
                }}
              />
              <span>{isId ? 'Aktifkan Drive Backup' : 'Enable Drive Backup'}</span>
            </label>
          </div>

          {/* 2-Option Backend Switch: Private Hidden (WhatsApp-style appDataFolder) vs Open My Drive */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[var(--text-primary)]">
                {isId
                  ? 'Opsi Visibilitas Backup (Switch Backend)'
                  : 'Backup Visibility Option (Backend Mode Switch)'}
              </span>
              <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                isPrivateAppDataBackup = {String(backupConfig.isPrivateAppDataBackup)} · space:{' '}
                {backupConfig.isPrivateAppDataBackup ? 'appDataFolder' : 'drive'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleSwitchBackupVisibility(true)}
                className={`text-left p-4 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                  backupConfig.isPrivateAppDataBackup
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/10'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>1. Private Backup (Hidden appDataFolder)</span>
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    {backupConfig.isPrivateAppDataBackup ? 'Active' : 'Select'}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {isId
                    ? 'Tersembunyi seperti backup WhatsApp — tidak dapat di-browse di My Drive. Hanya LensaStudio yang bisa membaca & memulihkan snapshot ini.'
                    : 'Hidden like WhatsApp backup — cannot be browsed in My Drive. Only LensaStudio can list, download, or restore these snapshots.'}
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleSwitchBackupVisibility(false)}
                className={`text-left p-4 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                  !backupConfig.isPrivateAppDataBackup
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/10'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <Eye className="w-3.5 h-3.5" />
                    <span>2. Open Backup (Visible in My Drive)</span>
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    {!backupConfig.isPrivateAppDataBackup ? 'Active' : 'Select'}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {isId
                    ? 'Tersimpan di folder khusus pada My Drive agar dapat dilihat pemilik akun, tetap terisolasi dengan izin drive.file hanya untuk file konfigurasi aplikasi.'
                    : 'Stored inside a dedicated folder visible in My Drive while keeping strict drive.file isolation limited to app-created files.'}
                </p>
              </button>
            </div>
          </div>

          {/* Open Folder Name & Save Config */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <div className="md:col-span-2">
              <label className="block text-[var(--text-muted)] mb-1">
                {isId
                  ? 'Nama Folder Backup (Digunakan saat opsi Open aktif)'
                  : 'Open Backup Folder Name (Used when Open mode is active)'}
              </label>
              <input
                type="text"
                value={backupConfig.openFolderName}
                onChange={(e) =>
                  setBackupConfig({ ...backupConfig, openFolderName: e.target.value })
                }
                disabled={backupConfig.isPrivateAppDataBackup}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular disabled:opacity-50"
              />
            </div>
            <button
              type="button"
              onClick={() =>
                persistDriveConfig(
                  {
                    googleDriveBackup: backupConfig,
                    isPrivateAppDataBackup: backupConfig.isPrivateAppDataBackup,
                  },
                  isId ? 'Konfigurasi Google Drive Backup disimpan.' : 'Google Drive Backup settings saved.'
                )
              }
              className="px-4 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] font-semibold cursor-pointer whitespace-nowrap"
            >
              {isId ? 'Simpan Config Backup' : 'Save Backup Config'}
            </button>
          </div>

          {/* Backup Execution & Snapshots Table */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border-hairline)]">
            <div className="text-[var(--text-muted)] font-mono-tabular">
              {backupConfig.lastBackupAt
                ? `Last snapshot: ${new Date(backupConfig.lastBackupAt).toLocaleString()}`
                : isId
                  ? 'Belum ada riwayat backup di sesi ini'
                  : 'No backup snapshot recorded yet'}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadBackupFiles}
                disabled={!workspaceReady || loadingBackups}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingBackups ? 'animate-spin' : ''}`} />
                <span>{isId ? 'Muat Daftar' : 'Refresh'}</span>
              </button>
              <button
                type="button"
                onClick={handleTriggerBackup}
                disabled={!workspaceReady || !backupConfig.enabled}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer disabled:opacity-50"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                <span>{isId ? 'Jalankan Backup JSON Sekarang' : 'Run Full JSON Backup'}</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                <tr>
                  <th className="px-3 py-2.5">Snapshot File</th>
                  <th className="px-3 py-2.5">Space</th>
                  <th className="px-3 py-2.5 text-right">Size</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {backupFiles.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-[var(--text-muted)]">
                      {workspaceReady
                        ? isId
                          ? `Belum ada snapshot pada mode ${backupConfig.isPrivateAppDataBackup ? 'Private (appDataFolder)' : 'Open (My Drive)'}.`
                          : `No snapshots found in ${backupConfig.isPrivateAppDataBackup ? 'Private (appDataFolder)' : 'Open (My Drive)'} space.`
                        : isId
                          ? 'Hubungkan Google Drive di atas untuk melihat daftar snapshot.'
                          : 'Sign in with Google above to browse app-managed backup snapshots.'}
                    </td>
                  </tr>
                ) : (
                  backupFiles.map((f) => (
                    <tr key={f.id}>
                      <td className="px-3 py-2.5">
                        <div className="font-mono-tabular font-medium text-[var(--text-primary)]">
                          {f.name}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                          {new Date(f.createdTime).toLocaleString()}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono-tabular text-[var(--text-muted)]">
                        {f.space === 'appDataFolder' ? 'Private (appDataFolder)' : 'Open (My Drive)'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-tabular">
                        {formatBytes(f.size)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {f.webViewLink && (
                            <a
                              href={f.webViewLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              title="Open in Drive"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDownloadBackup(f)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>JSON</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRestoreBackup(f)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Restore</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFile(f, 'backup')}
                            className="p-1 text-red-600 hover:bg-red-500/10 rounded cursor-pointer"
                            title="Delete backup"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== SECTION B (ADMIN + PHOTOGRAPHER): GOOGLE DRIVE CDN (SEPARATED) ==================== */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
              <Globe className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {mode === 'admin'
                  ? isId
                    ? 'Konfigurasi Google Drive CDN (Terpisah · Auto-Share Publik For Everyone)'
                    : 'Google Drive CDN Configuration (Isolated · Auto Public Sharing)'
                  : isId
                    ? `Google Drive CDN Studio (${selectedMerchant?.studioName || 'Merchant'})`
                    : `Studio Google Drive CDN Uploader (${selectedMerchant?.studioName || 'Merchant'})`}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              {isId
                ? 'Setiap file yang diunggah ke Drive CDN otomatis disetel izin akses publik ("Anyone with the link · Reader") untuk pengiriman gambar & galeri.'
                : 'Every uploaded CDN file automatically grants public reader permission ("Anyone with the link") for instant gallery & web CDN delivery.'}
            </p>
          </div>

          {mode === 'admin' && (
            <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={cdnConfig.enabled}
                onChange={(e) => setCdnConfig({ ...cdnConfig, enabled: e.target.checked })}
              />
              <span>{isId ? 'Aktifkan Drive CDN' : 'Enable Drive CDN'}</span>
            </label>
          )}
        </div>

        {/* Admin Separated CDN Folder & Auto-Share Settings */}
        {mode === 'admin' && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label className="block text-[var(--text-muted)] mb-1">
                {isId ? 'Folder Google Drive CDN (Terpisah dari Backup)' : 'Drive CDN Folder Name'}
              </label>
              <input
                type="text"
                value={cdnConfig.folderName}
                onChange={(e) => setCdnConfig({ ...cdnConfig, folderName: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
            <div className="md:col-span-5">
              <label className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cdnConfig.autoShareEveryone}
                  onChange={(e) =>
                    setCdnConfig({ ...cdnConfig, autoShareEveryone: e.target.checked })
                  }
                />
                <span>
                  {isId
                    ? 'Otomatis share setiap file untuk semua orang (For Everyone)'
                    : 'Auto-share every CDN file for everyone (Anyone · Reader)'}
                </span>
              </label>
            </div>
            <div className="md:col-span-3">
              <button
                type="button"
                onClick={() =>
                  persistDriveConfig(
                    { googleDriveCdn: cdnConfig },
                    isId ? 'Konfigurasi Google Drive CDN disimpan.' : 'Google Drive CDN settings saved.'
                  )
                }
                className="w-full px-4 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] font-semibold cursor-pointer"
              >
                {isId ? 'Simpan Config CDN' : 'Save CDN Config'}
              </button>
            </div>
          </div>
        )}

        {/* CDN Media Upload Controls (Available in Both Admin & Photographer Studio) */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end pt-2 border-t border-[var(--border-hairline)]">
          <div className={mode === 'photographer' ? 'md:col-span-4' : 'md:col-span-8'}>
            <label className="block text-[var(--text-muted)] mb-1">
              {isId ? 'Pilih File Foto / Asset untuk Drive CDN' : 'Select Media Asset for Drive CDN'}
            </label>
            <input
              type="file"
              accept="image/*,application/pdf"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs file:mr-3 file:rounded file:border-0 file:bg-[var(--bg-subtle)] file:px-2.5 file:py-1 file:text-xs"
            />
          </div>

          {mode === 'photographer' && (
            <>
              <div className="md:col-span-3">
                <label className="block text-[var(--text-muted)] mb-1">
                  {isId ? 'Lampirkan ke Order (Opsional)' : 'Attach to Booking (Optional)'}
                </label>
                <select
                  value={targetBookingId}
                  onChange={(e) => setTargetBookingId(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  <option value="">{isId ? '— Tanpa Order —' : '— Standalone CDN —'}</option>
                  {merchantBookings.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.bookingCode} · {b.customerName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[var(--text-muted)] mb-1">
                  {isId ? 'Judul Portofolio (Opsional)' : 'Portfolio Title (Optional)'}
                </label>
                <input
                  type="text"
                  placeholder="e.g. Dusk Courtyard"
                  value={portfolioTitle}
                  onChange={(e) => setPortfolioTitle(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                />
              </div>
            </>
          )}

          <div className={mode === 'photographer' ? 'md:col-span-3' : 'md:col-span-4'}>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleUploadCdnFile}
                disabled={!cdnReady || !cdnConfig.enabled || !selectedFile}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>{isId ? 'Unggah ke CDN' : 'Upload to CDN'}</span>
              </button>
              <button
                type="button"
                onClick={loadCdnFiles}
                disabled={!cdnReady || loadingCdn}
                className="px-3 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
                title="Refresh CDN Assets"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingCdn ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>

        {/* CDN Assets Table */}
        <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
              <tr>
                <th className="px-3 py-2.5">Asset Name</th>
                <th className="px-3 py-2.5">Sharing Scope</th>
                <th className="px-3 py-2.5 text-right">Size</th>
                <th className="px-3 py-2.5 text-right">CDN URL & Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {cdnFiles.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-center text-[var(--text-muted)]">
                    {workspaceReady
                      ? isId
                        ? `Belum ada file di folder CDN "${cdnConfig.folderName}".`
                        : `No CDN assets uploaded yet in "${cdnConfig.folderName}".`
                      : isId
                        ? 'Hubungkan Google Drive untuk mengunggah dan mengelola link CDN publik.'
                        : 'Connect Google Drive to upload media and generate public CDN URLs.'}
                  </td>
                </tr>
              ) : (
                cdnFiles.map((f) => (
                  <tr key={f.id}>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-[var(--text-primary)]">{f.name}</div>
                      <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        {f.mimeType} · {new Date(f.createdTime).toLocaleDateString()}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono-tabular text-[var(--text-muted)]">
                      {f.sharedForEveryone ? 'Public · Anyone (Reader)' : 'Restricted'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono-tabular">
                      {formatBytes(f.size)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        {f.directCdnUrl && (
                          <button
                            type="button"
                            onClick={() => handleCopy(f.id, f.directCdnUrl!)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            {copiedId === f.id ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedId === f.id ? 'Copied' : 'Copy CDN URL'}</span>
                          </button>
                        )}
                        {f.webViewLink && (
                          <a
                            href={f.webViewLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)]"
                          >
                            <FolderOpen className="w-3 h-3" />
                            <span>Drive</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteFile(f, 'cdn')}
                          className="p-1 text-red-600 hover:bg-red-500/10 rounded cursor-pointer"
                          title="Delete CDN asset"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
