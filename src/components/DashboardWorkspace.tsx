import React from 'react';
import {
  AppCurrency,
  AppEnvironmentMode,
  AppLanguage,
  AuditLog,
  Booking,
  EnvironmentPolicy,
  Merchant,
  NotificationLog,
  PackageItem,
  Payment,
  PlatformSettings,
  Review,
  TenancyMode,
  ThemeMode,
  UserProfile,
  UserRole,
} from '../types/platform.ts';
import { formatCurrency, TRANSLATIONS } from '../i18n/translations.ts';
import { AnalyticsCharts } from './AnalyticsCharts.tsx';
import { getFirebaseIdToken, getWorkspaceAccessToken } from '../lib/firebase.ts';
import {
  createClientGalleryFolder,
  createPhotographerTaskChecklist,
  createShootCalendarEvent,
  sendBookingGmailReceipt,
} from '../lib/workspace-client.ts';
import { THEME_PRESETS } from '../lib/theme-engine.ts';
import { DriveBackupAndCdnPanel } from './DriveBackupAndCdnPanel.tsx';
import {
  AlertTriangle,
  Calendar,
  CheckSquare,
  Database,
  Download,
  FolderPlus,
  HardDrive,
  Lock,
  Mail,
  MessageCircle,
  Palette,
  Printer,
  Shield,
  Sliders,
  Star,
} from 'lucide-react';

interface DashboardWorkspaceProps {
  language: AppLanguage;
  currency: AppCurrency;
  user: UserProfile | null;
  merchants: Merchant[];
  packages: PackageItem[];
  bookings: Booking[];
  payments: Payment[];
  reviews: Review[];
  notificationsLog: NotificationLog[];
  platformSettings: PlatformSettings;
  auditLogs: AuditLog[];
  environmentPolicy?: EnvironmentPolicy;
  onRefreshData: () => Promise<void>;
  onThemeUpdated: (mode: ThemeMode, xml: string, css: string) => void;
  onTenancyUpdated: (mode: TenancyMode, primaryMerchantId: number) => void;
}

interface WorkspaceConfirmAction {
  title: string;
  description: string;
  run: () => Promise<void>;
}

export const DashboardWorkspace: React.FC<DashboardWorkspaceProps> = ({
  language,
  currency,
  user,
  merchants,
  packages,
  bookings,
  payments,
  reviews,
  notificationsLog,
  platformSettings,
  auditLogs,
  environmentPolicy,
  onRefreshData,
  onThemeUpdated,
  onTenancyUpdated,
}) => {
  const t = TRANSLATIONS[language].dashboard;
  const [activeRoleTab, setActiveRoleTab] = React.useState<UserRole>(user?.role || 'admin');
  const [adminSubTab, setAdminSubTab] = React.useState<
    'overview' | 'reports' | 'infra' | 'theme' | 'audit'
  >('overview');

  const [selectedMerchantId, setSelectedMerchantId] = React.useState<number>(merchants[0]?.id || 1);
  const [feedbackMsg, setFeedbackMsg] = React.useState('');
  const [errorMsg, setErrorMsg] = React.useState('');

  React.useEffect(() => {
    if (merchants.length > 0 && !merchants.some((m) => m.id === selectedMerchantId)) {
      setSelectedMerchantId(merchants[0].id);
    }
  }, [merchants, selectedMerchantId]);

  // Pending confirmation dialog for Google Workspace mutations
  const [pendingWorkspaceAction, setPendingWorkspaceAction] =
    React.useState<WorkspaceConfirmAction | null>(null);
  const [executingWorkspace, setExecutingWorkspace] = React.useState(false);

  // Customer review state
  const [reviewBookingId, setReviewBookingId] = React.useState<number>(bookings[0]?.id || 1);
  const [reviewRating, setReviewRating] = React.useState<number>(5);
  const [reviewComment, setReviewComment] = React.useState('');

  // Photographer new package & portfolio form
  const [newPkgTitle, setNewPkgTitle] = React.useState('');
  const [newPkgCat, setNewPkgCat] = React.useState('Editorial');
  const [newPkgIdr, setNewPkgIdr] = React.useState(4500000);
  const [newPkgUsd, setNewPkgUsd] = React.useState(285);
  const [newPkgDesc, setNewPkgDesc] = React.useState('');

  // Admin monthly report state
  const [reportMonth, setReportMonth] = React.useState('2026-11');
  const [monthlyReport, setMonthlyReport] = React.useState<any>(null);

  // Admin RBAC users list
  const [usersList, setUsersList] = React.useState<UserProfile[]>([]);

  // Admin config JSON states
  const [smtpJson, setSmtpJson] = React.useState(() => {
    try {
      return JSON.parse(platformSettings.smtpConfigJson || '{}');
    } catch {
      return {};
    }
  });
  const [waJson, setWaJson] = React.useState(() => {
    try {
      return JSON.parse(platformSettings.whatsappConfigJson || '{}');
    } catch {
      return {};
    }
  });
  const [storageJson, setStorageJson] = React.useState(() => {
    try {
      return JSON.parse(platformSettings.storageConfigJson || '{}');
    } catch {
      return {};
    }
  });
  const [dbJson, setDbJson] = React.useState(() => {
    try {
      return JSON.parse(platformSettings.dbEndpointsJson || '{}');
    } catch {
      return {};
    }
  });

  React.useEffect(() => {
    try {
      setStorageJson(JSON.parse(platformSettings.storageConfigJson || '{}'));
    } catch {
      // keep current
    }
  }, [platformSettings.storageConfigJson]);

  // Theme CSS & XML Studio states
  const [themeXml, setThemeXml] = React.useState(platformSettings.activeThemeXml);
  const [customCss, setCustomCss] = React.useState(platformSettings.customCss);
  const [themeModeLocal, setThemeModeLocal] = React.useState<ThemeMode>(platformSettings.themeMode);

  const loadMonthlyReport = React.useCallback(async (month: string) => {
    try {
      const res = await fetch(`/api/reports/monthly?month=${encodeURIComponent(month)}`);
      if (res.ok) {
        setMonthlyReport(await res.json());
      }
    } catch {
      // Ignore report load error
    }
  }, []);

  React.useEffect(() => {
    loadMonthlyReport(reportMonth);
  }, [reportMonth, loadMonthlyReport]);

  React.useEffect(() => {
    if (user && activeRoleTab === 'admin') {
      getFirebaseIdToken().then(async (token) => {
        if (!token) return;
        const res = await fetch('/api/users', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          setUsersList(data.users || []);
        }
      });
    }
  }, [user, activeRoleTab]);

  const notifyOk = (msg: string) => {
    setErrorMsg('');
    setFeedbackMsg(msg);
  };

  const notifyErr = (msg: string) => {
    setFeedbackMsg('');
    setErrorMsg(msg);
  };

  const requireSignedInToken = async (): Promise<string> => {
    const token = await getFirebaseIdToken();
    if (!token) {
      throw new Error(
        language === 'id'
          ? 'Silakan login dengan Google SSO terlebih dahulu untuk menyimpan perubahan ini.'
          : 'Please sign in with Google SSO first to persist this change.'
      );
    }
    return token;
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetBooking = bookings.find((b) => b.id === reviewBookingId);
    if (!targetBooking) return;
    try {
      const res = await fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: targetBooking.id,
          merchantId: targetBooking.merchantId,
          customerName: user?.fullName || targetBooking.customerName,
          rating: reviewRating,
          comment: reviewComment,
        }),
      });
      if (!res.ok) throw new Error('Review submission failed');
      setReviewComment('');
      notifyOk(language === 'id' ? 'Ulasan berhasil disimpan.' : 'Verified review published.');
      await onRefreshData();
    } catch (err: any) {
      notifyErr(err.message);
    }
  };

  const handleCreatePackage = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const token = await requireSignedInToken();
      const res = await fetch('/api/packages', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          merchantId: selectedMerchantId,
          title: newPkgTitle,
          category: newPkgCat,
          description: newPkgDesc,
          durationMinutes: 240,
          priceIdr: Number(newPkgIdr),
          priceUsd: Number(newPkgUsd),
          deliverables: ['Color-Graded High-Res Gallery', 'Google Drive & CDN Backup'],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add package');
      setNewPkgTitle('');
      setNewPkgDesc('');
      notifyOk(language === 'id' ? 'Paket baru berhasil ditambahkan.' : 'New package created.');
      await onRefreshData();
    } catch (err: any) {
      notifyErr(err.message);
    }
  };

  const handleBookingLifecycle = async (
    booking: Booking,
    status: Booking['status'],
    deliveryDriveUrl?: string
  ) => {
    try {
      const token = await requireSignedInToken();
      const res = await fetch(`/api/bookings/${booking.id}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status, ...(deliveryDriveUrl ? { deliveryDriveUrl } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update booking');
      notifyOk(`Booking ${booking.bookingCode} updated -> ${status}`);
      await onRefreshData();
    } catch (err: any) {
      notifyErr(err.message);
    }
  };

  const handlePublishPortfolioCdnUrl = async (title: string, cdnUrl: string) => {
    const token = await requireSignedInToken();
    const merchant = merchants.find((m) => m.id === selectedMerchantId);
    const res = await fetch('/api/portfolio', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        merchantId: selectedMerchantId,
        title,
        category: 'Editorial',
        imageUrl: cdnUrl,
        aspectRatio: '4:3',
        locationName: merchant?.city || 'Jakarta',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to publish portfolio entry');
  };

  const handleSavePlatformSettings = async (payload: Record<string, any>, successLabel: string) => {
    try {
      const token = await requireSignedInToken();
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Settings save failed');
      notifyOk(successLabel);
      await onRefreshData();
    } catch (err: any) {
      notifyErr(err.message);
    }
  };

  const handleTestNotification = async (channel: 'whatsapp' | 'email') => {
    try {
      const token = await requireSignedInToken();
      const res = await fetch('/api/notifications/test', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          channel,
          recipient: channel === 'whatsapp' ? waJson.senderNumber || '+6281100009999' : user?.email,
          message: `LensaStudio automated ${channel.toUpperCase()} dispatch test.`,
        }),
      });
      if (!res.ok) throw new Error('Test dispatch failed');
      notifyOk(`Test ${channel.toUpperCase()} notification recorded.`);
      await onRefreshData();
    } catch (err: any) {
      notifyErr(err.message);
    }
  };

  const handleExportMonthlyCsv = () => {
    if (!monthlyReport) return;
    const rows = [
      ['Merchant ID', 'Studio Name', 'City', 'Bookings', 'Completed', 'Gross IDR', 'Commission IDR', 'Net Payout IDR'],
      ...monthlyReport.merchantBreakdown.map((m: any) => [
        m.merchantId,
        m.studioName,
        m.city,
        m.bookingsCount,
        m.completedCount,
        m.grossIdr,
        m.commissionIdr,
        m.netPayoutIdr,
      ]),
    ];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lensastudio-report-${reportMonth}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportThemeXml = () => {
    const blob = new Blob([themeXml], { type: 'application/xml;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lensastudio-theme.xml';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRoleChange = async (targetUid: string, newRole: UserRole) => {
    try {
      const token = await requireSignedInToken();
      const res = await fetch(`/api/users/${targetUid}/role`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ role: newRole }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Role update failed');
      setUsersList((prev) => prev.map((u) => (u.uid === targetUid ? data.user : u)));
      notifyOk(`Role updated to ${newRole}`);
      await onRefreshData();
    } catch (err: any) {
      notifyErr(err.message);
    }
  };

  const executePendingWorkspace = async () => {
    if (!pendingWorkspaceAction) return;
    setExecutingWorkspace(true);
    try {
      await pendingWorkspaceAction.run();
      setPendingWorkspaceAction(null);
    } catch (err: any) {
      notifyErr(err.message);
      setPendingWorkspaceAction(null);
    } finally {
      setExecutingWorkspace(false);
    }
  };

  const handleSwitchEnvironmentMode = async (nextMode: AppEnvironmentMode) => {
    const token = await requireSignedInToken();
    const res = await fetch('/api/environment', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ mode: nextMode }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to switch environment mode');
    notifyOk(`Runtime environment switched to ${String(data.policy?.mode || nextMode).toUpperCase()}.`);
    await onRefreshData();
  };

  const photographerBookings = bookings.filter((b) => b.merchantId === selectedMerchantId);

  const envDescriptions: Record<AppEnvironmentMode, { title: string; summary: string }> = {
    demo: {
      title: 'Demo Showcase',
      summary: 'Sandbox payment (1-click OK), JSON fallback allowed, demo seed data visible, permissive RBAC.',
    },
    development: {
      title: 'Development',
      summary: 'Sandbox payment (1-click OK), JSON fallback allowed, seed data visible, verbose debugging enabled.',
    },
    staging: {
      title: 'Staging / Pre-Prod',
      summary: 'Sandbox payment (webhook only, 1-click blocked), SQL fallback allowed, strict Admin RBAC enforced.',
    },
    production: {
      title: 'Production Live',
      summary: 'Live gateway (webhook only), strict PostgreSQL required (503 on outage), demo seeds hidden, strict RBAC.',
    },
  };

  return (
    <section className="mx-auto max-w-[1360px] px-6 py-10 space-y-8">
      {/* Header & Role Segmented Switcher */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-6">
        <div>
          <h1 className="font-editorial text-3xl font-semibold text-[var(--text-primary)]">
            {t.title}
          </h1>
          <p className="text-xs text-[var(--text-muted)] mt-1 font-mono-tabular">
            {platformSettings.tenancyMode === 'saas_multi' ? t.saasMulti : t.singleMerchant} ·{' '}
            {user ? `${user.fullName} (${user.role})` : 'Preview Session'} ·{' '}
            ENV:{(environmentPolicy?.mode || 'demo').toUpperCase()}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-xs">
          {(
            [
              { id: 'customer', label: t.roleCustomer },
              { id: 'photographer', label: t.rolePhotographer },
              { id: 'admin', label: t.roleAdmin },
            ] as const
          ).map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setActiveRoleTab(r.id)}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeRoleTab === r.id
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {feedbackMsg && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          {feedbackMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Workspace Mutation Confirmation Modal */}
      {pendingWorkspaceAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-[var(--text-primary)]">
              {pendingWorkspaceAction.title}
            </h3>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              {pendingWorkspaceAction.description}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingWorkspaceAction(null)}
                className="px-4 py-2 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executePendingWorkspace}
                disabled={executingWorkspace}
                className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold cursor-pointer"
              >
                {executingWorkspace ? 'Processing...' : 'Confirm Action'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== 1. CUSTOMER DASHBOARD ==================== */}
      {activeRoleTab === 'customer' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-8 space-y-4">
            <h2 className="font-display text-lg font-semibold">
              {language === 'id' ? 'Jadwal & Pesanan Saya' : 'My Bookings & Cloud Galleries'}
            </h2>
            <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  <tr>
                    <th className="px-4 py-3">Code</th>
                    <th className="px-4 py-3">Studio & Venue</th>
                    <th className="px-4 py-3">Schedule</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {bookings.map((b) => {
                    const m = merchants.find((x) => x.id === b.merchantId);
                    return (
                      <tr key={b.id} className="hover:bg-[var(--bg-subtle)]/50">
                        <td className="px-4 py-3 font-mono-tabular font-medium">{b.bookingCode}</td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-[var(--text-primary)]">{m?.studioName}</div>
                          <div className="text-[var(--text-muted)] truncate max-w-[180px]">{b.venueName}</div>
                        </td>
                        <td className="px-4 py-3 font-mono-tabular">
                          {b.sessionDate} · {b.startTime}
                        </td>
                        <td className="px-4 py-3">{b.status}</td>
                        <td className="px-4 py-3 text-right font-mono-tabular">
                          {formatCurrency(b.totalAmountIdr, b.totalAmountUsd, currency)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {b.deliveryDriveUrl && (
                              <a
                                href={b.deliveryDriveUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[var(--accent-primary)] hover:underline whitespace-nowrap"
                              >
                                Gallery
                              </a>
                            )}
                            {getWorkspaceAccessToken() && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingWorkspaceAction({
                                    title: 'Add Session to Google Calendar',
                                    description: `Create a Google Calendar event for booking ${b.bookingCode} on ${b.sessionDate} (${b.startTime}) at ${b.venueName}?`,
                                    run: async () => {
                                      await createShootCalendarEvent({
                                        summary: `Photo Session ${b.bookingCode} — ${m?.studioName || 'LensaStudio'}`,
                                        location: b.venueName,
                                        description: b.notes || b.bookingCode,
                                        sessionDate: b.sessionDate,
                                        startTime: b.startTime,
                                        endTime: b.endTime,
                                        attendeeEmail: b.customerEmail,
                                      });
                                      notifyOk('Session synced to Google Calendar.');
                                    },
                                  })
                                }
                                className="text-[var(--text-primary)] hover:underline whitespace-nowrap cursor-pointer"
                              >
                                Sync Cal
                              </button>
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

          {/* Submit Rating & Review */}
          <div className="lg:col-span-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
            <h3 className="font-display text-base font-semibold">
              {language === 'id' ? 'Beri Rating & Ulasan Sesi' : 'Rate & Review Completed Session'}
            </h3>
            <form onSubmit={handleSubmitReview} className="space-y-4 text-xs">
              <div>
                <label className="block text-[var(--text-muted)] mb-1">Booking</label>
                <select
                  value={reviewBookingId}
                  onChange={(e) => setReviewBookingId(Number(e.target.value))}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  {bookings.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bookingCode} — {b.venueName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[var(--text-muted)] mb-1">Rating</label>
                <div className="flex gap-1.5">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setReviewRating(star)}
                      className={`p-1.5 rounded-md border cursor-pointer ${
                        reviewRating >= star
                          ? 'border-[var(--accent-primary)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-hairline)] text-[var(--text-muted)]'
                      }`}
                    >
                      <Star className="w-4 h-4 fill-current" />
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-[var(--text-muted)] mb-1">
                  {language === 'id' ? 'Ulasan Anda' : 'Your Review'}
                </label>
                <textarea
                  rows={3}
                  required
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
              >
                {language === 'id' ? 'Kirim Ulasan' : 'Submit Verified Review'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ==================== 2. PHOTOGRAPHER / MERCHANT DASHBOARD ==================== */}
      {activeRoleTab === 'photographer' && (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-xs">
              <span className="text-[var(--text-muted)]">Active Merchant Studio:</span>
              <select
                value={selectedMerchantId}
                onChange={(e) => setSelectedMerchantId(Number(e.target.value))}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium"
              >
                {merchants.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.studioName} ({m.city})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <AnalyticsCharts
            merchants={merchants.filter((m) => m.id === selectedMerchantId)}
            bookings={photographerBookings}
            payments={payments.filter((p) => p.merchantId === selectedMerchantId)}
            currency={currency}
            language={language}
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-8 space-y-4">
              <h3 className="font-display text-base font-semibold">
                {language === 'id' ? 'Manajemen Order & Sinkronisasi Workspace' : 'Order Queue & Workspace Delivery'}
              </h3>
              <div className="space-y-3">
                {photographerBookings.map((b) => (
                  <div
                    key={b.id}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="font-mono-tabular font-semibold text-[var(--text-primary)]">
                        {b.bookingCode} · {b.sessionDate} {b.startTime} · {b.status}
                      </div>
                      <div className="text-[var(--text-muted)]">
                        {b.customerName} ({b.customerWhatsapp}) · {b.venueName}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleBookingLifecycle(b, 'in_progress')}
                        className="px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        In Progress
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleBookingLifecycle(
                            b,
                            'completed',
                            b.deliveryDriveUrl || `https://drive.google.com/drive/folders/${b.bookingCode.toLowerCase()}`
                          )
                        }
                        className="px-2.5 py-1.5 rounded-md bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-medium cursor-pointer"
                      >
                        Complete & Deliver
                      </button>

                      {getWorkspaceAccessToken() && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setPendingWorkspaceAction({
                                title: 'Create Client Gallery Folder in Google Drive',
                                description: `Create a new Google Drive folder named "LensaStudio_${b.bookingCode}_${b.customerName}" and attach its sharing link to booking ${b.bookingCode}?`,
                                run: async () => {
                                  const folder = await createClientGalleryFolder(
                                    `LensaStudio_${b.bookingCode}_${b.customerName}`
                                  );
                                  await handleBookingLifecycle(b, 'completed', folder.webViewLink);
                                },
                              })
                            }
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <FolderPlus className="w-3.5 h-3.5" />
                            <span>Drive Folder</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setPendingWorkspaceAction({
                                title: 'Create Google Tasks Shoot Checklist',
                                description: `Add a preparation checklist task for booking ${b.bookingCode} (${b.sessionDate}) to your Google Tasks list?`,
                                run: async () => {
                                  await createPhotographerTaskChecklist({
                                    title: `Prep Gear & Shotlist: ${b.bookingCode} (${b.customerName})`,
                                    notes: `Venue: ${b.venueName}\nNotes: ${b.notes}`,
                                    dueDate: b.sessionDate,
                                  });
                                  notifyOk('Shoot checklist added to Google Tasks.');
                                },
                              })
                            }
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <CheckSquare className="w-3.5 h-3.5" />
                            <span>Tasks</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setPendingWorkspaceAction({
                                title: 'Send Gmail Confirmation Receipt',
                                description: `Send an email receipt from your Gmail account to ${b.customerEmail} for booking ${b.bookingCode}?`,
                                run: async () => {
                                  await sendBookingGmailReceipt({
                                    to: b.customerEmail,
                                    subject: `Booking Confirmed: ${b.bookingCode}`,
                                    bodyText: `Halo ${b.customerName},\n\nJadwal sesi foto Anda (${b.bookingCode}) pada ${b.sessionDate} jam ${b.startTime} di ${b.venueName} telah dikonfirmasi.\n\nSalam,\nLensaStudio`,
                                  });
                                  notifyOk(`Gmail confirmation sent to ${b.customerEmail}`);
                                },
                              })
                            }
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            <span>Gmail</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Add New Package */}
            <div className="lg:col-span-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6">
              <h3 className="font-display text-base font-semibold mb-4">
                {language === 'id' ? 'Tambah Paket Studio' : 'Add Studio Package'}
              </h3>
              <form onSubmit={handleCreatePackage} className="space-y-3 text-xs">
                <input
                  type="text"
                  required
                  placeholder="Package Title"
                  value={newPkgTitle}
                  onChange={(e) => setNewPkgTitle(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                />
                <select
                  value={newPkgCat}
                  onChange={(e) => setNewPkgCat(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  <option value="Wedding">Wedding</option>
                  <option value="Commercial">Commercial</option>
                  <option value="Editorial">Editorial</option>
                  <option value="Architecture">Architecture</option>
                  <option value="Portrait">Portrait</option>
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    required
                    placeholder="Price IDR"
                    value={newPkgIdr}
                    onChange={(e) => setNewPkgIdr(Number(e.target.value))}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                  <input
                    type="number"
                    required
                    placeholder="Price USD"
                    value={newPkgUsd}
                    onChange={(e) => setNewPkgUsd(Number(e.target.value))}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <textarea
                  rows={2}
                  required
                  placeholder="Deliverables & session description"
                  value={newPkgDesc}
                  onChange={(e) => setNewPkgDesc(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                />
                <button
                  type="submit"
                  className="w-full py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                >
                  Create Package
                </button>
              </form>
            </div>
          </div>

          <DriveBackupAndCdnPanel
            mode="photographer"
            language={language}
            storageConfigJson={platformSettings.storageConfigJson}
            selectedMerchant={merchants.find((m) => m.id === selectedMerchantId)}
            merchantBookings={photographerBookings}
            onRefreshData={onRefreshData}
            onNotifyOk={notifyOk}
            onNotifyErr={notifyErr}
            onAttachBookingCdnUrl={async (booking, cdnUrl) => {
              await handleBookingLifecycle(booking, 'completed', cdnUrl);
            }}
            onPublishPortfolioCdnUrl={handlePublishPortfolioCdnUrl}
          />
        </div>
      )}

      {/* ==================== 3. COMPREHENSIVE ADMIN CONSOLE ==================== */}
      {activeRoleTab === 'admin' && (
        <div className="space-y-6">
          {/* Sub-navigation */}
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] pb-4 text-xs">
            {(
              [
                { id: 'overview', label: 'Cross-Merchant Ledger & Analytics' },
                { id: 'reports', label: 'Monthly Auto-Reports' },
                { id: 'infra', label: 'DB, Storage, CDN & SMTP' },
                { id: 'theme', label: 'Multi-Theme CSS & XML Studio' },
                { id: 'audit', label: 'RBAC & Audit Logs' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAdminSubTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  adminSubTab === tab.id
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Admin: Overview & Cross-Merchant Transactions */}
          {adminSubTab === 'overview' && (
            <div className="space-y-8">
              <AnalyticsCharts
                merchants={merchants}
                bookings={bookings}
                payments={payments}
                currency={currency}
                language={language}
              />

              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
                <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-hairline)]">
                  <h3 className="font-display text-sm font-semibold">
                    Cross-Merchant Transaction Monitor
                  </h3>
                  <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                    {payments.length} transactions
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                      <tr>
                        <th className="px-4 py-3">Ref</th>
                        <th className="px-4 py-3">Merchant</th>
                        <th className="px-4 py-3">Gateway</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {payments.map((p) => {
                        const m = merchants.find((x) => x.id === p.merchantId);
                        return (
                          <tr key={p.id}>
                            <td className="px-4 py-3 font-mono-tabular">{p.externalRef}</td>
                            <td className="px-4 py-3">{m?.studioName}</td>
                            <td className="px-4 py-3 font-mono-tabular">{p.gateway}</td>
                            <td className="px-4 py-3">{p.status}</td>
                            <td className="px-4 py-3 text-right font-mono-tabular">
                              {p.currency === 'USD'
                                ? `$${p.amount}`
                                : formatCurrency(p.amount, undefined, 'IDR')}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Admin: Automated Monthly Financial Reports */}
          {adminSubTab === 'reports' && (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-base font-semibold">
                    Automated Monthly Financial & Payout Report
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Aggregates gross merchant sales, SaaS commission splits, and net payouts.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <input
                    type="month"
                    value={reportMonth}
                    onChange={(e) => setReportMonth(e.target.value)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular"
                  />
                  <button
                    type="button"
                    onClick={handleExportMonthlyCsv}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print PDF</span>
                  </button>
                </div>
              </div>

              {monthlyReport && (
                <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[var(--bg-subtle)] border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                      <tr>
                        <th className="px-4 py-3">Studio</th>
                        <th className="px-4 py-3">City</th>
                        <th className="px-4 py-3 text-right">Bookings</th>
                        <th className="px-4 py-3 text-right">Gross Revenue</th>
                        <th className="px-4 py-3 text-right">Platform Fee</th>
                        <th className="px-4 py-3 text-right">Net Merchant Payout</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)] font-mono-tabular">
                      {monthlyReport.merchantBreakdown.map((row: any) => (
                        <tr key={row.merchantId}>
                          <td className="px-4 py-3 font-sans font-medium">{row.studioName}</td>
                          <td className="px-4 py-3 font-sans text-[var(--text-muted)]">{row.city}</td>
                          <td className="px-4 py-3 text-right">{row.bookingsCount}</td>
                          <td className="px-4 py-3 text-right">
                            {formatCurrency(row.grossIdr, undefined, currency)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {formatCurrency(row.commissionIdr, undefined, currency)}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold">
                            {formatCurrency(row.netPayoutIdr, undefined, currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Admin: DB Endpoints, Serverless, Storage, CDN, SMTP & WhatsApp */}
          {adminSubTab === 'infra' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
              {/* 4-Tier Environment Mode Runtime Controller */}
              <div className="lg:col-span-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
                      <Sliders className="w-4 h-4 text-[var(--accent-primary)]" />
                      <span>Runtime Environment Mode (Demo / Dev / Staging / Production)</span>
                    </div>
                    <p className="text-[var(--text-muted)]">
                      Controls payment sandbox simulation, strict SQL enforcement vs. JSON fallback, and seed showcase visibility.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    <span>
                      BOOT ENV: <strong className="text-[var(--text-primary)]">{(environmentPolicy?.bootEnv || 'demo').toUpperCase()}</strong>
                    </span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      {environmentPolicy?.envLocked && <Lock className="w-3 h-3 text-[var(--accent-primary)]" />}
                      {environmentPolicy?.envLocked ? 'LOCK_APP_ENV=true' : 'RUNTIME SWITCHABLE'}
                    </span>
                  </div>
                </div>

                {environmentPolicy?.requireStrictSql && environmentPolicy?.dbDriverActive === 'json_fallback' && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        Production Strict SQL Policy Active — PostgreSQL Unreachable
                      </div>
                      <p className="opacity-90">
                        Business writes (bookings, payments, packages) return HTTP 503 StrictSqlUnavailableError while PostgreSQL is disconnected. Connect Cloud SQL / DATABASE_URL or switch back to Demo / Staging for sandbox testing.
                      </p>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {(['demo', 'development', 'staging', 'production'] as AppEnvironmentMode[]).map((modeKey) => {
                    const isActive = (environmentPolicy?.mode || 'demo') === modeKey;
                    const meta = envDescriptions[modeKey];
                    const disabled = Boolean(environmentPolicy?.envLocked);
                    return (
                      <button
                        key={modeKey}
                        type="button"
                        disabled={disabled || isActive}
                        onClick={() =>
                          setPendingWorkspaceAction({
                            title: `Switch Environment Mode to ${meta.title.toUpperCase()}`,
                            description: `${meta.summary} Are you sure you want to update APP_ENV runtime policy to "${modeKey}"?`,
                            run: async () => {
                              await handleSwitchEnvironmentMode(modeKey);
                            },
                          })
                        }
                        className={`text-left rounded-lg border p-3.5 space-y-1.5 transition-colors ${
                          isActive
                            ? 'border-[var(--accent-primary)] bg-[var(--bg-subtle)]'
                            : disabled
                              ? 'border-[var(--border-hairline)] opacity-50 cursor-not-allowed'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--text-primary)] cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono-tabular">
                          <span className="font-semibold text-[var(--text-primary)] uppercase">
                            {modeKey}
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {isActive ? 'ACTIVE' : 'SELECT'}
                          </span>
                        </div>
                        <div className="font-medium text-[var(--text-primary)]">{meta.title}</div>
                        <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                          {meta.summary}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Live Policy Enforcement Matrix */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 border-t border-[var(--border-hairline)] pt-4 font-mono-tabular">
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Payment Gateway</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)] uppercase">
                      {environmentPolicy?.paymentGatewayMode || 'sandbox'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">1-Click Simulate</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {environmentPolicy?.allowPaymentSimulation !== false ? 'ALLOWED' : 'BLOCKED (403)'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">DB Fallback Policy</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {environmentPolicy?.allowDbFallback !== false ? 'JSON FALLBACK OK' : 'STRICT SQL (503)'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Active DB Engine</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)] uppercase">
                      {environmentPolicy?.dbDriverActive || 'json_fallback'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Demo Seed Data</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {environmentPolicy?.autoSeedDemoData !== false ? 'VISIBLE' : 'HIDDEN'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--text-muted)]">Admin RBAC Lock</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {environmentPolicy?.enforceStrictAdminRbac ? 'STRICT ADMIN' : 'OPEN PREVIEW'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Configurable DB & Serverless Endpoints */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
                <div className="flex items-center gap-2 font-display text-sm font-semibold">
                  <Database className="w-4 h-4 text-[var(--accent-primary)]" />
                  <span>Database Endpoints & Serverless Targets</span>
                </div>
                <div className="space-y-3">
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">Active DB Driver</label>
                    <select
                      value={dbJson.activeDriver || 'cloudsql_postgresql'}
                      onChange={(e) => setDbJson({ ...dbJson, activeDriver: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                    >
                      <option value="cloudsql_postgresql">Cloud SQL PostgreSQL (Primary)</option>
                      <option value="neon_serverless">Neon Serverless Postgres</option>
                      <option value="supabase_pooler">Supabase Transaction Pooler</option>
                      <option value="aws_rds_aurora">AWS Aurora Serverless v2</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">
                      Primary Endpoint / Socket Host
                    </label>
                    <input
                      type="text"
                      value={dbJson.primaryHost || ''}
                      onChange={(e) => setDbJson({ ...dbJson, primaryHost: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">
                      Read-Replica / Edge Proxy URL
                    </label>
                    <input
                      type="text"
                      placeholder="https://db-edge.lensastudio.id"
                      value={dbJson.readReplicaUrl || ''}
                      onChange={(e) => setDbJson({ ...dbJson, readReplicaUrl: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">
                      Serverless Deployment Target
                    </label>
                    <select
                      value={dbJson.serverlessTarget || 'vercel_node_edge'}
                      onChange={(e) => setDbJson({ ...dbJson, serverlessTarget: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                    >
                      <option value="vercel_node_edge">Vercel Serverless Functions</option>
                      <option value="netlify_functions">Netlify Functions</option>
                      <option value="cloudflare_workers">Cloudflare Workers / Containers</option>
                      <option value="aws_lambda">AWS Lambda (API Gateway)</option>
                      <option value="self_hosted_docker">Self-Hosted Node / Docker</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleSavePlatformSettings(
                        { dbEndpointsJson: JSON.stringify(dbJson) },
                        'Database & serverless endpoint configuration saved.'
                      )
                    }
                    className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                  >
                    Save DB & Serverless Config
                  </button>
                </div>
              </div>

              {/* Multi-Cloud Storage & CDN */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
                <div className="flex items-center gap-2 font-display text-sm font-semibold">
                  <HardDrive className="w-4 h-4 text-[var(--accent-primary)]" />
                  <span>Media Storage (S3 / R2 / Drive / GCS / Azure) & CDN</span>
                </div>
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[var(--text-muted)] mb-1">Primary Delivery</label>
                      <select
                        value={storageJson.primaryDriver || 'google_drive'}
                        onChange={(e) =>
                          setStorageJson({ ...storageJson, primaryDriver: e.target.value })
                        }
                        className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                      >
                        <option value="google_drive">Google Drive API</option>
                        <option value="aws_s3">AWS S3</option>
                        <option value="s3_compatible_r2">Cloudflare R2 / MinIO (S3)</option>
                        <option value="gcs">Google Cloud Storage</option>
                        <option value="azure_blob">Azure Blob Storage</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[var(--text-muted)] mb-1">Backup Target</label>
                      <select
                        value={storageJson.backupDriver || 'aws_s3'}
                        onChange={(e) =>
                          setStorageJson({ ...storageJson, backupDriver: e.target.value })
                        }
                        className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                      >
                        <option value="google_drive_backup">Google Drive Backup (Private / Open)</option>
                        <option value="aws_s3">AWS S3 Glacier / Archive</option>
                        <option value="gcs">Google Cloud Storage</option>
                        <option value="azure_blob">Azure Blob Cold</option>
                        <option value="s3_compatible_r2">S3-Compatible MinIO</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">CDN Asset Delivery URL</label>
                    <input
                      type="text"
                      value={storageJson.cdnBaseUrl || ''}
                      onChange={(e) => setStorageJson({ ...storageJson, cdnBaseUrl: e.target.value })}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">S3 / R2 Endpoint & Bucket</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={storageJson.s3Endpoint || ''}
                        onChange={(e) =>
                          setStorageJson({ ...storageJson, s3Endpoint: e.target.value })
                        }
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                      />
                      <input
                        type="text"
                        value={storageJson.s3Bucket || ''}
                        onChange={(e) => setStorageJson({ ...storageJson, s3Bucket: e.target.value })}
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleSavePlatformSettings(
                        { storageConfigJson: JSON.stringify(storageJson) },
                        'Multi-cloud storage & CDN configuration saved.'
                      )
                    }
                    className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                  >
                    Save Storage & CDN
                  </button>
                </div>
              </div>

              {/* SMTP Settings */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display text-sm font-semibold">
                    <Mail className="w-4 h-4 text-[var(--accent-primary)]" />
                    <span>SMTP Email Gateway Settings</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleTestNotification('email')}
                    className="px-2.5 py-1 rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    Test Email
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    placeholder="SMTP Host"
                    value={smtpJson.host || ''}
                    onChange={(e) => setSmtpJson({ ...smtpJson, host: e.target.value })}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                  <input
                    type="number"
                    placeholder="Port"
                    value={smtpJson.port || 587}
                    onChange={(e) => setSmtpJson({ ...smtpJson, port: Number(e.target.value) })}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                  <input
                    type="email"
                    placeholder="Sender Email"
                    value={smtpJson.senderEmail || ''}
                    onChange={(e) => setSmtpJson({ ...smtpJson, senderEmail: e.target.value })}
                    className="col-span-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleSavePlatformSettings(
                      { smtpConfigJson: JSON.stringify(smtpJson) },
                      'SMTP configuration updated.'
                    )
                  }
                  className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                >
                  Save SMTP Settings
                </button>
              </div>

              {/* WhatsApp Automated Notification Settings */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display text-sm font-semibold">
                    <MessageCircle className="w-4 h-4 text-[var(--accent-primary)]" />
                    <span>WhatsApp Automated Notification Gateway</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleTestNotification('whatsapp')}
                    className="px-2.5 py-1 rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    Test WhatsApp
                  </button>
                </div>
                <div className="space-y-3">
                  <input
                    type="text"
                    placeholder="WhatsApp API Endpoint"
                    value={waJson.endpointUrl || ''}
                    onChange={(e) => setWaJson({ ...waJson, endpointUrl: e.target.value })}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                  <input
                    type="text"
                    placeholder="Sender WhatsApp Number"
                    value={waJson.senderNumber || ''}
                    onChange={(e) => setWaJson({ ...waJson, senderNumber: e.target.value })}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleSavePlatformSettings(
                      { whatsappConfigJson: JSON.stringify(waJson) },
                      'WhatsApp notification gateway updated.'
                    )
                  }
                  className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                >
                  Save WhatsApp Gateway
                </button>
              </div>

              {/* Separated Google Drive Backup (Private AppData vs Open My Drive) & Public Google Drive CDN */}
              <div className="lg:col-span-2">
                <DriveBackupAndCdnPanel
                  mode="admin"
                  language={language}
                  storageConfigJson={platformSettings.storageConfigJson}
                  onRefreshData={onRefreshData}
                  onNotifyOk={notifyOk}
                  onNotifyErr={notifyErr}
                />
              </div>
            </div>
          )}

          {/* Admin: Multi-Theme CSS & XML Theme Studio */}
          {adminSubTab === 'theme' && (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-6 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <Palette className="w-4 h-4 text-[var(--accent-primary)]" />
                  <h3 className="font-display text-base font-semibold">
                    Multi-Theme Studio (Day / Night / System + Custom CSS & XML)
                  </h3>
                </div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(THEME_PRESETS).map(([key, preset]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setThemeXml(preset.xml);
                        setCustomCss(preset.css);
                        onThemeUpdated(themeModeLocal, preset.xml, preset.css);
                      }}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={handleExportThemeXml}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export XML</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div>
                  <label className="block text-[var(--text-muted)] mb-1.5 font-medium">
                    XML Theme Manifest (`theme.xml`)
                  </label>
                  <textarea
                    rows={12}
                    value={themeXml}
                    onChange={(e) => setThemeXml(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono-tabular text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1.5 font-medium">
                    Custom Studio CSS
                  </label>
                  <textarea
                    rows={12}
                    value={customCss}
                    onChange={(e) => setCustomCss(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono-tabular text-[11px]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--text-muted)]">Default Mode:</span>
                  {(['system', 'day', 'night'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setThemeModeLocal(mode);
                        onThemeUpdated(mode, themeXml, customCss);
                      }}
                      className={`px-3 py-1.5 rounded-md border capitalize cursor-pointer ${
                        themeModeLocal === mode
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                          : 'border-[var(--border-hairline)]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => onThemeUpdated(themeModeLocal, themeXml, customCss)}
                    className="px-4 py-2 rounded-lg border border-[var(--border-hairline)] font-medium cursor-pointer"
                  >
                    Preview Live
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onThemeUpdated(themeModeLocal, themeXml, customCss);
                      handleSavePlatformSettings(
                        {
                          themeMode: themeModeLocal,
                          activeThemeXml: themeXml,
                          customCss,
                        },
                        'Theme CSS & XML manifest saved to database.'
                      );
                    }}
                    className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                  >
                    Save Theme to DB
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Admin: Tenancy Switcher, RBAC User Roles, Notifications & Audit Logs */}
          {adminSubTab === 'audit' && (
            <div className="space-y-6 text-xs">
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-sm font-semibold">
                    Tenancy Architecture Mode
                  </h3>
                  <p className="text-[var(--text-muted)] mt-0.5">
                    Switch between Multi-Merchant SaaS Marketplace or Single-Merchant Studio.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={platformSettings.primaryMerchantId}
                    onChange={(e) => {
                      const pid = Number(e.target.value);
                      onTenancyUpdated(platformSettings.tenancyMode, pid);
                      handleSavePlatformSettings(
                        { primaryMerchantId: pid },
                        'Primary studio updated.'
                      );
                    }}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5"
                  >
                    {merchants.map((m) => (
                      <option key={m.id} value={m.id}>
                        Primary Studio: {m.studioName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* RBAC Users */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
                <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center gap-2 font-display text-sm font-semibold">
                  <Shield className="w-4 h-4 text-[var(--accent-primary)]" />
                  <span>User Roles (RBAC) & 2FA Status</span>
                </div>
                {usersList.length === 0 ? (
                  <div className="p-5 text-[var(--text-muted)]">
                    Sign in with Google SSO as Admin to manage live registered user roles.
                  </div>
                ) : (
                  <table className="w-full text-left">
                    <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                      <tr>
                        <th className="px-4 py-3">User</th>
                        <th className="px-4 py-3">2FA</th>
                        <th className="px-4 py-3">Role</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {usersList.map((u) => (
                        <tr key={u.uid}>
                          <td className="px-4 py-3">
                            <div className="font-medium">{u.fullName}</div>
                            <div className="text-[var(--text-muted)]">{u.email}</div>
                          </td>
                          <td className="px-4 py-3 font-mono-tabular">
                            {u.twoFactorEnabled ? 'Enabled' : 'Off'}
                          </td>
                          <td className="px-4 py-3">
                            <select
                              value={u.role}
                              onChange={(e) => handleRoleChange(u.uid, e.target.value as UserRole)}
                              className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                            >
                              <option value="customer">customer</option>
                              <option value="photographer">photographer</option>
                              <option value="admin">admin</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Notifications Dispatch Log & Audit Logs */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-[var(--border-hairline)] font-display text-sm font-semibold">
                    Automated WhatsApp & Email Dispatch Log
                  </div>
                  <div className="divide-y divide-[var(--border-hairline)] max-h-72 overflow-y-auto">
                    {notificationsLog.map((n) => (
                      <div key={n.id} className="p-4 space-y-1">
                        <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                          {n.channel.toUpperCase()} · {n.recipient} · {n.status}
                        </div>
                        <p className="text-[var(--text-primary)]">{n.messagePreview}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-[var(--border-hairline)] font-display text-sm font-semibold">
                    Immutable Audit Logs
                  </div>
                  <div className="divide-y divide-[var(--border-hairline)] max-h-72 overflow-y-auto">
                    {auditLogs.map((log) => (
                      <div key={log.id} className="p-4 space-y-1 font-mono-tabular text-[11px]">
                        <div className="font-semibold text-[var(--text-primary)]">
                          {log.action} · {log.resourceType}:{log.resourceId}
                        </div>
                        <div className="text-[var(--text-muted)]">
                          {log.actorEmail} ({log.actorRole}) · {log.createdAt}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
