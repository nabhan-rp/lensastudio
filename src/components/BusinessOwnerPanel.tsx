import React from 'react';
import {
  AppCurrency,
  AppLanguage,
  Booking,
  Merchant,
  PackageItem,
  Payment,
} from '../types/platform.ts';
import { formatCurrency } from '../i18n/translations.ts';
import { FinancialSummaryWidget } from './FinancialSummaryWidget.tsx';
import { BulkAccountingMigrationCard } from './BulkAccountingMigrationCard.tsx';
import { Building2, Eye, FileText, MapPin, Plus, QrCode, Users } from 'lucide-react';

interface BusinessOwnerPanelProps {
  language: AppLanguage;
  currency: AppCurrency;
  merchants: Merchant[];
  packages: PackageItem[];
  bookings: Booking[];
  payments: Payment[];
  batchExportLoading: '' | 'pdf' | 'zip' | 'csv';
  onQuickBatchExport: (format: 'pdf' | 'zip' | 'csv') => Promise<void>;
  onOpenCreateMerchant: () => void;
  onManageBranchCrew: (merchantId: number) => void;
  onPreviewInvoice: (booking: Booking) => void;
  onDownloadInvoicePdf: (booking: Booking) => void;
  onOpenDynamicQris: (bookingId?: number | null) => void;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

function formatInvCode(b: Booking) {
  const yr = (b.sessionDate || '2026').slice(0, 4);
  const sfx = String(b.bookingCode || '').split('-').pop();
  const seq = sfx && /^\d+$/.test(sfx) ? sfx.padStart(4, '0') : String(b.id).padStart(4, '0');
  return `INV-${yr}-${seq}`;
}

export const BusinessOwnerPanel: React.FC<BusinessOwnerPanelProps> = ({
  language,
  currency,
  merchants,
  packages,
  bookings,
  payments,
  batchExportLoading,
  onQuickBatchExport,
  onOpenCreateMerchant,
  onManageBranchCrew,
  onPreviewInvoice,
  onDownloadInvoicePdf,
  onOpenDynamicQris,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [branchFilter, setBranchFilter] = React.useState<'all' | number>('all');

  const scopedBookings =
    branchFilter === 'all' ? bookings : bookings.filter((b) => b.merchantId === branchFilter);
  const scopedPayments =
    branchFilter === 'all' ? payments : payments.filter((p) => p.merchantId === branchFilter);

  const grossPaidIdr = scopedPayments
    .filter((p) => p.status === 'paid')
    .reduce((sum, p) => sum + (p.currency === 'USD' ? Math.round(p.amount * 15800) : p.amount), 0);

  const pendingReceivableIdr = scopedBookings
    .filter((b) => b.status === 'pending_payment')
    .reduce((sum, b) => sum + b.totalAmountIdr, 0);

  const completedCount = scopedBookings.filter((b) => b.status === 'completed').length;

  return (
    <div className="space-y-8 text-xs">
      {/* Executive Business Owner Top Bar */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-display text-lg font-semibold text-[var(--text-primary)]">
            <Building2 className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              {language === 'id'
                ? 'Dasbor Pemilik Bisnis & Direktur Multi-Cabang'
                : 'Business Owner & Multi-Branch Executive Console'}
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            {language === 'id'
              ? 'Kelola seluruh cabang studio, tambah merchant baru, pantau arus kas B2C/korporat, dan ekspor pembukuan lintas cabang tanpa konfigurasi teknis server.'
              : 'Oversee all studio branches, create new merchant outlets, monitor cross-branch cashflow, and export unified accounting books without server infra clutter.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <select
            value={branchFilter}
            onChange={(e) =>
              setBranchFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
          >
            <option value="all">All Branches ({merchants.length})</option>
            {merchants.map((m) => (
              <option key={m.id} value={m.id}>
                {m.studioName} ({m.city})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onOpenCreateMerchant}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{language === 'id' ? 'Create Merchant' : 'Create Merchant'}</span>
          </button>
        </div>
      </div>

      {/* Business KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-1">
          <div className="text-[var(--text-muted)]">Active Studio Branches</div>
          <div className="font-mono-tabular text-2xl font-bold">{merchants.length}</div>
          <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
            {packages.length} active service packages
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-1">
          <div className="text-[var(--text-muted)]">Settled Cross-Branch Revenue</div>
          <div className="font-mono-tabular text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            {formatCurrency(grossPaidIdr, undefined, currency)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
            {scopedPayments.filter((p) => p.status === 'paid').length} paid transactions
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-1">
          <div className="text-[var(--text-muted)]">Pending Client Receivables</div>
          <div className="font-mono-tabular text-2xl font-bold text-amber-600 dark:text-amber-400">
            {formatCurrency(pendingReceivableIdr, undefined, currency)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
            {scopedBookings.filter((b) => b.status === 'pending_payment').length} awaiting settlement
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-1">
          <div className="text-[var(--text-muted)]">Total &amp; Completed Shoots</div>
          <div className="font-mono-tabular text-2xl font-bold">
            {scopedBookings.length} · <span className="text-emerald-600 dark:text-emerald-400">{completedCount}</span>
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Cross-branch booking volume</div>
        </div>
      </div>

      {/* Studio Branch Directory */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold">
            {language === 'id' ? 'Direktori Cabang Studio & Merchant' : 'Merchant & Studio Branches'}
          </h3>
          <button
            type="button"
            onClick={onOpenCreateMerchant}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{language === 'id' ? 'Tambah Studio Baru' : 'New Studio'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {merchants.map((m) => {
            const branchBookings = bookings.filter((b) => b.merchantId === m.id);
            const branchPackages = packages.filter((p) => p.merchantId === m.id);
            const branchPaid = payments
              .filter((p) => p.merchantId === m.id && p.status === 'paid')
              .reduce((s, p) => s + (p.currency === 'USD' ? Math.round(p.amount * 15800) : p.amount), 0);
            return (
              <div
                key={m.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-display text-sm font-semibold text-[var(--text-primary)]">
                        {m.studioName}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        /{m.slug} · Fee {(m.commissionRateBps / 100).toFixed(1)}%
                      </div>
                    </div>
                    <span
                      className={`font-mono-tabular text-[11px] font-semibold uppercase ${
                        m.isActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {m.isActive ? 'ACTIVE' : 'PAUSED'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{m.city} — {m.address}</span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--border-hairline)] font-mono-tabular text-[11px]">
                    <div>
                      <div className="text-[var(--text-muted)]">Packages</div>
                      <div className="font-semibold">{branchPackages.length}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Bookings</div>
                      <div className="font-semibold">{branchBookings.length}</div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Settled</div>
                      <div className="font-semibold truncate">{formatCurrency(branchPaid, undefined, 'IDR')}</div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    onClick={() => onManageBranchCrew(m.id)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)] font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>{language === 'id' ? 'Kelola Kru & Paket' : 'Manage Branch Crew'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Financial Summary Chart */}
      <FinancialSummaryWidget
        bookings={scopedBookings}
        payments={scopedPayments}
        currency={currency}
        language={language}
        exportLoading={batchExportLoading}
        onQuickBatchExport={onQuickBatchExport}
      />

      {/* Accounting Software Migration ZIP Card */}
      <BulkAccountingMigrationCard
        language={language}
        merchants={merchants}
        onNotifyOk={onNotifyOk}
        onNotifyErr={onNotifyErr}
      />

      {/* Cross-Branch Invoices & Dynamic QRIS Table */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-[var(--border-hairline)]">
          <h3 className="font-display text-sm font-semibold">
            Cross-Branch Sales &amp; Invoice Ledger
          </h3>
          <button
            type="button"
            onClick={() => onOpenDynamicQris(scopedBookings[0]?.id || null)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Generate Dynamic QRIS</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
              <tr>
                <th className="px-4 py-3">Booking / INV</th>
                <th className="px-4 py-3">Branch</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Date &amp; Slot</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Nominal</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {scopedBookings.slice(0, 15).map((b) => {
                const m = merchants.find((x) => x.id === b.merchantId);
                return (
                  <tr key={b.id}>
                    <td className="px-4 py-3 font-mono-tabular font-medium">
                      {b.bookingCode} · {formatInvCode(b)}
                    </td>
                    <td className="px-4 py-3">{m?.studioName || `Studio #${b.merchantId}`}</td>
                    <td className="px-4 py-3">{b.customerName}</td>
                    <td className="px-4 py-3 font-mono-tabular text-[var(--text-muted)]">
                      {b.sessionDate} ({b.startTime})
                    </td>
                    <td className="px-4 py-3 font-mono-tabular uppercase">{b.status}</td>
                    <td className="px-4 py-3 text-right font-mono-tabular font-semibold">
                      {formatCurrency(b.totalAmountIdr, b.totalAmountUsd, currency)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenDynamicQris(b.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <QrCode className="w-3 h-3" />
                          <span>QRIS</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onPreviewInvoice(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Preview</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDownloadInvoicePdf(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <FileText className="w-3 h-3" />
                          <span>PDF</span>
                        </button>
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
  );
};
