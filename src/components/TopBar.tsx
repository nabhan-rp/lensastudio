import React from 'react';
import { AppCurrency, AppLanguage, TenancyMode, ThemeMode, UserProfile } from '../types/platform.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { Monitor, Moon, Sun, ShieldCheck, LogOut, Menu, X, UserCheck } from 'lucide-react';

interface TopBarProps {
  language: AppLanguage;
  onLanguageChange: (lang: AppLanguage) => void;
  currency: AppCurrency;
  onCurrencyChange: (cur: AppCurrency) => void;
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
  tenancyMode: TenancyMode;
  onTenancyModeChange: (mode: TenancyMode) => void;
  currentPath: string;
  previewTenantDomain?: string;
  aiEnabled: boolean;
  demoAuthAvailable: boolean;
  onNavigatePath: (path: string) => void;
  onOpenDemoSimulator: () => void;
  onOpenBooking: () => void;
  user: UserProfile | null;
  isSigningIn: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenTwoFactor: () => void;
  studioBrandName: string;
}

export const TopBar: React.FC<TopBarProps> = ({
  language,
  onLanguageChange,
  currency,
  onCurrencyChange,
  themeMode,
  onThemeModeChange,
  tenancyMode,
  onTenancyModeChange,
  currentPath,
  previewTenantDomain,
  aiEnabled,
  demoAuthAvailable,
  onNavigatePath,
  onOpenDemoSimulator,
  onOpenBooking,
  user,
  isSigningIn,
  onSignIn,
  onSignOut,
  onOpenTwoFactor,
  studioBrandName,
}) => {
  const t = TRANSLATIONS[language];
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  React.useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const buildHref = (path: string) => {
    if (!previewTenantDomain) return path;
    return `${path}?tenant_domain=${encodeURIComponent(previewTenantDomain)}`;
  };

  const isActive = (prefix: string) => {
    if (prefix === '/') return currentPath === '/';
    return currentPath === prefix || currentPath.startsWith(`${prefix}/`);
  };

  const primaryLinks = [
    { path: '/studios', label: t.nav.studios },
    { path: '/portfolio', label: t.nav.portfolio },
    { path: '/packages', label: t.nav.packages },
    { path: '/blog', label: t.nav.blog },
    { path: '/dashboard', label: t.nav.dashboard },
  ];

  const handleLinkClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigatePath(path);
  };

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-4 sm:gap-8 px-4 sm:px-6 py-3 md:py-4">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href={buildHref('/')}
            onClick={(e) => handleLinkClick(e, '/')}
            className="font-display text-lg font-bold tracking-tight text-[var(--text-primary)] whitespace-nowrap shrink-0 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
          >
            {studioBrandName}
          </a>

          {/* Zone 2: 5 Concise Single-Line 1-Slash Clean Route Links */}
          <nav aria-label="Primary" className="hidden md:flex items-center gap-7 text-sm font-medium text-[var(--text-muted)]">
            {primaryLinks.map((item) => (
              <a
                key={item.path}
                href={buildHref(item.path)}
                aria-current={isActive(item.path) ? 'page' : undefined}
                onClick={(e) => handleLinkClick(e, item.path)}
                className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--accent-primary)] ${
                  isActive(item.path)
                    ? 'text-[var(--text-primary)] underline underline-offset-4'
                    : 'hover:text-[var(--text-primary)]'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          {/* Zone 3: 1 Primary Action + Mobile Drawer Toggle */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenBooking}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer min-h-[40px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
            >
              {t.nav.bookNow}
            </button>
            <button
              type="button"
              aria-label="Toggle Menu"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="md:hidden p-2 rounded-lg border border-[var(--border-hairline)] text-[var(--text-primary)] min-h-[40px] min-w-[40px] flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav aria-label="Mobile Navigation" className="md:hidden border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 sm:px-6 py-4 flex flex-col gap-2 text-sm">
            {primaryLinks.map((item) => (
              <a
                key={item.path}
                href={buildHref(item.path)}
                onClick={(e) => handleLinkClick(e, item.path)}
                className={`text-left py-2 ${
                  isActive(item.path)
                    ? 'font-semibold text-[var(--text-primary)]'
                    : 'text-[var(--text-primary)]'
                }`}
              >
                {item.label}
              </a>
            ))}
            {aiEnabled && (
              <a
                href={buildHref('/concierge')}
                onClick={(e) => handleLinkClick(e, '/concierge')}
                className="text-left py-2 text-[var(--text-primary)]"
              >
                AI Concierge &amp; Moodboard
              </a>
            )}
            <a
              href={buildHref('/support')}
              onClick={(e) => handleLinkClick(e, '/support')}
              className="text-left py-2 text-[var(--text-primary)]"
            >
              {t.nav.support}
            </a>
            <a
              href={buildHref('/api-docs')}
              onClick={(e) => handleLinkClick(e, '/api-docs')}
              className="text-left py-2 text-[var(--text-primary)]"
            >
              {t.nav.apiDocs}
            </a>
          </nav>
        )}
      </header>

      {/* Workspace Utility Strip (outside Top Bar Contract) */}
      <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-3 sm:gap-4 px-4 sm:px-6 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {/* Tenancy Switcher */}
            <div className="flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                onClick={() => onTenancyModeChange('saas_multi')}
                className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tenancyMode === 'saas_multi'
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-medium'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t.dashboard.saasMulti}
              </button>
              <button
                type="button"
                onClick={() => onTenancyModeChange('single_merchant')}
                className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tenancyMode === 'single_merchant'
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-medium'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t.dashboard.singleMerchant}
              </button>
            </div>

            {/* Language Switcher */}
            <div className="flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                onClick={() => onLanguageChange('id')}
                className={`px-2 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  language === 'id'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] font-medium'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                ID
              </button>
              <button
                type="button"
                onClick={() => onLanguageChange('en')}
                className={`px-2 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  language === 'en'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] font-medium'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                EN
              </button>
            </div>

            {/* Currency Switcher */}
            <div className="flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                onClick={() => onCurrencyChange('IDR')}
                className={`px-2 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currency === 'IDR'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] font-medium'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                IDR
              </button>
              <button
                type="button"
                onClick={() => onCurrencyChange('USD')}
                className={`px-2 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currency === 'USD'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] font-medium'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                USD
              </button>
            </div>

            {/* Theme Mode Switcher (System / Day / Night) */}
            <div className="flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                onClick={() => onThemeModeChange('system')}
                className={`flex items-center gap-1 px-2 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  themeMode === 'system'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] font-medium'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>System</span>
              </button>
              <button
                type="button"
                onClick={() => onThemeModeChange('day')}
                className={`flex items-center gap-1 px-2 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  themeMode === 'day'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] font-medium'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span>Day</span>
              </button>
              <button
                type="button"
                onClick={() => onThemeModeChange('night')}
                className={`flex items-center gap-1 px-2 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  themeMode === 'night'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] font-medium'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Night</span>
              </button>
            </div>

            {/* Secondary Clean Routes */}
            <div className="hidden lg:flex items-center gap-4 pl-2 border-l border-[var(--border-hairline)] text-[var(--text-muted)]">
              {aiEnabled && (
                <a
                  href={buildHref('/concierge')}
                  onClick={(e) => handleLinkClick(e, '/concierge')}
                  className={`hover:text-[var(--text-primary)] whitespace-nowrap shrink-0 ${
                    isActive('/concierge') ? 'text-[var(--text-primary)] font-semibold' : ''
                  }`}
                >
                  AI Studio
                </a>
              )}
              <a
                href={buildHref('/support')}
                onClick={(e) => handleLinkClick(e, '/support')}
                className={`hover:text-[var(--text-primary)] whitespace-nowrap shrink-0 ${
                  isActive('/support') ? 'text-[var(--text-primary)] font-semibold' : ''
                }`}
              >
                {t.nav.support}
              </a>
              <a
                href={buildHref('/api-docs')}
                onClick={(e) => handleLinkClick(e, '/api-docs')}
                className={`hover:text-[var(--text-primary)] whitespace-nowrap shrink-0 ${
                  isActive('/api-docs') ? 'text-[var(--text-primary)] font-semibold' : ''
                }`}
              >
                {t.nav.apiDocs}
              </a>
            </div>
          </div>

          {/* Auth & Demo Simulator Zone */}
          <div className="flex items-center gap-2.5">
            {demoAuthAvailable && (
              <button
                type="button"
                onClick={onOpenDemoSimulator}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <UserCheck className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                <span>{language === 'id' ? 'Akun Demo' : 'Demo Roles'}</span>
              </button>
            )}

            {user ? (
              <div className="flex items-center gap-2.5">
                <span className="text-[var(--text-muted)] whitespace-nowrap font-mono-tabular">
                  {user.fullName || user.email} · {user.role}
                  {user.role === 'staff' && user.staffDepartment ? `/${user.staffDepartment}` : ''}
                </span>
                <button
                  type="button"
                  onClick={onOpenTwoFactor}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:opacity-80 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{user.twoFactorEnabled ? '2FA On' : 'Enable 2FA'}</span>
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{language === 'id' ? 'Keluar' : 'Sign out'}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onSignIn}
                disabled={isSigningIn}
                className="flex items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-white px-3 py-1.5 text-xs font-medium text-[#1f1f1f] shadow-xs hover:bg-neutral-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>{isSigningIn ? 'Connecting...' : 'Sign in with Google'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
};
