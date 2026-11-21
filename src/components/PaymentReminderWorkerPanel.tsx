import React from 'react';
import {
  AppLanguage,
  Booking,
  Merchant,
  MerchantPaymentReminderRule,
  PaymentReminderScheduleConfig,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { BellRing, Clock, Play, Save } from 'lucide-react';

interface PaymentReminderWorkerPanelProps {
  language: AppLanguage;
  paymentConfigJson: string;
  merchants: Merchant[];
  bookings: Booking[];
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

const DEFAULT_RULE: MerchantPaymentReminderRule = {
  enabled: true,
  remindAfterDays: 2,
  channels: { whatsapp: true, email: true },
  cooldownHours: 24,
};

function parseScheduleFromJson(
  rawJson: string,
  merchants: Merchant[]
): PaymentReminderScheduleConfig {
  let parsed: any = {};
  try {
    parsed = rawJson ? JSON.parse(rawJson) : {};
  } catch {
    parsed = {};
  }
  const raw = parsed?.paymentReminders || {};
  const rules: Record<number, MerchantPaymentReminderRule> = {};
  for (const m of merchants) {
    const existing = raw.merchantRules?.[m.id];
    rules[m.id] = existing
      ? {
          enabled: existing.enabled !== false,
          remindAfterDays: Math.max(1, Number(existing.remindAfterDays || 2)),
          channels: {
            whatsapp: existing.channels?.whatsapp !== false,
            email: existing.channels?.email !== false,
          },
          cooldownHours: Math.max(1, Number(existing.cooldownHours || 24)),
        }
      : { ...DEFAULT_RULE, channels: { ...DEFAULT_RULE.channels } };
  }
  return {
    enabled: raw.enabled !== false,
    checkIntervalMinutes: Math.max(5, Number(raw.checkIntervalMinutes || 60)),
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : '',
    lastRunSentCount: Number(raw.lastRunSentCount || 0),
    merchantRules: rules,
  };
}

export const PaymentReminderWorkerPanel: React.FC<PaymentReminderWorkerPanelProps> = ({
  language,
  paymentConfigJson,
  merchants,
  bookings,
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [schedule, setSchedule] = React.useState<PaymentReminderScheduleConfig>(() =>
    parseScheduleFromJson(paymentConfigJson, merchants)
  );
  const [saving, setSaving] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [forcePendingTest, setForcePendingTest] = React.useState(false);
  const [lastSweepSummary, setLastSweepSummary] = React.useState<string>('');

  React.useEffect(() => {
    setSchedule(parseScheduleFromJson(paymentConfigJson, merchants));
  }, [paymentConfigJson, merchants]);

  const pendingBookings = bookings.filter((b) => b.status === 'pending_payment');

  const handleSaveSchedule = async () => {
    setSaving(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in with Google SSO first to save reminder schedules.');

      let basePaymentCfg: Record<string, any> = {};
      try {
        basePaymentCfg = paymentConfigJson ? JSON.parse(paymentConfigJson) : {};
      } catch {
        basePaymentCfg = {};
      }
      basePaymentCfg.paymentReminders = schedule;

      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paymentConfigJson: JSON.stringify(basePaymentCfg) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to save payment reminder schedule');
      await onRefreshData();
      onNotifyOk('Automated payment reminder worker schedule saved.');
    } catch (err: any) {
      onNotifyErr(err.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleRunWorkerNow = async () => {
    setRunning(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in with Google SSO first to trigger reminder worker.');

      const res = await fetch('/api/workers/payment-reminders/run', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ forcePending: forcePendingTest }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Reminder sweep failed');
      const summary = `Checked ${data.pendingChecked} pending invoice(s) · Sent ${data.sentCount} reminder(s).`;
      setLastSweepSummary(summary);
      await onRefreshData();
      onNotifyOk(summary);
    } catch (err: any) {
      onNotifyErr(err.message || 'Worker trigger failed');
    } finally {
      setRunning(false);
    }
  };

  const updateMerchantRule = (
    merchantId: number,
    patch: Partial<MerchantPaymentReminderRule>
  ) => {
    setSchedule((prev) => {
      const current = prev.merchantRules[merchantId] || {
        ...DEFAULT_RULE,
        channels: { ...DEFAULT_RULE.channels },
      };
      return {
        ...prev,
        merchantRules: {
          ...prev.merchantRules,
          [merchantId]: {
            ...current,
            ...patch,
            channels: patch.channels ? patch.channels : current.channels,
          },
        },
      };
    });
  };

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5 text-xs">
      {/* Header & Worker Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
            <BellRing className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              {language === 'id'
                ? 'Jadwal Background Worker: Pengingat Pembayaran Otomatis'
                : 'Background Worker Schedule: Automated Payment Reminders'}
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            Scans pending bookings and dispatches WhatsApp &amp; Email invoice reminders after X days per merchant.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] cursor-pointer">
            <input
              type="checkbox"
              checked={forcePendingTest}
              onChange={(e) => setForcePendingTest(e.target.checked)}
            />
            <span>Force all pending</span>
          </label>
          <button
            type="button"
            disabled={running}
            onClick={handleRunWorkerNow}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)] font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'Running Sweep...' : 'Run Due Reminders Now'}</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveSchedule}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Reminder Schedule'}</span>
          </button>
        </div>
      </div>

      {/* Worker Global Schedule Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
        <div className="flex items-center justify-between sm:block space-y-1">
          <div className="text-[var(--text-muted)]">Background Cron Worker</div>
          <button
            type="button"
            role="switch"
            aria-checked={schedule.enabled}
            onClick={() => setSchedule((s) => ({ ...s, enabled: !s.enabled }))}
            className={`inline-flex items-center gap-2 px-3 py-1 rounded-md border font-medium whitespace-nowrap cursor-pointer ${
              schedule.enabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
            }`}
          >
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                schedule.enabled ? 'bg-emerald-500' : 'bg-neutral-400'
              }`}
            />
            <span>{schedule.enabled ? 'Worker Active' : 'Worker Paused'}</span>
          </button>
        </div>

        <div>
          <label className="block text-[var(--text-muted)] mb-1">Sweep Check Interval</label>
          <select
            value={schedule.checkIntervalMinutes}
            onChange={(e) =>
              setSchedule((s) => ({ ...s, checkIntervalMinutes: Number(e.target.value) }))
            }
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono-tabular"
          >
            <option value={15}>Every 15 Minutes</option>
            <option value={30}>Every 30 Minutes</option>
            <option value={60}>Every 1 Hour</option>
            <option value={360}>Every 6 Hours</option>
            <option value={1440}>Daily (24 Hours)</option>
          </select>
        </div>

        <div className="space-y-1">
          <div className="text-[var(--text-muted)]">Pending Queue</div>
          <div className="font-mono-tabular text-sm font-semibold text-[var(--text-primary)]">
            {pendingBookings.length} pending invoice(s)
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-[var(--text-muted)] flex items-center gap-1">
            <Clock className="w-3 h-3" />
            <span>Last Worker Execution</span>
          </div>
          <div className="font-mono-tabular text-[11px] text-[var(--text-primary)] truncate">
            {lastSweepSummary ||
              (schedule.lastRunAt
                ? `${schedule.lastRunAt.replace('T', ' ').slice(0, 19)} (${schedule.lastRunSentCount || 0} sent)`
                : 'Awaiting first run')}
          </div>
        </div>
      </div>

      {/* Per-Merchant Schedule Table */}
      <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)]">
        <table className="w-full text-left text-xs">
          <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
            <tr>
              <th className="px-4 py-2.5">Merchant Studio</th>
              <th className="px-4 py-2.5">Automated Payment Reminders</th>
              <th className="px-4 py-2.5">Channels (WhatsApp / Email)</th>
              <th className="px-4 py-2.5">Remind After (X Days)</th>
              <th className="px-4 py-2.5">Cooldown (Hours)</th>
              <th className="px-4 py-2.5 text-right">Pending</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)] bg-[var(--bg-canvas)]">
            {merchants.map((merchant) => {
              const rule = schedule.merchantRules[merchant.id] || DEFAULT_RULE;
              const merchantPendingCount = pendingBookings.filter(
                (b) => b.merchantId === merchant.id
              ).length;

              return (
                <tr key={merchant.id} className="hover:bg-[var(--bg-subtle)]/50">
                  <td className="px-4 py-3">
                    <div className="font-medium text-[var(--text-primary)]">{merchant.studioName}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">{merchant.city}</div>
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      onClick={() => updateMerchantRule(merchant.id, { enabled: !rule.enabled })}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                        rule.enabled
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                      }`}
                    >
                      <span
                        className={`inline-block w-2 h-2 rounded-full ${
                          rule.enabled ? 'bg-emerald-500' : 'bg-neutral-400'
                        }`}
                      />
                      <span>{rule.enabled ? 'Enabled' : 'Disabled'}</span>
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={rule.channels.whatsapp}
                          onChange={(e) =>
                            updateMerchantRule(merchant.id, {
                              channels: { ...rule.channels, whatsapp: e.target.checked },
                            })
                          }
                        />
                        <span>WhatsApp</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={rule.channels.email}
                          onChange={(e) =>
                            updateMerchantRule(merchant.id, {
                              channels: { ...rule.channels, email: e.target.checked },
                            })
                          }
                        />
                        <span>Email</span>
                      </label>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="inline-flex items-center gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={90}
                        value={rule.remindAfterDays}
                        onChange={(e) =>
                          updateMerchantRule(merchant.id, {
                            remindAfterDays: Math.max(1, Math.min(90, Number(e.target.value || 1))),
                          })
                        }
                        className="w-16 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono-tabular"
                      />
                      <span className="text-[var(--text-muted)]">days</span>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="inline-flex items-center gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={168}
                        value={rule.cooldownHours}
                        onChange={(e) =>
                          updateMerchantRule(merchant.id, {
                            cooldownHours: Math.max(1, Math.min(168, Number(e.target.value || 24))),
                          })
                        }
                        className="w-16 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono-tabular"
                      />
                      <span className="text-[var(--text-muted)]">hrs</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular font-semibold">
                    {merchantPendingCount}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
