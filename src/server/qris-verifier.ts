import crypto from 'crypto';
import type express from 'express';
import {
  appendAuditLog,
  confirmPaymentAndNotify,
  getPaymentAndBookingById,
  getPlatformSettingsRecord,
  listPendingQrisPayments,
  logNotification,
} from '../db/repository.ts';
import type {
  PaymentVerificationLog,
  QrisPaymentVerificationConfig,
  QrisProviderId,
} from '../types/platform.ts';
import {
  dispatchWhatsappMessage,
  parseWhatsappGatewayConfig,
  renderWhatsappTemplate,
} from './whatsapp-gateway.ts';
import { assertSafeOutboundUrl } from '../lib/runtime-config.ts';

// ==================== SSE EVENT BUS ====================

const MAX_GLOBAL_SSE_CLIENTS = 100;
const MAX_PER_PAYMENT_SSE_CLIENTS = 25;
const paymentSubscribers = new Map<number, Set<express.Response>>();
const globalSubscribers = new Set<express.Response>();
const verificationLogs: PaymentVerificationLog[] = [];

function addVerificationLog(entry: Omit<PaymentVerificationLog, 'id' | 'createdAt'>) {
  const item: PaymentVerificationLog = {
    id: `pv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    ...entry,
  };
  verificationLogs.unshift(item);
  if (verificationLogs.length > 100) verificationLogs.length = 100;
  return item;
}

export function listPaymentVerificationLogs() {
  return [...verificationLogs];
}

function writeSseEvent(res: express.Response, event: string, data: unknown) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Ignore closed socket writes
  }
}

export function broadcastPaymentEvent(
  paymentId: number,
  event: 'payment:status' | 'payment:settled',
  payload: Record<string, unknown>
) {
  const subs = paymentSubscribers.get(paymentId);
  if (subs) {
    for (const res of subs) {
      writeSseEvent(res, event, payload);
    }
  }
  for (const res of globalSubscribers) {
    writeSseEvent(res, event, payload);
  }
}

export function attachPaymentSseStream(
  paymentId: number,
  res: express.Response,
  initialPayload: Record<string, unknown>
) {
  let set = paymentSubscribers.get(paymentId);
  if (set && set.size >= MAX_PER_PAYMENT_SSE_CLIENTS) {
    res.status(429).json({ error: 'Too many active listeners for this payment stream.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  if (!set) {
    set = new Set();
    paymentSubscribers.set(paymentId, set);
  }
  set.add(res);

  writeSseEvent(res, 'payment:status', initialPayload);

  const heartbeat = setInterval(() => {
    writeSseEvent(res, 'payment:heartbeat', { ts: new Date().toISOString(), paymentId });
  }, 20000);

  res.on('close', () => {
    clearInterval(heartbeat);
    const current = paymentSubscribers.get(paymentId);
    if (current) {
      current.delete(res);
      if (current.size === 0) paymentSubscribers.delete(paymentId);
    }
  });
}

export function attachGlobalPaymentsSseStream(res: express.Response) {
  if (globalSubscribers.size >= MAX_GLOBAL_SSE_CLIENTS) {
    res.status(429).json({ error: 'Too many active global payment stream listeners.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  globalSubscribers.add(res);
  writeSseEvent(res, 'payment:connected', { ok: true, ts: new Date().toISOString() });

  const heartbeat = setInterval(() => {
    writeSseEvent(res, 'payment:heartbeat', { ts: new Date().toISOString() });
  }, 20000);

  res.on('close', () => {
    clearInterval(heartbeat);
    globalSubscribers.delete(res);
  });
}

// ==================== CONFIGURATION ====================

export function getDefaultQrisConfig(): QrisPaymentVerificationConfig {
  return {
    activeProvider: 'midtrans',
    autoPollEnabled: true,
    pollIntervalSeconds: 5,
    pollWindowMinutes: 30,
    midtrans: {
      isSandbox: true,
      merchantId: process.env.MIDTRANS_MERCHANT_ID || 'G812345678',
      clientKey: process.env.MIDTRANS_CLIENT_KEY || '',
      serverKey: process.env.MIDTRANS_SERVER_KEY || '',
    },
    xendit: {
      isSandbox: true,
      secretKey: process.env.XENDIT_SECRET_KEY || '',
      webhookCallbackToken: process.env.XENDIT_CALLBACK_TOKEN || '',
    },
    gobiz: {
      apiBaseUrl: process.env.GOBIZ_API_URL || 'https://api.gobiz.co.id/journals/search',
      merchantId: process.env.GOBIZ_MERCHANT_ID || '',
      outletId: process.env.GOBIZ_OUTLET_ID || '',
      bearerToken: process.env.GOBIZ_BEARER_TOKEN || '',
      sessionCookie: process.env.GOBIZ_SESSION_COOKIE || '',
      useUniqueAmountCode: true,
      webhookSecret: process.env.GOBIZ_WEBHOOK_SECRET || '',
    },
  };
}

export function parseQrisConfig(rawJson?: string | null): QrisPaymentVerificationConfig {
  const defaults = getDefaultQrisConfig();
  if (!rawJson) return defaults;
  try {
    const parsed = JSON.parse(rawJson);
    const active = ['midtrans', 'xendit', 'gobiz_unofficial', 'sandbox'].includes(
      String(parsed.activeProvider || '')
    )
      ? (parsed.activeProvider as QrisProviderId)
      : defaults.activeProvider;
    return {
      ...defaults,
      ...parsed,
      activeProvider: active,
      pollIntervalSeconds: Math.max(3, Math.min(60, Number(parsed.pollIntervalSeconds || 5))),
      pollWindowMinutes: Math.max(5, Math.min(180, Number(parsed.pollWindowMinutes || 30))),
      midtrans: { ...defaults.midtrans, ...(parsed.midtrans || {}) },
      xendit: { ...defaults.xendit, ...(parsed.xendit || {}) },
      gobiz: { ...defaults.gobiz, ...(parsed.gobiz || {}) },
    };
  } catch {
    return defaults;
  }
}

export async function getQrisConfig(): Promise<QrisPaymentVerificationConfig> {
  const settings = await getPlatformSettingsRecord();
  return parseQrisConfig(settings.paymentConfigJson);
}

// ==================== SIGNATURE HELPERS ====================

function safeEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyMidtransSignature(
  params: { orderId: string; statusCode: string; grossAmount: string; signatureKey: string },
  serverKey: string
): boolean {
  if (!serverKey || !params.signatureKey) return false;
  const raw = `${params.orderId}${params.statusCode}${params.grossAmount}${serverKey}`;
  const expected = crypto.createHash('sha512').update(raw).digest('hex');
  return safeEquals(expected.toLowerCase(), params.signatureKey.toLowerCase());
}

// ==================== IDEMPOTENT SETTLEMENT & FAN-OUT ====================

export async function settlePaymentAndBroadcast(input: {
  paymentId: number;
  externalRef?: string;
  provider: string;
  source: 'webhook' | 'poller' | 'manual_probe';
  providerStatusRaw: string;
}) {
  const result = await confirmPaymentAndNotify(input.paymentId, input.externalRef, {
    skipDefaultLogs: true,
  });
  if (!result) return null;

  const bookingCode = result.booking?.bookingCode || `PAY-${input.paymentId}`;

  if (result.alreadyPaid) {
    addVerificationLog({
      paymentId: input.paymentId,
      bookingCode,
      provider: input.provider,
      source: input.source,
      status: 'ignored',
      providerStatusRaw: input.providerStatusRaw,
      message: 'Payment already settled earlier; idempotent duplicate ignored.',
    });
    return { ...result, settledNow: false };
  }

  addVerificationLog({
    paymentId: input.paymentId,
    bookingCode,
    provider: input.provider,
    source: input.source,
    status: 'settled',
    providerStatusRaw: input.providerStatusRaw,
    message: `Booking ${bookingCode} updated to Paid in real time (${input.source}).`,
  });

  // Broadcast immediately over SSE so open Checkout Modal + Dashboard update in real time
  broadcastPaymentEvent(input.paymentId, 'payment:settled', {
    payment: result.payment,
    booking: result.booking,
    provider: input.provider,
    source: input.source,
    providerStatusRaw: input.providerStatusRaw,
    settledAt: new Date().toISOString(),
  });

  // Trigger real WhatsApp & Email receipts asynchronously without blocking webhook HTTP 200
  if (result.booking) {
    const booking = result.booking;
    const payment = result.payment;
    (async () => {
      try {
        const settings = await getPlatformSettingsRecord();
        const waCfg = parseWhatsappGatewayConfig(settings.whatsappConfigJson);
        if (waCfg.autoNotifyOnPaid && booking.customerWhatsapp) {
          const formattedAmount =
            payment.currency === 'USD'
              ? `$${payment.amount}`
              : `Rp ${Number(payment.amount).toLocaleString('id-ID')}`;
          const message = renderWhatsappTemplate(
            waCfg.messageTemplatePaid ||
              'Halo {{customerName}}, pembayaran QRIS {{bookingCode}} ({{amount}}) telah diterima (PAID).',
            {
              customerName: booking.customerName,
              bookingCode: booking.bookingCode,
              amount: formattedAmount,
              sessionDate: `${booking.sessionDate} ${booking.startTime}`,
              venueName: booking.venueName,
            }
          );
          await dispatchWhatsappMessage({
            bookingId: booking.id,
            merchantId: booking.merchantId,
            recipient: booking.customerWhatsapp,
            message,
            templateKey: `booking_paid_${payment.gateway}`,
          });
        }

        await logNotification({
          bookingId: booking.id,
          channel: 'email',
          recipient: booking.customerEmail,
          templateKey: 'booking_paid_receipt',
          messagePreview: `Pembayaran QRIS ${booking.bookingCode} verified (${input.provider}) — Status booking: PAID.`,
          status: 'sent',
        });

        await appendAuditLog({
          actorUid: `${input.source}:${input.provider}`,
          actorEmail: booking.customerEmail,
          actorRole: 'system',
          action: 'PAYMENT_VERIFIED_PAID',
          resourceType: 'booking',
          resourceId: booking.bookingCode,
          metadata: {
            paymentId: payment.id,
            provider: input.provider,
            source: input.source,
            providerStatusRaw: input.providerStatusRaw,
            externalRef: payment.externalRef,
          },
        });
      } catch (err) {
        console.error('[Post-Settlement Fanout Warning]', err);
      }
    })();
  }

  return { ...result, settledNow: true };
}

// ==================== PROVIDER API STATUS POLLERS ====================

async function fetchJsonWithTimeout(url: string, init: RequestInit, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function pollPaymentStatusFromProvider(
  paymentId: number,
  source: 'poller' | 'manual_probe' = 'manual_probe'
): Promise<{
  settled: boolean;
  provider: string;
  providerStatusRaw: string;
  message: string;
  payment?: unknown;
  booking?: unknown;
}> {
  const record = await getPaymentAndBookingById(paymentId);
  if (!record) {
    return {
      settled: false,
      provider: 'none',
      providerStatusRaw: 'NOT_FOUND',
      message: 'Payment record not found.',
    };
  }

  if (record.payment.status === 'paid') {
    return {
      settled: true,
      provider: record.payment.gateway,
      providerStatusRaw: 'PAID',
      message: 'Payment is already marked Paid.',
      payment: record.payment,
      booking: record.booking,
    };
  }

  const config = await getQrisConfig();
  const activeProvider = config.activeProvider;
  const orderId = record.booking?.bookingCode || record.payment.externalRef || String(paymentId);

  try {
    if (activeProvider === 'midtrans') {
      const serverKey = config.midtrans.serverKey.trim();
      if (!serverKey) {
        const msg = 'Midtrans Server Key not configured; awaiting webhook or sandbox test.';
        if (source === 'manual_probe') {
          addVerificationLog({
            paymentId,
            bookingCode: orderId,
            provider: 'midtrans',
            source,
            status: 'pending',
            providerStatusRaw: 'UNCONFIGURED_KEY',
            message: msg,
          });
        }
        return { settled: false, provider: 'midtrans', providerStatusRaw: 'UNCONFIGURED', message: msg };
      }

      const host = config.midtrans.isSandbox
        ? 'https://api.sandbox.midtrans.com'
        : 'https://api.midtrans.com';
      const auth = Buffer.from(`${serverKey}:`).toString('base64');
      const { res, data } = await fetchJsonWithTimeout(
        `${host}/v2/${encodeURIComponent(orderId)}/status`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Basic ${auth}`,
          },
        }
      );

      const txStatus = String(data?.transaction_status || `HTTP_${res.status}`).toLowerCase();
      const fraudStatus = String(data?.fraud_status || 'accept').toLowerCase();
      const isPaid =
        res.ok && (txStatus === 'settlement' || (txStatus === 'capture' && fraudStatus !== 'deny'));

      if (isPaid) {
        const settled = await settlePaymentAndBroadcast({
          paymentId,
          externalRef: String(data?.transaction_id || orderId),
          provider: 'midtrans',
          source,
          providerStatusRaw: txStatus,
        });
        return {
          settled: true,
          provider: 'midtrans',
          providerStatusRaw: txStatus,
          message: `Midtrans confirmed ${txStatus}`,
          payment: settled?.payment,
          booking: settled?.booking,
        };
      }

      addVerificationLog({
        paymentId,
        bookingCode: orderId,
        provider: 'midtrans',
        source,
        status: res.ok ? 'pending' : 'error',
        providerStatusRaw: txStatus,
        message: String(data?.status_message || `Midtrans transaction status: ${txStatus}`),
      });
      return {
        settled: false,
        provider: 'midtrans',
        providerStatusRaw: txStatus,
        message: String(data?.status_message || `Midtrans status: ${txStatus}`),
      };
    }

    if (activeProvider === 'xendit') {
      const secretKey = config.xendit.secretKey.trim();
      if (!secretKey) {
        const msg = 'Xendit Secret Key not configured; awaiting webhook or sandbox test.';
        if (source === 'manual_probe') {
          addVerificationLog({
            paymentId,
            bookingCode: orderId,
            provider: 'xendit',
            source,
            status: 'pending',
            providerStatusRaw: 'UNCONFIGURED_KEY',
            message: msg,
          });
        }
        return { settled: false, provider: 'xendit', providerStatusRaw: 'UNCONFIGURED', message: msg };
      }

      const auth = Buffer.from(`${secretKey}:`).toString('base64');
      const qrRef = record.payment.externalRef || orderId;
      const { res, data } = await fetchJsonWithTimeout(
        `https://api.xendit.co/qr_codes/${encodeURIComponent(qrRef)}/payments`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'api-version': '2022-07-31',
            Authorization: `Basic ${auth}`,
          },
        }
      );

      const paymentsList = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
      const completedTx = paymentsList.find(
        (tx: any) =>
          ['COMPLETED', 'SUCCEEDED', 'PAID'].includes(String(tx?.status || '').toUpperCase())
      );

      if (res.ok && completedTx) {
        const settled = await settlePaymentAndBroadcast({
          paymentId,
          externalRef: String(completedTx.id || qrRef),
          provider: 'xendit',
          source,
          providerStatusRaw: String(completedTx.status || 'COMPLETED'),
        });
        return {
          settled: true,
          provider: 'xendit',
          providerStatusRaw: String(completedTx.status || 'COMPLETED'),
          message: 'Xendit QRIS payment verified via /qr_codes/{id}/payments.',
          payment: settled?.payment,
          booking: settled?.booking,
        };
      }

      const rawStatus = res.ok ? 'ACTIVE_UNPAID' : `HTTP_${res.status}`;
      addVerificationLog({
        paymentId,
        bookingCode: orderId,
        provider: 'xendit',
        source,
        status: res.ok ? 'pending' : 'error',
        providerStatusRaw: rawStatus,
        message: String(data?.message || `Xendit status check: ${rawStatus}`),
      });
      return {
        settled: false,
        provider: 'xendit',
        providerStatusRaw: rawStatus,
        message: String(data?.message || `Xendit QRIS status: ${rawStatus}`),
      };
    }

    if (activeProvider === 'gobiz_unofficial') {
      const apiBaseUrl = config.gobiz.apiBaseUrl.trim();
      const bearer = config.gobiz.bearerToken.trim();
      if (!apiBaseUrl || (!bearer && !config.gobiz.sessionCookie.trim())) {
        const msg = 'GoBiz Merchant bearer token / session cookie not configured yet.';
        if (source === 'manual_probe') {
          addVerificationLog({
            paymentId,
            bookingCode: orderId,
            provider: 'gobiz_unofficial',
            source,
            status: 'pending',
            providerStatusRaw: 'UNCONFIGURED_SESSION',
            message: msg,
          });
        }
        return {
          settled: false,
          provider: 'gobiz_unofficial',
          providerStatusRaw: 'UNCONFIGURED',
          message: msg,
        };
      }

      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      if (config.gobiz.sessionCookie.trim()) headers.Cookie = config.gobiz.sessionCookie.trim();
      if (config.gobiz.outletId.trim()) headers['X-Outlet-Id'] = config.gobiz.outletId.trim();

      const safeApiUrl = assertSafeOutboundUrl(apiBaseUrl, { allowHttp: false }).toString();
      const { res, data } = await fetchJsonWithTimeout(safeApiUrl, {
        method: 'GET',
        headers,
      });

      const candidates: any[] = Array.isArray(data?.hits)
        ? data.hits
        : Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.transactions)
            ? data.transactions
            : [];

      const expectedAmount = Number(record.payment.amount);
      const matchedMutation = candidates.find((tx: any) => {
        const txAmount = Number(
          tx?.metadata?.transaction?.gross_amount ?? tx?.gross_amount ?? tx?.amount ?? 0
        );
        const txStatus = String(
          tx?.metadata?.transaction?.status ?? tx?.status ?? 'settlement'
        ).toLowerCase();
        const txRef = String(tx?.reference_id ?? tx?.order_id ?? tx?.id ?? '');
        const isSettledState = ['settlement', 'success', 'paid', 'completed'].includes(txStatus);
        return (
          isSettledState &&
          (txAmount === expectedAmount || (txRef && txRef === orderId))
        );
      });

      if (res.ok && matchedMutation) {
        const txRef = String(
          matchedMutation?.id || matchedMutation?.transaction_id || `GOBIZ-${Date.now()}`
        );
        const settled = await settlePaymentAndBroadcast({
          paymentId,
          externalRef: txRef,
          provider: 'gobiz_unofficial',
          source,
          providerStatusRaw: 'GOBIZ_MUTATION_MATCHED',
        });
        return {
          settled: true,
          provider: 'gobiz_unofficial',
          providerStatusRaw: 'GOBIZ_MUTATION_MATCHED',
          message: `Matched GoBiz QRIS mutation for Rp ${expectedAmount.toLocaleString('id-ID')}.`,
          payment: settled?.payment,
          booking: settled?.booking,
        };
      }

      const rawStatus = res.ok ? 'NO_MATCHING_MUTATION' : `HTTP_${res.status}`;
      addVerificationLog({
        paymentId,
        bookingCode: orderId,
        provider: 'gobiz_unofficial',
        source,
        status: res.ok ? 'pending' : 'error',
        providerStatusRaw: rawStatus,
        message: res.ok
          ? `Checked ${candidates.length} GoBiz mutations; awaiting Rp ${expectedAmount.toLocaleString('id-ID')}.`
          : `GoBiz API returned HTTP ${res.status}`,
      });
      return {
        settled: false,
        provider: 'gobiz_unofficial',
        providerStatusRaw: rawStatus,
        message: res.ok
          ? `Awaiting GoBiz mutation for Rp ${expectedAmount.toLocaleString('id-ID')}`
          : `GoBiz API returned HTTP ${res.status}`,
      };
    }

    // Sandbox mode passive check
    return {
      settled: false,
      provider: 'sandbox',
      providerStatusRaw: 'PENDING_SANDBOX',
      message: 'Sandbox mode active; awaiting webhook or simulation.',
    };
  } catch (err: any) {
    const msg = err?.name === 'AbortError' ? 'Provider poll timeout' : err?.message || 'Poll error';
    addVerificationLog({
      paymentId,
      bookingCode: orderId,
      provider: activeProvider,
      source,
      status: 'error',
      providerStatusRaw: 'NETWORK_ERROR',
      message: msg,
    });
    return {
      settled: false,
      provider: activeProvider,
      providerStatusRaw: 'NETWORK_ERROR',
      message: msg,
    };
  }
}

// ==================== BACKGROUND AUTO-POLLER LOOP ====================

let pollerStarted = false;
let pollerBusy = false;
let lastPollRunAt = 0;

export function startQrisAutoPoller() {
  if (pollerStarted) return;
  pollerStarted = true;

  setInterval(async () => {
    if (pollerBusy) return;
    try {
      const config = await getQrisConfig();
      if (!config.autoPollEnabled || config.activeProvider === 'sandbox') return;

      const now = Date.now();
      if (now - lastPollRunAt < config.pollIntervalSeconds * 1000) return;

      // Skip background network calls if provider has zero credentials configured yet
      const hasMidtransKey =
        config.activeProvider === 'midtrans' && Boolean(config.midtrans.serverKey.trim());
      const hasXenditKey =
        config.activeProvider === 'xendit' && Boolean(config.xendit.secretKey.trim());
      const hasGobizCreds =
        config.activeProvider === 'gobiz_unofficial' &&
        Boolean(config.gobiz.bearerToken.trim() || config.gobiz.sessionCookie.trim());

      if (!hasMidtransKey && !hasXenditKey && !hasGobizCreds) return;

      pollerBusy = true;
      lastPollRunAt = now;

      const pending = await listPendingQrisPayments();
      const cutoff = now - config.pollWindowMinutes * 60 * 1000;

      for (const item of pending.slice(0, 15)) {
        const createdTs = item.payment.createdAt ? Date.parse(item.payment.createdAt) : now;
        if (!Number.isNaN(createdTs) && createdTs < cutoff) continue;
        await pollPaymentStatusFromProvider(item.payment.id, 'poller');
      }
    } catch (err) {
      console.error('[QRIS Auto-Poller Error]', err);
    } finally {
      pollerBusy = false;
    }
  }, 2000);
}
