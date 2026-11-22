import React from 'react';
import {
  AppLanguage,
  BillingServiceMode,
  Merchant,
  MerchantBillingInvoice,
  MerchantBillingModel,
  MerchantSubscriptionConfig,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import { formatCurrency } from '../i18n/translations.ts';
import {
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  Play,
  RefreshCw,
  Save,
} from 'lucide-react';

interface MerchantBillingPanelProps {
  language: AppLanguage;
  merchants: Merchant[];
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

interface BillingSummaryRow {
  merchant: Merchant;
  subscription: MerchantSubscriptionConfig;
  usage: {
    bookingVolumeCount: number;
    settledVolumeIdr: number;
    baseFeeIdr: number;
    usageFeeIdr: number;
    totalDueIdr: number;
  };
}

export const MerchantBillingPanel: React.FC<MerchantBillingPanelProps> = ({
  language,
  merchants,
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [month, setMonth] = React.useState('2026-11');
  const [serviceMode, setServiceMode] = React.useState<BillingServiceMode>('b2b');
  const [summaries, setSummaries] = React.useState<BillingSummaryRow[]>([]);
  const [invoices, setInvoices] = React.useState<MerchantBillingInvoice[]>([]);
  const [notifyWhatsapp, setNotifyWhatsapp] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [generating, setGenerating] = React.useState(false);
  const [savingMerchantId, setSavingMerchantId] = React.useState<number | null>(null);
  const [payingInvoiceId, setPayingInvoiceId] = React.useState<string | null>(null);

  const loadBilling = React.useCallback(async () => {
    setLoading(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        setLoading(false);
        return;
      }
      const res = await fetch(`/api/billing/merchants?month=${encodeURIComponent(month)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to load merchant billing');
      setServiceMode(json.serviceMode || 'b2b');
      setSummaries(Array.isArray(json.summaries) ? json.summaries : []);
      setInvoices(Array.isArray(json.invoices) ? json.invoices : []);
    } catch (err: any) {
      onNotifyErr(err.message || 'Unable to load merchant billing metrics');
    } finally {
      setLoading(false);
    }
  }, [month, onNotifyErr]);

  React.useEffect(() => {
    loadBilling();
  }, [loadBilling, merchants.length]);

  const requireToken = async () => {
    const token = await getFirebaseIdToken();
    if (!token) {
      throw new Error(
        language === 'id'
          ? 'Login Google SSO sebagai Super Admin diperlukan.'
          : 'Google SSO sign-in as Super Admin is required.'
      );
    }
    return token;
  };

  const handleSaveServiceMode = async (nextMode: BillingServiceMode) => {
    try {
      const token = await requireToken();
      const res = await fetch('/api/billing/mode', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ serviceMode: nextMode }),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to update billing posture');
      setServiceMode(json.serviceMode);
      onNotifyOk(`Platform billing service mode set to ${String(json.serviceMode).toUpperCase()}.`);
      await loadBilling();
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const updateLocalSub = (merchantId: number, patch: Partial<MerchantSubscriptionConfig>) => {
    setSummaries((prev) =>
      prev.map((row) =>
        row.merchant.id === merchantId
          ? { ...row, subscription: { ...row.subscription, ...patch } }
          : row
      )
    );
  };

  const handleSaveMerchantSub = async (sub: MerchantSubscriptionConfig) => {
    setSavingMerchantId(sub.merchantId);
    try {
      const token = await requireToken();
      const res = await fetch(`/api/billing/merchants/${sub.merchantId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(sub),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to update plan');
      onNotifyOk(`Saved billing model (${sub.billingModel}) for merchant #${sub.merchantId}.`);
      await loadBilling();
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setSavingMerchantId(null);
    }
  };

  const handleGenerateInvoices = async (merchantId?: number) => {
    setGenerating(true);
    try {
      const token = await requireToken();
      const res = await fetch('/api/billing/invoices/generate', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ month, merchantId, notifyWhatsapp }),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to generate usage invoices');
      onNotifyOk(
        `Generated ${json.generated?.length || 0} SaaS usage invoice(s) for period ${month}.`
      );
      await loadBilling();
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleMarkInvoicePaid = async (invoiceId: string) => {
    setPayingInvoiceId(invoiceId);
    try {
      const token = await requireToken();
      const res = await fetch(`/api/billing/invoices/${encodeURIComponent(invoiceId)}/pay`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to mark invoice paid');
      onNotifyOk(`SaaS Usage Invoice ${invoiceId} settled.`);
      await loadBilling();
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setPayingInvoiceId(null);
    }
  };

  const pendingB2bTotal = invoices
    .filter((i) => i.status === 'pending')
    .reduce((s, i) => s + i.totalDueIdr, 0);
  const settledB2bTotal = invoices
    .filter((i) => i.status === 'paid')
    .reduce((s, i) => s + i.totalDueIdr, 0);
  const totalMonthlyBookings = summaries.reduce((s, r) => s + r.usage.bookingVolumeCount, 0);

  return (
    <div className="space-y-6 text-xs">
      {/* Top Header + B2B / B2C Service Mode Switcher */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-base font-semibold text-[var(--text-primary)]">
              <CreditCard className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                Super-Admin Merchant Billing &amp; Usage-Based SaaS Invoicing (B2B / B2C)
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              Manage active studio subscriptions, switch between B2B SaaS vs. B2C Marketplace billing modes, and issue automated monthly invoices from booking volume across all 3 pricing models.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
            />
            <button
              type="button"
              onClick={loadBilling}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => handleGenerateInvoices()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{generating ? 'Invoicing...' : 'Generate Usage Invoices'}</span>
            </button>
          </div>
        </div>

        {/* Service Mode Switch: B2B vs B2C vs Hybrid */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--text-primary)]">
              Platform Billing Service Target:
            </span>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-hairline)]">
              {(
                [
                  { id: 'b2b', label: 'B2B (Studios & Agencies SaaS)' },
                  { id: 'b2c', label: 'B2C (Business Owner Direct)' },
                  { id: 'hybrid', label: 'Hybrid B2B + B2C' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleSaveServiceMode(m.id)}
                  className={`px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    serviceMode === m.id
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--text-muted)]">
            <input
              type="checkbox"
              checked={notifyWhatsapp}
              onChange={(e) => setNotifyWhatsapp(e.target.checked)}
              className="accent-[var(--accent-primary)]"
            />
            <span>Notify Studio Owners via WhatsApp on Invoice Generation</span>
          </label>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-1">
          <div className="text-[var(--text-muted)]">Active SaaS Subscriptions</div>
          <div className="font-mono-tabular text-xl font-bold">
            {summaries.filter((s) => s.subscription.status === 'active').length} / {merchants.length}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular uppercase">
            Mode: {serviceMode}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-1">
          <div className="text-[var(--text-muted)]">Monthly Booking Volume ({month})</div>
          <div className="font-mono-tabular text-xl font-bold">{totalMonthlyBookings} shoots</div>
          <div className="text-[11px] text-[var(--text-muted)]">Metered across all studios</div>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-1">
          <div className="text-[var(--text-muted)]">Pending Usage Invoices</div>
          <div className="font-mono-tabular text-xl font-bold text-amber-600 dark:text-amber-400">
            {formatCurrency(pendingB2bTotal, undefined, 'IDR')}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
            {invoices.filter((i) => i.status === 'pending').length} open invoices
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-1">
          <div className="text-[var(--text-muted)]">Settled Platform Revenue</div>
          <div className="font-mono-tabular text-xl font-bold text-emerald-600 dark:text-emerald-400">
            {formatCurrency(settledB2bTotal, undefined, 'IDR')}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
            {invoices.filter((i) => i.status === 'paid').length} paid invoices
          </div>
        </div>
      </div>

      {/* Per-Merchant Plan & Usage Model Configurator */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold">
            Merchant Subscription Plans &amp; Metered Volume Calculator ({month})
          </h3>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            Supports Tier+Volume · Flat+Quota · Commission %
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
              <tr>
                <th className="px-4 py-3">Studio Branch</th>
                <th className="px-4 py-3">Plan Tier</th>
                <th className="px-4 py-3">Billing Model</th>
                <th className="px-4 py-3">Rate Parameters (IDR / bps)</th>
                <th className="px-4 py-3 text-right">Volume ({month})</th>
                <th className="px-4 py-3 text-right">Projected Due</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {summaries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-[var(--text-muted)]">
                    {language === 'id'
                      ? 'Login sebagai Super Admin untuk memuat metrik langganan & billing merchant.'
                      : 'Sign in with Google SSO (Super Admin) to load merchant billing metrics.'}
                  </td>
                </tr>
              ) : (
                summaries.map(({ merchant, subscription, usage }) => (
                  <tr key={merchant.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-[var(--text-primary)]">{merchant.studioName}</div>
                      <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        {merchant.city} · {subscription.status.toUpperCase()}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={subscription.planTier}
                        onChange={(e) =>
                          updateLocalSub(merchant.id, {
                            planTier: e.target.value as 'starter' | 'pro' | 'enterprise',
                          })
                        }
                        className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                      >
                        <option value="starter">Starter</option>
                        <option value="pro">Pro Studio</option>
                        <option value="enterprise">Enterprise</option>
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={subscription.billingModel}
                        onChange={(e) =>
                          updateLocalSub(merchant.id, {
                            billingModel: e.target.value as MerchantBillingModel,
                          })
                        }
                        className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                      >
                        <option value="tier_plus_volume">1. Tier + Volume/Booking</option>
                        <option value="flat_quota">2. Flat + Quota Overage</option>
                        <option value="commission_only">3. Commission % Only</option>
                      </select>
                    </td>
                    <td className="px-4 py-3 font-mono-tabular">
                      {subscription.billingModel === 'tier_plus_volume' && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            step={50000}
                            value={subscription.baseMonthlyFeeIdr}
                            onChange={(e) =>
                              updateLocalSub(merchant.id, {
                                baseMonthlyFeeIdr: Number(e.target.value),
                              })
                            }
                            title="Base Monthly Fee IDR"
                            className="w-24 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                          />
                          <span>+</span>
                          <input
                            type="number"
                            min={0}
                            step={1000}
                            value={subscription.perBookingFeeIdr}
                            onChange={(e) =>
                              updateLocalSub(merchant.id, {
                                perBookingFeeIdr: Number(e.target.value),
                              })
                            }
                            title="Per Booking Fee IDR"
                            className="w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                          />
                          <span className="text-[10px] text-[var(--text-muted)]">/bkg</span>
                        </div>
                      )}
                      {subscription.billingModel === 'flat_quota' && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            step={50000}
                            value={subscription.baseMonthlyFeeIdr}
                            onChange={(e) =>
                              updateLocalSub(merchant.id, {
                                baseMonthlyFeeIdr: Number(e.target.value),
                              })
                            }
                            title="Flat Base Fee IDR"
                            className="w-24 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                          />
                          <span className="text-[10px] text-[var(--text-muted)]">q:</span>
                          <input
                            type="number"
                            min={0}
                            value={subscription.includedQuotaBookings}
                            onChange={(e) =>
                              updateLocalSub(merchant.id, {
                                includedQuotaBookings: Number(e.target.value),
                              })
                            }
                            title="Included Quota Bookings"
                            className="w-14 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                          />
                          <span className="text-[10px] text-[var(--text-muted)]">ov:</span>
                          <input
                            type="number"
                            min={0}
                            step={1000}
                            value={subscription.overageFeePerBookingIdr}
                            onChange={(e) =>
                              updateLocalSub(merchant.id, {
                                overageFeePerBookingIdr: Number(e.target.value),
                              })
                            }
                            title="Overage Fee per Booking IDR"
                            className="w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                          />
                        </div>
                      )}
                      {subscription.billingModel === 'commission_only' && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            max={5000}
                            step={50}
                            value={subscription.commissionBps}
                            onChange={(e) =>
                              updateLocalSub(merchant.id, { commissionBps: Number(e.target.value) })
                            }
                            className="w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1"
                          />
                          <span className="text-[10px] text-[var(--text-muted)]">
                            bps ({(subscription.commissionBps / 100).toFixed(1)}%)
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tabular">
                      <div>{usage.bookingVolumeCount} bookings</div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {formatCurrency(usage.settledVolumeIdr, undefined, 'IDR')} settled
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tabular font-semibold">
                      {formatCurrency(usage.totalDueIdr, undefined, 'IDR')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={savingMerchantId === merchant.id}
                          onClick={() => handleSaveMerchantSub(subscription)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Save className="w-3 h-3" />
                          <span>{savingMerchantId === merchant.id ? '...' : 'Save'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={generating}
                          onClick={() => handleGenerateInvoices(merchant.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3 h-3" />
                          <span>Invoice</span>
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

      {/* Generated B2B / B2C SaaS Usage Invoices */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold">
            Generated Usage-Based SaaS Invoices
          </h3>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            {invoices.length} billing records
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
              <tr>
                <th className="px-4 py-3">Invoice ID</th>
                <th className="px-4 py-3">Studio Branch</th>
                <th className="px-4 py-3">Period / Mode</th>
                <th className="px-4 py-3">Model</th>
                <th className="px-4 py-3 text-right">Volume</th>
                <th className="px-4 py-3 text-right">Base + Usage</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Settlement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {invoices.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-6 text-center text-[var(--text-muted)]">
                    No usage invoices issued yet. Click &ldquo;Generate Usage Invoices&rdquo; above to bill studio accounts for {month}.
                  </td>
                </tr>
              ) : (
                invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="px-4 py-3 font-mono-tabular font-semibold">{inv.id}</td>
                    <td className="px-4 py-3">{inv.studioName}</td>
                    <td className="px-4 py-3 font-mono-tabular uppercase">
                      {inv.month} · {inv.serviceMode}
                    </td>
                    <td className="px-4 py-3 font-mono-tabular text-[var(--text-muted)]">
                      {inv.billingModel}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tabular">
                      {inv.bookingVolumeCount} bkg
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tabular font-semibold">
                      {formatCurrency(inv.totalDueIdr, undefined, 'IDR')}
                    </td>
                    <td className="px-4 py-3 font-mono-tabular uppercase">
                      <span
                        className={
                          inv.status === 'paid'
                            ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                            : 'text-amber-600 dark:text-amber-400 font-semibold'
                        }
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {inv.status === 'pending' ? (
                        <button
                          type="button"
                          disabled={payingInvoiceId === inv.id}
                          onClick={() => handleMarkInvoicePaid(inv.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 text-white font-semibold hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>{payingInvoiceId === inv.id ? '...' : 'Mark Paid'}</span>
                        </button>
                      ) : (
                        <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                          Settled
                        </span>
                      )}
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
