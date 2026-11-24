import React from 'react';
import {
  AppCurrency,
  AppLanguage,
  Booking,
  InvoiceTaxMode,
  Merchant,
  Payment,
} from '../types/platform.ts';
import { formatCurrency } from '../i18n/translations.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Mail,
  MessageCircle,
  RefreshCw,
  X,
} from 'lucide-react';

interface InvoicePreviewModalProps {
  booking: Booking | null;
  merchant?: Merchant;
  payment?: Payment;
  initialTaxMode?: InvoiceTaxMode;
  language: AppLanguage;
  currency: AppCurrency;
  onClose: () => void;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
  onRefreshData: () => Promise<void>;
}

function getSequentialInvoiceCode(booking: Booking): string {
  const year = (booking.sessionDate || '2026').slice(0, 4);
  const sfx = String(booking.bookingCode || '').split('-').pop();
  const seq =
    sfx && /^\d+$/.test(sfx) ? sfx.padStart(4, '0') : String(booking.id).padStart(4, '0');
  return `INV-${year}-${seq}`;
}

export const InvoicePreviewModal: React.FC<InvoicePreviewModalProps> = ({
  booking,
  merchant,
  payment,
  initialTaxMode = 'inclusive',
  language,
  currency,
  onClose,
  onNotifyOk,
  onNotifyErr,
  onRefreshData,
}) => {
  const [taxMode, setTaxMode] = React.useState<InvoiceTaxMode>(initialTaxMode);
  const [blobUrl, setBlobUrl] = React.useState<string>('');
  const [loadingPdf, setLoadingPdf] = React.useState(false);
  const [pdfError, setPdfError] = React.useState('');
  const [sendingChannel, setSendingChannel] = React.useState<'' | 'whatsapp' | 'email'>('');
  const [dispatchNotice, setDispatchNotice] = React.useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  React.useEffect(() => {
    setTaxMode(initialTaxMode);
    setDispatchNotice(null);
  }, [booking?.id, initialTaxMode]);

  React.useEffect(() => {
    if (!booking) {
      setBlobUrl('');
      return;
    }

    let cancelled = false;
    let currentUrl = '';

    const loadPreviewBlob = async () => {
      setLoadingPdf(true);
      setPdfError('');
      try {
        const token = await getFirebaseIdToken();
        const params = new URLSearchParams({
          bookingCode: booking.bookingCode,
          taxMode,
        });
        const res = await fetch(`/api/invoices/${booking.id}/pdf?${params.toString()}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || 'Failed to render PDF preview');
        }
        const blob = await res.blob();
        if (cancelled) return;
        currentUrl = URL.createObjectURL(blob);
        setBlobUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return currentUrl;
        });
      } catch (err: any) {
        if (!cancelled) {
          setPdfError(err?.message || 'Unable to generate PDF preview.');
        }
      } finally {
        if (!cancelled) {
          setLoadingPdf(false);
        }
      }
    };

    loadPreviewBlob();

    return () => {
      cancelled = true;
      if (currentUrl) URL.revokeObjectURL(currentUrl);
    };
  }, [booking, taxMode]);

  if (!booking) return null;

  const invoiceNumber = getSequentialInvoiceCode(booking);
  const isPaid = ['paid', 'confirmed', 'in_progress', 'completed'].includes(booking.status);

  const handleDownloadPdf = () => {
    if (!blobUrl) return;
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `${invoiceNumber}.pdf`;
    a.click();
    onNotifyOk(`Downloaded WHMCS invoice ${invoiceNumber}.pdf`);
  };

  const handleSendInvoice = async (channel: 'whatsapp' | 'email') => {
    setSendingChannel(channel);
    setDispatchNotice(null);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error(
          language === 'id'
            ? 'Silakan login dengan Google SSO terlebih dahulu untuk mengirim invoice ke pelanggan.'
            : 'Sign in with Google SSO first to send invoices to customers.'
        );
      }
      const res = await fetch(`/api/invoices/${booking.id}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ channel, taxMode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to dispatch via ${channel}`);
      }
      const msg = data.detail || `Dispatched ${invoiceNumber} via ${channel}.`;
      setDispatchNotice({ ok: data.ok !== false, message: msg });
      if (data.ok !== false) {
        onNotifyOk(msg);
      } else {
        onNotifyErr(msg);
      }
      await onRefreshData();
    } catch (err: any) {
      const errText = err?.message || `Dispatch via ${channel} failed`;
      setDispatchNotice({ ok: false, message: errText });
      onNotifyErr(errText);
    } finally {
      setSendingChannel('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="invoice-preview-title"
    >
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
              <h3 id="invoice-preview-title" className="font-display text-base font-semibold truncate">
                {language === 'id' ? 'Pratinjau Invoice PDF (Read-Only)' : 'Read-Only Invoice PDF Preview'} ·{' '}
                <span className="font-mono-tabular">{invoiceNumber}</span>
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)] font-mono-tabular">
              <span className={isPaid ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-amber-600 dark:text-amber-400 font-semibold'}>
                {isPaid ? 'PAID' : 'UNPAID'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{booking.bookingCode}</span>
              <span aria-hidden="true">·</span>
              <span>{merchant?.studioName || 'LensaStudio'}</span>
              <span aria-hidden="true">·</span>
              <span>
                {formatCurrency(booking.totalAmountIdr, booking.totalAmountUsd, currency)}
              </span>
              {payment?.externalRef && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Ref {payment.externalRef}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-hairline)] text-xs">
              <button
                type="button"
                onClick={() => setTaxMode('inclusive')}
                className={`px-2.5 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  taxMode === 'inclusive'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                PPN 11% Incl.
              </button>
              <button
                type="button"
                onClick={() => setTaxMode('exclusive')}
                className={`px-2.5 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  taxMode === 'exclusive'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                PPN 11% Excl.
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="p-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Customer & Dispatch Summary Strip */}
        <div className="px-6 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--text-primary)]">{booking.customerName}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{booking.customerWhatsapp}</span>
            <span aria-hidden="true">·</span>
            <span>{booking.customerEmail}</span>
          </div>
          {dispatchNotice && (
            <span
              className={`inline-flex items-center gap-1.5 font-medium ${
                dispatchNotice.ok
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-amber-700 dark:text-amber-300'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{dispatchNotice.message}</span>
            </span>
          )}
        </div>

        {/* Embedded Binary PDF Viewer Pane */}
        <div className="flex-1 min-h-[420px] bg-neutral-900/5 dark:bg-black/30 relative">
          {loadingPdf && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)] bg-[var(--bg-surface)]/80 z-10">
              <RefreshCw className="w-5 h-5 animate-spin text-[var(--accent-primary)]" />
              <span>Rendering WHMCS PDF ({invoiceNumber})...</span>
            </div>
          )}

          {pdfError ? (
            <div className="h-full min-h-[420px] flex flex-col items-center justify-center p-8 text-center space-y-3 text-xs">
              <p className="text-red-600 dark:text-red-400 font-medium">{pdfError}</p>
              <button
                type="button"
                onClick={() => setTaxMode((m) => (m === 'inclusive' ? 'exclusive' : 'inclusive'))}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                Retry PDF Render
              </button>
            </div>
          ) : blobUrl ? (
            <iframe
              src={`${blobUrl}#toolbar=0&navpanes=0`}
              title={`Invoice Preview ${invoiceNumber}`}
              className="w-full h-[60vh] min-h-[420px] border-0"
            />
          ) : null}
        </div>

        {/* Footer Inspection & Dispatch Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs">
          <div className="flex items-center gap-3 text-[var(--text-muted)]">
            <span>Read-only inspection prior to customer dispatch</span>
            {blobUrl && (
              <a
                href={blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline whitespace-nowrap shrink-0"
              >
                <span>Open in Tab</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={sendingChannel !== '' || !booking.customerEmail}
              onClick={() => handleSendInvoice('email')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>{sendingChannel === 'email' ? 'Sending Email...' : 'Send Email'}</span>
            </button>

            <button
              type="button"
              disabled={sendingChannel !== '' || !booking.customerWhatsapp}
              onClick={() => handleSendInvoice('whatsapp')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>
                {sendingChannel === 'whatsapp' ? 'Dispatching WhatsApp...' : 'Send WhatsApp'}
              </span>
            </button>

            <button
              type="button"
              disabled={!blobUrl || loadingPdf}
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
