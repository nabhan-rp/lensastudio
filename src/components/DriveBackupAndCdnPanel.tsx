import React from 'react';
import {
  AppLanguage,
  Booking,
  DriveFileRecord,
  GoogleDriveBackupConfig,
  GoogleDriveCdnConfig,
  Merchant,
  StorageConfig,
} from '../types/platform.ts';
import {
  getFirebaseIdToken,
  getWorkspaceAccessToken,
  signInWithGoogleSSO,
} from '../lib/firebase.ts';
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
  Lock,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';

interface DriveBackupAndCdnPanelProps {
  mode: 'admin' | 'photographer';
  language: AppLanguage;
  storageConfigJson: string;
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

  React.useEffect(() => {
    setBackupConfig(initialParsed.googleDriveBackup);
    setCdnConfig(initialParsed.googleDriveCdn);
  }, [initialParsed]);

  const [workspaceReady, setWorkspaceReady] = React.useState<boolean>(() =>
    Boolean(getWorkspaceAccessToken())
  );
  const [connectingGoogle, setConnectingGoogle] = React.useState(false);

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

  const getAuthHeaders = React.useCallback(async () => {
    const idToken = await getFirebaseIdToken();
    const wsToken = getWorkspaceAccessToken();
    if (!idToken || !wsToken) {
      setWorkspaceReady(false);
      throw new Error(
        isId
          ? 'Silakan hubungkan akun Google Drive (Sign in with Google) terlebih dahulu.'
          : 'Please sign in with Google to authorize Google Drive API access.'
      );
    }
    setWorkspaceReady(true);
    return {
      Authorization: `Bearer ${idToken}`,
      'X-Workspace-Token': wsToken,
      'Content-Type': 'application/json',
    };
  }, [isId]);

  const handleGoogleConnect = async () => {
    setConnectingGoogle(true);
    try {
      const res = await signInWithGoogleSSO();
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
      setWorkspaceReady(Boolean(res.workspaceAccessToken));
      onNotifyOk(
        isId
          ? 'Akun Google Drive berhasil terhubung (drive.file + appDataFolder).'
          : 'Google Drive connected (app-managed files & private AppData).'
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err?.message || 'Google Sign-In failed');
    } finally {
      setConnectingGoogle(false);
    }
  };

  const loadBackupFiles = React.useCallback(async () => {
    if (!getWorkspaceAccessToken()) return;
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
  }, [getAuthHeaders, onNotifyErr]);

  const loadCdnFiles = React.useCallback(async () => {
    if (!getWorkspaceAccessToken()) return;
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
  }, [getAuthHeaders, onNotifyErr]);

  React.useEffect(() => {
    if (getWorkspaceAccessToken()) {
      setWorkspaceReady(true);
      if (mode === 'admin') {
        loadBackupFiles();
      }
      loadCdnFiles();
    }
  }, [mode, loadBackupFiles, loadCdnFiles]);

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

      {!workspaceReady && renderGoogleSignInPrompt()}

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
                disabled={!workspaceReady || !cdnConfig.enabled || !selectedFile}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>{isId ? 'Unggah ke CDN' : 'Upload to CDN'}</span>
              </button>
              <button
                type="button"
                onClick={loadCdnFiles}
                disabled={!workspaceReady || loadingCdn}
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
