import type {
  ActiveDbEngine,
  ActiveStorageEngine,
  ConfigSourceType,
} from './runtime-config.ts';
import type { AppEnvironmentMode, EnvironmentPolicy } from '../types/platform.ts';

export const VALID_ENV_MODES: AppEnvironmentMode[] = [
  'demo',
  'development',
  'staging',
  'production',
];

export function normalizeAppEnv(raw?: string | null): AppEnvironmentMode {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'prod' || val === 'production') return 'production';
  if (val === 'stage' || val === 'staging' || val === 'stagging') return 'staging';
  if (val === 'dev' || val === 'development') return 'development';
  if (val === 'demo') return 'demo';
  return process.env.NODE_ENV === 'production' ? 'production' : 'demo';
}

export function getBootAppEnv(): AppEnvironmentMode {
  if (process.env.APP_ENV) {
    return normalizeAppEnv(process.env.APP_ENV);
  }
  return process.env.NODE_ENV === 'production' ? 'production' : 'demo';
}

export function isAppEnvLocked(): boolean {
  return String(process.env.LOCK_APP_ENV || '').toLowerCase() === 'true';
}

export function resolveEnvironmentPolicy(
  persistedMode?: string | null,
  dbDriverActive: ActiveDbEngine = 'postgresql',
  storageDriverActive?: ActiveStorageEngine,
  configSource?: ConfigSourceType
): EnvironmentPolicy {
  const bootEnv = getBootAppEnv();
  const envLocked = isAppEnvLocked();

  const mode: AppEnvironmentMode = envLocked
    ? bootEnv
    : persistedMode
      ? normalizeAppEnv(persistedMode)
      : bootEnv;

  switch (mode) {
    case 'production':
      return {
        mode,
        bootEnv,
        envLocked,
        paymentGatewayMode: 'live',
        allowPaymentSimulation: false,
        allowDbFallback: false,
        requireStrictSql: true,
        autoSeedDemoData: false,
        enforceStrictAdminRbac: true,
        exposeVerboseErrors: false,
        dbDriverActive,
        storageDriverActive,
        configSource,
      };
    case 'staging':
      return {
        mode,
        bootEnv,
        envLocked,
        paymentGatewayMode: 'sandbox',
        allowPaymentSimulation: false,
        allowDbFallback: true,
        requireStrictSql: false,
        autoSeedDemoData: true,
        enforceStrictAdminRbac: true,
        exposeVerboseErrors: false,
        dbDriverActive,
        storageDriverActive,
        configSource,
      };
    case 'development':
      return {
        mode,
        bootEnv,
        envLocked,
        paymentGatewayMode: 'sandbox',
        allowPaymentSimulation: true,
        allowDbFallback: true,
        requireStrictSql: false,
        autoSeedDemoData: true,
        enforceStrictAdminRbac: false,
        exposeVerboseErrors: true,
        dbDriverActive,
        storageDriverActive,
        configSource,
      };
    case 'demo':
    default:
      return {
        mode: 'demo',
        bootEnv,
        envLocked,
        paymentGatewayMode: 'sandbox',
        allowPaymentSimulation: true,
        allowDbFallback: true,
        requireStrictSql: false,
        autoSeedDemoData: true,
        enforceStrictAdminRbac: false,
        exposeVerboseErrors: true,
        dbDriverActive,
        storageDriverActive,
        configSource,
      };
  }
}
