import React from 'react';
import { AppLanguage, UserProfile } from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { ShieldCheck, X } from 'lucide-react';

interface TwoFactorModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserProfile | null;
  language: AppLanguage;
  onUserUpdated: (u: UserProfile) => void;
}

export const TwoFactorModal: React.FC<TwoFactorModalProps> = ({
  isOpen,
  onClose,
  user,
  language,
  onUserUpdated,
}) => {
  const [setupData, setSetupData] = React.useState<{
    secret: string;
    otpauthUri: string;
    qrDataUrl: string;
  } | null>(null);
  const [code, setCode] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState('');

  if (!isOpen || !user) return null;

  const handleInitSetup = async () => {
    setLoading(true);
    setError('');
    setMessage('');
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Please sign in first.');
      const res = await fetch('/api/auth/2fa/setup', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Setup failed');
      setSetupData(data);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Please sign in first.');
      const res = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Invalid verification code');
      onUserUpdated(data.user);
      setMessage(
        language === 'id'
          ? 'Autentikasi dua faktor (2FA TOTP) berhasil diaktifkan.'
          : 'Two-factor authentication (TOTP) is now enabled.'
      );
      setSetupData(null);
      setCode('');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDisable = async () => {
    setLoading(true);
    setError('');
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Please sign in first.');
      const res = await fetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Disable failed');
      onUserUpdated(data.user);
      setMessage(language === 'id' ? '2FA dinonaktifkan.' : '2FA disabled.');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-[var(--text-primary)]">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-4 mb-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[var(--accent-primary)]" />
            <h3 className="font-display text-base font-semibold">
              {language === 'id' ? 'Keamanan Dua Faktor (2FA TOTP)' : 'Two-Factor Security (2FA TOTP)'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 flex items-center justify-center rounded-lg border border-[var(--border-hairline)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}
        {message && (
          <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
            {message}
          </div>
        )}

        <div className="space-y-4 text-xs">
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3">
            <div className="text-[var(--text-muted)]">Account</div>
            <div className="font-medium mt-0.5">{user.email}</div>
            <div className="mt-1 font-mono-tabular">
              Status: {user.twoFactorEnabled ? 'ACTIVE (TOTP Enforced)' : 'NOT CONFIGURED'}
            </div>
          </div>

          {user.twoFactorEnabled ? (
            <button
              type="button"
              onClick={handleDisable}
              disabled={loading}
              className="w-full py-2.5 rounded-lg border border-red-500/40 text-red-600 dark:text-red-400 font-semibold hover:bg-red-500/10 cursor-pointer"
            >
              {loading ? '...' : language === 'id' ? 'Nonaktifkan 2FA' : 'Disable 2FA'}
            </button>
          ) : !setupData ? (
            <button
              type="button"
              onClick={handleInitSetup}
              disabled={loading}
              className="w-full py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 cursor-pointer"
            >
              {loading
                ? 'Generating Secret...'
                : language === 'id'
                  ? 'Buat Kunci QR Authenticator'
                  : 'Generate Authenticator QR Key'}
            </button>
          ) : (
            <form onSubmit={handleVerifyEnable} className="space-y-4">
              <div className="flex flex-col items-center gap-3 rounded-lg border border-[var(--border-hairline)] bg-white p-4">
                <img src={setupData.qrDataUrl} alt="TOTP 2FA QR Code" className="w-40 h-40" />
                <div className="text-[11px] font-mono-tabular text-neutral-700 break-all text-center">
                  Secret: {setupData.secret}
                </div>
              </div>

              <div>
                <label className="block text-[var(--text-muted)] mb-1">
                  {language === 'id'
                    ? 'Masukkan 6-digit kode dari Google Authenticator / Authy'
                    : 'Enter 6-digit code from Google Authenticator / Authy'}
                </label>
                <input
                  type="text"
                  required
                  maxLength={6}
                  placeholder="123456"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm font-mono-tabular tracking-widest text-center"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
              >
                {loading ? 'Verifying...' : language === 'id' ? 'Verifikasi & Aktifkan 2FA' : 'Verify & Enable 2FA'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
