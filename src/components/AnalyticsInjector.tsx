import React from 'react';
import { AnalyticsIntegrationConfig } from '../types/platform.ts';

interface AnalyticsInjectorProps {
  analyticsConfigJson?: string;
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
    if (/^G-[A-Z0-9]+$/i.test(cfg.ga4MeasurementId)) {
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
      gaInline.textContent = `window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('js', new Date()); gtag('config', '${cfg.ga4MeasurementId}');`;
      document.head.appendChild(gaInline);
      addedElements.push(gaInline);
    }

    // 2. Google Tag Manager (GTM)
    if (/^GTM-[A-Z0-9]+$/i.test(cfg.gtmContainerId)) {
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
    if (cfg.plausibleDomain && /^https:\/\//i.test(cfg.plausibleScriptUrl || 'https://plausible.io/js/script.js')) {
      const plScript = document.createElement('script');
      plScript.defer = true;
      plScript.setAttribute('data-domain', cfg.plausibleDomain);
      plScript.src = cfg.plausibleScriptUrl || 'https://plausible.io/js/script.js';
      plScript.dataset.lensaAnalytics = 'plausible';
      document.head.appendChild(plScript);
      addedElements.push(plScript);
    }

    // 5. Umami Analytics
    if (cfg.umamiWebsiteId && /^https:\/\//i.test(cfg.umamiScriptUrl)) {
      const umScript = document.createElement('script');
      umScript.defer = true;
      umScript.setAttribute('data-website-id', cfg.umamiWebsiteId);
      umScript.src = cfg.umamiScriptUrl;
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
