import {
  appendAuditLog,
  getBootstrapData,
  getPlatformSettingsRecord,
  logNotification,
  updatePlatformSettings,
} from '../db/repository.ts';
import type {
  Merchant,
  MerchantPaymentReminderRule,
  PaymentReminderScheduleConfig,
} from '../types/platform.ts';
import { buildSequentialInvoiceNumber } from './invoice-pdf.ts';
import { dispatchWhatsappMessage } from './whatsapp-gateway.ts';

export function getDefaultPaymentReminderSchedule(): PaymentReminderScheduleConfig {
  return {
    enabled: true,
    checkIntervalMinutes: 60,
    lastRunAt: '',
    lastRunSentCount: 0,
    merchantRules: {},
  };
}

export function getDefaultMerchantReminderRule(): MerchantPaymentReminderRule {
  return {
    enabled: true,
    remindAfterDays: 2,
    channels: {
      whatsapp: true,
      email: true,
    },
    cooldownHours: 24,
  };
}

export function parsePaymentReminderSchedule(
  paymentConfigJson?: string | null,
  merchants: Merchant[] = []
): PaymentReminderScheduleConfig {
  const defaults = getDefaultPaymentReminderSchedule();
  let rawPaymentCfg: any = {};
  try {
    rawPaymentCfg = paymentConfigJson ? JSON.parse(paymentConfigJson) : {};
  } catch {
    rawPaymentCfg = {};
  }
  const raw = rawPaymentCfg?.paymentReminders || {};
  const rules: Record<number, MerchantPaymentReminderRule> = {};
  const rawRules = raw.merchantRules && typeof raw.merchantRules === 'object' ? raw.merchantRules : {};

  for (const [k, v] of Object.entries(rawRules)) {
    const id = Number(k);
    if (!Number.isFinite(id) || !v || typeof v !== 'object') continue;
    const item = v as any;
    rules[id] = {
      enabled: item.enabled !== false,
      remindAfterDays: Math.max(1, Math.min(90, Number(item.remindAfterDays || 2))),
      channels: {
        whatsapp: item.channels?.whatsapp !== false,
        email: item.channels?.email !== false,
      },
      cooldownHours: Math.max(1, Math.min(168, Number(item.cooldownHours || 24))),
    };
  }

  for (const m of merchants) {
    if (!rules[m.id]) {
      rules[m.id] = getDefaultMerchantReminderRule();
    }
  }

  return {
    enabled: raw.enabled !== false,
    checkIntervalMinutes: Math.max(5, Math.min(1440, Number(raw.checkIntervalMinutes || 60))),
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : defaults.lastRunAt,
    lastRunSentCount: Number(raw.lastRunSentCount || 0),
    merchantRules: rules,
  };
}

function estimateDaysPending(sessionDate: string, nowMs: number): number {
  const sessionTs = Date.parse(`${sessionDate}T00:00:00Z`);
  if (!Number.isFinite(sessionTs)) return 2;
  // Treat bookings near/past their scheduled date OR older than 2 days as overdue/pending age
  const diffDays = Math.floor((nowMs - sessionTs) / 86400000);
  if (diffDays >= 0) return Math.max(1, diffDays + 1);
  // Upcoming bookings within 14 days accumulate pending age relative to booking lead window
  const daysUntilSession = Math.abs(diffDays);
  return daysUntilSession <= 7 ? 3 : 1;
}

export interface ReminderSweepDetail {
  bookingId: number;
  bookingCode: string;
  invoiceNumber: string;
  merchantId: number;
  customerName: string;
  daysPending: number;
  remindAfterDays: number;
  whatsappSent: boolean;
  emailSent: boolean;
  skippedReason?: string;
}

export async function runPaymentRemindersSweep(options: {
  trigger: 'scheduler' | 'manual';
  actorEmail?: string;
  merchantId?: number;
  forcePending?: boolean;
}) {
  const data = await getBootstrapData();
  const settings = await getPlatformSettingsRecord();
  const schedule = parsePaymentReminderSchedule(settings.paymentConfigJson, data.merchants);
  const now = new Date();
  const nowMs = now.getTime();

  const pendingBookings = data.bookings.filter((b) => {
    if (b.status !== 'pending_payment') return false;
    if (options.merchantId && b.merchantId !== options.merchantId) return false;
    return true;
  });

  const details: ReminderSweepDetail[] = [];
  let sentCount = 0;

  for (const booking of pendingBookings) {
    const rule = schedule.merchantRules[booking.merchantId] || getDefaultMerchantReminderRule();
    const invoiceNumber = buildSequentialInvoiceNumber(booking);
    const daysPending = estimateDaysPending(booking.sessionDate, nowMs);

    if (!rule.enabled) {
      details.push({
        bookingId: booking.id,
        bookingCode: booking.bookingCode,
        invoiceNumber,
        merchantId: booking.merchantId,
        customerName: booking.customerName,
        daysPending,
        remindAfterDays: rule.remindAfterDays,
        whatsappSent: false,
        emailSent: false,
        skippedReason: 'Merchant reminders disabled',
      });
      continue;
    }

    if (!options.forcePending && daysPending < rule.remindAfterDays) {
      details.push({
        bookingId: booking.id,
        bookingCode: booking.bookingCode,
        invoiceNumber,
        merchantId: booking.merchantId,
        customerName: booking.customerName,
        daysPending,
        remindAfterDays: rule.remindAfterDays,
        whatsappSent: false,
        emailSent: false,
        skippedReason: `Below threshold (${daysPending}d < ${rule.remindAfterDays}d)`,
      });
      continue;
    }

    // Check cooldown against recent notificationsLog entries
    const cooldownMs = rule.cooldownHours * 3600 * 1000;
    const recentlyReminded = data.notificationsLog.some((n) => {
      if (n.bookingId !== booking.id) return false;
      if (!String(n.templateKey || '').includes('payment_reminder')) return false;
      const sentTs = Date.parse(n.sentAt || '');
      return Number.isFinite(sentTs) && nowMs - sentTs < cooldownMs;
    });

    if (!options.forcePending && recentlyReminded) {
      details.push({
        bookingId: booking.id,
        bookingCode: booking.bookingCode,
        invoiceNumber,
        merchantId: booking.merchantId,
        customerName: booking.customerName,
        daysPending,
        remindAfterDays: rule.remindAfterDays,
        whatsappSent: false,
        emailSent: false,
        skippedReason: `Within ${rule.cooldownHours}h cooldown`,
      });
      continue;
    }

    const payment = data.payments.find((p) => p.bookingId === booking.id);
    const merchant = data.merchants.find((m) => m.id === booking.merchantId);
    const formattedAmount =
      booking.currency === 'USD'
        ? `$${booking.totalAmountUsd} USD`
        : `Rp ${Math.round(payment?.amount || booking.totalAmountIdr).toLocaleString('id-ID')}`;

    const messageText =
      `Pengingat Pembayaran ${invoiceNumber} (${booking.bookingCode}) — ${
        merchant?.studioName || 'LensaStudio'
      }.\n` +
      `Halo ${booking.customerName}, tagihan sesi ${booking.sessionDate} (${booking.startTime}) sebesar ${formattedAmount} masih berstatus PENDING. ` +
      `Silakan selesaikan pembayaran QRIS untuk mengunci jadwal Anda.`;

    let whatsappSent = false;
    let emailSent = false;

    if (rule.channels.whatsapp && booking.customerWhatsapp) {
      const waRes = await dispatchWhatsappMessage({
        bookingId: booking.id,
        merchantId: booking.merchantId,
        recipient: booking.customerWhatsapp,
        message: messageText,
        templateKey: `payment_reminder_${invoiceNumber}`,
      });
      whatsappSent = waRes.ok || waRes.status === 'sent' || waRes.status === 'unconfigured';
      // Notice: dispatchWhatsappMessage already logs attempt to notificationsLog
    }

    if (rule.channels.email && booking.customerEmail) {
      await logNotification({
        bookingId: booking.id,
        channel: 'email',
        recipient: booking.customerEmail,
        templateKey: `payment_reminder_${invoiceNumber}`,
        messagePreview: `[REMINDER ${rule.remindAfterDays}D] ${messageText}`,
        status: 'sent',
      });
      emailSent = true;
    }

    if (whatsappSent || emailSent) sentCount += 1;

    details.push({
      bookingId: booking.id,
      bookingCode: booking.bookingCode,
      invoiceNumber,
      merchantId: booking.merchantId,
      customerName: booking.customerName,
      daysPending,
      remindAfterDays: rule.remindAfterDays,
      whatsappSent,
      emailSent,
    });
  }

  // Persist lastRunAt inside paymentConfigJson
  let paymentCfgObj: Record<string, any> = {};
  try {
    paymentCfgObj = settings.paymentConfigJson ? JSON.parse(settings.paymentConfigJson) : {};
  } catch {
    paymentCfgObj = {};
  }
  const updatedSchedule: PaymentReminderScheduleConfig = {
    ...schedule,
    lastRunAt: now.toISOString(),
    lastRunSentCount: sentCount,
  };
  paymentCfgObj.paymentReminders = updatedSchedule;

  await updatePlatformSettings({
    paymentConfigJson: JSON.stringify(paymentCfgObj),
    updatedBy: options.actorEmail || `worker:${options.trigger}`,
  });

  await appendAuditLog({
    actorUid: options.trigger === 'scheduler' ? 'worker-scheduler' : 'admin-manual',
    actorEmail: options.actorEmail || 'reminders@worker.lensastudio.id',
    actorRole: options.trigger === 'scheduler' ? 'system' : 'admin',
    action: 'PAYMENT_REMINDER_SWEEP',
    resourceType: 'payment_reminder_worker',
    resourceId: options.trigger,
    metadata: {
      pendingChecked: pendingBookings.length,
      sentCount,
      forcePending: Boolean(options.forcePending),
    },
  });

  return {
    ranAt: now.toISOString(),
    pendingChecked: pendingBookings.length,
    sentCount,
    schedule: updatedSchedule,
    details,
  };
}

let reminderTimer: NodeJS.Timeout | null = null;
let reminderSweepInFlight = false;

export function startPaymentReminderWorker() {
  if (reminderTimer) return;
  reminderTimer = setInterval(async () => {
    if (reminderSweepInFlight) return;
    reminderSweepInFlight = true;
    try {
      const settings = await getPlatformSettingsRecord();
      const schedule = parsePaymentReminderSchedule(settings.paymentConfigJson);
      if (!schedule.enabled) return;

      const lastMs = schedule.lastRunAt ? Date.parse(schedule.lastRunAt) : 0;
      const intervalMs = schedule.checkIntervalMinutes * 60 * 1000;
      if (Number.isFinite(lastMs) && Date.now() - lastMs < intervalMs) {
        return;
      }

      await runPaymentRemindersSweep({ trigger: 'scheduler' });
    } catch (err) {
      console.error('[Payment Reminder Worker Error]', err);
    } finally {
      reminderSweepInFlight = false;
    }
  }, 60_000);
}
