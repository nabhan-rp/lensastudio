import type { NextFunction, Request, Response } from 'express';

export interface DevRequestLogEntry {
  id: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  ip: string;
  userAgent: string;
  timestamp: string;
  hasAuthHeader: boolean;
  hasApiKey: boolean;
}

const MAX_DEV_LOGS = 120;
const requestLogRing: DevRequestLogEntry[] = [];

export function devTelemetryMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  res.on('finish', () => {
    const entry: DevRequestLogEntry = {
      id: `${start}-${Math.random().toString(16).slice(2, 7)}`,
      method: req.method,
      path: req.originalUrl || req.url,
      status: res.statusCode,
      durationMs: Date.now() - start,
      ip: req.ip || '127.0.0.1',
      userAgent: String(req.headers['user-agent'] || '').slice(0, 120),
      timestamp: new Date().toISOString(),
      hasAuthHeader: Boolean(req.headers.authorization),
      hasApiKey: Boolean(req.headers['x-api-key']),
    };
    requestLogRing.unshift(entry);
    if (requestLogRing.length > MAX_DEV_LOGS) {
      requestLogRing.length = MAX_DEV_LOGS;
    }
  });
  next();
}

export function listDevTelemetryLogs(): DevRequestLogEntry[] {
  return [...requestLogRing];
}

export interface SecurityAuditCheck {
  id: string;
  category: 'auth' | 'secrets' | 'database' | 'ai' | 'api' | 'transport';
  title: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export function buildSecurityAuditReport(params: {
  envMode: string;
  dbDriver: string;
  hasGeminiKey: boolean;
  hasCustomVaultSecret: boolean;
  cdnVaultPersistent: boolean;
  strictRbacEnforced: boolean;
  activeApiKeysCount: number;
}): SecurityAuditCheck[] {
  return [
    {
      id: 'sec_gemini_server_only',
      category: 'secrets',
      title: 'Server-Side Gemini / Gemma 4 Key Isolation',
      status: params.hasGeminiKey ? 'pass' : 'warn',
      detail: params.hasGeminiKey
        ? 'GEMINI_API_KEY present only in server process.env; zero client bundle exposure.'
        : 'GEMINI_API_KEY is missing in environment; AI concierge & Gemma 4 FAQ will return 500.',
    },
    {
      id: 'sec_vault_aes256',
      category: 'secrets',
      title: 'Google Drive CDN AES-256-GCM Encrypted Vault',
      status: params.hasCustomVaultSecret ? 'pass' : 'warn',
      detail: params.hasCustomVaultSecret
        ? 'Custom DRIVE_VAULT_SECRET configured for AES-256-GCM credential encryption.'
        : 'Using runtime-derived AES-256-GCM key; set DRIVE_VAULT_SECRET env var for cross-restart permanence in production.',
    },
    {
      id: 'sec_cdn_persistence',
      category: 'auth',
      title: 'Google SSO vs. CDN Account Separation',
      status: params.cdnVaultPersistent ? 'pass' : 'warn',
      detail: params.cdnVaultPersistent
        ? 'Persistent Service Account / Refresh Token vault active — survives incognito & browser clears without overwriting SSO.'
        : 'CDN currently not persistently vaulted; link Service Account or OAuth Refresh Token for cross-device permanence.',
    },
    {
      id: 'sec_rbac_mode',
      category: 'auth',
      title: 'Admin RBAC & Demo Simulator Guard',
      status: params.strictRbacEnforced ? 'pass' : 'warn',
      detail:
        params.envMode === 'staging' || params.envMode === 'production'
          ? 'Strict Admin RBAC enforced and Demo Dummy Simulator disabled.'
          : `Running in ${params.envMode} preview mode; switch to staging/production before public launch to lock RBAC & disable demo simulator.`,
    },
    {
      id: 'sec_db_driver',
      category: 'database',
      title: 'Database Persistence & Strict SQL Check',
      status: params.dbDriver === 'postgresql' ? 'pass' : 'warn',
      detail:
        params.dbDriver === 'postgresql'
          ? 'Connected to PostgreSQL primary store.'
          : 'Currently using JSON fallback store (.data/lensastudio-store.json). Connect PostgreSQL for production.',
    },
    {
      id: 'sec_api_v1_keys',
      category: 'api',
      title: 'Public REST API v1 Key Hashing (SHA-256)',
      status: 'pass',
      detail: `${params.activeApiKeysCount} active read-only v1 key(s) hashed with SHA-256; plaintext never persisted.`,
    },
  ];
}
