import React from 'react';
import { AppLanguage } from '../types/platform.ts';
import { Check, Code2, Copy, KeyRound, Play, Terminal } from 'lucide-react';

interface ApiDocsPageProps {
  language: AppLanguage;
  onNavigate?: (path: string) => void;
}

const ENDPOINTS = [
  {
    id: 'studios',
    method: 'GET',
    path: '/api/v1/studios',
    scope: 'read:studios',
    summaryId: 'Daftar studio aktif, kota, rating, dan metadata outlet.',
    summaryEn: 'List active partner photography studios, cities, and verified ratings.',
  },
  {
    id: 'packages',
    method: 'GET',
    path: '/api/v1/packages',
    scope: 'read:packages',
    summaryId: 'Katalog paket fotografi, durasi sesi, dan harga IDR / USD.',
    summaryEn: 'Catalog of studio packages, session durations, and IDR / USD pricing.',
  },
  {
    id: 'portfolio',
    method: 'GET',
    path: '/api/v1/portfolio',
    scope: 'read:portfolio',
    summaryId: 'Galeri portofolio lengkap dengan telemetri kamera & lensa EXIF.',
    summaryEn: 'Curated portfolio items with camera, lens, aperture, shutter, and ISO telemetry.',
  },
  {
    id: 'blog',
    method: 'GET',
    path: '/api/v1/blog',
    scope: 'read:blog',
    summaryId: 'Artikel jurnal editorial yang sudah terbit.',
    summaryEn: 'Published editorial dispatches and studio news articles.',
  },
];

export const ApiDocsPage: React.FC<ApiDocsPageProps> = ({ language, onNavigate }) => {
  const isId = language === 'id';
  const [selectedEndpoint, setSelectedEndpoint] = React.useState(ENDPOINTS[0]);
  const [apiKeyInput, setApiKeyInput] = React.useState('');
  const [testing, setTesting] = React.useState(false);
  const [testOutput, setTestOutput] = React.useState<string>('');
  const [testStatus, setTestStatus] = React.useState<number | null>(null);
  const [copied, setCopied] = React.useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://lensastudio.id';
  const curlCommand = `curl -sS "${origin}${selectedEndpoint.path}" \\\n  -H "X-API-Key: ${
    apiKeyInput.trim() || 'lns_live_YOUR_API_KEY'
  }"`;

  const handleCopyCurl = () => {
    navigator.clipboard.writeText(curlCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleRunLiveTest = async () => {
    setTesting(true);
    setTestStatus(null);
    try {
      const headers: Record<string, string> = {};
      if (apiKeyInput.trim()) headers['X-API-Key'] = apiKeyInput.trim();
      const res = await fetch(selectedEndpoint.path, { headers });
      setTestStatus(res.status);
      const body = await res.json();
      setTestOutput(JSON.stringify(body, null, 2));
    } catch (err: any) {
      setTestOutput(JSON.stringify({ error: err.message }, null, 2));
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="mx-auto max-w-[1360px] px-6 py-12 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-6">
        <div>
          <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--text-primary)]">
            {isId ? 'Dokumentasi Public REST API v1' : 'Public Read-Only REST API v1'}
          </h1>
          <p className="mt-2 text-sm text-[var(--text-muted)] max-w-2xl">
            {isId
              ? 'Integrasikan direktori studio, paket layanan, portofolio EXIF, dan jurnal editorial LensaStudio ke aplikasi eksternal dengan header X-API-Key.'
              : 'Consume read-only LensaStudio storefronts, packages, EXIF portfolios, and published journal posts via scoped X-API-Key tokens.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <a
            href="/api/v1/openapi.json"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] font-mono-tabular whitespace-nowrap shrink-0"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>OpenAPI 3.0 JSON</span>
          </a>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('/dashboard')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{isId ? 'Kelola API Key di Dasbor' : 'Manage API Keys'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 space-y-3">
          {ENDPOINTS.map((ep) => {
            const active = ep.id === selectedEndpoint.id;
            return (
              <button
                key={ep.id}
                type="button"
                onClick={() => setSelectedEndpoint(ep)}
                className={`w-full text-left rounded-xl border p-4 space-y-1.5 transition-colors cursor-pointer ${
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--bg-surface)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-mono-tabular text-xs">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {ep.method} {ep.path}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">{ep.scope}</span>
                </div>
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  {isId ? ep.summaryId : ep.summaryEn}
                </p>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
            <div className="flex items-center gap-2 font-mono-tabular text-sm font-semibold text-[var(--text-primary)]">
              <Terminal className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {selectedEndpoint.method} {selectedEndpoint.path}
              </span>
            </div>
            <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
              Header: X-API-Key · Scope: {selectedEndpoint.scope}
            </span>
          </div>

          <div className="space-y-2">
            <label className="block text-[var(--text-muted)] font-medium">
              {isId ? 'Tempel Secret API Key (lns_live_...)' : 'Paste Secret API Key (lns_live_...)'}
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                placeholder="lns_live_..."
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
              <button
                type="button"
                onClick={handleRunLiveTest}
                disabled={testing}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{testing ? 'Running...' : isId ? 'Uji Endpoint' : 'Run Request'}</span>
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-[var(--text-muted)]">
              <span>cURL Example</span>
              <button
                type="button"
                onClick={handleCopyCurl}
                className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono-tabular text-[11px] overflow-x-auto">
              {curlCommand}
            </pre>
          </div>

          {testOutput && (
            <div className="space-y-2">
              <div className="flex items-center justify-between font-mono-tabular text-[11px]">
                <span className="text-[var(--text-muted)]">Live Response</span>
                <span
                  className={
                    testStatus && testStatus < 400
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      : 'text-red-600 dark:text-red-400 font-semibold'
                  }
                >
                  HTTP {testStatus}
                </span>
              </div>
              <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono-tabular text-[11px]">
                {testOutput}
              </pre>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
