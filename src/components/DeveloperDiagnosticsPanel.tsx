import React from 'react';
import { AppLanguage, CdnVaultPublicStatus } from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import { Activity, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';

interface SecurityCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

interface TelemetryLogItem {
  id: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  ip: string;
  timestamp: string;
}

interface DiagnosticsPayload {
  mode: string;
  nodeVersion: string;
  uptimeSeconds: number;
  memoryUsageMb: number;
  cdnVault: CdnVaultPublicStatus;
  securityChecks: SecurityCheckItem[];
  requestLogs: TelemetryLogItem[];
}

export const DeveloperDiagnosticsPanel: React.FC<{ language: AppLanguage }> = ({ language }) => {
  const isId = language === 'id';
  const [diag, setDiag] = React.useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [filterText, setFilterText] = React.useState('');

  const loadDiagnostics = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in required for Developer Mode diagnostics.');
      const res = await fetch('/api/dev/diagnostics', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data, errorMessage } = await safeParseJsonResponse<DiagnosticsPayload>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Failed to load diagnostics');
      setDiag(data);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadDiagnostics();
  }, [loadDiagnostics]);

  const filteredLogs = React.useMemo(() => {
    if (!diag) return [];
    if (!filterText.trim()) return diag.requestLogs;
    const q = filterText.toLowerCase();
    return diag.requestLogs.filter(
      (l) => l.path.toLowerCase().includes(q) || l.method.toLowerCase().includes(q)
    );
  }, [diag, filterText]);

  return (
    <div className="space-y-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-display text-base font-semibold text-[var(--text-primary)]">
            <Activity className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>
              {isId
                ? 'Inspektor Telemetri & Audit Keamanan (Mode Developer)'
                : 'Developer Mode Telemetry & Security Inspector'}
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            {isId
              ? 'Aktif hanya saat APP_ENV = development. Menyajikan pemeriksaan enkripsi vault, RBAC, dan ring-buffer HTTP.'
              : 'Available strictly when APP_ENV = development. Inspects vault encryption, strict RBAC, and live HTTP telemetry.'}
          </p>
        </div>

        <button
          type="button"
          onClick={loadDiagnostics}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{isId ? 'Muat Ulang' : 'Refresh'}</span>
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-amber-800 dark:text-amber-300">
          {error}
        </div>
      )}

      {diag && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 font-mono-tabular">
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Node Runtime</div>
              <div className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                {diag.nodeVersion}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Process Uptime</div>
              <div className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                {diag.uptimeSeconds}s
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">RSS Memory</div>
              <div className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                {diag.memoryUsageMb} MB
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Drive CDN Vault</div>
              <div className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                {diag.cdnVault.linked ? diag.cdnVault.authMode : 'unlinked'}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              {isId ? 'Matriks Audit Keamanan Server' : 'Server Security Audit Matrix'}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {diag.securityChecks.map((check) => (
                <div
                  key={check.id}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 font-mono-tabular">
                    <span className="font-semibold text-[var(--text-primary)]">{check.label}</span>
                    <span
                      className={`inline-flex items-center gap-1 font-semibold uppercase ${
                        check.status === 'pass'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : check.status === 'warn'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {check.status === 'pass' ? (
                        <ShieldCheck className="w-3.5 h-3.5" />
                      ) : (
                        <ShieldAlert className="w-3.5 h-3.5" />
                      )}
                      <span>{check.status}</span>
                    </span>
                  </div>
                  <p className="text-[var(--text-muted)]">{check.detail}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--border-hairline)]">
              <h3 className="font-display text-sm font-semibold">
                {isId ? 'Log Request HTTP Terbaru (Ring Buffer)' : 'Live HTTP Telemetry Ring Buffer'}
              </h3>
              <input
                type="text"
                placeholder="Filter /api/..."
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                className="w-48 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular"
              />
            </div>
            <div className="max-h-72 overflow-y-auto">
              <table className="w-full text-left font-mono-tabular text-[11px]">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                  <tr>
                    <th className="px-4 py-2">Method</th>
                    <th className="px-4 py-2">Path</th>
                    <th className="px-4 py-2">Status</th>
                    <th className="px-4 py-2 text-right">Duration</th>
                    <th className="px-4 py-2 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {filteredLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-2 font-semibold">{log.method}</td>
                      <td className="px-4 py-2">{log.path}</td>
                      <td
                        className={`px-4 py-2 font-semibold ${
                          log.status >= 500
                            ? 'text-red-600'
                            : log.status >= 400
                              ? 'text-amber-600'
                              : 'text-emerald-600'
                        }`}
                      >
                        {log.status}
                      </td>
                      <td className="px-4 py-2 text-right">{log.durationMs} ms</td>
                      <td className="px-4 py-2 text-right text-[var(--text-muted)]">
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
