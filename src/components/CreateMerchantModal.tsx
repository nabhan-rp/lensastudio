import React from 'react';
import { AppLanguage, Merchant } from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { Building2, MapPin, Plus, X } from 'lucide-react';

interface CreateMerchantModalProps {
  isOpen: boolean;
  language: AppLanguage;
  onClose: () => void;
  onCreated: (merchant: Merchant) => Promise<void> | void;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

export const CreateMerchantModal: React.FC<CreateMerchantModalProps> = ({
  isOpen,
  language,
  onClose,
  onCreated,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [studioName, setStudioName] = React.useState('');
  const [slug, setSlug] = React.useState('');
  const [city, setCity] = React.useState('Jakarta');
  const [address, setAddress] = React.useState('');
  const [tagline, setTagline] = React.useState('');
  const [qrisMerchantId, setQrisMerchantId] = React.useState('ID1020030040500');
  const [commissionRateBps, setCommissionRateBps] = React.useState(800);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!studioName) {
      setSlug('');
      return;
    }
    const generated = studioName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    setSlug(generated);
  }, [studioName]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studioName.trim() || !city.trim()) return;
    setSubmitting(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error(
          language === 'id'
            ? 'Silakan login dengan Google SSO (Business Owner / Admin) terlebih dahulu.'
            : 'Please sign in with Google SSO (Business Owner / Admin) first.'
        );
      }
      const res = await fetch('/api/merchants', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          studioName: studioName.trim(),
          slug: slug.trim(),
          city: city.trim(),
          address: address.trim() || `${city.trim()}, Indonesia`,
          tagline: tagline.trim(),
          qrisMerchantId: qrisMerchantId.trim() || 'ID1020030040500',
          qrisMerchantName: studioName.trim().toUpperCase().slice(0, 24),
          commissionRateBps: Number(commissionRateBps),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to create merchant branch');
      onNotifyOk(
        language === 'id'
          ? `Studio cabang "${json.merchant.studioName}" berhasil dibuat.`
          : `Merchant branch "${json.merchant.studioName}" created.`
      );
      setStudioName('');
      setSlug('');
      setAddress('');
      setTagline('');
      await onCreated(json.merchant);
      onClose();
    } catch (err: any) {
      onNotifyErr(err.message || 'Could not create merchant');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-lg rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] p-6 space-y-5 my-8">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-4">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[var(--accent-primary)]" />
            <h2 className="font-display text-base font-semibold">
              {language === 'id' ? 'Buat Cabang Studio / Merchant Baru' : 'Create New Merchant Studio Branch'}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                {language === 'id' ? 'Nama Studio / Merchant *' : 'Studio Name *'}
              </label>
              <input
                type="text"
                required
                placeholder="Atelier Kemang"
                value={studioName}
                onChange={(e) => setStudioName(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
              />
            </div>
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Slug URL</label>
              <input
                type="text"
                required
                placeholder="atelier-kemang"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                {language === 'id' ? 'Kota *' : 'City *'}
              </label>
              <input
                type="text"
                required
                placeholder="Jakarta Selatan"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
              />
            </div>
            <div>
              <label className="block text-[var(--text-muted)] mb-1">
                Platform Commission (bps · 100 = 1%)
              </label>
              <input
                type="number"
                min={0}
                max={5000}
                step={50}
                value={commissionRateBps}
                onChange={(e) => setCommissionRateBps(Number(e.target.value))}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
          </div>

          <div>
            <label className="block text-[var(--text-muted)] mb-1">
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3 h-3" />
                {language === 'id' ? 'Alamat Lengkap Studio' : 'Full Studio Street Address'}
              </span>
            </label>
            <input
              type="text"
              placeholder="Jl. Kemang Raya No. 48, Jakarta Selatan"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--text-muted)] mb-1">Tagline</label>
              <input
                type="text"
                placeholder="Editorial Daylight & Wedding Studio"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
              />
            </div>
            <div>
              <label className="block text-[var(--text-muted)] mb-1">QRIS NMID / Merchant ID</label>
              <input
                type="text"
                value={qrisMerchantId}
                onChange={(e) => setQrisMerchantId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-hairline)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {language === 'id' ? 'Batal' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? language === 'id'
                    ? 'Menyimpan...'
                    : 'Creating...'
                  : language === 'id'
                  ? 'Buat Merchant Studio'
                  : 'Create Merchant Studio'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
