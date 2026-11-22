import React from 'react';
import { AppLanguage, UserProfile, UserRole } from '../types/platform.ts';
import { setDemoSession } from '../lib/firebase.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import { UserCheck, X } from 'lucide-react';

interface DemoPreset {
  key: string;
  uid: string;
  email: string;
  fullName: string;
  role: UserRole;
  staffDepartment: string;
  assignedMerchantId: number | null;
  summary: string;
}

interface DemoAccountSimulatorModalProps {
  isOpen: boolean;
  language: AppLanguage;
  onClose: () => void;
  onLoggedIn: (user: UserProfile) => void;
}

export const DemoAccountSimulatorModal: React.FC<DemoAccountSimulatorModalProps> = ({
  isOpen,
  language,
  onClose,
  onLoggedIn,
}) => {
  const isId = language === 'id';
  const [presets, setPresets] = React.useState<DemoPreset[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [actingKey, setActingKey] = React.useState('');
  const [error, setError] = React.useState('');
  const [envMode, setEnvMode] = React.useState('demo');

  React.useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    setError('');
    fetch('/api/auth/demo-presets')
      .then(async (r) => {
        const parsed = await safeParseJsonResponse<{
          available?: boolean;
          mode?: string;
          presets?: DemoPreset[];
          error?: string;
        }>(r);
        if (!r.ok || !parsed.data) {
          throw new Error(parsed.errorMessage || 'Failed to load demo presets');
        }
        return parsed.data;
      })
      .then((data) => {
        setEnvMode(data.mode || 'demo');
        setPresets(data.presets || []);
        if (!data.available) {
          setError(
            isId
              ? `Simulator akun demo otomatis dinonaktifkan pada mode ${String(data.mode).toUpperCase()}.`
              : `Demo dummy accounts are automatically disabled in ${String(data.mode).toUpperCase()} mode.`
          );
        }
      })
      .catch((err: any) => setError(err.message || 'Failed to load demo presets'))
      .finally(() => setLoading(false));
  }, [isOpen, isId]);

  if (!isOpen) return null;

  const handleLoginPreset = async (preset: DemoPreset) => {
    setActingKey(preset.key);
    setError('');
    try {
      const res = await fetch('/api/auth/demo-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetKey: preset.key }),
      });
      const parsed = await safeParseJsonResponse<{
        token: string;
        user: UserProfile;
        error?: string;
      }>(res);
      if (!res.ok || !parsed.data) {
        throw new Error(parsed.errorMessage || 'Demo login blocked');
      }
      setDemoSession(parsed.data.token, parsed.data.user);
      onLoggedIn(parsed.data.user);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setActingKey('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-xl rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5 text-xs">
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
          <div>
            <div className="flex items-center gap-2 font-display text-base font-semibold text-[var(--text-primary)]">
              <UserCheck className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {isId ? 'Simulator Akun Uji Coba (Mode Demo / Dev)' : 'Demo Account Role Simulator'}
              </span>
            </div>
            <p className="mt-1 text-[var(--text-muted)]">
              {isId
                ? `Mode aktif: ${envMode.toUpperCase()}. Akun dummy ini otomatis diblokir (HTTP 403) saat aplikasi masuk Staging atau Production.`
                : `Active environment: ${envMode.toUpperCase()}. Automatically disabled (HTTP 403) in Staging and Production.`}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close demo simulator"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {loading ? (
          <div className="py-6 text-center text-[var(--text-muted)]">Loading presets...</div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-xl overflow-hidden">
            {presets.map((preset) => (
              <div
                key={preset.key}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[var(--bg-canvas)]"
              >
                <div className="space-y-1">
                  <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    {preset.role.toUpperCase()}
                    {preset.staffDepartment ? `/${preset.staffDepartment}` : ''} · {preset.email}
                  </div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">
                    {preset.fullName}
                  </div>
                  <p className="text-[var(--text-muted)]">{preset.summary}</p>
                </div>

                <button
                  type="button"
                  disabled={actingKey !== ''}
                  onClick={() => handleLoginPreset(preset)}
                  className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {actingKey === preset.key
                    ? 'Signing in...'
                    : isId
                      ? 'Masuk Sebagai Role Ini'
                      : 'Simulate Login'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
