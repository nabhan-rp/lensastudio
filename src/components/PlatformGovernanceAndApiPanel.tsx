import React from 'react';
import {
  AiFeatureConfig,
  AnalyticsIntegrationConfig,
  AppLanguage,
  Merchant,
  PlatformSettings,
  PublicApiKeyRecord,
  TemplateAutoHideSummary,
  TemplateVisibilityMode,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import {
  BarChart3,
  Bot,
  Check,
  Copy,
  ExternalLink,
  EyeOff,
  KeyRound,
  Plus,
  Trash2,
} from 'lucide-react';

interface PlatformGovernanceAndApiPanelProps {
  language: AppLanguage;
  merchants: Merchant[];
  platformSettings: PlatformSettings;
  aiEffectiveConfig: AiFeatureConfig;
  templateAutoHideSummary?: TemplateAutoHideSummary;
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
  onOpenApiDocs?: () => void;
}

export const PlatformGovernanceAndApiPanel: React.FC<PlatformGovernanceAndApiPanelProps> = ({
  language,
  merchants,
  platformSettings,
  aiEffectiveConfig,
  templateAutoHideSummary,
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
  onOpenApiDocs,
}) => {
  const isId = language === 'id';

  // 1. AI Governance state
  const [aiCfg, setAiCfg] = React.useState<AiFeatureConfig>(() => {
    try {
      const parsed = platformSettings.aiConfigJson ? JSON.parse(platformSettings.aiConfigJson) : {};
      return {
        globalAiEnabled: parsed.globalAiEnabled ?? aiEffectiveConfig.globalAiEnabled ?? true,
        conciergeEnabled: parsed.conciergeEnabled ?? aiEffectiveConfig.conciergeEnabled ?? true,
        moodboardEnabled: parsed.moodboardEnabled ?? aiEffectiveConfig.moodboardEnabled ?? true,
        gemmaFaqBotEnabled: parsed.gemmaFaqBotEnabled ?? aiEffectiveConfig.gemmaFaqBotEnabled ?? true,
        venueAiEnabled: parsed.venueAiEnabled ?? aiEffectiveConfig.venueAiEnabled ?? true,
        tenantOverrides: parsed.tenantOverrides || {},
      };
    } catch {
      return aiEffectiveConfig;
    }
  });
  const [overrideMerchantId, setOverrideMerchantId] = React.useState<number>(merchants[0]?.id || 1);
  const [savingAi, setSavingAi] = React.useState(false);

  // 2. Template Visibility Auto-Hide Mode
  const [templateMode, setTemplateMode] = React.useState<TemplateVisibilityMode>(
    platformSettings.templateVisibilityMode || templateAutoHideSummary?.mode || 'auto'
  );
  const [savingTemplate, setSavingTemplate] = React.useState(false);

  // 3. Analytics Integration state
  const [analyticsCfg, setAnalyticsCfg] = React.useState<AnalyticsIntegrationConfig>(() => {
    try {
      const parsed = platformSettings.analyticsConfigJson
        ? JSON.parse(platformSettings.analyticsConfigJson)
        : {};
      return {
        enabled: Boolean(parsed.enabled),
        ga4MeasurementId: parsed.ga4MeasurementId || '',
        gtmContainerId: parsed.gtmContainerId || '',
        metaPixelId: parsed.metaPixelId || '',
        plausibleDomain: parsed.plausibleDomain || '',
        plausibleScriptUrl: parsed.plausibleScriptUrl || 'https://plausible.io/js/script.js',
        umamiWebsiteId: parsed.umamiWebsiteId || '',
        umamiScriptUrl: parsed.umamiScriptUrl || '',
      };
    } catch {
      return {
        enabled: false,
        ga4MeasurementId: '',
        gtmContainerId: '',
        metaPixelId: '',
        plausibleDomain: '',
        plausibleScriptUrl: 'https://plausible.io/js/script.js',
        umamiWebsiteId: '',
        umamiScriptUrl: '',
      };
    }
  });
  const [savingAnalytics, setSavingAnalytics] = React.useState(false);

  // 4. Public REST API v1 Keys state
  const [apiKeys, setApiKeys] = React.useState<PublicApiKeyRecord[]>([]);
  const [newKeyLabel, setNewKeyLabel] = React.useState('');
  const [creatingKey, setCreatingKey] = React.useState(false);
  const [revealedSecret, setRevealedSecret] = React.useState('');
  const [copiedSecret, setCopiedSecret] = React.useState(false);

  const loadApiKeys = React.useCallback(async () => {
    try {
      const token = await getFirebaseIdToken();
      if (!token) return;
      const res = await fetch('/api/api-keys', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const { data } = await safeParseJsonResponse<any>(res);
        setApiKeys(data?.keys || []);
      }
    } catch {
      // Ignore if unauthenticated
    }
  }, []);

  React.useEffect(() => {
    loadApiKeys();
  }, [loadApiKeys]);

  const handleSaveAiConfig = async (next: AiFeatureConfig) => {
    setSavingAi(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Admin sign-in required');
      const res = await fetch('/api/governance/ai', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(next),
      });
      const { data, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Failed to update AI settings');
      setAiCfg(data.aiConfig);
      onNotifyOk(
        data.aiConfig.globalAiEnabled
          ? isId
            ? 'Pengaturan fitur AI diperbarui (Aktif di UI pelanggan).'
            : 'AI feature availability updated (Visible on storefront).'
          : isId
            ? 'Semua fitur AI dimatikan — otomatis disembunyikan dari UI pelanggan.'
            : 'Master AI switched OFF — automatically hidden across all customer UI.'
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setSavingAi(false);
    }
  };

  const handleTenantAiOverride = async (val: 'inherit' | 'on' | 'off') => {
    setSavingAi(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Admin sign-in required');
      const res = await fetch('/api/governance/ai', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          merchantId: overrideMerchantId,
          tenantAiEnabled: val === 'inherit' ? 'inherit' : val === 'on',
        }),
      });
      const { data, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Failed to update merchant AI override');
      setAiCfg(data.aiConfig);
      onNotifyOk(`Updated AI override for studio #${overrideMerchantId}.`);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setSavingAi(false);
    }
  };

  const handleSaveTemplateMode = async (mode: TemplateVisibilityMode) => {
    setTemplateMode(mode);
    setSavingTemplate(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Admin sign-in required');
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ templateVisibilityMode: mode }),
      });
      const { data, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Failed to update template mode');
      onNotifyOk(`Template visibility policy saved: ${mode}.`);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleSaveAnalytics = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAnalytics(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Admin sign-in required');
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ analyticsConfigJson: JSON.stringify(analyticsCfg) }),
      });
      const { data, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Failed to save analytics settings');
      onNotifyOk(
        isId ? 'Integrasi Analytics eksternal disimpan.' : 'External analytics integrations saved.'
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setSavingAnalytics(false);
    }
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingKey(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Admin sign-in required');
      const res = await fetch('/api/api-keys', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          label: newKeyLabel.trim() || 'Storefront Read-Only Key',
          scopes: ['read:studios', 'read:packages', 'read:portfolio', 'read:blog'],
        }),
      });
      const { data, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Failed to create API key');
      setRevealedSecret(data.rawSecretKey || '');
      setNewKeyLabel('');
      await loadApiKeys();
      onNotifyOk('Public API v1 key generated. Copy the secret now.');
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Admin sign-in required');
      const res = await fetch(`/api/api-keys/${encodeURIComponent(keyId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Revoke failed');
      await loadApiKeys();
      onNotifyOk('API key revoked.');
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const currentTenantOverride =
    aiCfg.tenantOverrides?.[String(overrideMerchantId)] === undefined
      ? 'inherit'
      : aiCfg.tenantOverrides[String(overrideMerchantId)]
        ? 'on'
        : 'off';

  return (
    <div className="space-y-6 text-xs">
      {/* 1. AI FEATURES ON/OFF SWITCHES */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
              <Bot className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {isId
                  ? 'Kontrol On / Off Fitur AI (Otomatis Hilang di UI Pelanggan Jika Off)'
                  : 'AI Feature On / Off Switch (Auto-Hides From Customer UI When Off)'}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              {isId
                ? 'Matikan master AI atau modul AI tertentu agar langsung hilang dari navigasi, modal booking, dan gelembung FAQ Gemma 4.'
                : 'Toggle the master AI switch or individual modules to hide them immediately across navigation, booking modal, and Gemma 4 FAQ widget (also blocked server-side with HTTP 403).'}
            </p>
          </div>

          <button
            type="button"
            disabled={savingAi}
            onClick={() => handleSaveAiConfig({ ...aiCfg, globalAiEnabled: !aiCfg.globalAiEnabled })}
            className={`px-4 py-2 rounded-lg font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
              aiCfg.globalAiEnabled
                ? 'bg-emerald-600 text-white'
                : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
            }`}
          >
            {aiCfg.globalAiEnabled
              ? isId
                ? 'Master AI: AKTIF'
                : 'Master AI: ON'
              : isId
                ? 'Master AI: NONAKTIF (Tersembunyi)'
                : 'Master AI: OFF (Hidden)'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {(
            [
              {
                key: 'conciergeEnabled',
                label: isId ? 'AI Concierge Chat' : 'AI Concierge Chat',
                desc: 'Gemini multi-turn studio assistant (/concierge)',
              },
              {
                key: 'moodboardEnabled',
                label: isId ? 'Studio Moodboard AI' : 'AI Moodboard Studio',
                desc: 'Aspect-ratio image preview (/concierge)',
              },
              {
                key: 'gemmaFaqBotEnabled',
                label: isId ? 'Bubble FAQ Gemma 4' : 'Gemma 4 FAQ Bubble',
                desc: 'Bottom-left floating Gemma 4 AI assistant',
              },
              {
                key: 'venueAiEnabled',
                label: isId ? 'Peta Lokasi AI (Booking)' : 'AI Maps Venue Scout',
                desc: 'Google Maps grounding inside checkout modal',
              },
            ] as const
          ).map((item) => {
            const active = aiCfg[item.key];
            return (
              <button
                key={item.key}
                type="button"
                disabled={savingAi}
                onClick={() => handleSaveAiConfig({ ...aiCfg, [item.key]: !active })}
                className={`text-left rounded-lg border p-3.5 space-y-1 transition-colors cursor-pointer ${
                  active && aiCfg.globalAiEnabled
                    ? 'border-[var(--accent-primary)] bg-[var(--bg-canvas)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] opacity-75'
                }`}
              >
                <div className="flex items-center justify-between font-mono-tabular">
                  <span className="font-semibold text-[var(--text-primary)]">{item.label}</span>
                  <span className="font-semibold text-[var(--accent-primary)]">
                    {active ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">{item.desc}</p>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
          <div className="flex items-center gap-2">
            <span className="text-[var(--text-muted)]">
              {isId ? 'Override Per-Studio:' : 'Per-Merchant Override:'}
            </span>
            <select
              value={overrideMerchantId}
              onChange={(e) => setOverrideMerchantId(Number(e.target.value))}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5"
            >
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.studioName}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            {(['inherit', 'on', 'off'] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={savingAi}
                onClick={() => handleTenantAiOverride(opt)}
                className={`px-3 py-1.5 rounded-md border uppercase font-mono-tabular cursor-pointer ${
                  currentTenantOverride === opt
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                    : 'border-[var(--border-hairline)]'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 2. BUILT-IN TEMPLATE AUTO-HIDE VISIBILITY */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
              <EyeOff className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {isId
                  ? 'Auto-Hide Template Bawaan Per-Bagian + Mode Demo Showcase'
                  : 'Per-Section Template Auto-Hide + Demo Showcase Override'}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              {isId
                ? 'Mode "auto" menyembunyikan data template seed secara otomatis pada setiap bagian (Studio, Paket, Portofolio, Blog) segera setelah Anda menambahkan minimal 1 data nyata.'
                : 'In "auto" mode, each section hides seeded template items as soon as you publish 1+ real record in that section.'}
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
            {(
              [
                { id: 'auto', label: 'Auto-Hide Per Section' },
                { id: 'always_show', label: 'Always Show Demo (CodeCanyon)' },
                { id: 'always_hide', label: 'Always Hide Templates' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={savingTemplate}
                onClick={() => handleSaveTemplateMode(opt.id)}
                className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  templateMode === opt.id
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {templateAutoHideSummary && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono-tabular">
            {Object.entries(templateAutoHideSummary.realCounts).map(([key, realCount]) => {
              const hidden = templateAutoHideSummary.hiddenCollections.includes(key);
              return (
                <div
                  key={key}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3"
                >
                  <div className="text-[11px] text-[var(--text-muted)]">{key}</div>
                  <div className="mt-1 font-semibold text-[var(--text-primary)]">
                    {realCount} real · {hidden ? 'Seed Hidden' : 'Seed Shown'}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. EXTERNAL ANALYTICS INTEGRATIONS */}
      <form
        onSubmit={handleSaveAnalytics}
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
            <BarChart3 className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              {isId
                ? 'Integrasi Analytics Eksternal (GA4, GTM, Meta Pixel, Plausible, Umami)'
                : 'External Analytics Integrations (GA4, GTM, Meta Pixel, Plausible, Umami)'}
            </span>
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
            <input
              type="checkbox"
              checked={analyticsCfg.enabled}
              onChange={(e) => setAnalyticsCfg({ ...analyticsCfg, enabled: e.target.checked })}
            />
            <span>{isId ? 'Aktifkan Tag Tracking' : 'Inject Active Scripts'}</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono-tabular">
          <input
            type="text"
            placeholder="GA4 Measurement ID (G-XXXXXXXXXX)"
            value={analyticsCfg.ga4MeasurementId}
            onChange={(e) =>
              setAnalyticsCfg({ ...analyticsCfg, ga4MeasurementId: e.target.value })
            }
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <input
            type="text"
            placeholder="Google Tag Manager (GTM-XXXXXXX)"
            value={analyticsCfg.gtmContainerId}
            onChange={(e) =>
              setAnalyticsCfg({ ...analyticsCfg, gtmContainerId: e.target.value })
            }
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <input
            type="text"
            placeholder="Meta Pixel ID (numeric)"
            value={analyticsCfg.metaPixelId}
            onChange={(e) => setAnalyticsCfg({ ...analyticsCfg, metaPixelId: e.target.value })}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <input
            type="text"
            placeholder="Plausible Domain (studio.id)"
            value={analyticsCfg.plausibleDomain}
            onChange={(e) =>
              setAnalyticsCfg({ ...analyticsCfg, plausibleDomain: e.target.value })
            }
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <input
            type="text"
            placeholder="Umami Website UUID"
            value={analyticsCfg.umamiWebsiteId}
            onChange={(e) =>
              setAnalyticsCfg({ ...analyticsCfg, umamiWebsiteId: e.target.value })
            }
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <input
            type="url"
            placeholder="Umami Script URL (https://...)"
            value={analyticsCfg.umamiScriptUrl}
            onChange={(e) =>
              setAnalyticsCfg({ ...analyticsCfg, umamiScriptUrl: e.target.value })
            }
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
        </div>

        <button
          type="submit"
          disabled={savingAnalytics}
          className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
        >
          {savingAnalytics ? 'Saving...' : isId ? 'Simpan Konfigurasi Analytics' : 'Save Analytics Integrations'}
        </button>
      </form>

      {/* 4. PUBLIC REST API v1 KEYS MANAGER */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--text-primary)]">
              <KeyRound className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>Public Read-Only REST API v1 Keys</span>
            </div>
            <p className="text-[var(--text-muted)]">
              {isId
                ? 'Kelola kunci X-API-Key ber-hash SHA-256 untuk endpoint /api/v1/studios, /packages, /portfolio, dan /blog.'
                : 'Issue SHA-256 hashed X-API-Key tokens scoped to read-only /api/v1/* endpoints.'}
            </p>
          </div>
          {onOpenApiDocs && (
            <button
              type="button"
              onClick={onOpenApiDocs}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Open /api-docs</span>
            </button>
          )}
        </div>

        {revealedSecret && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 space-y-2">
            <div className="font-semibold text-emerald-700 dark:text-emerald-300">
              {isId
                ? 'Salin Secret API Key Anda sekarang (hanya ditampilkan sekali):'
                : 'Copy your secret API key now (shown once):'}
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded border border-emerald-500/40 bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular">
                {revealedSecret}
              </code>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(revealedSecret);
                  setCopiedSecret(true);
                  setTimeout(() => setCopiedSecret(false), 1500);
                }}
                className="inline-flex items-center gap-1 px-3 py-2 rounded bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
              >
                {copiedSecret ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSecret ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleCreateApiKey} className="flex flex-wrap gap-2">
          <input
            type="text"
            placeholder={isId ? 'Label kunci (mis. Mobile App Storefront)' : 'Key label (e.g. Mobile App Storefront)'}
            value={newKeyLabel}
            onChange={(e) => setNewKeyLabel(e.target.value)}
            className="flex-1 min-w-[220px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <button
            type="submit"
            disabled={creatingKey}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{creatingKey ? 'Generating...' : 'Generate API v1 Key'}</span>
          </button>
        </form>

        <div className="overflow-x-auto border border-[var(--border-hairline)] rounded-lg">
          <table className="w-full text-left">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
              <tr>
                <th className="px-4 py-2.5">Label</th>
                <th className="px-4 py-2.5">Prefix</th>
                <th className="px-4 py-2.5">Scopes</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono-tabular">
              {apiKeys.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-4 text-center text-[var(--text-muted)]">
                    No API v1 keys generated yet.
                  </td>
                </tr>
              ) : (
                apiKeys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-4 py-2.5 font-sans font-medium">{k.label}</td>
                    <td className="px-4 py-2.5">{k.prefix}...</td>
                    <td className="px-4 py-2.5 text-[11px] text-[var(--text-muted)]">
                      {(k.scopes || []).join(', ')}
                    </td>
                    <td className="px-4 py-2.5">
                      {k.revoked ? (
                        <span className="text-red-600 dark:text-red-400">REVOKED</span>
                      ) : (
                        <span className="text-emerald-600 dark:text-emerald-400">ACTIVE</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {!k.revoked && (
                        <button
                          type="button"
                          onClick={() => handleRevokeKey(k.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-500/40 text-red-600 hover:bg-red-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Revoke</span>
                        </button>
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
