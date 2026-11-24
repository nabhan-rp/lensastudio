import React from 'react';
import {
  AiFeatureConfig,
  AppCurrency,
  AppLanguage,
  Booking,
  EnvironmentPolicy,
  Merchant,
  PackageItem,
  Payment,
  PaymentGateway,
  TenancyMode,
  UserProfile,
} from '../types/platform.ts';
import { formatCurrency, TRANSLATIONS } from '../i18n/translations.ts';
import { checkCalendarFreeBusy, createShootCalendarEvent } from '../lib/workspace-client.ts';
import {
  authorizeWorkspaceScopes,
  CALENDAR_SCOPES,
  getFriendlyAuthErrorMessage,
  getWorkspaceAccessToken,
  isFirebaseAuthCancellation,
} from '../lib/firebase.ts';
import { Calendar, CheckCircle2, Clock, Download, ExternalLink, MapPin, QrCode, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';

interface BookingCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  merchants: Merchant[];
  packages: PackageItem[];
  bookings: Booking[];
  tenancyMode: TenancyMode;
  primaryMerchantId: number;
  initialMerchantId?: number | null;
  initialPackageId?: number | null;
  language: AppLanguage;
  currency: AppCurrency;
  user: UserProfile | null;
  environmentPolicy?: EnvironmentPolicy;
  aiConfig?: AiFeatureConfig;
  paymentConfigJson?: string;
  onRefreshData: () => Promise<void>;
}

function parseQrisExpiryMinutes(raw?: string): number {
  if (!raw) return 15;
  try {
    const parsed = JSON.parse(raw);
    const val = Number(parsed?.qrisExpiryMinutes);
    if (Number.isFinite(val) && val >= 1) {
      return Math.min(1440, Math.round(val));
    }
  } catch {
    // ignore invalid json
  }
  return 15;
}

function formatCountdownClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface GroundedVenue {
  title: string;
  uri: string;
  snippets: string[];
}

export const BookingCheckoutModal: React.FC<BookingCheckoutModalProps> = ({
  isOpen,
  onClose,
  merchants,
  packages,
  bookings,
  tenancyMode,
  primaryMerchantId,
  initialMerchantId,
  initialPackageId,
  language,
  currency,
  user,
  environmentPolicy,
  aiConfig,
  paymentConfigJson,
  onRefreshData,
}) => {
  const t = TRANSLATIONS[language].booking;
  const allowSimulation = environmentPolicy?.allowPaymentSimulation !== false;
  const venueAiAllowed = aiConfig ? Boolean(aiConfig.globalAiEnabled && aiConfig.venueAiEnabled) : true;

  const availableMerchants =
    tenancyMode === 'single_merchant'
      ? merchants.filter((m) => m.id === primaryMerchantId)
      : merchants;

  const [merchantId, setMerchantId] = React.useState<number>(
    initialMerchantId || availableMerchants[0]?.id || 1
  );
  const merchantPackages = packages.filter((p) => p.merchantId === merchantId);
  const [packageId, setPackageId] = React.useState<number>(
    initialPackageId || merchantPackages[0]?.id || 1
  );

  const [sessionDate, setSessionDate] = React.useState('2026-12-20');
  const [startTime, setStartTime] = React.useState('09:00');
  const [venueName, setVenueName] = React.useState('');
  const [venueQuery, setVenueQuery] = React.useState('');
  const [venueResults, setVenueResults] = React.useState<GroundedVenue[]>([]);
  const [venueSummary, setVenueSummary] = React.useState('');
  const [scouting, setScouting] = React.useState(false);

  const [customerName, setCustomerName] = React.useState(user?.fullName || '');
  const [customerEmail, setCustomerEmail] = React.useState(user?.email || '');
  const [customerWhatsapp, setCustomerWhatsapp] = React.useState('+62812');
  const [notes, setNotes] = React.useState('');
  const [gateway, setGateway] = React.useState<PaymentGateway>('qris_gopay');

  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState('');
  const [calendarBusySlots, setCalendarBusySlots] = React.useState<Array<{ start: string; end: string }>>([]);
  const [checkingCal, setCheckingCal] = React.useState(false);

  const [createdOrder, setCreatedOrder] = React.useState<{
    booking: Booking;
    payment: Payment;
    qrDataUrl: string;
  } | null>(null);
  const [settled, setSettled] = React.useState(false);
  const [confirmingPay, setConfirmingPay] = React.useState(false);
  const [pollingStatusMsg, setPollingStatusMsg] = React.useState('');
  const [sseConnected, setSseConnected] = React.useState(false);
  const [syncToGoogleCalendar, setSyncToGoogleCalendar] = React.useState<boolean>(() =>
    Boolean(getWorkspaceAccessToken())
  );
  const [calendarSyncStatus, setCalendarSyncStatus] = React.useState<
    'idle' | 'syncing' | 'synced' | 'needs_auth' | 'error'
  >('idle');
  const [calendarSyncError, setCalendarSyncError] = React.useState('');
  const [calendarConfirmOpen, setCalendarConfirmOpen] = React.useState(false);
  const [calendarSyncedLink, setCalendarSyncedLink] = React.useState('');
  const calendarAutoSyncedRef = React.useRef<number | null>(null);
  const [amountMode, setAmountMode] = React.useState<'auto' | 'custom'>('auto');
  const [customAmountIdr, setCustomAmountIdr] = React.useState<number>(500000);
  const [regeneratingQris, setRegeneratingQris] = React.useState(false);
  const qrisExpiryMinutes = React.useMemo(
    () => parseQrisExpiryMinutes(paymentConfigJson),
    [paymentConfigJson]
  );
  const totalQrisSeconds = qrisExpiryMinutes * 60;
  const [qrisIssuedAt, setQrisIssuedAt] = React.useState<number>(() => Date.now());
  const [qrisNowMs, setQrisNowMs] = React.useState<number>(() => Date.now());

  React.useEffect(() => {
    if (initialMerchantId) setMerchantId(initialMerchantId);
  }, [initialMerchantId]);

  React.useEffect(() => {
    if (initialPackageId) {
      setPackageId(initialPackageId);
    } else {
      const firstPkg = packages.find((p) => p.merchantId === merchantId);
      if (firstPkg) setPackageId(firstPkg.id);
    }
  }, [merchantId, initialPackageId, packages]);

  React.useEffect(() => {
    const pkg = packages.find((p) => p.id === packageId) || packages.find((p) => p.merchantId === merchantId);
    if (pkg && pkg.priceIdr > 0) {
      setCustomAmountIdr(Math.max(1000, Math.round(pkg.priceIdr * 0.5)));
    }
  }, [packageId, merchantId, packages]);

  React.useEffect(() => {
    if (user) {
      if (!customerName) setCustomerName(user.fullName);
      if (!customerEmail) setCustomerEmail(user.email);
    }
  }, [user, customerName, customerEmail]);

  React.useEffect(() => {
    if (!createdOrder) return;
    const latest = bookings.find((b) => b.id === createdOrder.booking.id);
    if (
      latest &&
      (latest.status === 'paid' || latest.status === 'confirmed' || latest.status === 'completed')
    ) {
      setSettled(true);
    }
  }, [bookings, createdOrder]);

  React.useEffect(() => {
    if (!isOpen) return;
    if (!createdOrder) {
      setSyncToGoogleCalendar(Boolean(getWorkspaceAccessToken()));
      setCalendarSyncStatus('idle');
      setCalendarSyncError('');
      calendarAutoSyncedRef.current = null;
    }
  }, [isOpen, user?.uid]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (!isOpen || !createdOrder || settled || createdOrder.payment.gateway === 'stripe') return;
    setQrisNowMs(Date.now());
    const interval = window.setInterval(() => {
      setQrisNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isOpen, createdOrder?.payment.id, settled, createdOrder?.payment.gateway]);

  // Real-time SSE listener for automatic QRIS settlement
  React.useEffect(() => {
    if (!isOpen || !createdOrder || settled) return;
    const paymentId = createdOrder.payment.id;
    const es = new EventSource(`/api/payments/${paymentId}/events`);
    setSseConnected(true);

    const handleSettledEvent = (evt: MessageEvent) => {
      try {
        const parsed = JSON.parse(evt.data);
        if (parsed?.payment?.status === 'paid' || parsed?.booking?.status === 'paid') {
          setSettled(true);
          setPollingStatusMsg(
            `Verified via ${parsed.provider || 'gateway'} (${parsed.source || 'realtime'})`
          );
          onRefreshData().catch(() => {});
        }
      } catch {
        // Ignore parse error
      }
    };

    es.addEventListener('payment:settled', handleSettledEvent as EventListener);
    es.addEventListener('payment:status', handleSettledEvent as EventListener);
    es.onerror = () => {
      setSseConnected(false);
    };

    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [isOpen, createdOrder, settled, onRefreshData]);

  // Auto-sync to Google Calendar upon payment settlement when toggle is enabled
  React.useEffect(() => {
    if (!isOpen || !settled || !createdOrder || !syncToGoogleCalendar || calendarSyncedLink) {
      return;
    }
    if (calendarAutoSyncedRef.current === createdOrder.booking.id) {
      return;
    }
    calendarAutoSyncedRef.current = createdOrder.booking.id;

    if (!getWorkspaceAccessToken()) {
      setCalendarSyncStatus('needs_auth');
      return;
    }

    const pkg = packages.find((p) => p.id === packageId) || packages.find((p) => p.merchantId === merchantId);
    const studio = merchants.find((m) => m.id === merchantId);

    let cancelled = false;
    setCalendarSyncStatus('syncing');
    setCalendarSyncError('');

    createShootCalendarEvent({
      summary: `${studio?.studioName || 'LensaStudio'} — ${pkg?.title || 'Photo Session'} (${createdOrder.booking.bookingCode})`,
      location: createdOrder.booking.venueName,
      description: `Booking ${createdOrder.booking.bookingCode} · Client: ${createdOrder.booking.customerName} (${createdOrder.booking.customerWhatsapp})`,
      sessionDate: createdOrder.booking.sessionDate,
      startTime: createdOrder.booking.startTime,
      endTime: createdOrder.booking.endTime,
      attendeeEmail: createdOrder.booking.customerEmail,
    })
      .then((evt) => {
        if (cancelled) return;
        setCalendarSyncedLink(evt.htmlLink);
        setCalendarSyncStatus('synced');
      })
      .catch((err: any) => {
        if (cancelled) return;
        setCalendarSyncStatus('error');
        setCalendarSyncError(err?.message || 'Google Calendar auto-sync failed');
      });

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    settled,
    createdOrder,
    syncToGoogleCalendar,
    calendarSyncedLink,
    packages,
    packageId,
    merchants,
    merchantId,
  ]);

  if (!isOpen) return null;

  const selectedPkg = packages.find((p) => p.id === packageId) || merchantPackages[0];
  const selectedMerchant = merchants.find((m) => m.id === merchantId) || availableMerchants[0];

  const timeSlots = ['07:00', '09:00', '13:00', '16:00'];

  const isSlotBooked = (slot: string) =>
    bookings.some(
      (b) =>
        b.merchantId === merchantId &&
        b.sessionDate === sessionDate &&
        b.startTime === slot &&
        b.status !== 'cancelled'
    );

  const handleCheckGoogleCalendar = async () => {
    setCheckingCal(true);
    setErrorMsg('');
    try {
      const busy = await checkCalendarFreeBusy(sessionDate);
      setCalendarBusySlots(busy);
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not query Google Calendar availability');
    } finally {
      setCheckingCal(false);
    }
  };

  const handleScoutVenues = async () => {
    if (!venueQuery.trim()) return;
    setScouting(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/ai/venue-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: venueQuery,
          latitude: selectedMerchant?.latitude,
          longitude: selectedMerchant?.longitude,
          language,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Venue search failed');
      setVenueResults(data.places || []);
      setVenueSummary(data.text || '');
    } catch (err: any) {
      setErrorMsg(err.message || 'Maps Grounding unavailable');
    } finally {
      setScouting(false);
    }
  };

  const handleSubmitBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPkg) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const startHour = Number(startTime.split(':')[0]);
      const durHours = Math.max(1, Math.round(selectedPkg.durationMinutes / 60));
      const endTime = `${String((startHour + durHours) % 24).padStart(2, '0')}:00`;

      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantId,
          packageId: selectedPkg.id,
          sessionDate,
          startTime,
          endTime,
          venueName: venueName || selectedMerchant?.address || 'Studio Location',
          venueLat: selectedMerchant?.latitude ?? -6.2088,
          venueLng: selectedMerchant?.longitude ?? 106.8456,
          customerName,
          customerEmail,
          customerWhatsapp,
          notes,
          currency: gateway === 'stripe' ? 'USD' : currency,
          gateway,
          amountMode: gateway === 'stripe' ? 'auto' : amountMode,
          customAmountIdr:
            gateway !== 'stripe' && amountMode === 'custom'
              ? Math.max(1000, Math.round(customAmountIdr || selectedPkg.priceIdr))
              : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create booking');
      setCreatedOrder({
        booking: data.booking,
        payment: data.payment,
        qrDataUrl: data.qrDataUrl || '',
      });
      const now = Date.now();
      setQrisIssuedAt(now);
      setQrisNowMs(now);
      await onRefreshData();
    } catch (err: any) {
      setErrorMsg(err.message || 'Booking submission error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPayment = async () => {
    if (!createdOrder) return;
    setConfirmingPay(true);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/payments/${createdOrder.payment.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ externalRef: `SETTLED-${Date.now()}` }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Payment confirmation failed');
      setSettled(true);
      await onRefreshData();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to confirm payment');
    } finally {
      setConfirmingPay(false);
    }
  };

  const handleSyncToGoogleCalendar = async () => {
    if (!createdOrder) return;
    setErrorMsg('');
    try {
      const evt = await createShootCalendarEvent({
        summary: `${selectedMerchant?.studioName || 'LensaStudio'} — ${selectedPkg?.title || 'Photo Session'} (${createdOrder.booking.bookingCode})`,
        location: createdOrder.booking.venueName,
        description: `Booking ${createdOrder.booking.bookingCode} · Client: ${createdOrder.booking.customerName} (${createdOrder.booking.customerWhatsapp})`,
        sessionDate: createdOrder.booking.sessionDate,
        startTime: createdOrder.booking.startTime,
        endTime: createdOrder.booking.endTime,
        attendeeEmail: createdOrder.booking.customerEmail,
      });
      setCalendarSyncedLink(evt.htmlLink);
      setCalendarConfirmOpen(false);
    } catch (err: any) {
      setErrorMsg(err.message || 'Calendar sync failed');
      setCalendarConfirmOpen(false);
    }
  };

  const handlePollProviderStatus = async () => {
    if (!createdOrder) return;
    setConfirmingPay(true);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/payments/${createdOrder.payment.id}/poll`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Provider status check failed');
      setPollingStatusMsg(data.message || data.providerStatusRaw || 'Checked provider');
      if (data.settled) {
        setSettled(true);
      }
      await onRefreshData();
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not query provider API');
    } finally {
      setConfirmingPay(false);
    }
  };

  const handleRegenerateQris = async (nextMode: 'auto' | 'custom', overrideAmountIdr?: number) => {
    if (!createdOrder) return;
    setRegeneratingQris(true);
    setErrorMsg('');
    try {
      const targetNominal =
        nextMode === 'custom'
          ? Math.max(1000, Math.round(overrideAmountIdr ?? customAmountIdr))
          : undefined;
      const res = await fetch(`/api/payments/${createdOrder.payment.id}/regenerate-qris`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingCode: createdOrder.booking.bookingCode,
          amountMode: nextMode,
          customAmountIdr: targetNominal,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to regenerate dynamic QRIS');
      setAmountMode(nextMode);
      if (typeof data.amountIdr === 'number') {
        setCustomAmountIdr(data.amountIdr);
      }
      setCreatedOrder((prev) =>
        prev
          ? {
              ...prev,
              payment: data.payment,
              qrDataUrl: data.qrDataUrl || prev.qrDataUrl,
            }
          : prev
      );
      const now = Date.now();
      setQrisIssuedAt(now);
      setQrisNowMs(now);
      setPollingStatusMsg(
        `QRIS Tag 54 regenerated (${formatCurrency(data.amountIdr, undefined, 'IDR')})`
      );
      await onRefreshData();
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to regenerate dynamic QRIS');
    } finally {
      setRegeneratingQris(false);
    }
  };

  const qrisElapsedSec = Math.max(0, Math.floor((qrisNowMs - qrisIssuedAt) / 1000));
  const qrisRemainingSec = Math.max(0, totalQrisSeconds - qrisElapsedSec);
  const qrisExpired =
    Boolean(createdOrder) &&
    !settled &&
    createdOrder?.payment.gateway !== 'stripe' &&
    qrisRemainingSec === 0;
  const qrisProgressPct =
    totalQrisSeconds > 0 ? Math.min(100, Math.max(0, (qrisRemainingSec / totalQrisSeconds) * 100)) : 0;

  const resetAndClose = () => {
    setCreatedOrder(null);
    setSettled(false);
    setPollingStatusMsg('');
    setCalendarSyncedLink('');
    setCalendarSyncStatus('idle');
    setCalendarSyncError('');
    calendarAutoSyncedRef.current = null;
    setErrorMsg('');
    setAmountMode('auto');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-2xl rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] p-6 md:p-8 my-8 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-4 mb-6">
          <h2 className="font-editorial text-2xl font-semibold">{t.title}</h2>
          <button
            type="button"
            aria-label="Close modal"
            onClick={resetAndClose}
            className="h-9 w-9 flex items-center justify-center rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {errorMsg && (
          <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
            {errorMsg}
          </div>
        )}

        {!createdOrder && availableMerchants.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-6 text-xs text-[var(--text-muted)] space-y-2">
            <p className="font-semibold text-[var(--text-primary)]">
              {language === 'id'
                ? 'Belum ada studio aktif pada mode lingkungan ini.'
                : 'No live studio merchants configured in this environment yet.'}
            </p>
            <p>
              {language === 'id'
                ? 'Data demo seed disembunyikan pada mode Production. Tambahkan studio nyata melalui database SQL atau kembali ke mode Demo / Staging.'
                : 'Demo seed studios are hidden in Production mode. Provision live studios in PostgreSQL or switch back to Demo / Staging mode.'}
            </p>
          </div>
        ) : !createdOrder ? (
          <form onSubmit={handleSubmitBooking} className="space-y-5 text-sm">
            {/* Studio & Package */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                  {t.selectStudio}
                </label>
                <select
                  value={merchantId}
                  onChange={(e) => setMerchantId(Number(e.target.value))}
                  disabled={tenancyMode === 'single_merchant'}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm"
                >
                  {availableMerchants.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.studioName} ({m.city})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                  {t.selectPackage}
                </label>
                <select
                  value={packageId}
                  onChange={(e) => setPackageId(Number(e.target.value))}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm"
                >
                  {merchantPackages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} — {formatCurrency(p.priceIdr, p.priceUsd, currency)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Date & Time Slots */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[var(--text-muted)]">
                    {t.dateLabel}
                  </label>
                  {getWorkspaceAccessToken() && (
                    <button
                      type="button"
                      onClick={handleCheckGoogleCalendar}
                      disabled={checkingCal}
                      className="text-[11px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      {checkingCal ? 'Checking...' : 'Check Google Calendar'}
                    </button>
                  )}
                </div>
                <input
                  type="date"
                  required
                  value={sessionDate}
                  onChange={(e) => setSessionDate(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm font-mono-tabular"
                />
                {calendarBusySlots.length > 0 && (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    {calendarBusySlots.length} busy block(s) found on your Google Calendar for this day.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                  {t.timeLabel}
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {timeSlots.map((slot) => {
                    const booked = isSlotBooked(slot);
                    return (
                      <button
                        key={slot}
                        type="button"
                        disabled={booked}
                        onClick={() => setStartTime(slot)}
                        className={`py-2 rounded-lg border text-xs font-mono-tabular transition-colors cursor-pointer ${
                          booked
                            ? 'opacity-40 cursor-not-allowed border-[var(--border-hairline)] line-through'
                            : startTime === slot
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--text-primary)]'
                        }`}
                      >
                        {slot}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Venue + Maps Grounding */}
            <div>
              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                {t.venueLabel}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  placeholder={t.venuePlaceholder}
                  value={venueName}
                  onChange={(e) => setVenueName(e.target.value)}
                  className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm"
                />
              </div>

              {venueAiAllowed && (
                <>
                  <div className="mt-2.5 flex gap-2">
                    <input
                      type="text"
                      placeholder={
                        language === 'id'
                          ? 'Cari inspirasi lokasi nyata (mis. taman heritage Jakarta, resort Ubud)...'
                          : 'Scout real venues via Google Maps Grounding (e.g. heritage courtyard Ubud)...'
                      }
                      value={venueQuery}
                      onChange={(e) => setVenueQuery(e.target.value)}
                      className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleScoutVenues}
                      disabled={scouting}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs font-medium hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>{scouting ? '...' : t.scoutVenue}</span>
                    </button>
                  </div>

                  {(venueResults.length > 0 || venueSummary) && (
                    <div className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3 text-xs space-y-2">
                      {venueSummary && (
                        <p className="text-[var(--text-muted)] leading-relaxed">{venueSummary}</p>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {venueResults.map((place, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2"
                          >
                            <button
                              type="button"
                              onClick={() => setVenueName(place.title)}
                              className="flex items-center gap-1.5 text-left font-medium text-[var(--text-primary)] hover:underline truncate cursor-pointer"
                            >
                              <MapPin className="w-3.5 h-3.5 shrink-0 text-[var(--accent-primary)]" />
                              <span className="truncate">{place.title}</span>
                            </button>
                            <a
                              href={place.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
                              title="Open in Google Maps"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Client Details */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                  {t.nameLabel}
                </label>
                <input
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                  {t.emailLabel}
                </label>
                <input
                  type="email"
                  required
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                  {t.whatsappLabel}
                </label>
                <input
                  type="tel"
                  required
                  value={customerWhatsapp}
                  onChange={(e) => setCustomerWhatsapp(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm font-mono-tabular"
                />
              </div>
            </div>

            {/* Payment Gateway */}
            <div>
              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                {t.paymentMethod}
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { id: 'qris_gopay', label: 'QRIS GoPay (ID)' },
                    { id: 'midtrans', label: 'Midtrans VA' },
                    { id: 'xendit', label: 'Xendit VA' },
                    { id: 'stripe', label: 'Stripe Card (USD)' },
                  ] as const
                ).map((gw) => (
                  <button
                    key={gw.id}
                    type="button"
                    onClick={() => setGateway(gw.id)}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      gateway === gw.id
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                    }`}
                  >
                    {gw.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Dynamic QRIS Amount Mode (Auto Service Price vs Custom / DP like WHMCS) */}
            {gateway !== 'stripe' && selectedPkg && (
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text-primary)]">
                    {language === 'id'
                      ? 'Nominal Tagihan & Dynamic QRIS (WHMCS)'
                      : 'Dynamic QRIS Billing Nominal (WHMCS)'}
                  </span>
                  <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setAmountMode('auto')}
                      className={`px-2.5 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        amountMode === 'auto'
                          ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {language === 'id' ? 'Auto (Harga Jasa)' : 'Auto (Service Price)'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAmountMode('custom')}
                      className={`px-2.5 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        amountMode === 'custom'
                          ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {language === 'id' ? 'Custom Nominal / DP' : 'Custom Nominal / DP'}
                    </button>
                  </div>
                </div>

                {amountMode === 'custom' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setCustomAmountIdr(Math.max(1000, Math.round(selectedPkg.priceIdr * 0.3)))}
                        className="px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[11px] font-mono-tabular hover:bg-[var(--bg-canvas)] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        30% DP
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustomAmountIdr(Math.max(1000, Math.round(selectedPkg.priceIdr * 0.5)))}
                        className="px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[11px] font-mono-tabular hover:bg-[var(--bg-canvas)] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        50% DP
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustomAmountIdr(selectedPkg.priceIdr)}
                        className="px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[11px] font-mono-tabular hover:bg-[var(--bg-canvas)] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Full
                      </button>
                    </div>
                    <div>
                      <input
                        type="number"
                        min={1000}
                        step={10000}
                        value={customAmountIdr}
                        onChange={(e) => setCustomAmountIdr(Number(e.target.value))}
                        aria-label="Custom QRIS nominal IDR"
                        className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-mono-tabular"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                {t.notesLabel}
              </label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm"
              />
            </div>

            {/* Sync to Google Calendar Opt-In Toggle */}
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-3 flex items-center justify-between gap-4">
              <div className="flex items-start gap-2.5">
                <Calendar className="w-4 h-4 text-[var(--accent-primary)] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    {language === 'id' ? 'Sinkronkan ke Google Calendar' : 'Sync to Google Calendar'}
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                    {getWorkspaceAccessToken()
                      ? language === 'id'
                        ? 'Otomatis membuat undangan kalender saat pembayaran berhasil.'
                        : 'Automatically add session invite to your Google Calendar upon settlement.'
                      : language === 'id'
                        ? 'Login Google SSO untuk aktifkan sinkronisasi kalender otomatis saat lunas.'
                        : 'Sign in with Google SSO to enable automatic calendar invites once paid.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={syncToGoogleCalendar}
                aria-label="Sync to Google Calendar"
                onClick={() => setSyncToGoogleCalendar((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                  syncToGoogleCalendar
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    syncToGoogleCalendar ? 'translate-x-5.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-4">
              <div>
                <span className="text-xs text-[var(--text-muted)]">
                  {amountMode === 'custom' && gateway !== 'stripe'
                    ? language === 'id'
                      ? 'Total QRIS Saat Ini (Custom / DP)'
                      : 'QRIS Due Now (Custom / DP)'
                    : 'Total'}
                </span>
                <div className="font-mono-tabular text-lg font-semibold">
                  {selectedPkg
                    ? formatCurrency(
                        amountMode === 'custom' && gateway !== 'stripe'
                          ? Math.max(1000, Math.round(customAmountIdr || selectedPkg.priceIdr))
                          : selectedPkg.priceIdr,
                        selectedPkg.priceUsd,
                        gateway === 'stripe' ? 'USD' : currency
                      )
                    : '-'}
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
              >
                {submitting ? 'Processing...' : t.submitBooking}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-col md:flex-row items-center gap-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-6">
              {createdOrder.qrDataUrl ? (
                <div className="shrink-0 space-y-2.5">
                  <div className="relative rounded-xl bg-white p-3.5 border-2 border-[var(--accent-primary)]/40 shadow-sm overflow-hidden">
                    {/* Corner Viewfinder Brackets */}
                    <span className="pointer-events-none absolute top-1.5 left-1.5 h-3.5 w-3.5 border-t-2 border-l-2 border-[var(--accent-primary)] rounded-tl-xs" />
                    <span className="pointer-events-none absolute top-1.5 right-1.5 h-3.5 w-3.5 border-t-2 border-r-2 border-[var(--accent-primary)] rounded-tr-xs" />
                    <span className="pointer-events-none absolute bottom-1.5 left-1.5 h-3.5 w-3.5 border-b-2 border-l-2 border-[var(--accent-primary)] rounded-bl-xs" />
                    <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-3.5 w-3.5 border-b-2 border-r-2 border-[var(--accent-primary)] rounded-br-xs" />

                    {/* Active Animated QRIS Scan Line */}
                    {!settled && !qrisExpired && createdOrder.payment.gateway !== 'stripe' && (
                      <div
                        aria-hidden="true"
                        className="animate-qris-scan pointer-events-none absolute inset-x-2 top-3 z-10 h-1 rounded-full bg-gradient-to-r from-transparent via-[var(--accent-primary)] to-transparent shadow-[0_0_10px_var(--accent-primary)]"
                      />
                    )}

                    <img
                      src={createdOrder.qrDataUrl}
                      alt="QRIS GoPay Dynamic QR"
                      className={`h-44 w-44 object-contain transition-opacity ${
                        qrisExpired ? 'opacity-20 blur-[1px]' : 'opacity-100'
                      }`}
                    />

                    {/* Settled Badge */}
                    {settled && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center bg-emerald-950/75 text-white p-3 text-center">
                        <CheckCircle2 className="w-8 h-8 text-emerald-400 mb-1" />
                        <span className="text-xs font-semibold">QRIS Settled</span>
                      </div>
                    )}

                    {/* Expired Lockout Overlay */}
                    {qrisExpired && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/75 text-white p-3 text-center gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wide text-amber-300">
                          {language === 'id' ? 'QRIS Kedaluwarsa' : 'QRIS Expired'}
                        </span>
                        <button
                          type="button"
                          disabled={regeneratingQris}
                          onClick={() => handleRegenerateQris(amountMode, customAmountIdr)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-[11px] font-semibold cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${regeneratingQris ? 'animate-spin' : ''}`} />
                          <span>{language === 'id' ? 'Buat Ulang QRIS' : 'Regenerate QRIS'}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Live Countdown Timer Bar */}
                  {!settled && createdOrder.payment.gateway !== 'stripe' && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                        <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                          <Clock className="w-3 h-3" />
                          <span>{language === 'id' ? 'Berlaku' : 'Expires'}</span>
                        </span>
                        <span
                          className={`font-semibold ${
                            qrisExpired
                              ? 'text-red-600 dark:text-red-400'
                              : qrisRemainingSec <= 120
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {formatCountdownClock(qrisRemainingSec)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[var(--border-hairline)] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-500 ${
                            qrisRemainingSec <= 120
                              ? 'bg-amber-500'
                              : 'bg-[var(--accent-primary)]'
                          }`}
                          style={{ width: `${qrisProgressPct}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex h-44 w-44 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                  <QrCode className="w-12 h-12 text-[var(--text-muted)]" />
                </div>
              )}

              <div className="space-y-2.5 text-sm flex-1 w-full">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono-tabular text-xs text-[var(--text-muted)]">
                    {createdOrder.booking.bookingCode} · {createdOrder.payment.gateway.toUpperCase()}
                  </div>
                  {!settled && (
                    <button
                      type="button"
                      onClick={() => setSyncToGoogleCalendar((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                        syncToGoogleCalendar
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--text-primary)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                      }`}
                    >
                      <Calendar className="w-3 h-3 text-[var(--accent-primary)]" />
                      <span>
                        {syncToGoogleCalendar
                          ? language === 'id'
                            ? 'Auto Calendar: ON'
                            : 'Auto Calendar: ON'
                          : language === 'id'
                            ? 'Auto Calendar: OFF'
                            : 'Auto Calendar: OFF'}
                      </span>
                    </button>
                  )}
                </div>
                <div className="font-mono-tabular text-2xl font-bold">
                  {createdOrder.payment.currency === 'USD'
                    ? formatCurrency(
                        createdOrder.booking.totalAmountIdr,
                        createdOrder.payment.amount,
                        'USD'
                      )
                    : formatCurrency(createdOrder.payment.amount, undefined, 'IDR')}
                </div>
                {createdOrder.payment.currency !== 'USD' &&
                  createdOrder.payment.amount !== createdOrder.booking.totalAmountIdr && (
                    <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                      {language === 'id' ? 'Nilai Paket Penuh:' : 'Full Package Value:'}{' '}
                      {formatCurrency(createdOrder.booking.totalAmountIdr, undefined, 'IDR')}
                    </div>
                  )}
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  {t.qrisInstruction}
                </p>
                {createdOrder.payment.qrisPayload && (
                  <details className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                    <summary className="cursor-pointer hover:text-[var(--text-primary)]">
                      EMVCo QRIS Payload
                    </summary>
                    <p className="mt-1 break-all bg-[var(--bg-surface)] p-2 rounded border border-[var(--border-hairline)]">
                      {createdOrder.payment.qrisPayload}
                    </p>
                  </details>
                )}
                {!settled && createdOrder.payment.gateway !== 'stripe' && (
                  <div className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[var(--text-primary)]">
                        {language === 'id'
                          ? 'Regenerate Dynamic QRIS (Auto / Custom DP)'
                          : 'Regenerate Dynamic QRIS (Auto / Custom DP)'}
                      </span>
                      <div className="inline-flex rounded border border-[var(--border-hairline)] p-0.5 text-[10px]">
                        <button
                          type="button"
                          onClick={() => handleRegenerateQris('auto')}
                          disabled={regeneratingQris}
                          className={`px-2 py-0.5 rounded whitespace-nowrap shrink-0 cursor-pointer ${
                            amountMode === 'auto'
                              ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          Auto Jasa
                        </button>
                        <button
                          type="button"
                          onClick={() => setAmountMode('custom')}
                          disabled={regeneratingQris}
                          className={`px-2 py-0.5 rounded whitespace-nowrap shrink-0 cursor-pointer ${
                            amountMode === 'custom'
                              ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          Custom / DP
                        </button>
                      </div>
                    </div>

                    {amountMode === 'custom' && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={regeneratingQris}
                          onClick={() =>
                            handleRegenerateQris(
                              'custom',
                              Math.max(1000, Math.round(createdOrder.booking.totalAmountIdr * 0.3))
                            )
                          }
                          className="px-2 py-1 rounded border border-[var(--border-hairline)] text-[10px] font-mono-tabular hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          30% DP
                        </button>
                        <button
                          type="button"
                          disabled={regeneratingQris}
                          onClick={() =>
                            handleRegenerateQris(
                              'custom',
                              Math.max(1000, Math.round(createdOrder.booking.totalAmountIdr * 0.5))
                            )
                          }
                          className="px-2 py-1 rounded border border-[var(--border-hairline)] text-[10px] font-mono-tabular hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          50% DP
                        </button>
                        <input
                          type="number"
                          min={1000}
                          step={10000}
                          value={customAmountIdr}
                          onChange={(e) => setCustomAmountIdr(Number(e.target.value))}
                          className="w-28 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] font-mono-tabular"
                        />
                        <button
                          type="button"
                          disabled={regeneratingQris}
                          onClick={() => handleRegenerateQris('custom', customAmountIdr)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${regeneratingQris ? 'animate-spin' : ''}`}
                          />
                          <span>{regeneratingQris ? '...' : 'Regenerate QRIS'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {settled ? (
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-medium">{t.paymentSuccess}</p>
                    <p className="font-mono-tabular text-xs opacity-90">
                      Invoice INV-{(createdOrder.booking.sessionDate || '2026').slice(0, 4)}-
                      {(() => {
                        const sfx = String(createdOrder.booking.bookingCode || '').split('-').pop();
                        return sfx && /^\d+$/.test(sfx)
                          ? sfx.padStart(4, '0')
                          : String(createdOrder.booking.id).padStart(4, '0');
                      })()}{' '}
                      · QRIS Ref {createdOrder.payment.externalRef}
                    </p>
                    <p className="text-xs opacity-80">
                      WhatsApp &rarr; {createdOrder.booking.customerWhatsapp} · Email &rarr;{' '}
                      {createdOrder.booking.customerEmail}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const pdfUrl = `/api/invoices/${createdOrder.booking.id}/pdf?bookingCode=${encodeURIComponent(
                          createdOrder.booking.bookingCode
                        )}`;
                        const res = await fetch(pdfUrl);
                        if (!res.ok) throw new Error('Unable to download invoice PDF');
                        const blob = await res.blob();
                        const objUrl = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        const year = (createdOrder.booking.sessionDate || '2026').slice(0, 4);
                        const sfx = String(createdOrder.booking.bookingCode || '').split('-').pop();
                        const seq =
                          sfx && /^\d+$/.test(sfx)
                            ? sfx.padStart(4, '0')
                            : String(createdOrder.booking.id).padStart(4, '0');
                        a.href = objUrl;
                        a.download = `INV-${year}-${seq}.pdf`;
                        a.click();
                        URL.revokeObjectURL(objUrl);
                      } catch (err) {
                        console.error(err);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>{language === 'id' ? 'Unduh Invoice PDF' : 'Download PDF Receipt'}</span>
                  </button>

                  {getWorkspaceAccessToken() && !calendarSyncedLink && (
                    <button
                      type="button"
                      onClick={() => setCalendarConfirmOpen(true)}
                      className="flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs font-medium hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Calendar className="w-4 h-4" />
                      <span>
                        {language === 'id'
                          ? 'Sinkronkan ke Google Calendar'
                          : 'Sync Event to Google Calendar'}
                      </span>
                    </button>
                  )}
                </div>

                {calendarSyncStatus === 'syncing' && (
                  <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs text-[var(--text-muted)]">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--accent-primary)]" />
                    <span>
                      {language === 'id'
                        ? 'Menyinkronkan jadwal sesi ke Google Calendar Anda...'
                        : 'Auto-syncing session invite to your Google Calendar...'}
                    </span>
                  </div>
                )}

                {calendarSyncStatus === 'needs_auth' && !calendarSyncedLink && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2.5">
                    <span>
                      {language === 'id'
                        ? 'Auto-sync Google Calendar aktif, namun izin Kalender belum diberikan pada sesi SSO dasar Anda.'
                        : 'Google Calendar auto-sync is enabled, but Calendar permissions have not been granted on your session yet.'}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        setCalendarSyncError('');
                        try {
                          const ws = await authorizeWorkspaceScopes(CALENDAR_SCOPES);
                          if (ws.workspaceAccessToken) {
                            await handleSyncToGoogleCalendar();
                            setCalendarSyncStatus('synced');
                          }
                        } catch (err) {
                          if (!isFirebaseAuthCancellation(err)) {
                            setCalendarSyncError(getFriendlyAuthErrorMessage(err, language));
                          }
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      <span>
                        {language === 'id' ? 'Izinkan Google Calendar' : 'Authorize Google Calendar'}
                      </span>
                    </button>
                  </div>
                )}

                {calendarSyncStatus === 'error' && calendarSyncError && !calendarSyncedLink && (
                  <div className="rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                    {calendarSyncError}
                  </div>
                )}

                {calendarSyncedLink && (
                  <a
                    href={calendarSyncedLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:underline"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>
                      {calendarSyncStatus === 'synced'
                        ? language === 'id'
                          ? 'Otomatis Tersinkron ke Google Calendar'
                          : 'Auto-Synced to Google Calendar'
                        : 'Google Calendar Event Created'}
                    </span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}

                {calendarConfirmOpen && (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-4 text-xs space-y-3">
                    <p className="font-medium text-[var(--text-primary)]">
                      Confirm adding shoot &ldquo;{createdOrder.booking.bookingCode}&rdquo; on{' '}
                      {createdOrder.booking.sessionDate} ({createdOrder.booking.startTime}) to your
                      primary Google Calendar?
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleSyncToGoogleCalendar}
                        className="px-3 py-1.5 rounded-md bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                      >
                        Confirm Create Event
                      </button>
                      <button
                        type="button"
                        onClick={() => setCalendarConfirmOpen(false)}
                        className="px-3 py-1.5 rounded-md border border-[var(--border-hairline)] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={resetAndClose}
                    className="px-4 py-2 rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] text-xs font-semibold cursor-pointer"
                  >
                    {language === 'id' ? 'Selesai' : 'Done'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-3 text-xs text-[var(--text-muted)] space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-tabular font-semibold text-[var(--text-primary)] uppercase">
                      {sseConnected ? 'SSE Live Stream Active' : 'Connecting Stream'} ·{' '}
                      {environmentPolicy?.mode || 'demo'}
                    </span>
                    <span className="font-mono-tabular text-[11px]">
                      {pollingStatusMsg ||
                        (language === 'id'
                          ? 'Polling status QRIS otomatis aktif'
                          : 'Auto-polling payment provider status')}
                    </span>
                  </div>
                  {!allowSimulation && (
                    <p>
                      {language === 'id'
                        ? 'Simulasi bayar 1-klik dinonaktifkan. Sistem menunggu settlement webhook resmi dari gateway.'
                        : 'One-click payment simulation is disabled in this environment. Waiting for verified gateway webhook settlement.'}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={resetAndClose}
                    className="px-4 py-2 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
                  >
                    {language === 'id' ? 'Bayar Nanti' : 'Pay Later'}
                  </button>
                  <button
                    type="button"
                    onClick={handlePollProviderStatus}
                    disabled={confirmingPay || qrisExpired}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-45 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${confirmingPay ? 'animate-spin' : ''}`} />
                    <span>
                      {language === 'id' ? 'Cek Status API Provider' : 'Poll Provider Status'}
                    </span>
                  </button>
                  {allowSimulation && (
                    <button
                      type="button"
                      onClick={handleConfirmPayment}
                      disabled={confirmingPay || qrisExpired}
                      className="px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
                    >
                      {confirmingPay ? 'Verifying...' : t.confirmPayment}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
