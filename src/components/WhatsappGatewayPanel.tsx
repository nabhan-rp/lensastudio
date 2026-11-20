import React from 'react';
import {
  AppLanguage,
  Merchant,
  MerchantWhatsappOverride,
  SecondaryWhatsappProviderId,
  WhatsappGatewayConfig,
  WhatsappProviderId,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import {
  Activity,
  Copy,
  Download,
  GitBranch,
  MessageCircle,
  Save,
  Send,
  Server,
  Terminal,
} from 'lucide-react';

interface WhatsappGatewayPanelProps {
  language: AppLanguage;
  merchants?: Merchant[];
  whatsappConfigJson: string;
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

const DEFAULT_WA_CONFIG: WhatsappGatewayConfig = {
  activeProvider: 'fonnte',
  senderNumber: '+6281100009999',
  autoNotifyOnPaid: true,
  autoNotifyOnDelivery: true,
  webhookSharedSecret: 'lensa-wa-bridge-secret',
  messageTemplatePaid:
    'Halo {{customerName}}, pembayaran QRIS {{bookingCode}} sebesar {{amount}} telah diterima (PAID). Jadwal sesi: {{sessionDate}} di {{venueName}}.',
  messageTemplateReady:
    'Halo {{customerName}}, galeri foto {{bookingCode}} sudah siap di Google Drive & CDN: {{deliveryUrl}}',
  merchantOverrides: {},
  waba_official: {
    graphApiVersion: 'v21.0',
    phoneNumberId: '',
    wabaId: '',
    accessToken: '',
    verifyToken: 'lensa-waba-verify-token',
    appSecret: '',
    useTemplate: false,
    templateName: 'booking_paid_receipt',
    templateLanguage: 'id',
  },
  fonnte: { endpointUrl: 'https://api.fonnte.com/send', deviceToken: '', countryCode: '62' },
  wablas: {
    endpointUrl: 'https://pati.wablas.com/api/v2/send-message',
    apiToken: '',
    secretKey: '',
  },
  starsender: { endpointUrl: 'https://api.starsender.online/api/send', apiKey: '', deviceId: '' },
  baileys_selfhost: {
    bridgeBaseUrl: 'http://localhost:3100',
    sessionId: 'lensastudio-main',
    bridgeSecret: 'lensa-wa-bridge-secret',
    vpsHostLabel: 'Pterodactyl / VPS Node 01',
  },
  zapo_selfhost: {
    bridgeBaseUrl: 'http://localhost:3101',
    sessionId: 'lensastudio-zapo',
    bridgeSecret: 'lensa-wa-bridge-secret',
    vpsHostLabel: 'Pterodactyl Zapo Worker',
  },
};

function parseWaUiConfig(raw?: string): WhatsappGatewayConfig {
  if (!raw) return DEFAULT_WA_CONFIG;
  try {
    const p = JSON.parse(raw);
    return {
      ...DEFAULT_WA_CONFIG,
      ...p,
      merchantOverrides: p.merchantOverrides || {},
      waba_official: { ...DEFAULT_WA_CONFIG.waba_official, ...(p.waba_official || {}) },
      fonnte: { ...DEFAULT_WA_CONFIG.fonnte, ...(p.fonnte || {}) },
      wablas: { ...DEFAULT_WA_CONFIG.wablas, ...(p.wablas || {}) },
      starsender: { ...DEFAULT_WA_CONFIG.starsender, ...(p.starsender || {}) },
      baileys_selfhost: {
        ...DEFAULT_WA_CONFIG.baileys_selfhost,
        ...(p.baileys_selfhost || {}),
      },
      zapo_selfhost: { ...DEFAULT_WA_CONFIG.zapo_selfhost, ...(p.zapo_selfhost || {}) },
    };
  } catch {
    return DEFAULT_WA_CONFIG;
  }
}

export const WhatsappGatewayPanel: React.FC<WhatsappGatewayPanelProps> = ({
  language,
  merchants = [],
  whatsappConfigJson,
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [cfg, setCfg] = React.useState<WhatsappGatewayConfig>(() =>
    parseWaUiConfig(whatsappConfigJson)
  );
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [probing, setProbing] = React.useState(false);
  const [testRecipient, setTestRecipient] = React.useState('+6281290001122');
  const [testMessage, setTestMessage] = React.useState(
    'Test notifikasi otomatis LensaStudio: Pembayaran QRIS GoPay terverifikasi (PAID).'
  );
  const [artifactTab, setArtifactTab] = React.useState<
    'bridgeServerJs' | 'packageJson' | 'dockerfile' | 'pterodactylEggJson' | 'setupCommands'
  >('bridgeServerJs');
  const [artifacts, setArtifacts] = React.useState<{
    activeEngine: string;
    webhookCallbackUrl: string;
    bridgeServerJs: string;
    packageJson: string;
    dockerfile: string;
    pterodactylEggJson: string;
    setupCommands: string;
  } | null>(null);

  React.useEffect(() => {
    setCfg(parseWaUiConfig(whatsappConfigJson));
  }, [whatsappConfigJson]);

  const loadDeploymentArtifacts = React.useCallback(async () => {
    try {
      const token = await getFirebaseIdToken();
      if (!token) return;
      const res = await fetch('/api/whatsapp/deployment-artifacts', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setArtifacts(await res.json());
      }
    } catch {
      // ignore initial fetch error
    }
  }, []);

  React.useEffect(() => {
    loadDeploymentArtifacts();
  }, [loadDeploymentArtifacts, cfg.activeProvider]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in with Google SSO first to save WhatsApp gateway settings.');
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ whatsappConfigJson: JSON.stringify(cfg) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save WhatsApp settings');
      await onRefreshData();
      await loadDeploymentArtifacts();
      onNotifyOk(`WhatsApp gateway saved (Active: ${cfg.activeProvider}).`);
    } catch (err: any) {
      onNotifyErr(err.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    setTesting(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in with Google SSO first to dispatch a test message.');
      const res = await fetch('/api/notifications/test', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          channel: 'whatsapp',
          provider: cfg.activeProvider,
          recipient: testRecipient,
          message: testMessage,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Dispatch error');
      await onRefreshData();
      const d = data.dispatch;
      if (d?.ok) {
        onNotifyOk(`WhatsApp sent via ${d.provider} (${d.externalMessageId || 'OK'}).`);
      } else {
        onNotifyErr(`${d?.provider || cfg.activeProvider}: ${d?.detail || 'Gateway rejected send'}`);
      }
    } catch (err: any) {
      onNotifyErr(err.message || 'Test send failed');
    } finally {
      setTesting(false);
    }
  };

  const handleProbeNode = async () => {
    setProbing(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in with Google SSO first to probe node status.');
      const res = await fetch('/api/whatsapp/probe-node', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ provider: cfg.activeProvider }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Probe failed');
      await onRefreshData();
      onNotifyOk(
        `Node ${cfg.activeProvider} status: ${data.nodeStatus?.state || 'checked'}${
          data.nodeStatus?.lastError ? ` — ${data.nodeStatus.lastError}` : ''
        }`
      );
    } catch (err: any) {
      onNotifyErr(err.message || 'Node probe error');
    } finally {
      setProbing(false);
    }
  };

  const downloadFile = (filename: string, content: string, mime = 'text/plain') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const providers: Array<{ id: WhatsappProviderId; label: string; mode: string }> = [
    { id: 'waba_official', label: 'Meta WABA Official', mode: 'Cloud Graph API v21.0' },
    { id: 'fonnte', label: 'Fonnte Cloud', mode: 'api.fonnte.com' },
    { id: 'wablas', label: 'Wablas Gateway', mode: 'REST v2 Multi-Region' },
    { id: 'starsender', label: 'Starsender', mode: 'starsender.online API' },
    { id: 'baileys_selfhost', label: 'Baileys Self-Hosted', mode: 'VPS / Pterodactyl WS' },
    { id: 'zapo_selfhost', label: 'Zapo (zapo-js)', mode: 'Low-RAM VPS / Pterodactyl' },
  ];

  const activeArtifactContent = artifacts ? artifacts[artifactTab] : '';
  const artifactFilenameMap = {
    bridgeServerJs: 'server.js',
    packageJson: 'package.json',
    dockerfile: 'Dockerfile',
    pterodactylEggJson: 'egg-lensastudio-whatsapp-bridge.json',
    setupCommands: 'vps-pterodactyl-setup.sh',
  };

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://studio.yourdomain.com';

  return (
    <div className="lg:col-span-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
            <MessageCircle className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              {language === 'id'
                ? 'Gateway WhatsApp Multi-Platform & Self-Hosted VPS / Pterodactyl'
                : 'Multi-Gateway WhatsApp & Self-Hosted VPS / Pterodactyl Bridge'}
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            Supports Official Meta WABA Cloud API alongside Fonnte, Wablas, Starsender, and self-hosted Baileys &amp; Zapo (`zapo-js`) containers.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleProbeNode}
            disabled={probing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Activity className="w-3.5 h-3.5" />
            <span>{probing ? 'Probing...' : 'Probe Node'}</span>
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save WhatsApp Gateway'}</span>
          </button>
        </div>
      </div>

      {/* 6-Gateway Switcher */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {providers.map((p) => {
          const active = cfg.activeProvider === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setCfg({ ...cfg, activeProvider: p.id })}
              className={`text-left rounded-lg border p-3 transition-colors cursor-pointer ${
                active
                  ? 'border-[var(--accent-primary)] bg-[var(--bg-subtle)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--text-primary)]'
              }`}
            >
              <div className="font-semibold text-[var(--text-primary)]">{p.label}</div>
              <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                {p.mode}
              </div>
            </button>
          );
        })}
      </div>

      {/* Provider Specific Form + Receipt Templates */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Sender WhatsApp Number</label>
              <input
                type="text"
                value={cfg.senderNumber}
                onChange={(e) => setCfg({ ...cfg, senderNumber: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Webhook Shared Secret</label>
              <input
                type="text"
                value={cfg.webhookSharedSecret}
                onChange={(e) => setCfg({ ...cfg, webhookSharedSecret: e.target.value })}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
          </div>

          {cfg.activeProvider === 'waba_official' && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Graph API Version</label>
                  <input
                    type="text"
                    value={cfg.waba_official.graphApiVersion}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        waba_official: { ...cfg.waba_official, graphApiVersion: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Phone Number ID</label>
                  <input
                    type="text"
                    placeholder="e.g. 104200918273645"
                    value={cfg.waba_official.phoneNumberId}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        waba_official: { ...cfg.waba_official, phoneNumberId: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">WABA Business ID</label>
                  <input
                    type="text"
                    placeholder="e.g. 109823746510"
                    value={cfg.waba_official.wabaId}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        waba_official: { ...cfg.waba_official, wabaId: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[var(--text-muted)] mb-1">
                  Permanent Meta System User Access Token
                </label>
                <input
                  type="password"
                  placeholder="EAAG..."
                  value={cfg.waba_official.accessToken}
                  onChange={(e) =>
                    setCfg({
                      ...cfg,
                      waba_official: { ...cfg.waba_official, accessToken: e.target.value },
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">
                    Webhook Verify Token (hub.verify_token)
                  </label>
                  <input
                    type="text"
                    value={cfg.waba_official.verifyToken}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        waba_official: { ...cfg.waba_official, verifyToken: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Meta App Secret</label>
                  <input
                    type="password"
                    placeholder="For webhook HMAC verification"
                    value={cfg.waba_official.appSecret}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        waba_official: { ...cfg.waba_official, appSecret: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-2.5">
                <label className="flex items-center gap-2 cursor-pointer font-medium text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={cfg.waba_official.useTemplate}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        waba_official: { ...cfg.waba_official, useTemplate: e.target.checked },
                      })
                    }
                  />
                  <span>Dispatch using Approved Meta HSM Template (vs. 24h Session Text)</span>
                </label>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block text-[var(--text-muted)] mb-1">Template Name</label>
                    <input
                      type="text"
                      value={cfg.waba_official.templateName}
                      onChange={(e) =>
                        setCfg({
                          ...cfg,
                          waba_official: { ...cfg.waba_official, templateName: e.target.value },
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">Language Code</label>
                    <input
                      type="text"
                      value={cfg.waba_official.templateLanguage}
                      onChange={(e) =>
                        setCfg({
                          ...cfg,
                          waba_official: {
                            ...cfg.waba_official,
                            templateLanguage: e.target.value,
                          },
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono-tabular"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--text-muted)] font-mono-tabular">
                  <span className="truncate">
                    Meta Callback (GET Verify + POST): {origin}/api/webhooks/whatsapp/waba_official
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(`${origin}/api/webhooks/whatsapp/waba_official`);
                      onNotifyOk('Copied Meta WABA Webhook URL.');
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy URL</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {cfg.activeProvider === 'fonnte' && (
            <div className="space-y-3">
              <div>
                <label className="block text-[var(--text-muted)] mb-1">Fonnte API Endpoint</label>
                <input
                  type="text"
                  value={cfg.fonnte.endpointUrl}
                  onChange={(e) =>
                    setCfg({ ...cfg, fonnte: { ...cfg.fonnte, endpointUrl: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-[var(--text-muted)] mb-1">
                    Fonnte Device Token (Authorization Header)
                  </label>
                  <input
                    type="password"
                    placeholder="Fonnte account / device token"
                    value={cfg.fonnte.deviceToken}
                    onChange={(e) =>
                      setCfg({ ...cfg, fonnte: { ...cfg.fonnte, deviceToken: e.target.value } })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Country Code</label>
                  <input
                    type="text"
                    value={cfg.fonnte.countryCode}
                    onChange={(e) =>
                      setCfg({ ...cfg, fonnte: { ...cfg.fonnte, countryCode: e.target.value } })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
            </div>
          )}

          {cfg.activeProvider === 'wablas' && (
            <div className="space-y-3">
              <div>
                <label className="block text-[var(--text-muted)] mb-1">
                  Wablas Server Endpoint (e.g. https://pati.wablas.com/api/v2/send-message)
                </label>
                <input
                  type="text"
                  value={cfg.wablas.endpointUrl}
                  onChange={(e) =>
                    setCfg({ ...cfg, wablas: { ...cfg.wablas, endpointUrl: e.target.value } })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Wablas Token</label>
                  <input
                    type="password"
                    value={cfg.wablas.apiToken}
                    onChange={(e) =>
                      setCfg({ ...cfg, wablas: { ...cfg.wablas, apiToken: e.target.value } })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Secret Key (Optional)</label>
                  <input
                    type="password"
                    value={cfg.wablas.secretKey}
                    onChange={(e) =>
                      setCfg({ ...cfg, wablas: { ...cfg.wablas, secretKey: e.target.value } })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
            </div>
          )}

          {cfg.activeProvider === 'starsender' && (
            <div className="space-y-3">
              <div>
                <label className="block text-[var(--text-muted)] mb-1">Starsender Endpoint URL</label>
                <input
                  type="text"
                  value={cfg.starsender.endpointUrl}
                  onChange={(e) =>
                    setCfg({
                      ...cfg,
                      starsender: { ...cfg.starsender, endpointUrl: e.target.value },
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Starsender API Key</label>
                  <input
                    type="password"
                    value={cfg.starsender.apiKey}
                    onChange={(e) =>
                      setCfg({ ...cfg, starsender: { ...cfg.starsender, apiKey: e.target.value } })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Device ID</label>
                  <input
                    type="text"
                    value={cfg.starsender.deviceId}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        starsender: { ...cfg.starsender, deviceId: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
            </div>
          )}

          {(cfg.activeProvider === 'baileys_selfhost' || cfg.activeProvider === 'zapo_selfhost') && (
            <div className="space-y-3">
              <div>
                <label className="block text-[var(--text-muted)] mb-1">
                  External VPS / Pterodactyl Bridge Base URL
                </label>
                <input
                  type="text"
                  placeholder="https://wa-node.yourdomain.com"
                  value={
                    cfg.activeProvider === 'zapo_selfhost'
                      ? cfg.zapo_selfhost.bridgeBaseUrl
                      : cfg.baileys_selfhost.bridgeBaseUrl
                  }
                  onChange={(e) =>
                    cfg.activeProvider === 'zapo_selfhost'
                      ? setCfg({
                          ...cfg,
                          zapo_selfhost: { ...cfg.zapo_selfhost, bridgeBaseUrl: e.target.value },
                        })
                      : setCfg({
                          ...cfg,
                          baileys_selfhost: {
                            ...cfg.baileys_selfhost,
                            bridgeBaseUrl: e.target.value,
                          },
                        })
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Session ID</label>
                  <input
                    type="text"
                    value={
                      cfg.activeProvider === 'zapo_selfhost'
                        ? cfg.zapo_selfhost.sessionId
                        : cfg.baileys_selfhost.sessionId
                    }
                    onChange={(e) =>
                      cfg.activeProvider === 'zapo_selfhost'
                        ? setCfg({
                            ...cfg,
                            zapo_selfhost: { ...cfg.zapo_selfhost, sessionId: e.target.value },
                          })
                        : setCfg({
                            ...cfg,
                            baileys_selfhost: {
                              ...cfg.baileys_selfhost,
                              sessionId: e.target.value,
                            },
                          })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Bridge Auth Secret</label>
                  <input
                    type="text"
                    value={
                      cfg.activeProvider === 'zapo_selfhost'
                        ? cfg.zapo_selfhost.bridgeSecret
                        : cfg.baileys_selfhost.bridgeSecret
                    }
                    onChange={(e) =>
                      cfg.activeProvider === 'zapo_selfhost'
                        ? setCfg({
                            ...cfg,
                            zapo_selfhost: { ...cfg.zapo_selfhost, bridgeSecret: e.target.value },
                          })
                        : setCfg({
                            ...cfg,
                            baileys_selfhost: {
                              ...cfg.baileys_selfhost,
                              bridgeSecret: e.target.value,
                            },
                          })
                    }
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Node Heartbeat Summary */}
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px]">
            <div>
              Node State:{' '}
              <strong className="text-[var(--text-primary)] uppercase">
                {cfg.nodeStatus?.state || 'unknown'}
              </strong>{' '}
              · {cfg.nodeStatus?.phoneNumber || cfg.senderNumber}
            </div>
            <div className="text-[var(--text-muted)]">
              Webhook: {origin}/api/webhooks/whatsapp/{cfg.activeProvider}
            </div>
          </div>
        </div>

        {/* Auto Templates + Live Dispatch Tester */}
        <div className="lg:col-span-6 space-y-3">
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.autoNotifyOnPaid}
                onChange={(e) => setCfg({ ...cfg, autoNotifyOnPaid: e.target.checked })}
              />
              <span>Auto-send on QRIS Paid</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.autoNotifyOnDelivery}
                onChange={(e) => setCfg({ ...cfg, autoNotifyOnDelivery: e.target.checked })}
              />
              <span>Auto-send on Gallery Ready</span>
            </label>
          </div>
          <div>
            <label className="block text-[var(--text-muted)] mb-1">
              Paid Receipt Template (&#123;&#123;customerName&#125;&#125;, &#123;&#123;bookingCode&#125;&#125;, &#123;&#123;amount&#125;&#125;, &#123;&#123;sessionDate&#125;&#125;)
            </label>
            <textarea
              rows={2}
              value={cfg.messageTemplatePaid}
              onChange={(e) => setCfg({ ...cfg, messageTemplatePaid: e.target.value })}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            />
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
            <div className="font-semibold text-[var(--text-primary)]">
              Live Dispatch Test ({cfg.activeProvider})
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                placeholder="+62812..."
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                className="sm:w-44 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono-tabular"
              />
              <input
                type="text"
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
                className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5"
              />
              <button
                type="button"
                onClick={handleSendTest}
                disabled={testing}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{testing ? 'Sending...' : 'Send Test'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Per-Merchant Meta WABA vs Secondary Provider Routing */}
      {merchants.length > 0 && (
        <div className="border-t border-[var(--border-hairline)] pt-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
                <GitBranch className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>
                  {language === 'id'
                    ? 'Routing WhatsApp per Merchant (Meta WABA vs Provider Sekunder)'
                    : 'Per-Merchant WhatsApp Routing (Meta WABA vs. Secondary Providers)'}
                </span>
              </div>
              <p className="text-[var(--text-muted)]">
                Independently toggle Official Meta WABA per studio branch and configure its secondary or failover gateway.
              </p>
            </div>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Merchant Routing'}</span>
            </button>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                <tr>
                  <th className="px-4 py-2.5">Merchant Studio</th>
                  <th className="px-4 py-2.5">Meta WABA Cloud API</th>
                  <th className="px-4 py-2.5">Secondary / Failover Provider</th>
                  <th className="px-4 py-2.5">Auto-Failover</th>
                  <th className="px-4 py-2.5">Effective Dispatch Route</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                {merchants.map((merchant) => {
                  const fallbackSecondary: SecondaryWhatsappProviderId =
                    cfg.activeProvider === 'waba_official' ? 'fonnte' : cfg.activeProvider;
                  const rule: MerchantWhatsappOverride = cfg.merchantOverrides?.[merchant.id] || {
                    metaWabaEnabled: cfg.activeProvider === 'waba_official',
                    secondaryProvider: fallbackSecondary,
                    autoFailover: true,
                  };
                  const updateMerchantRule = (patch: Partial<MerchantWhatsappOverride>) => {
                    setCfg((prev) => ({
                      ...prev,
                      merchantOverrides: {
                        ...(prev.merchantOverrides || {}),
                        [merchant.id]: { ...rule, ...patch },
                      },
                    }));
                  };
                  const secondaryLabelMap: Record<SecondaryWhatsappProviderId, string> = {
                    fonnte: 'Fonnte Cloud',
                    wablas: 'Wablas Gateway',
                    starsender: 'Starsender',
                    baileys_selfhost: 'Baileys Self-Host',
                    zapo_selfhost: 'Zapo Self-Host',
                  };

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
                          aria-checked={rule.metaWabaEnabled}
                          onClick={() =>
                            updateMerchantRule({ metaWabaEnabled: !rule.metaWabaEnabled })
                          }
                          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            rule.metaWabaEnabled
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                          }`}
                        >
                          <span
                            className={`inline-block w-2 h-2 rounded-full ${
                              rule.metaWabaEnabled ? 'bg-emerald-500' : 'bg-neutral-400'
                            }`}
                          />
                          <span>{rule.metaWabaEnabled ? 'WABA Enabled' : 'WABA Disabled'}</span>
                        </button>
                      </td>
                      <td className="px-4 py-3">
                        <select
                          value={rule.secondaryProvider}
                          onChange={(e) =>
                            updateMerchantRule({
                              secondaryProvider: e.target.value as SecondaryWhatsappProviderId,
                            })
                          }
                          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono-tabular"
                        >
                          <option value="fonnte">Fonnte Cloud</option>
                          <option value="wablas">Wablas Gateway</option>
                          <option value="starsender">Starsender</option>
                          <option value="baileys_selfhost">Baileys Self-Host (VPS)</option>
                          <option value="zapo_selfhost">Zapo Self-Host (VPS)</option>
                        </select>
                      </td>
                      <td className="px-4 py-3">
                        <label className="inline-flex items-center gap-2 cursor-pointer whitespace-nowrap">
                          <input
                            type="checkbox"
                            disabled={!rule.metaWabaEnabled}
                            checked={rule.autoFailover}
                            onChange={(e) =>
                              updateMerchantRule({ autoFailover: e.target.checked })
                            }
                          />
                          <span className={!rule.metaWabaEnabled ? 'opacity-50' : ''}>
                            Fallback on error
                          </span>
                        </label>
                      </td>
                      <td className="px-4 py-3 font-mono-tabular text-[11px] text-[var(--text-primary)]">
                        {rule.metaWabaEnabled
                          ? rule.autoFailover
                            ? `Meta WABA -> ${secondaryLabelMap[rule.secondaryProvider]}`
                            : 'Meta WABA Only'
                          : `${secondaryLabelMap[rule.secondaryProvider]} Only`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VPS / Pterodactyl Deployment Kit Exporter */}
      <div className="border-t border-[var(--border-hairline)] pt-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
            <Server className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>External VPS &amp; Pterodactyl Panel Deployment Kit (Baileys &amp; Zapo-JS)</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'bridgeServerJs', label: 'Node Bridge (server.js)' },
                { id: 'packageJson', label: 'package.json' },
                { id: 'dockerfile', label: 'Dockerfile' },
                { id: 'pterodactylEggJson', label: 'Pterodactyl Egg (.json)' },
                { id: 'setupCommands', label: 'Setup CLI & Webhooks' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setArtifactTab(t.id)}
                className={`px-2.5 py-1 rounded-md border cursor-pointer ${
                  artifactTab === t.id
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
            <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--text-muted)]">
              <Terminal className="w-3.5 h-3.5" />
              {artifactFilenameMap[artifactTab]} · Engine:{' '}
              {artifacts?.activeEngine || (cfg.activeProvider === 'zapo_selfhost' ? 'zapo' : 'baileys')}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(activeArtifactContent);
                  onNotifyOk(`Copied ${artifactFilenameMap[artifactTab]} to clipboard.`);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadFile(artifactFilenameMap[artifactTab], activeArtifactContent)
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-medium cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>Download</span>
              </button>
            </div>
          </div>
          <pre className="p-4 max-h-72 overflow-auto font-mono-tabular text-[11px] leading-relaxed text-[var(--text-primary)]">
            {activeArtifactContent || 'Sign in with Google SSO to generate signed bridge manifests.'}
          </pre>
        </div>
      </div>
    </div>
  );
};
