import React from 'react';
import {
  AppLanguage,
  Booking,
  InvoiceTaxMode,
  Merchant,
  PackageItem,
  Payment,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { Clock, Copy, Download, MessageCircle, QrCode, RefreshCw, X } from 'lucide-react';

interface DynamicQrisModalProps {
  isOpen: boolean;
  initialBookingId?: number | null;
  merchants: Merchant[];
  bookings: Booking[];
  packages: PackageItem[];
  payments: Payment[];
  paymentConfigJson?: string;
  language: AppLanguage;
  onClose: () => void;
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

function parseQrisExpiryMinutesModal(raw?: string): number {
  if (!raw) return 15;
  try {
    const parsed = JSON.parse(raw);
    const val = Number(parsed?.qrisExpiryMinutes);
    if (Number.isFinite(val) && val >= 1) return Math.min(1440, Math.round(val));
  } catch {
    // ignore
  }
  return 15;
}

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const DynamicQrisModal: React.FC<DynamicQrisModalProps> = ({
  isOpen,
  initialBookingId,
  merchants,
  bookings,
  packages,
  payments,
  paymentConfigJson,
  language,
  onClose,
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [selectedBookingId, setSelectedBookingId] = React.useState<string>(
    initialBookingId ? String(initialBookingId) : bookings[0] ? String(bookings[0].id) : 'custom'
  );
  const [merchantId, setMerchantId] = React.useState<number>(merchants[0]?.id || 1);
  const [referenceCode, setReferenceCode] = React.useState('');
  const [amountMode, setAmountMode] = React.useState<'auto' | 'custom'>('auto');
  const [customAmountIdr, setCustomAmountIdr] = React.useState<number>(1500000);
  const [taxMode, setTaxMode] = React.useState<InvoiceTaxMode>('inclusive');
  const [updatePaymentRecord, setUpdatePaymentRecord] = React.useState(true);
  const [generating, setGenerating] = React.useState(false);
  const [result, setResult] = React.useState<{
    invoiceNumber: string;
    referenceCode: string;
    amountIdr: number;
    qrisPayload: string;
    qrDataUrl: string;
    merchantName: string;
  } | null>(null);
  const expiryMinutes = React.useMemo(
    () => parseQrisExpiryMinutesModal(paymentConfigJson),
    [paymentConfigJson]
  );
  const totalSeconds = expiryMinutes * 60;
  const [generatedAtMs, setGeneratedAtMs] = React.useState<number>(() => Date.now());
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());

  React.useEffect(() => {
    if (!isOpen) return;
    if (initialBookingId) {
      setSelectedBookingId(String(initialBookingId));
    } else if (bookings[0]) {
      setSelectedBookingId(String(bookings[0].id));
    }
    setResult(null);
  }, [isOpen, initialBookingId, bookings]);

  React.useEffect(() => {
    if (!isOpen || !result) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isOpen, result]);

  const activeBooking =
    selectedBookingId !== 'custom'
      ? bookings.find((b) => String(b.id) === selectedBookingId)
      : undefined;
  const activePkg = activeBooking
    ? packages.find((p) => p.id === activeBooking.packageId)
    : undefined;
  const activePayment = activeBooking
    ? payments.find((p) => p.bookingId === activeBooking.id)
    : undefined;

  React.useEffect(() => {
    if (activeBooking) {
      setMerchantId(activeBooking.merchantId);
      setReferenceCode(activeBooking.bookingCode);
      setCustomAmountIdr(
        activePayment?.amount || activePkg?.priceIdr || activeBooking.totalAmountIdr || 1500000
      );
    } else if (!referenceCode) {
      setReferenceCode(`INV-2026-${Math.floor(1000 + Math.random() * 8999)}`);
    }
  }, [activeBooking?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isOpen) return null;

  const autoBaseIdr =
    activePkg?.priceIdr || activeBooking?.totalAmountIdr || 1500000;
  const previewAmount =
    amountMode === 'custom'
      ? Math.max(1000, Math.round(customAmountIdr || 0))
      : autoBaseIdr;
  const previewFinalIdr =
    taxMode === 'exclusive' ? Math.round(previewAmount * 1.11) : previewAmount;

  const handleGenerate = async (sendWhatsapp = false) => {
    setGenerating(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error('Sign in with Google SSO first to generate WHMCS invoice QRIS.');
      }
      const res = await fetch('/api/qris/generate-custom', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          bookingId: activeBooking?.id,
          merchantId: activeBooking?.merchantId || merchantId,
          referenceCode,
          amountMode,
          customAmountIdr: previewAmount,
          taxMode,
          updatePaymentRecord,
          sendWhatsapp,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Dynamic QRIS generation failed');
      setResult(data);
      const issued = Date.now();
      setGeneratedAtMs(issued);
      setNowMs(issued);
      await onRefreshData();
      if (sendWhatsapp) {
        onNotifyOk(
          data.whatsappDispatch?.ok
            ? `Dynamic QRIS (${data.invoiceNumber}) sent via WhatsApp.`
            : `Dynamic QRIS generated (${data.invoiceNumber}); WhatsApp status: ${data.whatsappDispatch?.detail || 'queued'}.`
        );
      } else {
        onNotifyOk(
          `Dynamic QRIS generated for ${data.invoiceNumber} — Rp ${Number(data.amountIdr).toLocaleString('id-ID')}.`
        );
      }
    } catch (err: any) {
      onNotifyErr(err.message || 'Dynamic QRIS generation failed');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xl p-6 space-y-5 text-xs">
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-base font-semibold">
              <QrCode className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {language === 'id'
                  ? 'Generate Dynamic QRIS Invoice (Auto Harga Jasa / Custom Nominal)'
                  : 'Generate Dynamic QRIS Invoice (Auto Service Price / Custom Nominal)'}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              Computes exact EMVCo CRC-16 Tag 54 QRIS linked to the booking payment record for real-time settlement.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Controls */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-[var(--text-muted)] mb-1">Target Invoice / Booking</label>
            <select
              value={selectedBookingId}
              onChange={(e) => setSelectedBookingId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              {bookings.map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {b.bookingCode} · {b.customerName} ({b.status})
                </option>
              ))}
              <option value="custom">+ Standalone Custom Invoice Ref</option>
            </select>
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">Merchant Studio / NMID</label>
            <select
              disabled={Boolean(activeBooking)}
              value={activeBooking?.merchantId || merchantId}
              onChange={(e) => setMerchantId(Number(e.target.value))}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 disabled:opacity-60"
            >
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.studioName} ({m.qrisMerchantId})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">Amount Source Mode</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAmountMode('auto')}
                className={`px-3 py-2 rounded-lg border font-medium cursor-pointer ${
                  amountMode === 'auto'
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
                }`}
              >
                Auto (Harga Jasa)
              </button>
              <button
                type="button"
                onClick={() => setAmountMode('custom')}
                className={`px-3 py-2 rounded-lg border font-medium cursor-pointer ${
                  amountMode === 'custom'
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
                }`}
              >
                Custom / DP Nominal
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">Invoice Reference (Tag 62)</label>
            <input
              type="text"
              value={referenceCode}
              onChange={(e) => setReferenceCode(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
            />
          </div>

          {amountMode === 'custom' ? (
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                Custom IDR Nominal (min Rp 1.000)
              </label>
              <input
                type="number"
                min={1000}
                step={5000}
                value={customAmountIdr}
                onChange={(e) => setCustomAmountIdr(Number(e.target.value))}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
              <div className="flex gap-1.5 mt-1.5">
                {[0.3, 0.5, 1].map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() => setCustomAmountIdr(Math.round(autoBaseIdr * ratio))}
                    className="px-2 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)] font-mono-tabular cursor-pointer"
                  >
                    {ratio === 1 ? '100% Full' : `${Math.round(ratio * 100)}% DP`}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                Service Package Price (Auto)
              </label>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2 font-mono-tabular font-semibold">
                Rp {autoBaseIdr.toLocaleString('id-ID')}
              </div>
            </div>
          )}

          <div>
            <label className="block text-[var(--text-muted)] mb-1">PPN 11% Tax Handling</label>
            <select
              value={taxMode}
              onChange={(e) => setTaxMode(e.target.value as InvoiceTaxMode)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="inclusive">Tax Inclusive (Included in Total)</option>
              <option value="exclusive">Tax Exclusive (+11% Added to QRIS)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
          <div className="space-y-0.5">
            <div className="text-[var(--text-muted)]">Exact QRIS Tag 54 Nominal</div>
            <div className="font-mono-tabular text-lg font-bold text-[var(--text-primary)]">
              Rp {previewFinalIdr.toLocaleString('id-ID')}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {activeBooking && activePayment?.status !== 'paid' && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={updatePaymentRecord}
                  onChange={(e) => setUpdatePaymentRecord(e.target.checked)}
                />
                <span>Sync pending payment record</span>
              </label>
            )}
            <button
              type="button"
              disabled={generating}
              onClick={() => handleGenerate(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
              <span>{generating ? 'Generating...' : 'Generate Dynamic QRIS'}</span>
            </button>
          </div>
        </div>

        {/* Rendered Output QR Card */}
        {result && (() => {
          const elapsed = Math.max(0, Math.floor((nowMs - generatedAtMs) / 1000));
          const remaining = Math.max(0, totalSeconds - elapsed);
          const expired = remaining === 0;
          const progressPct = totalSeconds > 0 ? Math.min(100, Math.max(0, (remaining / totalSeconds) * 100)) : 0;

          return (
          <div className="flex flex-col sm:flex-row items-center gap-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-5">
            <div className="shrink-0 space-y-2">
              <div className="relative rounded-xl bg-white p-3.5 border-2 border-[var(--accent-primary)]/40 shadow-sm overflow-hidden">
                <span className="pointer-events-none absolute top-1.5 left-1.5 h-3.5 w-3.5 border-t-2 border-l-2 border-[var(--accent-primary)] rounded-tl-xs" />
                <span className="pointer-events-none absolute top-1.5 right-1.5 h-3.5 w-3.5 border-t-2 border-r-2 border-[var(--accent-primary)] rounded-tr-xs" />
                <span className="pointer-events-none absolute bottom-1.5 left-1.5 h-3.5 w-3.5 border-b-2 border-l-2 border-[var(--accent-primary)] rounded-bl-xs" />
                <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-3.5 w-3.5 border-b-2 border-r-2 border-[var(--accent-primary)] rounded-br-xs" />

                {!expired && (
                  <div
                    aria-hidden="true"
                    className="animate-qris-scan pointer-events-none absolute inset-x-2 top-3 z-10 h-1 rounded-full bg-gradient-to-r from-transparent via-[var(--accent-primary)] to-transparent shadow-[0_0_10px_var(--accent-primary)]"
                  />
                )}

                <img
                  src={result.qrDataUrl}
                  alt={`Dynamic QRIS ${result.invoiceNumber}`}
                  className={`h-44 w-44 object-contain transition-opacity ${
                    expired ? 'opacity-20 blur-[1px]' : 'opacity-100'
                  }`}
                />

                {expired && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/75 text-white p-3 text-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-amber-300">
                      {language === 'id' ? 'QRIS Kedaluwarsa' : 'QRIS Expired'}
                    </span>
                    <button
                      type="button"
                      disabled={generating}
                      onClick={() => handleGenerate(false)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-[11px] font-semibold cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${generating ? 'animate-spin' : ''}`} />
                      <span>{language === 'id' ? 'Buat Ulang QRIS' : 'Regenerate QRIS'}</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                  <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                    <Clock className="w-3 h-3" />
                    <span>{language === 'id' ? 'Batas Waktu' : 'Expires'}</span>
                  </span>
                  <span
                    className={`font-semibold ${
                      expired
                        ? 'text-red-600 dark:text-red-400'
                        : remaining <= 120
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {formatClock(remaining)}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[var(--border-hairline)] overflow-hidden">
                  <div
                    className={`h-full transition-all duration-500 ${
                      remaining <= 120 ? 'bg-amber-500' : 'bg-[var(--accent-primary)]'
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="flex-1 space-y-2.5 min-w-0">
              <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                {result.invoiceNumber} · {result.referenceCode} · {result.merchantName}
              </div>
              <div className="font-mono-tabular text-xl font-bold text-[var(--text-primary)]">
                Rp {Number(result.amountIdr).toLocaleString('id-ID')}
              </div>
              <div className="font-mono-tabular text-[11px] break-all rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 text-[var(--text-muted)]">
                {result.qrisPayload}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(result.qrisPayload);
                    onNotifyOk('EMVCo Dynamic QRIS string copied to clipboard.');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-canvas)] cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Payload</span>
                </button>
                <a
                  href={result.qrDataUrl}
                  download={`QRIS-${result.invoiceNumber}.png`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-canvas)]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download QR PNG</span>
                </a>
                {activeBooking?.customerWhatsapp && (
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => handleGenerate(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 cursor-pointer"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Send QRIS via WhatsApp</span>
                  </button>
                )}
              </div>
            </div>
          </div>
          );
        })()}
      </div>
    </div>
  );
};
