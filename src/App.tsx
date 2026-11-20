/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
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
  getFirebaseIdToken,
  initFirebaseAuth,
  signInWithGoogleSSO,
  signOutGoogle,
} from './lib/firebase.ts';
import { TopBar } from './components/TopBar.tsx';
import { PortfolioGallery, ResilientPhoto } from './components/PortfolioLightbox.tsx';
import { BookingCheckoutModal } from './components/BookingCheckoutModal.tsx';
import { AiConciergeAndMoodboard } from './components/AiConciergeAndMoodboard.tsx';
import { BlogAndNewsSection } from './components/BlogAndNewsSection.tsx';
import { DashboardWorkspace } from './components/DashboardWorkspace.tsx';
import { TwoFactorModal } from './components/TwoFactorModal.tsx';
import { MapPin, Star, ArrowUpRight, Check, Globe, X } from 'lucide-react';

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

  const [activeSection, setActiveSection] = React.useState<'storefront' | 'dashboard'>('storefront');
  const [bookingModalOpen, setBookingModalOpen] = React.useState(false);
  const [bookingMerchantId, setBookingMerchantId] = React.useState<number | null>(null);
  const [bookingPackageId, setBookingPackageId] = React.useState<number | null>(null);

  const [user, setUser] = React.useState<UserProfile | null>(null);
  const [isSigningIn, setIsSigningIn] = React.useState(false);
  const [twoFactorModalOpen, setTwoFactorModalOpen] = React.useState(false);
  const [previewTenantDomain, setPreviewTenantDomain] = React.useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('tenant_domain') || '';
    } catch {
      return '';
    }
  });

  const fetchBootstrap = React.useCallback(async (overridePreviewDomain?: string) => {
    try {
      const domainParam =
        overridePreviewDomain !== undefined ? overridePreviewDomain : previewTenantDomain;
      const url = domainParam
        ? `/api/bootstrap?tenant_domain=${encodeURIComponent(domainParam)}`
        : '/api/bootstrap';
      const res = await fetch(url);
      const payload = (await res.json()) as BootstrapPayload & { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Failed to load studio data');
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
  }, [previewTenantDomain]);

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
        setUser(null);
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
          const json = await res.json();
          setUser(json.user);
        }
      } catch {
        // Keep UI interactive even if session sync fails
      }
    });
    return () => unsubscribe();
  }, []);

  const handleSignIn = async () => {
    setIsSigningIn(true);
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
        const json = await res.json();
        setUser(json.user);
      }
    } catch (err) {
      console.error('Google sign in error:', err);
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutGoogle();
    setUser(null);
  };

  const handleNavigateSection = (sec: 'storefront' | 'dashboard', anchor?: string) => {
    setActiveSection(sec);
    if (sec === 'storefront' && anchor) {
      setTimeout(() => {
        document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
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
      setActiveSection('storefront');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      <TopBar
        language={language}
        onLanguageChange={setLanguage}
        currency={currency}
        onCurrencyChange={setCurrency}
        themeMode={themeMode}
        onThemeModeChange={setThemeMode}
        tenancyMode={tenancyMode}
        onTenancyModeChange={handleTenancyChange}
        activeSection={activeSection}
        onNavigateSection={handleNavigateSection}
        onOpenBooking={() => openBooking()}
        user={user}
        isSigningIn={isSigningIn}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onOpenTwoFactor={() => setTwoFactorModalOpen(true)}
        studioBrandName={brandDisplayName}
      />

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
        {activeSection === 'dashboard' ? (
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
            tenantDomains={data.tenantDomains}
            domainErrorLogs={data.domainErrorLogs}
            kycSubmissions={data.kycSubmissions}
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
        ) : (
          <>
            {/* Editorial Split Hero */}
            <section className="mx-auto max-w-[1360px] px-6 pt-12 pb-16 border-b border-[var(--border-hairline)]">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
                <div className="lg:col-span-6 flex flex-col justify-between py-2">
                  <div>
                    <p className="text-xs font-medium text-[var(--text-muted)]">
                      {effectiveTenancyMode === 'single_merchant' ? t.hero.eyebrowSingle : t.hero.eyebrowMulti}
                    </p>
                    <h1 className="mt-4 font-editorial text-4xl sm:text-5xl lg:text-[3.5rem] font-semibold leading-[1.08] tracking-tight text-[var(--text-primary)]">
                      {effectiveTenancyMode === 'single_merchant'
                        ? t.hero.headlineSingle
                        : t.hero.headlineMulti}
                    </h1>
                    <p className="mt-5 text-base text-[var(--text-muted)] leading-relaxed max-w-xl">
                      {effectiveTenancyMode === 'single_merchant' ? t.hero.leadSingle : t.hero.leadMulti}
                    </p>
                  </div>

                  <div className="mt-8 flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={() => openBooking(effectiveTenancyMode === 'single_merchant' ? primaryStudio?.id : undefined)}
                      className="px-6 py-3 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-sm font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      {t.hero.primaryCta}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNavigateSection('storefront', 'portfolio')}
                      className="px-6 py-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                    >
                      {t.hero.secondaryCta}
                    </button>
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
                    {effectiveTenancyMode === 'single_merchant' ? '1 Flagship' : `${data.merchants.length} Studios`}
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

            {/* Curated Studios Section (Multi-Merchant Directory or Single Studio Spotlight) */}
            <section
              id="studios"
              className="mx-auto max-w-[1360px] px-6 py-16 border-b border-[var(--border-hairline)]"
            >
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
                <div>
                  <h2 className="font-editorial text-3xl font-semibold text-[var(--text-primary)]">
                    {effectiveTenancyMode === 'single_merchant'
                      ? primaryStudio?.studioName || 'LensaStudio Flagship'
                      : language === 'id'
                        ? 'Studio Fotografi Terkurasi'
                        : 'Curated Partner Studios'}
                  </h2>
                  <p className="mt-1.5 text-sm text-[var(--text-muted)]">
                    {effectiveTenancyMode === 'single_merchant'
                      ? primaryStudio?.tagline || t.hero.leadSingle
                      : language === 'id'
                        ? 'Arsitektur multi-tenant terisolasi — pilih studio untuk menyaring portofolio & paket.'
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

              {(effectiveTenancyMode === 'single_merchant' ? (primaryStudio ? [primaryStudio] : []) : data.merchants).length === 0 ? (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
                  {language === 'id'
                    ? 'Data studio demo disembunyikan pada mode Production. Tambahkan studio nyata melalui SQL atau alihkan mode lingkungan di Dashboard Admin.'
                    : 'Demo seed studios are hidden in Production mode. Provision live studios in PostgreSQL or switch environment mode in Admin Console.'}
                </div>
              ) : null}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {(effectiveTenancyMode === 'single_merchant' ? (primaryStudio ? [primaryStudio] : []) : data.merchants).map((studio) => {
                  const isFiltered = selectedMerchantFilter === studio.id;
                  return (
                    <article
                      key={studio.id}
                      className={`studio-card-frame rounded-xl border bg-[var(--bg-surface)] overflow-hidden flex flex-col justify-between transition-colors ${
                        isFiltered
                          ? 'border-[var(--accent-primary)]'
                          : 'border-[var(--border-hairline)]'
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
                          <h3 className="mt-1.5 font-display text-lg font-semibold text-[var(--text-primary)]">
                            {studio.studioName}
                          </h3>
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
                              onClick={() =>
                                setSelectedMerchantFilter(isFiltered ? 'all' : studio.id)
                              }
                              className="px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] text-xs hover:bg-[var(--bg-subtle)] cursor-pointer"
                            >
                              {isFiltered ? 'All' : 'Filter'}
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
            </section>

            {/* Portfolio Gallery + Lightbox */}
            <PortfolioGallery
              items={scopedPortfolio}
              merchants={data.merchants}
              language={language}
              onBookMerchant={(mid) => openBooking(mid)}
            />

            {/* Packages & Transparent Pricing */}
            <section
              id="packages"
              className="mx-auto max-w-[1360px] px-6 py-16 border-b border-[var(--border-hairline)]"
            >
              <div className="mb-10">
                <h2 className="font-editorial text-3xl font-semibold text-[var(--text-primary)]">
                  {t.sections.packagesTitle}
                </h2>
                <p className="mt-2 text-sm text-[var(--text-muted)] max-w-2xl">
                  {t.sections.packagesSub}
                </p>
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
                        <h3 className="mt-2 font-display text-lg font-semibold text-[var(--text-primary)]">
                          {pkg.title}
                        </h3>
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

            {/* Verified Client Reviews (Adjacent to Packages/Studios) */}
            <section className="mx-auto max-w-[1360px] px-6 py-16 border-b border-[var(--border-hairline)]">
              <h2 className="font-editorial text-3xl font-semibold text-[var(--text-primary)] mb-8">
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

            {/* Editorial Blog, Studio News & Configurable 3-Mode Comments */}
            <BlogAndNewsSection
              language={language}
              posts={data.blogPosts || []}
              comments={data.blogComments || []}
              merchants={data.merchants}
              platformSettings={data.platformSettings}
              user={user}
              scopedMerchantId={
                domainResolvedMerchant
                  ? domainResolvedMerchant.id
                  : selectedMerchantFilter
              }
              onRefreshData={() => fetchBootstrap()}
              onSignIn={handleSignIn}
            />

            {/* AI Concierge, Aspect Ratio Moodboard Studio & FAQ */}
            <AiConciergeAndMoodboard language={language} />
          </>
        )}
      </main>

      <footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] py-8">
        <div className="mx-auto max-w-[1360px] px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[var(--text-muted)]">
          <div>
            &copy; {new Date().getFullYear()} {brandDisplayName}. {effectiveTenancyMode === 'saas_multi' ? 'Multi-Tenant Photography OS' : 'Flagship Studio Edition'}.
          </div>
          <div className="flex items-center gap-6">
            <a href="/sitemap.xml" target="_blank" rel="noopener noreferrer" className="hover:text-[var(--text-primary)]">
              sitemap.xml
            </a>
            <a href="/robots.txt" target="_blank" rel="noopener noreferrer" className="hover:text-[var(--text-primary)]">
              robots.txt
            </a>
            <button
              type="button"
              onClick={() => handleNavigateSection('dashboard')}
              className="hover:text-[var(--text-primary)] cursor-pointer"
            >
              {t.nav.dashboard}
            </button>
          </div>
        </div>
      </footer>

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
        onRefreshData={fetchBootstrap}
      />

      <TwoFactorModal
        isOpen={twoFactorModalOpen}
        onClose={() => setTwoFactorModalOpen(false)}
        user={user}
        language={language}
        onUserUpdated={(updated) => setUser(updated)}
      />
    </div>
  );
}
