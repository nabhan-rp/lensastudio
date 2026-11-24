/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  AiFeatureConfig,
  AppCurrency,
  AppLanguage,
  BootstrapPayload,
  TenancyMode,
  ThemeMode,
  UserProfile,
} from './types/platform.ts';
import { formatCurrency, TRANSLATIONS } from './i18n/translations.ts';
import { applyThemeToDocument, THEME_PRESETS } from './lib/theme-engine.ts';
import {
  getDemoProfile,
  getDemoSessionToken,
  getFirebaseIdToken,
  getFriendlyAuthErrorMessage,
  initFirebaseAuth,
  isFirebaseAuthCancellation,
  signInWithGoogleSSO,
  signOutGoogle,
} from './lib/firebase.ts';
import { safeParseJsonResponse } from './lib/safe-json.ts';
import { TopBar } from './components/TopBar.tsx';
import { PortfolioGallery, ResilientPhoto } from './components/PortfolioLightbox.tsx';
import { BookingCheckoutModal } from './components/BookingCheckoutModal.tsx';
import { AiConciergeAndMoodboard } from './components/AiConciergeAndMoodboard.tsx';
import { BlogAndNewsSection } from './components/BlogAndNewsSection.tsx';
import { DashboardWorkspace } from './components/DashboardWorkspace.tsx';
import { TwoFactorModal } from './components/TwoFactorModal.tsx';
import { SupportTicketPage } from './components/SupportTicketPage.tsx';
import { ApiDocsPage } from './components/ApiDocsPage.tsx';
import { FloatingFaqGemmaWidget } from './components/FloatingFaqGemmaWidget.tsx';
import { DemoAccountSimulatorModal } from './components/DemoAccountSimulatorModal.tsx';
import { AnalyticsInjector } from './components/AnalyticsInjector.tsx';
import { AlertCircle, ArrowRight, ArrowUpRight, Check, Globe, MapPin, Star, X } from 'lucide-react';

function normalizeRoutePath(pathname: string): string {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (
    clean === '/' ||
    clean === '/studios' ||
    clean === '/portfolio' ||
    clean === '/packages' ||
    clean === '/blog' ||
    clean.startsWith('/blog/') ||
    clean === '/concierge' ||
    clean === '/support' ||
    clean === '/api-docs' ||
    clean === '/dashboard'
  ) {
    return clean;
  }
  return '/';
}

export default function App() {
  const [data, setData] = React.useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState('');

  const [language, setLanguage] = React.useState<AppLanguage>('id');
  const [currency, setCurrency] = React.useState<AppCurrency>('IDR');
  const [themeMode, setThemeMode] = React.useState<ThemeMode>('system');
  const [themeXml, setThemeXml] = React.useState(THEME_PRESETS.archival.xml);
  const [customCss, setCustomCss] = React.useState(THEME_PRESETS.archival.css);
  const [tenancyMode, setTenancyMode] = React.useState<TenancyMode>('saas_multi');
  const [primaryMerchantId, setPrimaryMerchantId] = React.useState<number>(1);
  const [selectedMerchantFilter, setSelectedMerchantFilter] = React.useState<number | 'all'>('all');

  const [currentPath, setCurrentPath] = React.useState<string>(() => {
    if (typeof window === 'undefined') return '/';
    return normalizeRoutePath(window.location.pathname);
  });

  const [bookingModalOpen, setBookingModalOpen] = React.useState(false);
  const [bookingMerchantId, setBookingMerchantId] = React.useState<number | null>(null);
  const [bookingPackageId, setBookingPackageId] = React.useState<number | null>(null);

  const [user, setUser] = React.useState<UserProfile | null>(() => getDemoProfile());
  const [isSigningIn, setIsSigningIn] = React.useState(false);
  const [authNotice, setAuthNotice] = React.useState<{
    message: string;
    isCancellation: boolean;
  } | null>(null);
  const [twoFactorModalOpen, setTwoFactorModalOpen] = React.useState(false);
  const [demoSimulatorOpen, setDemoSimulatorOpen] = React.useState(false);
  const [previewTenantDomain, setPreviewTenantDomain] = React.useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('tenant_domain') || '';
    } catch {
      return '';
    }
  });

  const navigateTo = React.useCallback(
    (targetPath: string) => {
      const normalized = normalizeRoutePath(targetPath);
      const url = new URL(window.location.href);
      url.pathname = normalized;
      if (previewTenantDomain) {
        url.searchParams.set('tenant_domain', previewTenantDomain);
      } else {
        url.searchParams.delete('tenant_domain');
      }
      if (window.location.pathname !== normalized) {
        window.history.pushState({ path: normalized }, '', url.toString());
      }
      setCurrentPath(normalized);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [previewTenantDomain]
  );

  React.useEffect(() => {
    const onPopState = () => {
      setCurrentPath(normalizeRoutePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const fetchBootstrap = React.useCallback(
    async (overridePreviewDomain?: string) => {
      try {
        const domainParam =
          overridePreviewDomain !== undefined ? overridePreviewDomain : previewTenantDomain;
        const url = domainParam
          ? `/api/bootstrap?tenant_domain=${encodeURIComponent(domainParam)}`
          : '/api/bootstrap';
        const res = await fetch(url);
        const parsed = await safeParseJsonResponse<BootstrapPayload & { error?: string }>(res);
        if (!res.ok || !parsed.data) {
          throw new Error(parsed.errorMessage || 'Failed to load studio data');
        }
        const payload = parsed.data;
        setData(payload);
        setTenancyMode(payload.platformSettings.tenancyMode);
        setPrimaryMerchantId(payload.platformSettings.primaryMerchantId);
        setThemeMode(payload.platformSettings.themeMode);
        if (payload.platformSettings.activeThemeXml) {
          setThemeXml(payload.platformSettings.activeThemeXml);
        }
        if (payload.platformSettings.customCss !== undefined) {
          setCustomCss(payload.platformSettings.customCss);
        }
        setLoadError('');
      } catch (err: any) {
        setLoadError(err.message || 'Unable to load platform');
      } finally {
        setLoading(false);
      }
    },
    [previewTenantDomain]
  );

  React.useEffect(() => {
    fetchBootstrap();
  }, [fetchBootstrap]);

  React.useEffect(() => {
    const es = new EventSource('/api/events/payments');
    const handleSettled = () => {
      fetchBootstrap();
    };
    es.addEventListener('payment:settled', handleSettled);
    return () => {
      es.removeEventListener('payment:settled', handleSettled);
      es.close();
    };
  }, [fetchBootstrap]);

  React.useEffect(() => {
    applyThemeToDocument({ themeMode, themeXml, customCss });
  }, [themeMode, themeXml, customCss]);

  React.useEffect(() => {
    const unsubscribe = initFirebaseAuth(async (firebaseUser) => {
      if (!firebaseUser) {
        if (!getDemoSessionToken()) {
          setUser(null);
        }
        return;
      }
      try {
        const idToken = await firebaseUser.getIdToken();
        const res = await fetch('/api/auth/session', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fullName: firebaseUser.displayName || '',
            avatarUrl: firebaseUser.photoURL || '',
          }),
        });
        if (res.ok) {
          const parsed = await safeParseJsonResponse<{ user?: UserProfile }>(res);
          if (parsed.data?.user) {
            setUser(parsed.data.user);
          }
        }
      } catch {
        // Keep UI interactive even if session sync fails
      }
    });
    return () => unsubscribe();
  }, []);

  const handleSignIn = async () => {
    setIsSigningIn(true);
    setAuthNotice(null);
    try {
      const result = await signInWithGoogleSSO();
      const res = await fetch('/api/auth/session', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${result.idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: result.user.displayName || '',
          avatarUrl: result.user.photoURL || '',
        }),
      });
      if (res.ok) {
        const parsed = await safeParseJsonResponse<{ user?: UserProfile }>(res);
        if (parsed.data?.user) {
          setUser(parsed.data.user);
        }
      }
    } catch (err) {
      const cancelled = isFirebaseAuthCancellation(err);
      if (!cancelled) {
        console.warn('Google sign-in interrupted:', err);
      }
      setAuthNotice({
        message: getFriendlyAuthErrorMessage(err, language),
        isCancellation: cancelled,
      });
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutGoogle();
    setUser(null);
  };

  const handleTenancyChange = async (mode: TenancyMode) => {
    setTenancyMode(mode);
    setSelectedMerchantFilter('all');
    const token = await getFirebaseIdToken();
    if (token) {
      fetch('/api/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ tenancyMode: mode }),
      }).catch(() => {});
    }
  };

  const openBooking = (merchantId?: number, packageId?: number) => {
    setBookingMerchantId(merchantId ?? null);
    setBookingPackageId(packageId ?? null);
    setBookingModalOpen(true);
  };

  // Sync document.title with clean 1-slash routes
  React.useEffect(() => {
    if (!data) return;
    const domainResolved = data.resolvedTenant?.merchantId
      ? data.merchants.find((m) => m.id === data.resolvedTenant?.merchantId)
      : undefined;
    const activeStudio =
      domainResolved ||
      data.merchants.find((m) => m.id === primaryMerchantId) ||
      data.merchants[0];
    const effMode: TenancyMode = domainResolved ? 'single_merchant' : tenancyMode;
    const brand =
      effMode === 'single_merchant' && activeStudio ? activeStudio.studioName : 'LensaStudio';

    if (currentPath === '/studios') {
      document.title = `Studios — ${brand}`;
    } else if (currentPath === '/portfolio') {
      document.title = `Portfolio Showcase — ${brand}`;
    } else if (currentPath === '/packages') {
      document.title = `Packages & Pricing — ${brand}`;
    } else if (currentPath === '/blog') {
      document.title = `Editorial Journal & News — ${brand}`;
    } else if (currentPath.startsWith('/blog/')) {
      const slug = currentPath.slice('/blog/'.length);
      const matched = (data.blogPosts || []).find((p) => p.slug === slug);
      document.title = matched ? `${matched.title} — ${brand}` : `Journal — ${brand}`;
    } else if (currentPath === '/concierge') {
      document.title = `AI Studio Concierge & Moodboard — ${brand}`;
    } else if (currentPath === '/support') {
      document.title = `Support Tickets & Helpdesk — ${brand}`;
    } else if (currentPath === '/api-docs') {
      document.title = `Public REST API v1 Docs — ${brand}`;
    } else if (currentPath === '/dashboard') {
      document.title = `Operations Dashboard — ${brand}`;
    } else {
      document.title = `${brand} — Photography Booking & Studio SaaS OS`;
    }
  }, [currentPath, data, primaryMerchantId, tenancyMode]);

  const t = TRANSLATIONS[language];

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-center p-8">
        <div className="w-full max-w-md space-y-4">
          <div className="h-6 w-40 rounded bg-[var(--bg-subtle)] animate-pulse" />
          <div className="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
          <div className="h-4 w-3/4 rounded bg-[var(--bg-subtle)] animate-pulse" />
        </div>
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-center p-8">
        <div className="max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4 text-sm">
          <h1 className="font-editorial text-2xl font-semibold">LensaStudio</h1>
          <p className="text-[var(--text-muted)]">{loadError || 'Unable to load storefront.'}</p>
          <button
            type="button"
            onClick={() => fetchBootstrap()}
            className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const domainResolvedMerchant = data.resolvedTenant?.merchantId
    ? data.merchants.find((m) => m.id === data.resolvedTenant?.merchantId)
    : undefined;

  const primaryStudio =
    domainResolvedMerchant ||
    data.merchants.find((m) => m.id === primaryMerchantId) ||
    data.merchants[0];

  const effectiveTenancyMode: TenancyMode = domainResolvedMerchant
    ? 'single_merchant'
    : tenancyMode;

  const scopedMerchants =
    effectiveTenancyMode === 'single_merchant'
      ? primaryStudio
        ? [primaryStudio]
        : []
      : selectedMerchantFilter === 'all'
        ? data.merchants
        : data.merchants.filter((m) => m.id === selectedMerchantFilter);

  const visibleMerchantIds = new Set(scopedMerchants.map((m) => m.id));
  const scopedPortfolio = data.portfolioItems.filter((item) =>
    visibleMerchantIds.has(item.merchantId)
  );
  const scopedPackages = data.packages.filter((pkg) => visibleMerchantIds.has(pkg.merchantId));
  const scopedReviews = data.reviews.filter((rev) => visibleMerchantIds.has(rev.merchantId));

  const brandDisplayName =
    effectiveTenancyMode === 'single_merchant' && primaryStudio
      ? primaryStudio.studioName
      : 'LensaStudio';

  // Effective AI configuration (respecting global kill switch + per-tenant override)
  const rawAi: AiFeatureConfig = data.aiEffectiveConfig || {
    globalAiEnabled: true,
    conciergeEnabled: true,
    moodboardEnabled: true,
    gemmaFaqBotEnabled: true,
    venueAiEnabled: true,
  };
  const tenantOverride =
    domainResolvedMerchant && rawAi.tenantOverrides
      ? rawAi.tenantOverrides[String(domainResolvedMerchant.id)]
      : undefined;
  const aiConfig: AiFeatureConfig =
    tenantOverride !== undefined
      ? {
          ...rawAi,
          globalAiEnabled: rawAi.globalAiEnabled && tenantOverride,
        }
      : rawAi;

  const handleSelectPreviewDomain = (domain: string) => {
    setPreviewTenantDomain(domain);
    const url = new URL(window.location.href);
    if (domain) {
      url.searchParams.set('tenant_domain', domain);
    } else {
      url.searchParams.delete('tenant_domain');
    }
    window.history.replaceState({}, '', url.toString());
    fetchBootstrap(domain);
    if (domain) {
      navigateTo('/');
    }
  };

  const buildFooterHref = (path: string) => {
    if (!previewTenantDomain) return path;
    return `${path}?tenant_domain=${encodeURIComponent(previewTenantDomain)}`;
  };

  const blogSlug = currentPath.startsWith('/blog/')
    ? decodeURIComponent(currentPath.slice('/blog/'.length))
    : undefined;

  const isBlogRoute = currentPath === '/blog' || currentPath.startsWith('/blog/');
  const demoAuthAvailable =
    data.demoAuthAvailable ??
    (data.environmentPolicy?.mode === 'demo' || data.environmentPolicy?.mode === 'development');

  const publishedBlogHighlights = (data.blogPosts || [])
    .filter((p) => p.status === 'published')
    .slice(0, 3);

  const displayedStudiosList =
    effectiveTenancyMode === 'single_merchant'
      ? primaryStudio
        ? [primaryStudio]
        : []
      : data.merchants;

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      <AnalyticsInjector analyticsConfigJson={data.platformSettings.analyticsConfigJson} />

      <TopBar
        language={language}
        onLanguageChange={setLanguage}
        currency={currency}
        onCurrencyChange={setCurrency}
        themeMode={themeMode}
        onThemeModeChange={setThemeMode}
        tenancyMode={tenancyMode}
        onTenancyModeChange={handleTenancyChange}
        currentPath={currentPath}
        previewTenantDomain={previewTenantDomain}
        aiEnabled={aiConfig.globalAiEnabled}
        demoAuthAvailable={demoAuthAvailable}
        onNavigatePath={navigateTo}
        onOpenDemoSimulator={() => setDemoSimulatorOpen(true)}
        onOpenBooking={() => openBooking()}
        user={user}
        isSigningIn={isSigningIn}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onOpenTwoFactor={() => setTwoFactorModalOpen(true)}
        studioBrandName={brandDisplayName}
      />

      {authNotice && (
        <div
          role="status"
          className="border-b border-amber-500/35 bg-amber-500/10 px-6 py-2.5 text-xs text-[var(--text-primary)]"
        >
          <div className="mx-auto max-w-[1360px] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>{authNotice.message}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSignIn}
                disabled={isSigningIn}
                className="px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] font-medium hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {language === 'id' ? 'Coba Lagi' : 'Try Again'}
              </button>
              {demoAuthAvailable && (
                <button
                  type="button"
                  onClick={() => {
                    setAuthNotice(null);
                    setDemoSimulatorOpen(true);
                  }}
                  className="px-2.5 py-1 rounded-md bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {language === 'id' ? 'Masuk Akun Demo' : 'Use Demo Account'}
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss auth notice"
                onClick={() => setAuthNotice(null)}
                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {data.resolvedTenant && data.resolvedTenant.matchedBy !== 'platform_default' && (
        <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 py-2 text-xs">
          <div className="mx-auto max-w-[1360px] flex flex-wrap items-center justify-between gap-2 font-mono-tabular">
            <span className="flex items-center gap-2 text-[var(--text-primary)]">
              <Globe className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
              <span>
                Custom Domain Routed: <strong>{data.resolvedTenant.requestedHost}</strong> →{' '}
                {data.resolvedTenant.studioName || `Tenant #${data.resolvedTenant.merchantId}`}
              </span>
            </span>
            {data.resolvedTenant.matchedBy === 'query_preview' && (
              <button
                type="button"
                onClick={() => handleSelectPreviewDomain('')}
                className="flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Exit Domain Preview</span>
              </button>
            )}
          </div>
        </div>
      )}

      <main className="flex-1">
        {/* ==================== 1. /dashboard ==================== */}
        {currentPath === '/dashboard' && (
          <DashboardWorkspace
            language={language}
            currency={currency}
            user={user}
            merchants={data.merchants}
            packages={data.packages}
            bookings={data.bookings}
            payments={data.payments}
            reviews={data.reviews}
            notificationsLog={data.notificationsLog}
            platformSettings={{
              ...data.platformSettings,
              tenancyMode,
              primaryMerchantId,
              themeMode,
              activeThemeXml: themeXml,
              customCss,
            }}
            auditLogs={data.auditLogs}
            environmentPolicy={data.environmentPolicy}
            systemCapabilities={data.systemCapabilities}
            tenantDomains={data.tenantDomains}
            domainErrorLogs={data.domainErrorLogs}
            kycSubmissions={data.kycSubmissions}
            aiEffectiveConfig={aiConfig}
            cdnVaultStatus={data.cdnVaultStatus}
            templateAutoHideSummary={data.templateAutoHideSummary}
            supportTickets={data.supportTickets}
            onNavigatePath={navigateTo}
            onPreviewTenantDomain={handleSelectPreviewDomain}
            onRefreshData={() => fetchBootstrap()}
            onThemeUpdated={(mode, xml, css) => {
              setThemeMode(mode);
              setThemeXml(xml);
              setCustomCss(css);
            }}
            onTenancyUpdated={(mode, pid) => {
              setTenancyMode(mode);
              setPrimaryMerchantId(pid);
            }}
          />
        )}

        {/* ==================== 2. /studios ==================== */}
        {currentPath === '/studios' && (
          <section className="mx-auto max-w-[1360px] px-6 py-14 space-y-10">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-6">
              <div>
                <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--text-primary)]">
                  {effectiveTenancyMode === 'single_merchant'
                    ? primaryStudio?.studioName || 'LensaStudio Flagship'
                    : language === 'id'
                      ? 'Studio Fotografi Terkurasi'
                      : 'Curated Partner Studios'}
                </h1>
                <p className="mt-2 text-sm text-[var(--text-muted)]">
                  {effectiveTenancyMode === 'single_merchant'
                    ? primaryStudio?.tagline || t.hero.leadSingle
                    : language === 'id'
                      ? 'Arsitektur multi-tenant terisolasi — pilih studio untuk melihat portofolio & paket.'
                      : 'Tenant-isolated studio storefronts — select a studio to filter works and packages.'}
                </p>
              </div>
              {effectiveTenancyMode === 'saas_multi' && selectedMerchantFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedMerchantFilter('all')}
                  className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs font-medium hover:bg-[var(--bg-subtle)] cursor-pointer self-start"
                >
                  {language === 'id' ? 'Tampilkan Semua Studio' : 'Show All Studios'}
                </button>
              )}
            </div>

            {displayedStudiosList.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
                {language === 'id'
                  ? 'Data studio template disembunyikan. Tambahkan studio nyata melalui Dashboard Admin.'
                  : 'Seeded template studios are hidden. Provision live studios in Admin Console.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {displayedStudiosList.map((studio) => {
                  const isFiltered = selectedMerchantFilter === studio.id;
                  return (
                    <article
                      key={studio.id}
                      className={`studio-card-frame rounded-xl border bg-[var(--bg-surface)] overflow-hidden flex flex-col justify-between transition-colors ${
                        isFiltered ? 'border-[var(--accent-primary)]' : 'border-[var(--border-hairline)]'
                      }`}
                    >
                      <div>
                        <div className="h-48 overflow-hidden">
                          <ResilientPhoto
                            src={studio.coverUrl}
                            alt={studio.studioName}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div className="p-5">
                          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] font-mono-tabular">
                            <span>{studio.city}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {studio.ratingAvg.toFixed(1)} ({studio.reviewCount})
                            </span>
                          </div>
                          <h2 className="mt-1.5 font-display text-lg font-semibold text-[var(--text-primary)]">
                            {studio.studioName}
                          </h2>
                          <p className="mt-2 text-xs text-[var(--text-muted)] leading-relaxed">
                            {studio.bio}
                          </p>
                        </div>
                      </div>

                      <div className="px-5 pb-5 pt-2 flex items-center justify-between gap-3 border-t border-[var(--border-hairline)]">
                        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] truncate">
                          <MapPin className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{studio.city}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {effectiveTenancyMode === 'saas_multi' && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedMerchantFilter(isFiltered ? 'all' : studio.id);
                                navigateTo('/packages');
                              }}
                              className="px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-subtle)] cursor-pointer"
                            >
                              {isFiltered ? 'Filtered' : 'Packages'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openBooking(studio.id)}
                            className="flex items-center gap-1 px-3 py-1.5 rounded-md bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 cursor-pointer"
                          >
                            <span>{language === 'id' ? 'Pesan' : 'Book'}</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* ==================== 3. /portfolio ==================== */}
        {currentPath === '/portfolio' && (
          <PortfolioGallery
            items={scopedPortfolio}
            merchants={data.merchants}
            language={language}
            onBookMerchant={(mid) => openBooking(mid)}
          />
        )}

        {/* ==================== 4. /packages ==================== */}
        {currentPath === '/packages' && (
          <>
            <section className="mx-auto max-w-[1360px] px-6 py-14 border-b border-[var(--border-hairline)]">
              <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
                <div>
                  <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--text-primary)]">
                    {t.sections.packagesTitle}
                  </h1>
                  <p className="mt-2 text-sm text-[var(--text-muted)] max-w-2xl">
                    {t.sections.packagesSub}
                  </p>
                </div>
                {effectiveTenancyMode === 'saas_multi' && (
                  <select
                    value={selectedMerchantFilter}
                    onChange={(e) =>
                      setSelectedMerchantFilter(
                        e.target.value === 'all' ? 'all' : Number(e.target.value)
                      )
                    }
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs"
                  >
                    <option value="all">All Studios ({data.merchants.length})</option>
                    {data.merchants.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.studioName}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {scopedPackages.map((pkg) => {
                  const studio = data.merchants.find((m) => m.id === pkg.merchantId);
                  let deliverables: string[] = [];
                  try {
                    deliverables = JSON.parse(pkg.deliverablesJson);
                  } catch {
                    deliverables = [];
                  }
                  return (
                    <div
                      key={pkg.id}
                      className="studio-card-frame rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 flex flex-col justify-between"
                    >
                      <div>
                        <div className="text-xs text-[var(--text-muted)] font-mono-tabular">
                          {pkg.category} · {studio?.studioName} · {Math.round(pkg.durationMinutes / 60)}h
                        </div>
                        <h2 className="mt-2 font-display text-lg font-semibold text-[var(--text-primary)]">
                          {pkg.title}
                        </h2>
                        <p className="mt-2 text-xs text-[var(--text-muted)] leading-relaxed">
                          {pkg.description}
                        </p>

                        <ul className="mt-5 space-y-2 border-t border-[var(--border-hairline)] pt-4 text-xs text-[var(--text-primary)]">
                          {deliverables.map((item, idx) => (
                            <li key={idx} className="flex items-center gap-2">
                              <Check className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="mt-6 flex items-center justify-between border-t border-[var(--border-hairline)] pt-4">
                        <div className="font-mono-tabular text-lg font-semibold text-[var(--text-primary)]">
                          {formatCurrency(pkg.priceIdr, pkg.priceUsd, currency)}
                        </div>
                        <button
                          type="button"
                          onClick={() => openBooking(pkg.merchantId, pkg.id)}
                          className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 cursor-pointer"
                        >
                          {language === 'id' ? 'Pilih Paket' : 'Select Package'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Verified Client Reviews */}
            <section className="mx-auto max-w-[1360px] px-6 py-14">
              <h2 className="font-editorial text-2xl sm:text-3xl font-semibold text-[var(--text-primary)] mb-8">
                {t.sections.reviewsTitle}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {scopedReviews.map((rev) => {
                  const studio = data.merchants.find((m) => m.id === rev.merchantId);
                  return (
                    <blockquote
                      key={rev.id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-3"
                    >
                      <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                        <span className="font-mono-tabular">
                          {studio?.studioName} · Verified Session
                        </span>
                        <div className="flex items-center gap-0.5 text-[var(--accent-primary)]">
                          {Array.from({ length: rev.rating }).map((_, i) => (
                            <Star key={i} className="w-3.5 h-3.5 fill-current" />
                          ))}
                        </div>
                      </div>
                      <p className="text-sm text-[var(--text-primary)] leading-relaxed">
                        &ldquo;{rev.comment}&rdquo;
                      </p>
                      <footer className="text-xs font-medium text-[var(--text-muted)]">
                        {rev.customerName}
                      </footer>
                    </blockquote>
                  );
                })}
              </div>
            </section>
          </>
        )}

        {/* ==================== 5. /blog & /blog/:slug ==================== */}
        {isBlogRoute && (
          <BlogAndNewsSection
            language={language}
            posts={data.blogPosts || []}
            comments={data.blogComments || []}
            reactions={data.blogReactions || []}
            ratings={data.blogRatings || []}
            initialSlug={blogSlug}
            merchants={data.merchants}
            platformSettings={data.platformSettings}
            user={user}
            scopedMerchantId={
              domainResolvedMerchant ? domainResolvedMerchant.id : selectedMerchantFilter
            }
            onRefreshData={() => fetchBootstrap()}
            onSignIn={handleSignIn}
            onNavigate={navigateTo}
          />
        )}

        {/* ==================== 6. /concierge ==================== */}
        {currentPath === '/concierge' && (
          <AiConciergeAndMoodboard language={language} aiConfig={aiConfig} />
        )}

        {/* ==================== 7. /support ==================== */}
        {currentPath === '/support' && (
          <SupportTicketPage
            language={language}
            user={user}
            merchants={data.merchants}
            initialTickets={data.supportTickets || []}
            onRefreshData={() => fetchBootstrap()}
          />
        )}

        {/* ==================== 8. /api-docs ==================== */}
        {currentPath === '/api-docs' && (
          <ApiDocsPage language={language} onNavigate={navigateTo} />
        )}

        {/* ==================== 9. / (Lightweight Fast-Loading Storefront Landing) ==================== */}
        {currentPath === '/' && (
          <>
            {/* Editorial Split Hero */}
            <section className="mx-auto max-w-[1360px] px-6 pt-12 pb-16 border-b border-[var(--border-hairline)]">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
                <div className="lg:col-span-6 flex flex-col justify-between py-2">
                  <div>
                    <p className="text-xs font-medium text-[var(--text-muted)]">
                      {effectiveTenancyMode === 'single_merchant'
                        ? t.hero.eyebrowSingle
                        : t.hero.eyebrowMulti}
                    </p>
                    <h1 className="mt-4 font-editorial text-4xl sm:text-5xl lg:text-[3.5rem] font-semibold leading-[1.08] tracking-tight text-[var(--text-primary)]">
                      {effectiveTenancyMode === 'single_merchant'
                        ? t.hero.headlineSingle
                        : t.hero.headlineMulti}
                    </h1>
                    <p className="mt-5 text-base text-[var(--text-muted)] leading-relaxed max-w-xl">
                      {effectiveTenancyMode === 'single_merchant'
                        ? t.hero.leadSingle
                        : t.hero.leadMulti}
                    </p>
                  </div>

                  <div className="mt-8 flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={() =>
                        openBooking(
                          effectiveTenancyMode === 'single_merchant' ? primaryStudio?.id : undefined
                        )
                      }
                      className="px-6 py-3 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-sm font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      {t.hero.primaryCta}
                    </button>
                    <a
                      href={buildFooterHref('/portfolio')}
                      onClick={(e) => {
                        e.preventDefault();
                        navigateTo('/portfolio');
                      }}
                      className="px-6 py-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                    >
                      {t.hero.secondaryCta}
                    </a>
                  </div>
                </div>

                <div className="lg:col-span-6 overflow-hidden rounded-2xl border border-[var(--border-hairline)] min-h-[340px]">
                  <ResilientPhoto
                    src={
                      effectiveTenancyMode === 'single_merchant' && primaryStudio?.coverUrl
                        ? primaryStudio.coverUrl
                        : '/src/assets/images/hero_editorial_studio_1795157744580.jpg'
                    }
                    alt="Editorial photography studio setup"
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>

              {/* Full-Width 4-Column KPI Row Below Hero Split */}
              <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 gap-6 border-t border-[var(--border-hairline)] pt-8">
                <div>
                  <div className="font-mono-tabular text-2xl font-semibold text-[var(--text-primary)]">
                    {effectiveTenancyMode === 'single_merchant'
                      ? '1 Flagship'
                      : `${data.merchants.length} Studios`}
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-muted)]">{t.hero.kpiStudios}</div>
                </div>
                <div>
                  <div className="font-mono-tabular text-2xl font-semibold text-[var(--text-primary)]">
                    {data.bookings.length}+ Calendar
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-muted)]">{t.hero.kpiSessions}</div>
                </div>
                <div>
                  <div className="font-mono-tabular text-2xl font-semibold text-[var(--text-primary)]">
                    4.9 / 5.0
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-muted)]">{t.hero.kpiRating}</div>
                </div>
                <div>
                  <div className="font-mono-tabular text-2xl font-semibold text-[var(--text-primary)]">
                    Drive · S3 · CDN
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-muted)]">{t.hero.kpiDelivery}</div>
                </div>
              </div>
            </section>

            {/* Compact Featured Studios Teaser (Max 3 cards linking to /studios) */}
            <section className="mx-auto max-w-[1360px] px-6 py-14 border-b border-[var(--border-hairline)]">
              <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
                <div>
                  <h2 className="font-editorial text-3xl font-semibold text-[var(--text-primary)]">
                    {effectiveTenancyMode === 'single_merchant'
                      ? primaryStudio?.studioName || 'LensaStudio Flagship'
                      : language === 'id'
                        ? 'Studio Pilihan'
                        : 'Featured Partner Studios'}
                  </h2>
                  <p className="mt-1.5 text-sm text-[var(--text-muted)]">
                    {language === 'id'
                      ? 'Ringkasan studio teratas — jelajahi direktori lengkap, portofolio EXIF, dan paket sesi.'
                      : 'Curated highlight reel — explore full directories, EXIF portfolios, and transparent packages.'}
                  </p>
                </div>
                <a
                  href={buildFooterHref('/studios')}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/studios');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                >
                  <span>{language === 'id' ? 'Lihat Semua Studio' : 'Explore All Studios'}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </a>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {displayedStudiosList.slice(0, 3).map((studio) => (
                  <article
                    key={studio.id}
                    className="studio-card-frame rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden flex flex-col justify-between"
                  >
                    <div>
                      <div className="h-44 overflow-hidden">
                        <ResilientPhoto
                          src={studio.coverUrl}
                          alt={studio.studioName}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="p-5">
                        <div className="text-xs text-[var(--text-muted)] font-mono-tabular">
                          {studio.city} · {studio.ratingAvg.toFixed(1)} ({studio.reviewCount})
                        </div>
                        <h3 className="mt-1.5 font-display text-lg font-semibold text-[var(--text-primary)]">
                          {studio.studioName}
                        </h3>
                        <p className="mt-2 text-xs text-[var(--text-muted)] line-clamp-2">
                          {studio.bio}
                        </p>
                      </div>
                    </div>
                    <div className="px-5 pb-4 pt-3 border-t border-[var(--border-hairline)] flex items-center justify-between text-xs">
                      <button
                        type="button"
                        onClick={() => openBooking(studio.id)}
                        className="font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        {language === 'id' ? 'Pesan Sesi' : 'Book Session'} →
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMerchantFilter(studio.id);
                          navigateTo('/packages');
                        }}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {language === 'id' ? 'Paket & Tarif' : 'Packages'}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>

            {/* Compact Featured Packages & Journal Highlights */}
            <section className="mx-auto max-w-[1360px] px-6 py-14 border-b border-[var(--border-hairline)] grid grid-cols-1 lg:grid-cols-12 gap-10">
              <div className="lg:col-span-7 space-y-5">
                <div className="flex items-center justify-between">
                  <h2 className="font-editorial text-2xl font-semibold text-[var(--text-primary)]">
                    {t.sections.packagesTitle}
                  </h2>
                  <a
                    href={buildFooterHref('/packages')}
                    onClick={(e) => {
                      e.preventDefault();
                      navigateTo('/packages');
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                  >
                    <span>{language === 'id' ? 'Semua Paket' : 'All Packages'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                </div>
                <div className="space-y-3">
                  {scopedPackages.slice(0, 3).map((pkg) => {
                    const studio = data.merchants.find((m) => m.id === pkg.merchantId);
                    return (
                      <div
                        key={pkg.id}
                        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div>
                          <div className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                            {pkg.category} · {studio?.studioName} · {Math.round(pkg.durationMinutes / 60)}h
                          </div>
                          <h3 className="mt-1 font-display text-base font-semibold text-[var(--text-primary)]">
                            {pkg.title}
                          </h3>
                        </div>
                        <div className="flex items-center gap-4 shrink-0">
                          <div className="font-mono-tabular text-sm font-semibold text-[var(--text-primary)]">
                            {formatCurrency(pkg.priceIdr, pkg.priceUsd, currency)}
                          </div>
                          <button
                            type="button"
                            onClick={() => openBooking(pkg.merchantId, pkg.id)}
                            className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold cursor-pointer"
                          >
                            {language === 'id' ? 'Pesan' : 'Book'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Journal & News Compact Highlights linking to /blog/:slug */}
              <div className="lg:col-span-5 space-y-5">
                <div className="flex items-center justify-between">
                  <h2 className="font-editorial text-2xl font-semibold text-[var(--text-primary)]">
                    {language === 'id' ? 'Jurnal & Berita Studio' : 'Studio Journal & News'}
                  </h2>
                  <a
                    href={buildFooterHref('/blog')}
                    onClick={(e) => {
                      e.preventDefault();
                      navigateTo('/blog');
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                  >
                    <span>{language === 'id' ? 'Buka Blog' : 'Open Blog'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                </div>
                <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
                  {publishedBlogHighlights.length === 0 ? (
                    <div className="p-5 text-xs text-[var(--text-muted)]">
                      {language === 'id'
                        ? 'Belum ada artikel berita terbit.'
                        : 'No published articles yet.'}
                    </div>
                  ) : (
                    publishedBlogHighlights.map((post) => (
                      <a
                        key={post.id}
                        href={buildFooterHref(`/blog/${encodeURIComponent(post.slug)}`)}
                        onClick={(e) => {
                          e.preventDefault();
                          navigateTo(`/blog/${encodeURIComponent(post.slug)}`);
                        }}
                        className="block p-4 hover:bg-[var(--bg-subtle)] transition-colors space-y-1"
                      >
                        <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                          {post.category} · {post.authorName}
                        </div>
                        <div className="font-display text-sm font-semibold text-[var(--text-primary)]">
                          {post.title}
                        </div>
                        <p className="text-xs text-[var(--text-muted)] line-clamp-2">
                          {post.excerpt}
                        </p>
                      </a>
                    ))
                  )}
                </div>
              </div>
            </section>

            {/* Clean 1-Slash Directory Bar */}
            <section className="mx-auto max-w-[1360px] px-6 py-12">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <a
                  href={buildFooterHref('/portfolio')}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/portfolio');
                  }}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 hover:border-[var(--accent-primary)] transition-colors space-y-1"
                >
                  <div className="font-mono-tabular text-[var(--text-muted)]">/portfolio</div>
                  <div className="font-display text-sm font-semibold text-[var(--text-primary)]">
                    EXIF Photography Gallery
                  </div>
                  <p className="text-[var(--text-muted)]">
                    {data.portfolioItems.length} curated editorial frames &amp; camera telemetry
                  </p>
                </a>

                {aiConfig.globalAiEnabled && (
                  <a
                    href={buildFooterHref('/concierge')}
                    onClick={(e) => {
                      e.preventDefault();
                      navigateTo('/concierge');
                    }}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 hover:border-[var(--accent-primary)] transition-colors space-y-1"
                  >
                    <div className="font-mono-tabular text-[var(--text-muted)]">/concierge</div>
                    <div className="font-display text-sm font-semibold text-[var(--text-primary)]">
                      AI Studio &amp; Moodboard
                    </div>
                    <p className="text-[var(--text-muted)]">
                      Gemini shoot advisor, grounded search &amp; aspect-ratio moodboards
                    </p>
                  </a>
                )}

                <a
                  href={buildFooterHref('/support')}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/support');
                  }}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 hover:border-[var(--accent-primary)] transition-colors space-y-1"
                >
                  <div className="font-mono-tabular text-[var(--text-muted)]">/support</div>
                  <div className="font-display text-sm font-semibold text-[var(--text-primary)]">
                    Support Tickets &amp; Helpdesk
                  </div>
                  <p className="text-[var(--text-muted)]">
                    Track QRIS, custom domain SSL &amp; Drive CDN requests
                  </p>
                </a>

                <a
                  href={buildFooterHref('/api-docs')}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/api-docs');
                  }}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 hover:border-[var(--accent-primary)] transition-colors space-y-1"
                >
                  <div className="font-mono-tabular text-[var(--text-muted)]">/api-docs</div>
                  <div className="font-display text-sm font-semibold text-[var(--text-primary)]">
                    Public REST API v1
                  </div>
                  <p className="text-[var(--text-muted)]">
                    Read-only JSON endpoints &amp; SHA-256 X-API-Key playground
                  </p>
                </a>
              </div>
            </section>
          </>
        )}
      </main>

      <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] py-8">
        <div className="mx-auto max-w-[1360px] px-6 flex flex-col md:flex-row items-center justify-between gap-4 text-xs text-[var(--text-muted)]">
          <div>
            &copy; {new Date().getFullYear()} {brandDisplayName}.{' '}
            {effectiveTenancyMode === 'saas_multi'
              ? 'Multi-Tenant Photography OS'
              : 'Flagship Studio Edition'}
            .
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <a
              href={buildFooterHref('/studios')}
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/studios');
              }}
              className="hover:text-[var(--text-primary)]"
            >
              /studios
            </a>
            <a
              href={buildFooterHref('/packages')}
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/packages');
              }}
              className="hover:text-[var(--text-primary)]"
            >
              /packages
            </a>
            <a
              href={buildFooterHref('/blog')}
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/blog');
              }}
              className="hover:text-[var(--text-primary)]"
            >
              /blog
            </a>
            <a
              href={buildFooterHref('/support')}
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/support');
              }}
              className="hover:text-[var(--text-primary)]"
            >
              /support
            </a>
            <a
              href={buildFooterHref('/api-docs')}
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/api-docs');
              }}
              className="hover:text-[var(--text-primary)]"
            >
              /api-docs
            </a>
            <a
              href={buildFooterHref('/dashboard')}
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/dashboard');
              }}
              className="hover:text-[var(--text-primary)]"
            >
              /dashboard
            </a>
            <a
              href="/sitemap.xml"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-[var(--text-primary)]"
            >
              sitemap.xml
            </a>
            <a
              href="/robots.txt"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-[var(--text-primary)]"
            >
              robots.txt
            </a>
          </div>
        </div>
      </footer>

      <FloatingFaqGemmaWidget
        language={language}
        aiConfig={aiConfig}
        merchantId={domainResolvedMerchant?.id || null}
        onNavigateSupport={() => navigateTo('/support')}
      />

      <BookingCheckoutModal
        isOpen={bookingModalOpen}
        onClose={() => setBookingModalOpen(false)}
        merchants={data.merchants}
        packages={data.packages}
        bookings={data.bookings}
        tenancyMode={effectiveTenancyMode}
        primaryMerchantId={primaryStudio?.id || primaryMerchantId}
        initialMerchantId={bookingMerchantId}
        initialPackageId={bookingPackageId}
        language={language}
        currency={currency}
        user={user}
        environmentPolicy={data.environmentPolicy}
        aiConfig={aiConfig}
        paymentConfigJson={data.platformSettings?.paymentConfigJson}
        onRefreshData={fetchBootstrap}
      />

      <TwoFactorModal
        isOpen={twoFactorModalOpen}
        onClose={() => setTwoFactorModalOpen(false)}
        user={user}
        language={language}
        onUserUpdated={(updated) => setUser(updated)}
      />

      <DemoAccountSimulatorModal
        isOpen={demoSimulatorOpen}
        language={language}
        onClose={() => setDemoSimulatorOpen(false)}
        onLoggedIn={(demoUser) => setUser(demoUser)}
      />
    </div>
  );
}
