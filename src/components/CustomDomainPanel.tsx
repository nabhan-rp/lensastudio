import React from 'react';
import {
  AppLanguage,
  DomainDiagnosticsSnapshot,
  DomainErrorLog,
  Merchant,
  TenantDomain,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';

interface CustomDomainPanelProps {
  language: AppLanguage;
  merchants: Merchant[];
  domains: TenantDomain[];
  errorLogs: DomainErrorLog[];
  onPreviewTenantDomain: (domain: string) => void;
  onRefreshData: () => Promise<void>;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

export const CustomDomainPanel: React.FC<CustomDomainPanelProps> = ({
  language,
  merchants,
  domains,
  errorLogs,
  onPreviewTenantDomain,
  onRefreshData,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [newDomain, setNewDomain] = React.useState('');
  const [selectedMerchantId, setSelectedMerchantId] = React.useState<number>(merchants[0]?.id || 1);
  const [verificationMethod, setVerificationMethod] = React.useState<'cname_txt' | 'a_record_txt'>(
    'cname_txt'
  );
  const [adding, setAdding] = React.useState(false);
  const [checkingId, setCheckingId] = React.useState<number | null>(null);
  const [expandedSnapshotId, setExpandedSnapshotId] = React.useState<number | null>(
    domains[0]?.id || null
  );
  const [proxyModal, setProxyModal] = React.useState<{
    domain: string;
    nginxConfig: string;
    caddyConfig: string;
  } | null>(null);
  const [proxyTab, setProxyTab] = React.useState<'caddy' | 'nginx'>('caddy');

  React.useEffect(() => {
    if (merchants.length > 0 && !merchants.some((m) => m.id === selectedMerchantId)) {
      setSelectedMerchantId(merchants[0].id);
    }
  }, [merchants, selectedMerchantId]);

  const requireToken = async (): Promise<string> => {
    const token = await getFirebaseIdToken();
    if (!token) {
      throw new Error(
        language === 'id'
          ? 'Login Google SSO sebagai Admin, Merchant, atau Staff Tech Support diperlukan.'
          : 'Google SSO sign-in as Admin, Merchant, or Tech Support Staff is required.'
      );
    }
    return token;
  };

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdding(true);
    try {
      const token = await requireToken();
      const res = await fetch('/api/domains', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          domain: newDomain,
          merchantId: selectedMerchantId,
          verificationMethod,
          isPrimary: true,
        }),
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to register custom domain');
      setNewDomain('');
      setExpandedSnapshotId(json.domain?.id || null);
      onNotifyOk(
        language === 'id'
          ? `Domain ${json.domain?.domain} didaftarkan. Tambahkan CNAME/A & TXT lalu jalankan Cek DNS.`
          : `Domain ${json.domain?.domain} registered. Add DNS records then run Live Checker.`
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setAdding(false);
    }
  };

  const handleRunDiagnostics = async (domain: TenantDomain) => {
    setCheckingId(domain.id);
    try {
      const token = await requireToken();
      const res = await fetch(`/api/domains/${domain.id}/verify`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'DNS/SSL diagnostics failed');
      setExpandedSnapshotId(domain.id);
      onNotifyOk(
        `Diagnostics complete for ${domain.domain}: DNS=${json.domain?.dnsStatus}, SSL=${json.domain?.sslStatus} (${json.newErrors?.length || 0} log entries).`
      );
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    } finally {
      setCheckingId(null);
    }
  };

  const handleOpenProxyConfig = async (domain: TenantDomain) => {
    try {
      const token = await requireToken();
      const res = await fetch(`/api/domains/${domain.id}/proxy-config`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to generate proxy config');
      setProxyModal(json);
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const handleDeleteDomain = async (domain: TenantDomain) => {
    try {
      const token = await requireToken();
      const res = await fetch(`/api/domains/${domain.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const { data: json, errorMessage } = await safeParseJsonResponse<any>(res);
      if (!res.ok || !json) throw new Error(errorMessage || 'Failed to delete domain');
      onNotifyOk(`Removed custom domain ${domain.domain}`);
      await onRefreshData();
    } catch (err: any) {
      onNotifyErr(err.message);
    }
  };

  const parseSnapshot = (raw: string): DomainDiagnosticsSnapshot | null => {
    try {
      const parsed = JSON.parse(raw || '{}');
      if (!parsed || typeof parsed !== 'object') return null;
      return {
        aRecords: Array.isArray(parsed.aRecords) ? parsed.aRecords : [],
        aaaaRecords: Array.isArray(parsed.aaaaRecords) ? parsed.aaaaRecords : [],
        cnameRecords: Array.isArray(parsed.cnameRecords) ? parsed.cnameRecords : [],
        txtRecords: Array.isArray(parsed.txtRecords) ? parsed.txtRecords : [],
        cnameMatched: Boolean(parsed.cnameMatched),
        txtMatched: Boolean(parsed.txtMatched),
        aMatched: Boolean(parsed.aMatched),
        tlsProtocol: parsed.tlsProtocol,
        tlsAuthorized: Boolean(parsed.tlsAuthorized),
        tlsIssuer: parsed.tlsIssuer,
        tlsSubjectCN: parsed.tlsSubjectCN,
        tlsValidTo: parsed.tlsValidTo,
        tlsDaysRemaining: parsed.tlsDaysRemaining,
        propagation: Array.isArray(parsed.propagation) ? parsed.propagation : [],
      };
    } catch {
      return null;
    }
  };

  const downloadTextFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const statusTone = (status: string) => {
    if (status === 'verified' || status === 'active' || status === 'propagated') {
      return 'text-emerald-600 dark:text-emerald-400';
    }
    if (status === 'misconfigured' || status === 'expiring_soon' || status === 'mismatch') {
      return 'text-amber-600 dark:text-amber-400';
    }
    if (status === 'failed' || status === 'error') {
      return 'text-red-600 dark:text-red-400';
    }
    return 'text-[var(--text-muted)]';
  };

  return (
    <div className="space-y-6 text-xs">
      {/* Add Custom Domain Form */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-base font-semibold text-[var(--text-primary)]">
              <Globe className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {language === 'id'
                  ? 'SaaS Multi-Tenant Custom Domains, DNS, SSL & Reverse Proxy'
                  : 'SaaS Multi-Tenant Custom Domains, DNS, SSL & Reverse Proxy'}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              {language === 'id'
                ? 'Hubungkan domain khusus per cabang/merchant dengan pemeriksaan DNS (A/AAAA/CNAME/TXT), inspeksi sertifikat TLS SNI, propagasi 3 resolver global, log error terperinci, dan exporter Nginx/Caddy.'
                : 'Bind white-label hostnames per tenant branch with real DNS lookups, TLS SNI handshake inspection, 3-resolver DoH propagation checks, error diagnostics, and Nginx/Caddy exporters.'}
            </p>
          </div>
          <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            Caddy On-Demand Check: <code>/api/domains/resolve</code>
          </div>
        </div>

        <form onSubmit={handleAddDomain} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4">
            <label className="block text-[var(--text-muted)] mb-1">
              {language === 'id' ? 'Hostname Domain Kustom' : 'Custom Hostname'}
            </label>
            <input
              type="text"
              required
              placeholder="booking.atelieranda.id"
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-[var(--text-muted)] mb-1">
              {language === 'id' ? 'Merchant / Cabang Target' : 'Target Tenant Merchant'}
            </label>
            <select
              value={selectedMerchantId}
              onChange={(e) => setSelectedMerchantId(Number(e.target.value))}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.studioName} ({m.city})
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <label className="block text-[var(--text-muted)] mb-1">
              {language === 'id' ? 'Metode Verifikasi DNS' : 'DNS Verification Method'}
            </label>
            <select
              value={verificationMethod}
              onChange={(e) =>
                setVerificationMethod(e.target.value as 'cname_txt' | 'a_record_txt')
              }
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="cname_txt">CNAME + TXT Challenge (Subdomain)</option>
              <option value="a_record_txt">Apex A Record + TXT Challenge</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={adding}
              className="w-full py-2.5 px-4 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
            >
              {adding ? 'Adding...' : language === 'id' ? '+ Tambah Domain' : '+ Add Domain'}
            </button>
          </div>
        </form>
      </div>

      {/* Domain Registry & Live Diagnostics */}
      <div className="space-y-4">
        {domains.map((dom) => {
          const merchant = merchants.find((m) => m.id === dom.merchantId);
          const snapshot = parseSnapshot(dom.propagationJson);
          const isExpanded = expandedSnapshotId === dom.id;

          return (
            <div
              key={dom.id}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden"
            >
              <div className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {dom.domain}
                    </span>
                    <span className="text-[var(--text-muted)]">·</span>
                    <span className="text-[var(--text-muted)]">
                      {merchant?.studioName || `Merchant #${dom.merchantId}`}
                    </span>
                    <span className="text-[var(--text-muted)]">·</span>
                    <span className={`font-semibold uppercase ${statusTone(dom.dnsStatus)}`}>
                      DNS: {dom.dnsStatus}
                    </span>
                    <span className="text-[var(--text-muted)]">·</span>
                    <span className={`font-semibold uppercase ${statusTone(dom.sslStatus)}`}>
                      SSL: {dom.sslStatus}
                    </span>
                  </div>
                  <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    Target: <strong>{dom.expectedTarget}</strong> · TXT Host:{' '}
                    <code>_lensastudio-verify.{dom.domain}</code> · Value:{' '}
                    <code>{dom.verificationToken}</code>
                  </div>
                  {dom.sslIssuer && (
                    <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                      TLS Issuer: {dom.sslIssuer} · Valid Until:{' '}
                      {dom.sslExpiresAt ? new Date(dom.sslExpiresAt).toLocaleDateString() : '—'}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleRunDiagnostics(dom)}
                    disabled={checkingId === dom.id}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${checkingId === dom.id ? 'animate-spin' : ''}`}
                    />
                    <span>
                      {checkingId === dom.id
                        ? 'Checking DNS & TLS...'
                        : language === 'id'
                          ? 'Cek DNS & SSL Live'
                          : 'Run Live Checker'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setExpandedSnapshotId(isExpanded ? null : dom.id)}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    {isExpanded ? 'Hide Details' : 'Propagation'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleOpenProxyConfig(dom)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <Server className="w-3.5 h-3.5" />
                    <span>Nginx / Caddy</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onPreviewTenantDomain(dom.domain)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Preview Tenant</span>
                  </button>

                  <button
                    type="button"
                    aria-label="Delete domain"
                    onClick={() => handleDeleteDomain(dom)}
                    className="p-1.5 rounded-lg border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Expanded DNS, TLS & 3-Resolver Propagation Inspection */}
              {isExpanded && snapshot && (
                <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 font-mono-tabular">
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">CNAME Records</div>
                      <div className="mt-1 font-medium text-[var(--text-primary)]">
                        {(snapshot.cnameRecords || []).length ? (snapshot.cnameRecords || []).join(', ') : 'None found'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">A / AAAA Records</div>
                      <div className="mt-1 font-medium text-[var(--text-primary)]">
                        {[...(snapshot.aRecords || []), ...(snapshot.aaaaRecords || [])].join(', ') || 'None found'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">TXT Challenge</div>
                      <div className={`mt-1 font-semibold ${snapshot.txtMatched ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                        {snapshot.txtMatched ? 'OWNERSHIP VERIFIED' : 'TOKEN NOT DETECTED'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-muted)]">TLS Handshake</div>
                      <div className="mt-1 font-medium text-[var(--text-primary)]">
                        {snapshot.tlsAuthorized
                          ? `${snapshot.tlsProtocol || 'TLSv1.3'} · ${snapshot.tlsDaysRemaining || 0}d remaining`
                          : 'Unverified / No Port 443 Cert'}
                      </div>
                    </div>
                  </div>

                  {/* Global DoH Propagation Matrix */}
                  <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                    <table className="w-full text-left font-mono-tabular">
                      <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                        <tr>
                          <th className="px-4 py-2.5">Global DNS Resolver</th>
                          <th className="px-4 py-2.5">Resolver IP</th>
                          <th className="px-4 py-2.5">Propagation Status</th>
                          <th className="px-4 py-2.5">Resolved Answers</th>
                          <th className="px-4 py-2.5 text-right">Latency</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-hairline)]">
                        {(snapshot.propagation || []).map((res) => (
                          <tr key={res.resolverIp}>
                            <td className="px-4 py-2.5 font-sans font-medium">{res.resolverName}</td>
                            <td className="px-4 py-2.5">{res.resolverIp}</td>
                            <td className={`px-4 py-2.5 font-semibold uppercase ${statusTone(res.status)}`}>
                              <span className="inline-flex items-center gap-1">
                                {res.status === 'propagated' ? (
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                ) : (
                                  <AlertCircle className="w-3.5 h-3.5" />
                                )}
                                {res.status}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-[var(--text-muted)]">
                              {Array.isArray(res.answers) && res.answers.length ? res.answers.join(', ') : res.error || '—'}
                            </td>
                            <td className="px-4 py-2.5 text-right">{res.latencyMs} ms</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Persistent Domain Error & Diagnostic Logs */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
          <div className="flex items-center gap-2 font-display text-sm font-semibold">
            <ShieldCheck className="w-4 h-4 text-[var(--accent-primary)]" />
            <span>Domain DNS, SSL & Propagation Error Log</span>
          </div>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            {errorLogs.length} events
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-[var(--bg-subtle)] text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
              <tr>
                <th className="px-4 py-2.5">Domain</th>
                <th className="px-4 py-2.5">Stage / Code</th>
                <th className="px-4 py-2.5">Diagnostic Detail & Fix Hint</th>
                <th className="px-4 py-2.5 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {errorLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-4 text-[var(--text-muted)]">
                    No domain configuration errors logged.
                  </td>
                </tr>
              ) : (
                errorLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-3 font-mono-tabular font-medium whitespace-nowrap">
                      {log.domain}
                    </td>
                    <td className="px-4 py-3 font-mono-tabular whitespace-nowrap">
                      <span
                        className={
                          log.severity === 'error'
                            ? 'text-red-600 dark:text-red-400 font-semibold'
                            : 'text-amber-600 dark:text-amber-400 font-semibold'
                        }
                      >
                        {log.severity.toUpperCase()} · {log.errorCode}
                      </span>
                      <div className="text-[11px] text-[var(--text-muted)]">{log.checkStage}</div>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <div className="text-[var(--text-primary)]">{log.message}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        Fix: {log.remediationHint}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tabular text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Nginx / Caddy Configuration Exporter Modal */}
      {proxyModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-3xl rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-hairline)]">
              <div className="font-display text-sm font-semibold">
                Reverse Proxy & Auto-SSL Config — <span className="font-mono-tabular">{proxyModal.domain}</span>
              </div>
              <button
                type="button"
                onClick={() => setProxyModal(null)}
                className="p-1.5 rounded-lg border border-[var(--border-hairline)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setProxyTab('caddy')}
                    className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
                      proxyTab === 'caddy'
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                        : 'border-[var(--border-hairline)]'
                    }`}
                  >
                    Caddyfile (Auto TLS)
                  </button>
                  <button
                    type="button"
                    onClick={() => setProxyTab('nginx')}
                    className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
                      proxyTab === 'nginx'
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                        : 'border-[var(--border-hairline)]'
                    }`}
                  >
                    Nginx + Certbot vhost
                  </button>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const code =
                        proxyTab === 'caddy' ? proxyModal.caddyConfig : proxyModal.nginxConfig;
                      navigator.clipboard.writeText(code);
                      onNotifyOk('Proxy configuration copied to clipboard.');
                    }}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        proxyTab === 'caddy'
                          ? `${proxyModal.domain}.Caddyfile`
                          : `${proxyModal.domain}.nginx.conf`,
                        proxyTab === 'caddy' ? proxyModal.caddyConfig : proxyModal.nginxConfig
                      )
                    }
                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </button>
                </div>
              </div>

              <pre className="max-h-96 overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 font-mono-tabular text-[11px] leading-relaxed">
                {proxyTab === 'caddy' ? proxyModal.caddyConfig : proxyModal.nginxConfig}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
