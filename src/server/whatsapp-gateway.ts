import {
  getPlatformSettingsRecord,
  logNotification,
  updatePlatformSettings,
} from '../db/repository.ts';
import { assertSafeOutboundUrl } from '../lib/runtime-config.ts';
import type {
  MerchantWhatsappOverride,
  SecondaryWhatsappProviderId,
  WhatsappGatewayConfig,
  WhatsappProviderId,
} from '../types/platform.ts';

export function getDefaultWhatsappGatewayConfig(): WhatsappGatewayConfig {
  return {
    activeProvider: 'fonnte',
    senderNumber: '+6281100009999',
    autoNotifyOnPaid: true,
    autoNotifyOnDelivery: true,
    webhookSharedSecret: process.env.WA_BRIDGE_SECRET || '',
    messageTemplatePaid:
      'Halo {{customerName}}, pembayaran QRIS {{bookingCode}} sebesar {{amount}} telah diterima (PAID). Jadwal sesi: {{sessionDate}} di {{venueName}}.',
    messageTemplateReady:
      'Halo {{customerName}}, galeri foto {{bookingCode}} sudah siap di Google Drive & CDN: {{deliveryUrl}}',
    merchantOverrides: {},
    waba_official: {
      graphApiVersion: process.env.WABA_GRAPH_VERSION || 'v21.0',
      phoneNumberId: process.env.WABA_PHONE_NUMBER_ID || '',
      wabaId: process.env.WABA_ACCOUNT_ID || '',
      accessToken: process.env.WABA_ACCESS_TOKEN || '',
      verifyToken: process.env.WABA_VERIFY_TOKEN || '',
      appSecret: process.env.WABA_APP_SECRET || '',
      useTemplate: false,
      templateName: 'booking_payment_confirmed',
      templateLanguage: 'id',
    },
    fonnte: {
      endpointUrl: 'https://api.fonnte.com/send',
      deviceToken: process.env.FONNTE_TOKEN || '',
      countryCode: '62',
    },
    wablas: {
      endpointUrl: 'https://pati.wablas.com/api/v2/send-message',
      apiToken: process.env.WABLAS_TOKEN || '',
      secretKey: process.env.WABLAS_SECRET || '',
    },
    starsender: {
      endpointUrl: 'https://api.starsender.online/api/send',
      apiKey: process.env.STARSENDER_API_KEY || '',
      deviceId: '',
    },
    baileys_selfhost: {
      bridgeBaseUrl: process.env.BAILEYS_BRIDGE_URL || '',
      sessionId: 'lensastudio-main',
      bridgeSecret: process.env.WA_BRIDGE_SECRET || '',
      vpsHostLabel: 'Pterodactyl / VPS Node 01',
    },
    zapo_selfhost: {
      bridgeBaseUrl: process.env.ZAPO_BRIDGE_URL || '',
      sessionId: 'lensastudio-zapo',
      bridgeSecret: process.env.WA_BRIDGE_SECRET || '',
      vpsHostLabel: 'Pterodactyl Zapo Worker',
    },
    nodeStatus: {
      provider: 'fonnte',
      state: 'unknown',
      phoneNumber: '+6281100009999',
      lastHeartbeatAt: '',
    },
  };
}

export function parseWhatsappGatewayConfig(rawJson?: string | null): WhatsappGatewayConfig {
  const defaults = getDefaultWhatsappGatewayConfig();
  if (!rawJson) return defaults;
  try {
    const parsed = JSON.parse(rawJson);
    const providerCandidate = String(parsed.activeProvider || defaults.activeProvider);
    const activeProvider: WhatsappProviderId = [
      'waba_official',
      'fonnte',
      'wablas',
      'starsender',
      'baileys_selfhost',
      'zapo_selfhost',
    ].includes(providerCandidate)
      ? (providerCandidate as WhatsappProviderId)
      : defaults.activeProvider;

    const rawOverrides = parsed.merchantOverrides && typeof parsed.merchantOverrides === 'object'
      ? parsed.merchantOverrides
      : {};
    const validSecondaryIds: SecondaryWhatsappProviderId[] = [
      'fonnte',
      'wablas',
      'starsender',
      'baileys_selfhost',
      'zapo_selfhost',
    ];
    const normalizedOverrides: Record<number, MerchantWhatsappOverride> = {};
    for (const [k, v] of Object.entries(rawOverrides)) {
      const mId = Number(k);
      if (!Number.isFinite(mId) || !v || typeof v !== 'object') continue;
      const entry = v as any;
      const sec = validSecondaryIds.includes(entry.secondaryProvider)
        ? (entry.secondaryProvider as SecondaryWhatsappProviderId)
        : 'fonnte';
      normalizedOverrides[mId] = {
        metaWabaEnabled: Boolean(entry.metaWabaEnabled),
        secondaryProvider: sec,
        autoFailover: entry.autoFailover !== false,
      };
    }

    return {
      ...defaults,
      ...parsed,
      activeProvider,
      merchantOverrides: normalizedOverrides,
      waba_official: { ...defaults.waba_official, ...(parsed.waba_official || {}) },
      fonnte: { ...defaults.fonnte, ...(parsed.fonnte || {}) },
      wablas: { ...defaults.wablas, ...(parsed.wablas || {}) },
      starsender: { ...defaults.starsender, ...(parsed.starsender || {}) },
      baileys_selfhost: { ...defaults.baileys_selfhost, ...(parsed.baileys_selfhost || {}) },
      zapo_selfhost: { ...defaults.zapo_selfhost, ...(parsed.zapo_selfhost || {}) },
      nodeStatus: { ...defaults.nodeStatus, ...(parsed.nodeStatus || {}) },
    };
  } catch {
    return defaults;
  }
}

export function normalizeWhatsappNumber(rawPhone: string, countryCode = '62'): string {
  const digits = String(rawPhone || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `${countryCode}${digits.slice(1)}`;
  return digits;
}

export function renderWhatsappTemplate(
  template: string,
  vars: Record<string, string | number | undefined>
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_m, key) => String(vars[key] ?? ''));
}

export interface WhatsappDispatchResult {
  ok: boolean;
  provider: WhatsappProviderId;
  recipient: string;
  status: 'sent' | 'failed' | 'unconfigured';
  httpStatus?: number;
  externalMessageId?: string;
  detail: string;
  rawPreview?: unknown;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 8500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function resolveMerchantWhatsappRoute(
  config: WhatsappGatewayConfig,
  merchantId?: number,
  overrideProvider?: WhatsappProviderId
): WhatsappProviderId[] {
  if (overrideProvider) return [overrideProvider];
  if (merchantId && config.merchantOverrides?.[merchantId]) {
    const rule = config.merchantOverrides[merchantId];
    if (rule.metaWabaEnabled) {
      return rule.autoFailover
        ? ['waba_official', rule.secondaryProvider]
        : ['waba_official'];
    }
    return [rule.secondaryProvider];
  }
  return [config.activeProvider];
}

export async function dispatchWhatsappMessage(input: {
  recipient: string;
  message: string;
  templateKey: string;
  bookingId?: number;
  merchantId?: number;
  overrideProvider?: WhatsappProviderId;
}): Promise<WhatsappDispatchResult> {
  const settings = await getPlatformSettingsRecord();
  const config = parseWhatsappGatewayConfig(settings.whatsappConfigJson);
  const routeChain = resolveMerchantWhatsappRoute(
    config,
    input.merchantId,
    input.overrideProvider
  );
  const primaryProvider = routeChain[0];
  const target = normalizeWhatsappNumber(input.recipient, config.fonnte.countryCode || '62');

  if (!target) {
    const result: WhatsappDispatchResult = {
      ok: false,
      provider: primaryProvider,
      recipient: input.recipient,
      status: 'failed',
      detail: 'Invalid recipient WhatsApp number.',
    };
    await logNotification({
      bookingId: input.bookingId,
      channel: 'whatsapp',
      recipient: input.recipient || '-',
      templateKey: `${primaryProvider}:${input.templateKey}`,
      messagePreview: `[FAILED: Invalid number] ${input.message}`,
      status: 'failed',
    });
    return result;
  }

  let finalResult: WhatsappDispatchResult | null = null;
  for (let idx = 0; idx < routeChain.length; idx += 1) {
    const provider = routeChain[idx];
    const attemptResult = await sendViaSingleWhatsappProvider(provider, config, target, input.message);

    await logNotification({
      bookingId: input.bookingId,
      channel: 'whatsapp',
      recipient: `+${target}`,
      templateKey: `${provider}:${input.templateKey}`,
      messagePreview: `[${provider.toUpperCase()} · ${attemptResult.status.toUpperCase()}${
        idx > 0 ? ' · FAILOVER' : ''
      }] ${input.message}`,
      status: attemptResult.status,
    });

    finalResult =
      idx > 0 && attemptResult.ok
        ? {
            ...attemptResult,
            detail: `Auto-failover from ${routeChain[0]} succeeded via ${provider}: ${attemptResult.detail}`,
          }
        : attemptResult;

    if (attemptResult.ok) {
      return finalResult;
    }
  }

  return (
    finalResult || {
      ok: false,
      provider: primaryProvider,
      recipient: target,
      status: 'failed',
      detail: 'No WhatsApp gateway route succeeded.',
    }
  );
}

async function sendViaSingleWhatsappProvider(
  provider: WhatsappProviderId,
  config: WhatsappGatewayConfig,
  target: string,
  messageText: string
): Promise<WhatsappDispatchResult> {
  const input = { message: messageText };
  let dispatchResult: WhatsappDispatchResult;

  try {
    if (provider === 'waba_official') {
      const token = config.waba_official.accessToken.trim();
      const phoneId = config.waba_official.phoneNumberId.trim();
      const version = config.waba_official.graphApiVersion.trim() || 'v21.0';
      if (!token || !phoneId) {
        dispatchResult = {
          ok: false,
          provider,
          recipient: target,
          status: 'unconfigured',
          detail: 'Meta WABA Phone Number ID or System User Access Token is not configured.',
        };
      } else {
        const endpoint = `https://graph.facebook.com/${version}/${encodeURIComponent(phoneId)}/messages`;
        const useTemplate =
          Boolean(config.waba_official.useTemplate) &&
          Boolean(config.waba_official.templateName.trim());
        const bodyPayload = useTemplate
          ? {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: target,
              type: 'template',
              template: {
                name: config.waba_official.templateName.trim(),
                language: { code: config.waba_official.templateLanguage || 'id' },
                components: [
                  {
                    type: 'body',
                    parameters: [{ type: 'text', text: input.message.slice(0, 1000) }],
                  },
                ],
              },
            }
          : {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: target,
              type: 'text',
              text: { preview_url: false, body: input.message },
            };

        const res = await fetchWithTimeout(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
        });
        const data = await res.json().catch(() => ({}));
        const msgId = String(data?.messages?.[0]?.id || '');
        const success = res.ok && Boolean(msgId);
        dispatchResult = {
          ok: success,
          provider,
          recipient: target,
          status: success ? 'sent' : 'failed',
          httpStatus: res.status,
          externalMessageId: msgId,
          detail: success
            ? `Dispatched via Official Meta WABA Graph API (${version}).`
            : String(data?.error?.message || `Meta Graph API returned HTTP ${res.status}`),
          rawPreview: data,
        };
      }
    } else if (provider === 'fonnte') {
      const token = config.fonnte.deviceToken.trim();
      const endpoint = config.fonnte.endpointUrl.trim() || 'https://api.fonnte.com/send';
      if (!token) {
        dispatchResult = {
          ok: false,
          provider,
          recipient: target,
          status: 'unconfigured',
          detail: 'Fonnte device token is not configured in Admin WhatsApp Settings.',
        };
      } else {
        const safeEndpoint = assertSafeOutboundUrl(endpoint).toString();
        const res = await fetchWithTimeout(safeEndpoint, {
          method: 'POST',
          headers: {
            Authorization: token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            target,
            message: input.message,
            countryCode: config.fonnte.countryCode || '62',
          }),
        });
        const data = await res.json().catch(() => ({}));
        const success = res.ok && data?.status !== false;
        dispatchResult = {
          ok: success,
          provider,
          recipient: target,
          status: success ? 'sent' : 'failed',
          httpStatus: res.status,
          externalMessageId: Array.isArray(data?.id) ? String(data.id[0] || '') : String(data?.id || ''),
          detail: success
            ? 'Dispatched via Fonnte Cloud REST API.'
            : String(data?.reason || data?.detail || `Fonnte returned HTTP ${res.status}`),
          rawPreview: data,
        };
      }
    } else if (provider === 'wablas') {
      const token = config.wablas.apiToken.trim();
      const secret = config.wablas.secretKey.trim();
      const endpoint =
        config.wablas.endpointUrl.trim() || 'https://pati.wablas.com/api/v2/send-message';
      if (!token) {
        dispatchResult = {
          ok: false,
          provider,
          recipient: target,
          status: 'unconfigured',
          detail: 'Wablas API token is not configured in Admin WhatsApp Settings.',
        };
      } else {
        const authHeader = secret ? `${token}.${secret}` : token;
        const isV2 = endpoint.includes('/v2/');
        const payload = isV2
          ? { data: [{ phone: target, message: input.message }] }
          : { phone: target, message: input.message };
        const safeEndpoint = assertSafeOutboundUrl(endpoint).toString();
        const res = await fetchWithTimeout(safeEndpoint, {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        const success = res.ok && data?.status !== false;
        dispatchResult = {
          ok: success,
          provider,
          recipient: target,
          status: success ? 'sent' : 'failed',
          httpStatus: res.status,
          externalMessageId: String(data?.data?.messages?.[0]?.id || data?.id || ''),
          detail: success
            ? 'Dispatched via Wablas Gateway API.'
            : String(data?.message || `Wablas returned HTTP ${res.status}`),
          rawPreview: data,
        };
      }
    } else if (provider === 'starsender') {
      const apiKey = config.starsender.apiKey.trim();
      const endpoint = config.starsender.endpointUrl.trim() || 'https://api.starsender.online/api/send';
      if (!apiKey) {
        dispatchResult = {
          ok: false,
          provider,
          recipient: target,
          status: 'unconfigured',
          detail: 'Starsender API Key is not configured in Admin WhatsApp Settings.',
        };
      } else {
        const safeEndpoint = assertSafeOutboundUrl(endpoint).toString();
        const res = await fetchWithTimeout(safeEndpoint, {
          method: 'POST',
          headers: {
            Authorization: apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messageType: 'text',
            to: target,
            body: input.message,
            ...(config.starsender.deviceId ? { deviceId: config.starsender.deviceId } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        const success = res.ok && data?.success !== false;
        dispatchResult = {
          ok: success,
          provider,
          recipient: target,
          status: success ? 'sent' : 'failed',
          httpStatus: res.status,
          externalMessageId: String(data?.data?.message_id || data?.id || ''),
          detail: success
            ? 'Dispatched via Starsender API.'
            : String(data?.message || `Starsender returned HTTP ${res.status}`),
          rawPreview: data,
        };
      }
    } else {
      // Self-hosted VPS / Pterodactyl Bridge (Baileys or Zapo)
      const nodeConfig =
        provider === 'zapo_selfhost' ? config.zapo_selfhost : config.baileys_selfhost;
      const baseUrl = nodeConfig.bridgeBaseUrl.trim().replace(/\/$/, '');
      if (!baseUrl) {
        dispatchResult = {
          ok: false,
          provider,
          recipient: target,
          status: 'unconfigured',
          detail: `Self-hosted ${provider === 'zapo_selfhost' ? 'Zapo' : 'Baileys'} Bridge URL is empty.`,
        };
      } else {
        const safeBridgeBase = assertSafeOutboundUrl(baseUrl).toString().replace(/\/$/, '');
        const secret = nodeConfig.bridgeSecret || config.webhookSharedSecret;
        const res = await fetchWithTimeout(`${safeBridgeBase}/api/send`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${secret}`,
            'X-Bridge-Secret': secret,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            engine: provider === 'zapo_selfhost' ? 'zapo' : 'baileys',
            sessionId: nodeConfig.sessionId || 'lensastudio-main',
            to: target,
            message: input.message,
          }),
        });
        const data = await res.json().catch(() => ({}));
        const success = res.ok && data?.ok !== false;
        dispatchResult = {
          ok: success,
          provider,
          recipient: target,
          status: success ? 'sent' : 'failed',
          httpStatus: res.status,
          externalMessageId: String(data?.messageId || data?.id || ''),
          detail: success
            ? `Dispatched via self-hosted ${provider === 'zapo_selfhost' ? 'Zapo' : 'Baileys'} VPS/Pterodactyl bridge.`
            : String(data?.error || `Bridge returned HTTP ${res.status}`),
          rawPreview: data,
        };
      }
    }
  } catch (err: any) {
    dispatchResult = {
      ok: false,
      provider,
      recipient: target,
      status: 'failed',
      detail: err?.name === 'AbortError'
        ? `Gateway request to ${provider} timed out after 8.5s.`
        : err?.message || `Failed calling ${provider} gateway.`,
    };
  }

  return dispatchResult;
}

export async function probeWhatsappGatewayNode(overrideProvider?: WhatsappProviderId) {
  const settings = await getPlatformSettingsRecord();
  const config = parseWhatsappGatewayConfig(settings.whatsappConfigJson);
  const provider = overrideProvider || config.activeProvider;
  const now = new Date().toISOString();

  let statusResult: NonNullable<WhatsappGatewayConfig['nodeStatus']> = {
    provider,
    state: 'disconnected',
    lastHeartbeatAt: now,
  };

  try {
    if (provider === 'waba_official') {
      const token = config.waba_official.accessToken.trim();
      const phoneId = config.waba_official.phoneNumberId.trim();
      const version = config.waba_official.graphApiVersion.trim() || 'v21.0';
      if (!token || !phoneId) {
        statusResult = {
          provider,
          state: 'disconnected',
          lastHeartbeatAt: now,
          lastError: 'Meta WABA Phone Number ID or Access Token missing.',
        };
      } else {
        const res = await fetchWithTimeout(
          `https://graph.facebook.com/${version}/${encodeURIComponent(phoneId)}?fields=verified_name,display_phone_number,quality_rating`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        const data = await res.json().catch(() => ({}));
        const connected = res.ok && Boolean(data?.display_phone_number || data?.id);
        statusResult = {
          provider,
          state: connected ? 'connected' : 'disconnected',
          phoneNumber: String(data?.display_phone_number || config.senderNumber),
          lastHeartbeatAt: now,
          lastError: connected
            ? undefined
            : String(data?.error?.message || `Graph API HTTP ${res.status}`),
        };
      }
    } else if (provider === 'fonnte') {
      if (!config.fonnte.deviceToken) {
        statusResult = {
          provider,
          state: 'disconnected',
          lastHeartbeatAt: now,
          lastError: 'Device token is empty.',
        };
      } else {
        const res = await fetchWithTimeout('https://api.fonnte.com/device', {
          method: 'POST',
          headers: { Authorization: config.fonnte.deviceToken },
        });
        const data = await res.json().catch(() => ({}));
        const connected = res.ok && (data?.device_status === 'connect' || data?.status === true);
        statusResult = {
          provider,
          state: connected ? 'connected' : 'disconnected',
          phoneNumber: String(data?.device || config.senderNumber),
          lastHeartbeatAt: now,
          lastError: connected ? undefined : String(data?.reason || `HTTP ${res.status}`),
        };
      }
    } else if (provider === 'baileys_selfhost' || provider === 'zapo_selfhost') {
      const node = provider === 'zapo_selfhost' ? config.zapo_selfhost : config.baileys_selfhost;
      const baseUrl = node.bridgeBaseUrl.trim().replace(/\/$/, '');
      if (!baseUrl) {
        statusResult = {
          provider,
          state: 'disconnected',
          lastHeartbeatAt: now,
          lastError: 'Bridge URL not configured.',
        };
      } else {
        const safeBridgeBase = assertSafeOutboundUrl(baseUrl).toString().replace(/\/$/, '');
        const secret = node.bridgeSecret || config.webhookSharedSecret;
        const res = await fetchWithTimeout(`${safeBridgeBase}/api/status`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${secret}`,
            'X-Bridge-Secret': secret,
          },
        });
        const data = await res.json().catch(() => ({}));
        const state =
          data?.state === 'connected' || data?.connected === true
            ? 'connected'
            : data?.qr || data?.state === 'qr_ready'
              ? 'qr_ready'
              : 'disconnected';
        statusResult = {
          provider,
          state,
          phoneNumber: String(data?.phoneNumber || config.senderNumber),
          lastHeartbeatAt: now,
          lastQrText: data?.qr ? String(data.qr) : undefined,
          lastError: res.ok ? data?.error : `HTTP ${res.status} reaching ${baseUrl}/api/status`,
        };
      }
    } else {
      statusResult = {
        provider,
        state: 'unknown',
        phoneNumber: config.senderNumber,
        lastHeartbeatAt: now,
        lastError: `Live status probe uses outbound delivery verification for ${provider}.`,
      };
    }
  } catch (err: any) {
    statusResult = {
      provider,
      state: 'disconnected',
      lastHeartbeatAt: now,
      lastError: err?.message || 'Unable to reach WhatsApp node.',
    };
  }

  config.nodeStatus = statusResult;
  await updatePlatformSettings({
    whatsappConfigJson: JSON.stringify(config),
    updatedBy: 'whatsapp-node-probe',
  });

  return statusResult;
}

export function buildWhatsappBridgeArtifacts(appBaseUrl: string, config: WhatsappGatewayConfig) {
  const cleanAppUrl = appBaseUrl.replace(/\/$/, '');
  const activeEngine = config.activeProvider === 'zapo_selfhost' ? 'zapo' : 'baileys';
  const nodeCfg =
    activeEngine === 'zapo' ? config.zapo_selfhost : config.baileys_selfhost;
  const sessionId = nodeCfg.sessionId || 'lensastudio-main';
  const secret = nodeCfg.bridgeSecret || config.webhookSharedSecret || '<SET_YOUR_BRIDGE_SECRET>';
  const webhookCallbackUrl = `${cleanAppUrl}/api/webhooks/whatsapp/${
    activeEngine === 'zapo' ? 'zapo_selfhost' : 'baileys_selfhost'
  }`;

  const bridgeServerJs = `/**
 * LensaStudio Self-Hosted WhatsApp Bridge (Baileys & Zapo-JS Multi-Engine)
 * Ready for External VPS (Node 20+ / PM2 / Docker) & Pterodactyl Panel
 */
import express from 'express';
import pino from 'pino';
import fs from 'fs';
import path from 'path';

const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3100);
const ENGINE = (process.env.ENGINE || '${activeEngine}').toLowerCase(); // 'baileys' | 'zapo'
const SESSION_ID = process.env.SESSION_ID || '${sessionId}';
const BRIDGE_SECRET = process.env.BRIDGE_SECRET || '${secret}';
const WEBHOOK_URL = process.env.LENSASTUDIO_WEBHOOK_URL || '${webhookCallbackUrl}';
const AUTH_DIR = path.resolve(process.cwd(), 'auth_info', SESSION_ID);

if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

const app = express();
app.use(express.json({ limit: '5mb' }));

let connectionState = {
  engine: ENGINE,
  sessionId: SESSION_ID,
  state: 'disconnected', // 'connected' | 'qr_ready' | 'disconnected'
  phoneNumber: '',
  qr: '',
  lastError: '',
  updatedAt: new Date().toISOString(),
};

let activeClient = null;

async function notifyLensaStudioWebhook(event, extra = {}) {
  if (!WEBHOOK_URL) return;
  try {
    await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Secret': BRIDGE_SECRET,
      },
      body: JSON.stringify({
        event,
        engine: ENGINE,
        sessionId: SESSION_ID,
        ...connectionState,
        ...extra,
        timestamp: new Date().toISOString(),
      }),
    });
  } catch (err) {
    console.error('[Webhook Sync Warning]', err?.message || err);
  }
}

function requireSecret(req, res, next) {
  const bearer = (req.headers.authorization || '').replace(/^Bearer\\s+/i, '').trim();
  const headerSecret = String(req.headers['x-bridge-secret'] || bearer || '');
  if (BRIDGE_SECRET && headerSecret !== BRIDGE_SECRET) {
    return res.status(401).json({ ok: false, error: 'Unauthorized bridge secret' });
  }
  next();
}

async function startBaileysEngine() {
  const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
  } = await import('@whiskeysockets/baileys');

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: true,
    browser: ['LensaStudio Bridge', 'Chrome', '120.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      connectionState = {
        ...connectionState,
        state: 'qr_ready',
        qr,
        lastError: '',
        updatedAt: new Date().toISOString(),
      };
      await notifyLensaStudioWebhook('qr_updated');
    }
    if (connection === 'open') {
      connectionState = {
        ...connectionState,
        state: 'connected',
        qr: '',
        phoneNumber: sock.user?.id?.split(':')[0] || '',
        lastError: '',
        updatedAt: new Date().toISOString(),
      };
      console.log('[Baileys] Connected as', connectionState.phoneNumber);
      await notifyLensaStudioWebhook('session_connected');
    } else if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      connectionState = {
        ...connectionState,
        state: 'disconnected',
        lastError: 'Closed code ' + (statusCode || 'unknown'),
        updatedAt: new Date().toISOString(),
      };
      await notifyLensaStudioWebhook('session_disconnected');
      if (shouldReconnect) {
        setTimeout(() => startBaileysEngine().catch(console.error), 3000);
      }
    }
  });

  activeClient = {
    sendText: async (phoneDigits, message) => {
      const jid = phoneDigits.includes('@s.whatsapp.net')
        ? phoneDigits
        : phoneDigits + '@s.whatsapp.net';
      const sent = await sock.sendMessage(jid, { text: message });
      return sent?.key?.id || 'baileys-' + Date.now();
    },
  };
}

async function startZapoEngine() {
  const zapoModule = await import('zapo-js');
  const ZapoClient = zapoModule.default || zapoModule.Client || zapoModule.ZapoClient;
  const client = new ZapoClient({
    sessionPath: AUTH_DIR,
    sessionId: SESSION_ID,
    printQR: true,
  });

  client.on?.('qr', async (qr) => {
    connectionState = {
      ...connectionState,
      state: 'qr_ready',
      qr: String(qr),
      lastError: '',
      updatedAt: new Date().toISOString(),
    };
    await notifyLensaStudioWebhook('qr_updated');
  });

  client.on?.('ready', async (info) => {
    connectionState = {
      ...connectionState,
      state: 'connected',
      qr: '',
      phoneNumber: String(info?.phone || info?.wid || ''),
      lastError: '',
      updatedAt: new Date().toISOString(),
    };
    console.log('[Zapo-JS] Connected:', connectionState.phoneNumber);
    await notifyLensaStudioWebhook('session_connected');
  });

  await (client.connect ? client.connect() : client.start?.());

  activeClient = {
    sendText: async (phoneDigits, message) => {
      const jid = phoneDigits.includes('@') ? phoneDigits : phoneDigits + '@s.whatsapp.net';
      const res = client.sendMessage
        ? await client.sendMessage(jid, { text: message })
        : await client.sendText(jid, message);
      return res?.id || res?.key?.id || 'zapo-' + Date.now();
    },
  };
}

app.get('/health', (_req, res) => res.json({ ok: true, engine: ENGINE, sessionId: SESSION_ID }));
app.get('/api/status', requireSecret, (_req, res) => res.json(connectionState));
app.get('/api/qr', requireSecret, (_req, res) => {
  res.json({ state: connectionState.state, qr: connectionState.qr || null });
});

app.post('/api/send', requireSecret, async (req, res) => {
  try {
    if (!activeClient || connectionState.state !== 'connected') {
      return res.status(503).json({
        ok: false,
        error: 'WhatsApp bridge session is not connected yet (state=' + connectionState.state + ')',
      });
    }
    const rawTo = String(req.body?.to || '').replace(/[^\\d]/g, '');
    const message = String(req.body?.message || '');
    if (!rawTo || !message) {
      return res.status(400).json({ ok: false, error: 'Fields "to" and "message" are required' });
    }
    const messageId = await activeClient.sendText(rawTo, message);
    await notifyLensaStudioWebhook('message_sent', { to: rawTo, messageId });
    res.json({ ok: true, engine: ENGINE, sessionId: SESSION_ID, messageId });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Send failed' });
  }
});

app.listen(PORT, '0.0.0.0', async () => {
  console.log(\`[LensaStudio WA Bridge] \${ENGINE.toUpperCase()} listening on port \${PORT}\`);
  if (ENGINE === 'zapo') {
    await startZapoEngine().catch((e) => console.error('Zapo boot error:', e));
  } else {
    await startBaileysEngine().catch((e) => console.error('Baileys boot error:', e));
  }
});
`;

  const packageJson = JSON.stringify(
    {
      name: 'lensastudio-whatsapp-bridge',
      version: '1.0.0',
      type: 'module',
      main: 'server.js',
      scripts: {
        start: 'node server.js',
      },
      dependencies: {
        express: '^4.21.2',
        pino: '^9.6.0',
        '@whiskeysockets/baileys': '^6.7.16',
        'zapo-js': '^1.0.0',
      },
    },
    null,
    2
  );

  const dockerfile = `FROM node:20-alpine
WORKDIR /app

RUN apk add --no-cache git python3 make g++

COPY package.json ./
RUN npm install --omit=dev

COPY server.js ./
RUN mkdir -p /app/auth_info

ENV PORT=3100
ENV ENGINE=${activeEngine}
ENV SESSION_ID=${sessionId}

EXPOSE 3100
VOLUME ["/app/auth_info"]

CMD ["node", "server.js"]
`;

  const pterodactylEggJson = JSON.stringify(
    {
      _comment: 'DO NOT EDIT: FILE GENERATED AUTOMATICALLY BY LENSASTUDIO',
      meta: {
        version: 'PTDL_v2',
        update_url: null,
      },
      exported_at: new Date().toISOString(),
      name: 'LensaStudio WhatsApp Bridge (Baileys & Zapo)',
      author: 'ops@lensastudio.id',
      description:
        'Self-hosted Node.js 20 WhatsApp multi-device bridge supporting @whiskeysockets/baileys and zapo-js for LensaStudio notifications.',
      features: null,
      docker_images: {
        'NodeJS 20': 'ghcr.io/parkervcp/yolks:nodejs_20',
      },
      file_denylist: [],
      startup:
        'if [[ ! -d node_modules ]]; then npm install --omit=dev; fi; node server.js',
      config: {
        files: '{}',
        startup: '{"done": "listening on port"}',
        logs: '{}',
        stop: '^C',
      },
      scripts: {
        installation: {
          script:
            '#!/bin/bash\nmkdir -p /mnt/server/auth_info\ncd /mnt/server\necho "Upload package.json and server.js exported from LensaStudio Admin Console into /home/container"\n',
          container: 'node:20-alpine',
          entrypoint: 'bash',
        },
      },
      variables: [
        {
          name: 'WhatsApp Engine',
          description: 'Select baileys or zapo',
          env_variable: 'ENGINE',
          default_value: activeEngine,
          user_viewable: true,
          user_editable: true,
          rules: 'required|string|in:baileys,zapo',
          field_type: 'text',
        },
        {
          name: 'Session Identifier',
          description: 'Folder name under auth_info/',
          env_variable: 'SESSION_ID',
          default_value: sessionId,
          user_viewable: true,
          user_editable: true,
          rules: 'required|string|max:64',
          field_type: 'text',
        },
        {
          name: 'Bridge Shared Secret',
          description: 'Must match Bridge Secret in LensaStudio Admin Console',
          env_variable: 'BRIDGE_SECRET',
          default_value: secret,
          user_viewable: true,
          user_editable: true,
          rules: 'required|string',
          field_type: 'text',
        },
        {
          name: 'LensaStudio Webhook URL',
          description: 'Inbound heartbeat & QR callback endpoint on LensaStudio',
          env_variable: 'LENSASTUDIO_WEBHOOK_URL',
          default_value: webhookCallbackUrl,
          user_viewable: true,
          user_editable: true,
          rules: 'required|url',
          field_type: 'text',
        },
      ],
    },
    null,
    2
  );

  const setupCommands = `# 1. Provision External VPS / Node.js 20+ Host
mkdir -p ~/lensastudio-wa-bridge && cd ~/lensastudio-wa-bridge
# Save exported package.json and server.js into this folder
npm install --omit=dev

# 2A. Run with PM2 (VPS Bare-Metal)
ENGINE=${activeEngine} SESSION_ID=${sessionId} BRIDGE_SECRET="${secret}" \\
LENSASTUDIO_WEBHOOK_URL="${webhookCallbackUrl}" PORT=3100 \\
pm2 start server.js --name lensa-wa-${activeEngine}
pm2 logs lensa-wa-${activeEngine}   # Scan QR code directly in terminal

# 2B. Or Run with Docker (Persistent Auth Volume)
docker build -t lensastudio-wa-bridge .
docker run -d --name lensa-wa --restart unless-stopped \\
  -p 3100:3100 -v $(pwd)/auth_info:/app/auth_info \\
  -e ENGINE=${activeEngine} -e SESSION_ID=${sessionId} \\
  -e BRIDGE_SECRET="${secret}" \\
  -e LENSASTUDIO_WEBHOOK_URL="${webhookCallbackUrl}" \\
  lensastudio-wa-bridge

# 3. Inbound Webhook URLs configured on LensaStudio
# Baileys Heartbeat/QR Webhook: ${cleanAppUrl}/api/webhooks/whatsapp/baileys_selfhost
# Zapo Heartbeat/QR Webhook:    ${cleanAppUrl}/api/webhooks/whatsapp/zapo_selfhost
# Header Required:              X-Bridge-Secret: ${secret}`;

  return {
    activeEngine,
    webhookCallbackUrl,
    bridgeServerJs,
    packageJson,
    dockerfile,
    pterodactylEggJson,
    setupCommands,
  };
}
