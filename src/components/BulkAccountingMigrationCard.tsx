import React from 'react';
import { AppLanguage, InvoiceTaxMode, Merchant } from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { Archive, Download, FileCode2 } from 'lucide-react';

interface BulkAccountingMigrationCardProps {
  language: AppLanguage;
  merchants: Merchant[];
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

export const BulkAccountingMigrationCard: React.FC<BulkAccountingMigrationCardProps> = ({
  language,
  merchants,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [month, setMonth] = React.useState('all');
  const [merchantId, setMerchantId] = React.useState<'all' | number>('all');
  const [status, setStatus] = React.useState<'all' | 'paid' | 'unpaid'>('all');
  const [taxMode, setTaxMode] = React.useState<InvoiceTaxMode>('inclusive');
  const [layout, setLayout] = React.useState<'flat' | 'per_merchant'>('flat');
  const [downloading, setDownloading] = React.useState(false);

  const handleDownloadBulkZip = async () => {
    setDownloading(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error(
          language === 'id'
            ? 'Login Google SSO sebagai Admin atau Pemilik Bisnis diperlukan.'
            : 'Google SSO sign-in as Admin or Business Owner is required.'
        );
      }
      const params = new URLSearchParams({
        month,
        merchantId: String(merchantId),
        status,
        taxMode,
        layout,
      });
      const res = await fetch(`/api/accounting/export-bulk?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to build accounting migration ZIP');
      }
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `lensastudio-accounting-migration-${month}-${layout}.zip`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      onNotifyOk(`Downloaded Accounting Migration ZIP (${filename}).`);
    } catch (err: any) {
      onNotifyErr(err.message || 'Bulk migration export failed');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4 text-xs">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
            <Archive className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              Bulk Data Migration Archive (CSV + JSON + Chart of Accounts ZIP)
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            Exports all bookings, payments, WHMCS invoice metadata, Chart of Accounts (1101–5101), and a JSON schema manifest tailored for Jurnal.id, Accurate Online, Xero, or QuickBooks migration.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadBulkZip}
          disabled={downloading}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{downloading ? 'Packaging ZIP...' : 'Download Migration ZIP'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div>
          <label className="block text-[var(--text-muted)] mb-1">Period Filter</label>
          <select
            value={month === 'all' ? 'all' : 'custom'}
            onChange={(e) => setMonth(e.target.value === 'all' ? 'all' : '2026-11')}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          >
            <option value="all">All Time (Full Migration)</option>
            <option value="custom">Specific Month (YYYY-MM)</option>
          </select>
          {month !== 'all' && (
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular"
            />
          )}
        </div>

        <div>
          <label className="block text-[var(--text-muted)] mb-1">Merchant Scope</label>
          <select
            value={merchantId}
            onChange={(e) =>
              setMerchantId(e.target.value === 'all' ? 'all' : Number(e.target.value))
            }
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          >
            <option value="all">All Studios</option>
            {merchants.map((m) => (
              <option key={m.id} value={m.id}>
                {m.studioName}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[var(--text-muted)] mb-1">Settlement Filter</label>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as 'all' | 'paid' | 'unpaid')}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          >
            <option value="all">All Bookings &amp; Invoices</option>
            <option value="paid">Paid / Settled Only</option>
            <option value="unpaid">Unpaid / Open Only</option>
          </select>
        </div>

        <div>
          <label className="block text-[var(--text-muted)] mb-1">PPN 11% Tax Mode</label>
          <select
            value={taxMode}
            onChange={(e) => setTaxMode(e.target.value as InvoiceTaxMode)}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          >
            <option value="inclusive">PPN 11% Inclusive</option>
            <option value="exclusive">PPN 11% Exclusive</option>
          </select>
        </div>

        <div>
          <label className="block text-[var(--text-muted)] mb-1">ZIP Folder Layout</label>
          <select
            value={layout}
            onChange={(e) => setLayout(e.target.value as 'flat' | 'per_merchant')}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          >
            <option value="flat">Unified Root (CSV + JSON)</option>
            <option value="per_merchant">Per-Merchant Subfolders + Root</option>
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-1 font-mono-tabular text-[11px] text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-1 text-[var(--text-primary)] font-medium">
          <FileCode2 className="w-3.5 h-3.5" />
          Archive Contents:
        </span>
        <span>migration_manifest.json</span>
        <span>·</span>
        <span>chart_of_accounts.csv</span>
        <span>·</span>
        <span>bookings.csv / .json</span>
        <span>·</span>
        <span>payments.csv / .json</span>
        <span>·</span>
        <span>invoices_whmcs.csv / .json</span>
      </div>
    </div>
  );
};
