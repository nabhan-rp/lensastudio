import React from 'react';
import { AnalyticsIntegrationConfig } from '../types/platform.ts';
import { assertSafeOutboundUrl } from '../lib/runtime-config.ts';

interface AnalyticsInjectorProps {
  analyticsConfigJson?: string;
}

const DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const UMAMI_ID_RE = /^[a-z0-9_-]{8,64}$/i;

function getSafeHttpsAnalyticsScriptUrl(rawUrl: string): string | null {
  try {
    const parsed = assertSafeOutboundUrl(rawUrl, { allowHttp: false });
    if (!parsed.pathname.toLowerCase().endsWith('.js')) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseAnalyticsConfig(raw?: string): AnalyticsIntegrationConfig {
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      enabled: Boolean(parsed.enabled),
      ga4MeasurementId: String(parsed.ga4MeasurementId || '').trim(),
      gtmContainerId: String(parsed.gtmContainerId || '').trim(),
      metaPixelId: String(parsed.metaPixelId || '').trim(),
      plausibleDomain: String(parsed.plausibleDomain || '').trim(),
      plausibleScriptUrl: String(parsed.plausibleScriptUrl || '').trim(),
      umamiWebsiteId: String(parsed.umamiWebsiteId || '').trim(),
      umamiScriptUrl: String(parsed.umamiScriptUrl || '').trim(),
    };
  } catch {
    return {
      enabled: false,
      ga4MeasurementId: '',
      gtmContainerId: '',
      metaPixelId: '',
      plausibleDomain: '',
      plausibleScriptUrl: '',
      umamiWebsiteId: '',
      umamiScriptUrl: '',
    };
  }
}

export const AnalyticsInjector: React.FC<AnalyticsInjectorProps> = ({ analyticsConfigJson }) => {
  React.useEffect(() => {
    const cfg = parseAnalyticsConfig(analyticsConfigJson);
    const addedElements: HTMLElement[] = [];

    if (!cfg.enabled) return;

    // 1. Google Analytics 4 (GA4)
    if (/^G-[A-Z0-9]{4,20}$/i.test(cfg.ga4MeasurementId)) {
      const gaScript = document.createElement('script');
      gaScript.async = true;
      gaScript.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(
        cfg.ga4MeasurementId
      )}`;
      gaScript.dataset.lensaAnalytics = 'ga4';
      document.head.appendChild(gaScript);
      addedElements.push(gaScript);

      const gaInline = document.createElement('script');
      gaInline.dataset.lensaAnalytics = 'ga4-init';
      gaInline.textContent = `window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('js', new Date()); gtag('config', ${JSON.stringify(
        cfg.ga4MeasurementId
      )});`;
      document.head.appendChild(gaInline);
      addedElements.push(gaInline);
    }

    // 2. Google Tag Manager (GTM)
    if (/^GTM-[A-Z0-9]{4,20}$/i.test(cfg.gtmContainerId)) {
      const gtmScript = document.createElement('script');
      gtmScript.async = true;
      gtmScript.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(
        cfg.gtmContainerId
      )}`;
      gtmScript.dataset.lensaAnalytics = 'gtm';
      document.head.appendChild(gtmScript);
      addedElements.push(gtmScript);
    }

    // 3. Meta Pixel (Facebook)
    if (/^\d{8,22}$/.test(cfg.metaPixelId)) {
      const fbScript = document.createElement('script');
      fbScript.async = true;
      fbScript.src = 'https://connect.facebook.net/en_US/fbevents.js';
      fbScript.dataset.lensaAnalytics = 'meta-pixel';
      document.head.appendChild(fbScript);
      addedElements.push(fbScript);
    }

    // 4. Plausible Analytics
    const safePlausibleUrl = getSafeHttpsAnalyticsScriptUrl(
      cfg.plausibleScriptUrl || 'https://plausible.io/js/script.js'
    );
    if (DOMAIN_RE.test(cfg.plausibleDomain) && safePlausibleUrl) {
      const plScript = document.createElement('script');
      plScript.defer = true;
      plScript.setAttribute('data-domain', cfg.plausibleDomain);
      plScript.src = safePlausibleUrl;
      plScript.dataset.lensaAnalytics = 'plausible';
      document.head.appendChild(plScript);
      addedElements.push(plScript);
    }

    // 5. Umami Analytics
    const safeUmamiUrl = getSafeHttpsAnalyticsScriptUrl(cfg.umamiScriptUrl);
    if (UMAMI_ID_RE.test(cfg.umamiWebsiteId) && safeUmamiUrl) {
      const umScript = document.createElement('script');
      umScript.defer = true;
      umScript.setAttribute('data-website-id', cfg.umamiWebsiteId);
      umScript.src = safeUmamiUrl;
      umScript.dataset.lensaAnalytics = 'umami';
      document.head.appendChild(umScript);
      addedElements.push(umScript);
    }

    return () => {
      for (const el of addedElements) {
        el.remove();
      }
    };
  }, [analyticsConfigJson]);

  return null;
};
