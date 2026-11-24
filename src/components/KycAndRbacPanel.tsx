import React from 'react';
import {
  AppLanguage,
  BlogCommentPolicy,
  KycProviderId,
  KycSubmission,
  Merchant,
  PlatformSettings,
  StaffDepartment,
  UserProfile,
  UserRole,
} from '../types/platform.ts';
import {
  ALL_STAFF_DEPARTMENTS,
  ALL_USER_ROLES,
  DEPARTMENT_META,
  ROLE_META,
  getRoleCapabilities,
} from '../lib/rbac.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import type { StorageObjectRecord } from '../lib/runtime-config.ts';
import {
  Check,
  Download,
  Eye,
  FileText,
  Fingerprint,
  Lock,
  MessageSquare,
  Shield,
  Upload,
  UserCheck,
  Webhook,
  X,
} from 'lucide-react';

interface KycAttachmentSummary {
  key: string;
  driver: string;
  filename: string;
  contentType: string;
  size: number;
  url?: string;
}

function readKycFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read KYC document file'));
    reader.readAsDataURL(file);
  });
}

function parseKycAttachment(rawJson?: string): KycAttachmentSummary | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed?.attachment && typeof parsed.attachment.key === 'string') {
      return parsed.attachment as KycAttachmentSummary;
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

interface KycProviderMeta {
  id: KycProviderId;
  name: string;
  region: string;
  capabilities: string[];
  apiEndpoint: string;
  webhookHeader: string;
  envSecretNames: string[];
  configured: boolean;
}

interface KycAndRbacPanelProps {
  language: AppLanguage;
  user: UserProfile | null;
  usersList: UserProfile[];
  merchants: Merchant[];
  platformSettings: PlatformSettings;
  kycSubmissions: KycSubmission[];
  onRefreshData: () => Promise<void>;
  onUserRoleUpdated: (updatedUser: UserProfile) => void;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

export const KycAndRbacPanel: React.FC<KycAndRbacPanelProps> = ({
  language,
  user,
  usersList,
  merchants,
  platformSettings,
  kycSubmissions,
  onRefreshData,
  onUserRoleUpdated,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [providers, setProviders] = React.useState<KycProviderMeta[]>([]);
  const [defaultKycProvider, setDefaultKycProvider] = React.useState<KycProviderId>('verihubs');
  const [requireMerchantKyc, setRequireMerchantKyc] = React.useState(true);
  const [kycOverrides, setKycOverrides] = React.useState<Record<string, KycProviderId>>({});

  const [defaultCommentPolicy, setDefaultCommentPolicy] =
    React.useState<BlogCommentPolicy>('instant_publish');
  const [commentOverrides, setCommentOverrides] = React.useState<
    Record<string, BlogCommentPolicy>
  >({});

  // User/Merchant Override Editor
  const [overrideMerchantId, setOverrideMerchantId] = React.useState<number>(merchants[0]?.id || 1);

  // e-KYC Submission Form
  const [kycProvider, setKycProvider] = React.useState<KycProviderId>('verihubs');
  const [kycDocType, setKycDocType] = React.useState<'ktp' | 'passport' | 'sim' | 'npwp'>('ktp');
  const [kycFullName, setKycFullName] = React.useState(user?.fullName || '');
  const [kycIdNumber, setKycIdNumber] = React.useState('');
  const [kycDob, setKycDob] = React.useState('1995-05-15');
  const [kycMerchantId, setKycMerchantId] = React.useState<string>('');
  const [kycAttachmentFile, setKycAttachmentFile] = React.useState<File | null>(null);
  const kycFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [submittingKyc, setSubmittingKyc] = React.useState(false);
  const [loadingAttachmentId, setLoadingAttachmentId] = React.useState<number | null>(null);
  const [attachmentPreview, setAttachmentPreview] = React.useState<{
    filename: string;
    contentType: string;
    url: string;
  } | null>(null);

  React.useEffect(() => {
    return () => {
      if (attachmentPreview?.url) {
        URL.revokeObjectURL(attachmentPreview.url);
      }
    };
  }, [attachmentPreview]);

  const caps = getRoleCapabilities(user?.role || 'public', user?.staffDepartment || '');

  React.useEffect(() => {
    fetch('/api/kyc/providers')
      .then((r) => safeParseJsonResponse<{ providers?: KycProviderMeta[] }>(r))
      .then(({ data }) => {
        if (Array.isArray(data?.providers)) setProviders(data.providers);
      })
      .catch(() => {});
  }, []);

  React.useEffect(() => {
    try {
      const k = JSON.parse(platformSettings.kycConfigJson || '{}');
      setDefaultKycProvider(k.defaultProvider || 'verihubs');
      setKycProvider(k.defaultProvider || 'verihubs');
      setRequireMerchantKyc(typeof k.requireMerchantKyc === 'boolean' ? k.requireMerchantKyc : true);
      setKycOverrides(k.tenantOverrides || {});
    } catch {
      // keep defaults
    }
    try {
      const b = JSON.parse(platformSettings.blogConfigJson || '{}');
      setDefaultCommentPolicy(b.defaultCommentPolicy || 'instant_publish');
      setCommentOverrides(b.tenantOverrides || {});
    } catch {
      // keep defaults
    }
  }, [platformSettings.kycConfigJson, platformSettings.blogConfigJson]);

  React.useEffect(() => {
    if (user?.fullName && !kycFullName) setKycFullName(user.fullName);
  }, [user, kycFullName]);

  const requireToken = async (): Promise<string> => {
    const token = await getFirebaseIdToken();
    if (!token) {
      throw new Error(
        language === 'id'
          ? 'Silakan login Google SSO terlebih dahulu.'
          : 'Google SSO sign-in is required.'
      );
    }
    return token;
  };

  const handleSaveKycGovernance = async (payload: Record<string, unknown>, label: string) => {
    try {
      const token = await requireToken();
      const res = await fetch('/api/governance/kyc', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to save KYC governance');
      onNotifyOk(label);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const handleSaveBlogGovernance = async (payload: Record<string, unknown>, label: string) => {
    try {
      const token = await requireToken();
      const res = await fetch('/api/governance/blog', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to save blog comment governance');
      onNotifyOk(label);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const handleSubmitKyc = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingKyc(true);
    try {
      const token = await requireToken();
      let uploadedAttachment: KycAttachmentSummary | undefined;

      if (kycAttachmentFile) {
        if (kycAttachmentFile.size > 10 * 1024 * 1024) {
          throw new Error(
            language === 'id'
              ? 'Ukuran file dokumen e-KYC maksimal 10 MB.'
              : 'e-KYC document attachment must be 10 MB or smaller.'
          );
        }
        const contentBase64 = await readKycFileAsBase64(kycAttachmentFile);
        const uploadRes = await fetch('/api/storage/upload', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fileName: kycAttachmentFile.name,
            mimeType: kycAttachmentFile.type || 'application/octet-stream',
            contentBase64,
            scope: 'kyc_attachment',
            visibility: 'private',
            merchantId: kycMerchantId ? Number(kycMerchantId) : null,
          }),
        });
        const { data: uploadData, errorMessage: uploadErr } = await safeParseJsonResponse<{
          file?: StorageObjectRecord;
        }>(uploadRes);
        if (!uploadRes.ok || !uploadData?.file) {
          throw new Error(uploadErr || 'Private e-KYC attachment upload failed');
        }
        uploadedAttachment = {
          key: uploadData.file.key,
          driver: uploadData.file.driver,
          filename: uploadData.file.filename,
          contentType: uploadData.file.contentType,
          size: uploadData.file.size,
        };
      }

      const res = await fetch('/api/kyc/submit', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          provider: kycProvider,
          documentType: kycDocType,
          fullName: kycFullName,
          idNumber: kycIdNumber,
          dateOfBirth: kycDob,
          merchantId: kycMerchantId ? Number(kycMerchantId) : null,
          attachment: uploadedAttachment,
        }),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'e-KYC submission failed');
      setKycIdNumber('');
      setKycAttachmentFile(null);
      if (kycFileInputRef.current) kycFileInputRef.current.value = '';
      onNotifyOk(
        `e-KYC submitted via ${kycProvider.toUpperCase()} · Applicant ID: ${json.submission?.applicantId}`
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setSubmittingKyc(false);
    }
  };

  const handleViewAttachment = async (sub: KycSubmission, attachment: KycAttachmentSummary) => {
    setLoadingAttachmentId(sub.id);
    try {
      const token = await requireToken();
      const res = await fetch(`/api/kyc/${sub.id}/attachment`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const { errorMessage } = await safeParseJsonResponse(res);
        throw new Error(errorMessage || 'Unable to load private KYC attachment');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setAttachmentPreview((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return {
          filename: attachment.filename || `kyc-${sub.applicantId}`,
          contentType: res.headers.get('Content-Type') || attachment.contentType || 'application/octet-stream',
          url,
        };
      });
    } catch (err: any) {
      onNotifyErr(err?.message || 'Failed to inspect KYC document');
    } finally {
      setLoadingAttachmentId(null);
    }
  };

  const handleReviewKyc = async (id: number, status: 'verified' | 'rejected') => {
    try {
      const token = await requireToken();
      const res = await fetch(`/api/kyc/${id}/review`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status }),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'KYC review update failed');
      onNotifyOk(`KYC submission #${id} marked ${status.toUpperCase()}.`);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const handleSimulateWebhook = async (sub: KycSubmission) => {
    try {
      const res = await fetch(`/api/webhooks/kyc/${sub.provider}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          applicantId: sub.applicantId,
          status: 'verified',
          providerEvent: `${sub.provider}.verification.completed`,
        }),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Webhook delivery failed');
      onNotifyOk(`Webhook callback processed for ${sub.applicantId} -> verified.`);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const handleUserRbacUpdate = async (
    targetUid: string,
    role: UserRole,
    staffDepartment: StaffDepartment,
    assignedMerchantId: number | null
  ) => {
    try {
      const token = await requireToken();
      const res = await fetch(`/api/users/${targetUid}/role`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ role, staffDepartment, assignedMerchantId }),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to update RBAC user assignment');
      onUserRoleUpdated(json.user);
      onNotifyOk(`RBAC updated for ${json.user.email} -> ${role}${staffDepartment ? `/${staffDepartment}` : ''}`);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  return (
    <div className="space-y-8 text-xs">
      {attachmentPreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
              <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
                <Lock className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>{attachmentPreview.filename}</span>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={attachmentPreview.url}
                  download={attachmentPreview.filename}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] text-xs font-medium"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </a>
                <button
                  type="button"
                  onClick={() => setAttachmentPreview(null)}
                  className="p-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  aria-label="Close KYC Attachment Preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="max-h-[70vh] overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2 flex items-center justify-center">
              {attachmentPreview.contentType.startsWith('image/') ? (
                <img
                  src={attachmentPreview.url}
                  alt={attachmentPreview.filename}
                  className="max-h-[64vh] w-auto object-contain rounded"
                />
              ) : attachmentPreview.contentType === 'application/pdf' ? (
                <iframe
                  src={attachmentPreview.url}
                  title={attachmentPreview.filename}
                  className="w-full h-[60vh] rounded border-0"
                />
              ) : (
                <div className="py-10 text-center space-y-2 text-[var(--text-muted)]">
                  <FileText className="w-8 h-8 mx-auto opacity-70" />
                  <p>{attachmentPreview.contentType}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 1. SUPER ADMIN & BUSINESS ADMIN GOVERNANCE (EXTERNAL KYC + BLOG COMMENT POLICIES) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Multi-Platform External KYC Provider Configuration */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
            <div className="flex items-center gap-2 font-display text-sm font-semibold">
              <Fingerprint className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>External KYC API Governance (Super Admin + Tenant Override)</span>
            </div>
            <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
              Webhook: /api/webhooks/kyc/:provider
            </span>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                Server Default KYC Provider (Super Admin)
              </label>
              <div className="flex gap-2">
                <select
                  value={defaultKycProvider}
                  onChange={(e) => setDefaultKycProvider(e.target.value as KycProviderId)}
                  className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {p.configured ? 'LIVE CREDENTIALS READY' : 'SANDBOX ADAPTER'}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    handleSaveKycGovernance(
                      { defaultProvider: defaultKycProvider, requireMerchantKyc },
                      `Global KYC default set to ${defaultKycProvider.toUpperCase()}.`
                    )
                  }
                  className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                >
                  Save Default
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={requireMerchantKyc}
                onChange={(e) => setRequireMerchantKyc(e.target.checked)}
              />
              <span>Require verified merchant e-KYC before activating live payouts</span>
            </label>

            {/* Per-Business / Tenant Override */}
            <div className="border-t border-[var(--border-hairline)] pt-3 space-y-2">
              <div className="font-medium text-[var(--text-primary)]">
                Business Admin Per-Tenant KYC Override
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={overrideMerchantId}
                  onChange={(e) => setOverrideMerchantId(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  {merchants.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.studioName}
                    </option>
                  ))}
                </select>
                <select
                  value={kycOverrides[String(overrideMerchantId)] || 'inherit_default'}
                  onChange={(e) =>
                    handleSaveKycGovernance(
                      {
                        merchantId: overrideMerchantId,
                        tenantProvider: e.target.value,
                      },
                      `Tenant #${overrideMerchantId} KYC override updated.`
                    )
                  }
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  <option value="inherit_default">
                    Inherit Server Default ({defaultKycProvider})
                  </option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      Override: {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Supported Provider Credentials Readiness Table */}
            <div className="border-t border-[var(--border-hairline)] pt-3 space-y-1.5 font-mono-tabular text-[11px]">
              {providers.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-primary)]">{p.name}</span>
                  <span
                    className={
                      p.configured
                        ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        : 'text-[var(--text-muted)]'
                    }
                  >
                    {p.configured
                      ? 'ENV LIVE'
                      : `SANDBOX (${(Array.isArray(p.envSecretNames) ? p.envSecretNames : ['SERVER_ENV']).join(' + ')})`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Blog & News 3-Mode Comment Policy Governance */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
          <div className="flex items-center gap-2 font-display text-sm font-semibold border-b border-[var(--border-hairline)] pb-3">
            <MessageSquare className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>Blog & News Public Comment Governance (3 Modes)</span>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                Platform Default Comment Policy (Super Admin)
              </label>
              <div className="flex gap-2">
                <select
                  value={defaultCommentPolicy}
                  onChange={(e) => setDefaultCommentPolicy(e.target.value as BlogCommentPolicy)}
                  className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  <option value="instant_publish">
                    1. Instant Publish with Admin/Staff Moderation
                  </option>
                  <option value="approval_required">
                    2. Require Staff / Admin Approval Before Showing
                  </option>
                  <option value="sso_required">
                    3. Require Google SSO Login to Post Comments
                  </option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    handleSaveBlogGovernance(
                      { defaultCommentPolicy },
                      `Global blog comment policy updated -> ${defaultCommentPolicy}.`
                    )
                  }
                  className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                >
                  Save Default
                </button>
              </div>
            </div>

            <div className="border-t border-[var(--border-hairline)] pt-3 space-y-2">
              <div className="font-medium text-[var(--text-primary)]">
                Business Admin Per-Studio Comment Policy Override
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={overrideMerchantId}
                  onChange={(e) => setOverrideMerchantId(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  {merchants.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.studioName}
                    </option>
                  ))}
                </select>
                <select
                  value={commentOverrides[String(overrideMerchantId)] || 'inherit_default'}
                  onChange={(e) =>
                    handleSaveBlogGovernance(
                      {
                        merchantId: overrideMerchantId,
                        tenantPolicy: e.target.value,
                      },
                      `Studio #${overrideMerchantId} comment policy override updated.`
                    )
                  }
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  <option value="inherit_default">
                    Inherit Default ({defaultCommentPolicy})
                  </option>
                  <option value="instant_publish">Instant Publish + Moderation</option>
                  <option value="approval_required">Require Approval Queue</option>
                  <option value="sso_required">Require Google SSO</option>
                </select>
              </div>
            </div>

            <div className="border-t border-[var(--border-hairline)] pt-3 space-y-1 text-[11px] text-[var(--text-muted)]">
              <p>
                • <strong>Instant Publish</strong>: Public users post immediately; Admins & Moderator Staff can delete/reject anytime.
              </p>
              <p>
                • <strong>Approval Required</strong>: New comments stay hidden (<code>pending</code>) until Admin or Staff Moderator approves.
              </p>
              <p>
                • <strong>Google SSO Required</strong>: Unauthenticated readers see a Google Sign-In prompt before commenting.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 2. EXTERNAL KYC SUBMISSION & REVIEW QUEUE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleSubmitKyc}
          className="lg:col-span-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-3.5"
        >
          <div className="flex items-center gap-2 font-display text-sm font-semibold border-b border-[var(--border-hairline)] pb-3">
            <UserCheck className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>Submit External e-KYC Verification</span>
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">KYC Platform Adapter</label>
            <select
              value={kycProvider}
              onChange={(e) => setKycProvider(e.target.value as KycProviderId)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="verihubs">Verihubs e-KYC Indonesia</option>
              <option value="vida">VIDA OJK/Dukcapil PSrE</option>
              <option value="sumsub">Sumsub Global KYC / KYB</option>
              <option value="stripe_identity">Stripe Identity</option>
              <option value="persona">Persona Identity</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Document</label>
              <select
                value={kycDocType}
                onChange={(e) => setKycDocType(e.target.value as any)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
              >
                <option value="ktp">KTP (NIK)</option>
                <option value="passport">Passport</option>
                <option value="sim">SIM</option>
                <option value="npwp">NPWP Business</option>
              </select>
            </div>
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Birth Date</label>
              <input
                type="date"
                value={kycDob}
                onChange={(e) => setKycDob(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">Full Legal Name (Per ID)</label>
            <input
              type="text"
              required
              value={kycFullName}
              onChange={(e) => setKycFullName(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            />
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">ID / NIK Number</label>
            <input
              type="text"
              required
              placeholder="3171040101950001"
              value={kycIdNumber}
              onChange={(e) => setKycIdNumber(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
            />
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">Merchant / Personal Scope</label>
            <select
              value={kycMerchantId}
              onChange={(e) => setKycMerchantId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="">Personal Account KYC</option>
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  Business KYB: {m.studioName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">
              {language === 'id'
                ? 'Lampiran Dokumen / Foto ID Privat (Opsional · Maks 10MB)'
                : 'Private ID / Selfie Document Attachment (Optional · Max 10MB)'}
            </label>
            <div className="space-y-1.5">
              <input
                ref={kycFileInputRef}
                type="file"
                accept="image/*,.pdf"
                onChange={(e) => setKycAttachmentFile(e.target.files?.[0] || null)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs file:mr-3 file:rounded file:border-0 file:bg-[var(--bg-subtle)] file:px-2.5 file:py-1 file:text-xs"
              />
              {kycAttachmentFile && (
                <div className="flex items-center gap-1.5 text-[11px] font-mono-tabular text-[var(--text-muted)]">
                  <Lock className="w-3 h-3 text-emerald-600" />
                  <span>
                    {kycAttachmentFile.name} ({Math.max(1, Math.round(kycAttachmentFile.size / 1024))} KB) · Private RBAC Storage
                  </span>
                </div>
              )}
            </div>
          </div>

          <button
            type="submit"
            disabled={submittingKyc}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer disabled:opacity-50"
          >
            {kycAttachmentFile && <Upload className="w-3.5 h-3.5" />}
            <span>{submittingKyc ? 'Uploading & Dispatching e-KYC...' : 'Verify Identity Now'}</span>
          </button>
        </form>

        <div className="lg:col-span-8 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
            <div className="font-display text-sm font-semibold">
              KYC Verification Sessions & Webhook Ledger
            </div>
            <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
              {kycSubmissions.length} submissions
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                <tr>
                  <th className="px-4 py-3">Applicant & Doc</th>
                  <th className="px-4 py-3">Provider</th>
                  <th className="px-4 py-3">Status / Risk</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {kycSubmissions.map((sub) => {
                  const attachment = parseKycAttachment(sub.checksSummaryJson);
                  return (
                  <tr key={sub.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[var(--text-primary)]">{sub.fullName}</div>
                      <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        {sub.applicantId} · {String(sub.documentType || 'ktp').toUpperCase()} {sub.maskedIdNumber}
                      </div>
                      {attachment && (
                        <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-emerald-700 dark:text-emerald-400">
                          <Lock className="w-3 h-3" />
                          <span>
                            {attachment.filename} ({String(attachment.driver || 'private').toUpperCase()})
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono-tabular">
                      <div>{sub.provider}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">{sub.submissionMode}</div>
                    </td>
                    <td className="px-4 py-3 font-mono-tabular">
                      <div
                        className={`font-semibold uppercase ${
                          sub.status === 'verified'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : sub.status === 'rejected'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {sub.status}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        Risk Score: {sub.riskScore}/100
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {attachment && (
                          <button
                            type="button"
                            onClick={() => handleViewAttachment(sub, attachment)}
                            disabled={loadingAttachmentId === sub.id}
                            title="View Private KYC Attachment"
                            className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
                          >
                            <Eye className="w-3 h-3" />
                            <span>{loadingAttachmentId === sub.id ? '...' : 'View Doc'}</span>
                          </button>
                        )}
                        {sub.status !== 'verified' && (
                          <button
                            type="button"
                            onClick={() => handleSimulateWebhook(sub)}
                            title="Test Webhook Callback"
                            className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <Webhook className="w-3 h-3" />
                            <span>Webhook OK</span>
                          </button>
                        )}
                        {caps.canReviewKyc && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleReviewKyc(sub.id, 'verified')}
                              className="p-1.5 rounded border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleReviewKyc(sub.id, 'rejected')}
                              className="p-1.5 rounded border border-red-500/40 text-red-700 dark:text-red-300 hover:bg-red-500/10 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* 3. EXPANDED 7-TIER RBAC DIRECTORY & PERMISSION MATRIX */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-display text-sm font-semibold">
            <Shield className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>7-Tier RBAC Hierarchy & Staff Department Assignment</span>
          </div>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            Super Admin → Admin → Merchant → Photographer → Staff/Crew → Customer → Public
          </span>
        </div>

        {/* Role Scope Overview Table */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-5 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40">
          {ALL_USER_ROLES.map((r) => (
            <div
              key={r}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 space-y-1"
            >
              <div className="font-mono-tabular text-[11px] font-semibold text-[var(--text-primary)] uppercase">
                {r}
              </div>
              <div className="font-medium text-[var(--text-primary)]">
                {language === 'id' ? ROLE_META[r]?.labelId || r : ROLE_META[r]?.labelEn || r}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                {language === 'id' ? ROLE_META[r]?.scopeId || '' : ROLE_META[r]?.scopeEn || ''}
              </p>
            </div>
          ))}
        </div>

        {usersList.length === 0 ? (
          <div className="p-5 text-[var(--text-muted)] flex items-center gap-2">
            <Lock className="w-4 h-4" />
            <span>
              Sign in with Google SSO (Super Admin, Admin, or Merchant) to inspect and assign live user roles & staff departments.
            </span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                <tr>
                  <th className="px-4 py-3">User Account</th>
                  <th className="px-4 py-3">KYC / 2FA</th>
                  <th className="px-4 py-3">RBAC Role (7 Tiers)</th>
                  <th className="px-4 py-3">Staff Department Tag</th>
                  <th className="px-4 py-3">Assigned Merchant Branch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {usersList.map((u) => (
                  <tr key={u.uid}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[var(--text-primary)]">{u.fullName}</div>
                      <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
                        {u.email}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono-tabular text-[11px]">
                      <div>KYC: {u.kycStatus || 'unverified'}</div>
                      <div className="text-[var(--text-muted)]">
                        2FA: {u.twoFactorEnabled ? 'On' : 'Off'}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={u.role}
                        onChange={(e) =>
                          handleUserRbacUpdate(
                            u.uid,
                            e.target.value as UserRole,
                            (u.staffDepartment || '') as StaffDepartment,
                            u.assignedMerchantId ?? null
                          )
                        }
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                      >
                        {ALL_USER_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={u.staffDepartment || ''}
                        disabled={u.role !== 'staff'}
                        onChange={(e) =>
                          handleUserRbacUpdate(
                            u.uid,
                            u.role,
                            e.target.value as StaffDepartment,
                            u.assignedMerchantId ?? null
                          )
                        }
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 disabled:opacity-45"
                      >
                        <option value="">None</option>
                        {ALL_STAFF_DEPARTMENTS.map((dep) => (
                          <option key={dep} value={dep}>
                            {DEPARTMENT_META[dep]?.labelEn || dep}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={u.assignedMerchantId ? String(u.assignedMerchantId) : ''}
                        onChange={(e) =>
                          handleUserRbacUpdate(
                            u.uid,
                            u.role,
                            (u.staffDepartment || '') as StaffDepartment,
                            e.target.value ? Number(e.target.value) : null
                          )
                        }
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                      >
                        <option value="">All Platform / Global</option>
                        {merchants.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.studioName}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
