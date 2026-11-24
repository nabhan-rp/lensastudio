import React from 'react';
import {
  AppLanguage,
  Booking,
  EnvironmentPolicy,
  Payment,
  PaymentVerificationLog,
  QrisPaymentVerificationConfig,
  QrisProviderId,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { Copy, QrCode, RefreshCw, Save, Send, Webhook } from 'lucide-react';

interface QrisVerificationPanelProps {
  language: AppLanguage;
  paymentConfigJson?: string;
  payments: Payment[];
  bookings: Booking[];
  environmentPolicy?: EnvironmentPolicy;
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

const DEFAULT_QRIS_CONFIG: QrisPaymentVerificationConfig = {
  activeProvider: 'midtrans',
  autoPollEnabled: true,
  pollIntervalSeconds: 5,
  pollWindowMinutes: 30,
  qrisExpiryMinutes: 15,
  midtrans: { isSandbox: true, merchantId: 'G812345678', clientKey: '', serverKey: '' },
  xendit: { isSandbox: true, secretKey: '', webhookCallbackToken: '' },
  gobiz: {
    apiBaseUrl: 'https://api.gobiz.co.id/journals/search',
    merchantId: '',
    outletId: '',
    bearerToken: '',
    sessionCookie: '',
    useUniqueAmountCode: true,
    webhookSecret: 'lensa-gobiz-secret',
  },
};

function parseQrisUiConfig(raw?: string): QrisPaymentVerificationConfig {
  if (!raw) return DEFAULT_QRIS_CONFIG;
  try {
    const p = JSON.parse(raw);
    return {
      ...DEFAULT_QRIS_CONFIG,
      ...p,
      midtrans: { ...DEFAULT_QRIS_CONFIG.midtrans, ...(p.midtrans || {}) },
      xendit: { ...DEFAULT_QRIS_CONFIG.xendit, ...(p.xendit || {}) },
      gobiz: { ...DEFAULT_QRIS_CONFIG.gobiz, ...(p.gobiz || {}) },
    };
  } catch {
    return DEFAULT_QRIS_CONFIG;
  }
}

export const QrisVerificationPanel: React.FC<QrisVerificationPanelProps> = ({
  language,
  paymentConfigJson,
  payments,
  bookings,
  environmentPolicy,
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [cfg, setCfg] = React.useState<QrisPaymentVerificationConfig>(() =>
    parseQrisUiConfig(paymentConfigJson)
  );
  const [saving, setSaving] = React.useState(false);
  const [logs, setLogs] = React.useState<PaymentVerificationLog[]>([]);
  const [loadingLogs, setLoadingLogs] = React.useState(false);
  const [pollingId, setPollingId] = React.useState<number | null>(null);

  React.useEffect(() => {
    setCfg(parseQrisUiConfig(paymentConfigJson));
  }, [paymentConfigJson]);

  const loadLogs = React.useCallback(async () => {
    setLoadingLogs(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) return;
      const res = await fetch('/api/payments/verification-logs', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setLogs(data.logs || []);
      }
    } catch {
      // ignore initial log fetch error
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  React.useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://studio.yourdomain.com';

  const webhookUrls: Record<QrisProviderId, string> = {
    midtrans: `${origin}/api/webhooks/midtrans`,
    xendit: `${origin}/api/webhooks/xendit`,
    gobiz_unofficial: `${origin}/api/webhooks/gobiz`,
    sandbox: `${origin}/api/webhooks/qris-gopay`,
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in with Google SSO first to update gateway credentials.');
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paymentConfigJson: JSON.stringify(cfg) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save QRIS config');
      await onRefreshData();
      await loadLogs();
      onNotifyOk('QRIS GoPay webhook & auto-poller configuration saved.');
    } catch (err: any) {
      onNotifyErr(err.message || 'Could not save QRIS configuration.');
    } finally {
      setSaving(false);
    }
  };

  const handleForcePoll = async (paymentId: number) => {
    setPollingId(paymentId);
    try {
      const res = await fetch(`/api/payments/${paymentId}/poll`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Provider poll failed');
      await onRefreshData();
      await loadLogs();
      onNotifyOk(`${data.provider?.toUpperCase()}: ${data.message}`);
    } catch (err: any) {
      onNotifyErr(err.message || 'Provider probe failed');
    } finally {
      setPollingId(null);
    }
  };

  const handleTestWebhookCallback = async (payment: Payment) => {
    setPollingId(payment.id);
    try {
      const booking = bookings.find((b) => b.id === payment.bookingId);
      const orderId = booking?.bookingCode || payment.externalRef || String(payment.id);
      let url = '/api/webhooks/qris-gopay';
      let headers: Record<string, string> = { 'Content-Type': 'application/json' };
      let body: Record<string, unknown> = {
        paymentId: payment.id,
        order_id: orderId,
        transaction_status: 'settlement',
        transaction_id: `WH-TEST-${Date.now()}`,
      };

      if (cfg.activeProvider === 'xendit') {
        url = '/api/webhooks/xendit';
        if (cfg.xendit.webhookCallbackToken) {
          headers['x-callback-token'] = cfg.xendit.webhookCallbackToken;
        }
        body = {
          event: 'qr.payment',
          data: {
            id: `qrpy_${Date.now()}`,
            reference_id: orderId,
            status: 'COMPLETED',
            amount: payment.amount,
          },
        };
      } else if (cfg.activeProvider === 'gobiz_unofficial') {
        url = '/api/webhooks/gobiz';
        headers['x-gobiz-secret'] = cfg.gobiz.webhookSecret || 'lensa-gobiz-secret';
        body = {
          order_id: orderId,
          amount: payment.amount,
          status: 'settlement',
          transaction_id: `GOBIZ-${Date.now()}`,
        };
      } else if (cfg.activeProvider === 'midtrans') {
        url = '/api/webhooks/midtrans';
        body = {
          order_id: orderId,
          status_code: '200',
          gross_amount: `${payment.amount}.00`,
          transaction_status: 'settlement',
          fraud_status: 'accept',
          transaction_id: `MT-${Date.now()}`,
        };
      }

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Webhook HTTP ${res.status}`);
      await onRefreshData();
      await loadLogs();
      onNotifyOk(`Webhook verified (${cfg.activeProvider}): Booking ${orderId} marked Paid.`);
    } catch (err: any) {
      onNotifyErr(err.message || 'Webhook dispatch failed');
    } finally {
      setPollingId(null);
    }
  };

  const pendingPayments = payments.filter((p) => p.status === 'pending');

  const providers: Array<{ id: QrisProviderId; label: string; sub: string }> = [
    { id: 'midtrans', label: 'Midtrans Core API', sub: 'GET /v2/{order_id}/status + SHA512' },
    { id: 'xendit', label: 'Xendit QRIS v2', sub: '/qr_codes/{id}/payments + Token' },
    {
      id: 'gobiz_unofficial',
      label: 'GoBiz / GoPay Merchant',
      sub: 'Journal Mutation Poller + Exact IDR',
    },
    { id: 'sandbox', label: 'Sandbox Webhook', sub: 'Local & Staging Event Listener' },
  ];

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
            <QrCode className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              {language === 'id'
                ? 'Verifikator QRIS GoPay Real-Time (Webhook + Auto-Poller + SSE)'
                : 'Real-Time QRIS GoPay Verifier (Webhooks + Auto-Poller + SSE)'}
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            Polls Midtrans, Xendit, or GoBiz Merchant feeds and updates booking status to Paid via SSE.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadLogs}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
            <span>Refresh Logs</span>
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save QRIS Config'}</span>
          </button>
        </div>
      </div>

      {/* Adapter Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {providers.map((item) => {
          const active = cfg.activeProvider === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setCfg({ ...cfg, activeProvider: item.id })}
              className={`text-left rounded-lg border p-3.5 transition-colors cursor-pointer ${
                active
                  ? 'border-[var(--accent-primary)] bg-[var(--bg-subtle)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--text-primary)]'
              }`}
            >
              <div className="font-semibold text-[var(--text-primary)]">{item.label}</div>
              <div className="mt-1 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                {item.sub}
              </div>
            </button>
          );
        })}
      </div>

      {/* Poller Cadence & Webhook URL */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
            <span className="font-medium text-[var(--text-primary)]">Background Auto-Poller</span>
            <input
              type="checkbox"
              checked={cfg.autoPollEnabled}
              onChange={(e) => setCfg({ ...cfg, autoPollEnabled: e.target.checked })}
              className="h-4 w-4 accent-[var(--accent-primary)]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Poll Interval (sec)</label>
              <input
                type="number"
                min={3}
                max={60}
                value={cfg.pollIntervalSeconds}
                onChange={(e) =>
                  setCfg({ ...cfg, pollIntervalSeconds: Math.max(3, Number(e.target.value)) })
                }
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Active Window (min)</label>
              <input
                type="number"
                min={5}
                max={180}
                value={cfg.pollWindowMinutes}
                onChange={(e) =>
                  setCfg({ ...cfg, pollWindowMinutes: Math.max(5, Number(e.target.value)) })
                }
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                {language === 'id' ? 'Batas Waktu QRIS (mnt)' : 'QRIS Countdown (min)'}
              </label>
              <input
                type="number"
                min={1}
                max={1440}
                value={cfg.qrisExpiryMinutes ?? 15}
                onChange={(e) =>
                  setCfg({
                    ...cfg,
                    qrisExpiryMinutes: Math.min(1440, Math.max(1, Number(e.target.value) || 15)),
                  })
                }
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1 font-medium">
                <Webhook className="w-3.5 h-3.5" />
                Inbound Webhook URL ({cfg.activeProvider})
              </span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(webhookUrls[cfg.activeProvider]);
                  onNotifyOk('Webhook URL copied to clipboard.');
                }}
                className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline cursor-pointer"
              >
                <Copy className="w-3 h-3" /> Copy
              </button>
            </div>
            <div className="font-mono-tabular text-[11px] break-all text-[var(--text-primary)]">
              {webhookUrls[cfg.activeProvider]}
            </div>
          </div>
        </div>

        {/* Provider Credentials */}
        <div className="lg:col-span-7 space-y-3">
          {cfg.activeProvider === 'midtrans' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[var(--text-muted)] mb-1">Midtrans Merchant ID</label>
                <input
                  type="text"
                  value={cfg.midtrans.merchantId}
                  onChange={(e) =>
                    setCfg({ ...cfg, midtrans: { ...cfg.midtrans, merchantId: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="flex items-end">
                <label className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 w-full cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cfg.midtrans.isSandbox}
                    onChange={(e) =>
                      setCfg({ ...cfg, midtrans: { ...cfg.midtrans, isSandbox: e.target.checked } })
                    }
                  />
                  <span>Use api.sandbox.midtrans.com</span>
                </label>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[var(--text-muted)] mb-1">
                  Midtrans Server Key (used for Basic Auth /v2/status & SHA-512 verification)
                </label>
                <input
                  type="password"
                  placeholder="SB-Mid-server-..."
                  value={cfg.midtrans.serverKey}
                  onChange={(e) =>
                    setCfg({ ...cfg, midtrans: { ...cfg.midtrans, serverKey: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
            </div>
          )}

          {cfg.activeProvider === 'xendit' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[var(--text-muted)] mb-1">
                  Xendit Secret API Key (api-version: 2022-07-31)
                </label>
                <input
                  type="password"
                  placeholder="xnd_development_..."
                  value={cfg.xendit.secretKey}
                  onChange={(e) =>
                    setCfg({ ...cfg, xendit: { ...cfg.xendit, secretKey: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[var(--text-muted)] mb-1">
                  Xendit Webhook Callback Verification Token (x-callback-token)
                </label>
                <input
                  type="password"
                  placeholder="Callback verification token"
                  value={cfg.xendit.webhookCallbackToken}
                  onChange={(e) =>
                    setCfg({
                      ...cfg,
                      xendit: { ...cfg.xendit, webhookCallbackToken: e.target.value },
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
            </div>
          )}

          {cfg.activeProvider === 'gobiz_unofficial' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[var(--text-muted)] mb-1">
                  GoBiz / GoPay Merchant Journal API or Community Poller Endpoint
                </label>
                <input
                  type="text"
                  value={cfg.gobiz.apiBaseUrl}
                  onChange={(e) =>
                    setCfg({ ...cfg, gobiz: { ...cfg.gobiz, apiBaseUrl: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-[var(--text-muted)] mb-1">GoBiz Merchant / Outlet ID</label>
                <input
                  type="text"
                  placeholder="G-outlet-id"
                  value={cfg.gobiz.outletId}
                  onChange={(e) =>
                    setCfg({ ...cfg, gobiz: { ...cfg.gobiz, outletId: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block text-[var(--text-muted)] mb-1">
                  Inbound Push Header Secret (x-gobiz-secret)
                </label>
                <input
                  type="text"
                  value={cfg.gobiz.webhookSecret}
                  onChange={(e) =>
                    setCfg({ ...cfg, gobiz: { ...cfg.gobiz, webhookSecret: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[var(--text-muted)] mb-1">
                  GoBiz Bearer Token (from OTP Merchant Session)
                </label>
                <input
                  type="password"
                  placeholder="eyJhbGciOi..."
                  value={cfg.gobiz.bearerToken}
                  onChange={(e) =>
                    setCfg({ ...cfg, gobiz: { ...cfg.gobiz, bearerToken: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
            </div>
          )}

          {cfg.activeProvider === 'sandbox' && (
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 text-[var(--text-muted)]">
              Sandbox mode listens on <span className="font-mono-tabular">/api/webhooks/qris-gopay</span>{' '}
              without requiring live external Midtrans/Xendit API keys.
            </div>
          )}
        </div>
      </div>

      {/* Pending QRIS Queue */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="font-display font-semibold text-[var(--text-primary)]">
            Pending QRIS Transactions Queue ({pendingPayments.length})
          </h4>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            Updates Booking to &ldquo;paid&rdquo; + broadcasts SSE immediately
          </span>
        </div>

        {pendingPayments.length === 0 ? (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3 text-[var(--text-muted)]">
            No pending QRIS payments right now. Create a booking from the storefront to test real-time webhook or poller verification.
          </div>
        ) : (
          <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
            <table className="w-full text-left">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                <tr>
                  <th className="px-3 py-2">Payment ID</th>
                  <th className="px-3 py-2">Booking</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono-tabular">
                {pendingPayments.map((p) => {
                  const b = bookings.find((bk) => bk.id === p.bookingId);
                  return (
                    <tr key={p.id}>
                      <td className="px-3 py-2">#{p.id}</td>
                      <td className="px-3 py-2 font-sans">
                        {b?.bookingCode || p.externalRef} · {b?.customerName || 'Client'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {p.currency === 'USD'
                          ? `$${p.amount}`
                          : `Rp ${p.amount.toLocaleString('id-ID')}`}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-2 font-sans">
                          <button
                            type="button"
                            disabled={pollingId === p.id}
                            onClick={() => handleForcePoll(p.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Poll API</span>
                          </button>
                          {environmentPolicy?.allowPaymentSimulation !== false && (
                            <button
                              type="button"
                              disabled={pollingId === p.id}
                              onClick={() => handleTestWebhookCallback(p)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-medium cursor-pointer"
                            >
                              <Send className="w-3 h-3" />
                              <span>Simulate {cfg.activeProvider} Webhook</span>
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
        )}
      </div>

      {/* Poller & Webhook Verification Logs */}
      {logs.length > 0 && (
        <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
          <table className="w-full text-left">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
              <tr>
                <th className="px-3 py-2">Booking / Ref</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Result</th>
                <th className="px-3 py-2">Detail</th>
                <th className="px-3 py-2 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {logs.slice(0, 10).map((log) => (
                <tr key={log.id} className="hover:bg-[var(--bg-subtle)]/40">
                  <td className="px-3 py-2 font-mono-tabular">{log.bookingCode}</td>
                  <td className="px-3 py-2 font-mono-tabular">
                    {log.provider} · {log.source}
                  </td>
                  <td className="px-3 py-2 font-mono-tabular font-semibold">
                    {log.status.toUpperCase()} ({log.providerStatusRaw})
                  </td>
                  <td className="px-3 py-2 text-[var(--text-muted)]">{log.message}</td>
                  <td className="px-3 py-2 text-right font-mono-tabular text-[var(--text-muted)]">
                    {new Date(log.createdAt).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
