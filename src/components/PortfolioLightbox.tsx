import React from 'react';
import { AppLanguage, Merchant, PortfolioItem } from '../types/platform.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { Camera, Eye, EyeOff, MapPin, X } from 'lucide-react';

interface PortfolioGalleryProps {
  items: PortfolioItem[];
  merchants: Merchant[];
  language: AppLanguage;
  onBookMerchant: (merchantId: number) => void;
}

export const ResilientPhoto: React.FC<{
  src: string;
  alt: string;
  className?: string;
}> = ({ src, alt, className = '' }) => {
  const [failed, setFailed] = React.useState(false);

  if (failed || !src) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-muted)] p-6 ${className}`}
      >
        <Camera className="w-7 h-7 mb-2 opacity-60" />
        <span className="text-xs text-center">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

export const PortfolioGallery: React.FC<PortfolioGalleryProps> = ({
  items,
  merchants,
  language,
  onBookMerchant,
}) => {
  const t = TRANSLATIONS[language];
  const [selectedCategory, setSelectedCategory] = React.useState<string>('All');
  const [lightboxItem, setLightboxItem] = React.useState<PortfolioItem | null>(null);
  const [showExifOverlay, setShowExifOverlay] = React.useState<boolean>(false);

  const categories = ['All', ...Array.from(new Set(items.map((i) => i.category)))];
  const filtered =
    selectedCategory === 'All' ? items : items.filter((i) => i.category === selectedCategory);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const getStudioName = (merchantId: number) =>
    merchants.find((m) => m.id === merchantId)?.studioName || 'LensaStudio';

  return (
    <section id="portfolio" className="mx-auto max-w-[1360px] px-6 py-16 border-b border-[var(--border-hairline)]">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
        <div>
          <h2 className="font-editorial text-3xl md:text-4xl font-semibold tracking-tight text-[var(--text-primary)]">
            {t.sections.portfolioTitle}
          </h2>
          <p className="mt-2 text-sm text-[var(--text-muted)] max-w-2xl">
            {t.sections.portfolioSub}
          </p>
        </div>

        {/* Interactive Category Filter Buttons */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Media-First Bento / Editorial Grid */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
        {filtered.map((item, idx) => {
          const isWide = idx === 0 || idx === 4;
          return (
            <article
              key={item.id}
              className={`group relative overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] ${
                isWide ? 'md:col-span-7' : 'md:col-span-5'
              }`}
            >
              <button
                type="button"
                onClick={() => setLightboxItem(item)}
                className="block w-full text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
              >
                <div className="relative h-[320px] md:h-[380px] w-full overflow-hidden">
                  <ResilientPhoto
                    src={item.imageUrl}
                    alt={item.title}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                  />
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent p-5 text-white">
                    <div className="flex items-center gap-2 text-xs text-white/80 font-mono-tabular">
                      <span>{item.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.cameraModel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.aperture}</span>
                    </div>
                    <h3 className="mt-1 font-display text-lg font-semibold text-white">
                      {item.title}
                    </h3>
                    <div className="mt-1 flex items-center gap-2 text-xs text-white/80">
                      <span>{getStudioName(item.merchantId)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.locationName}</span>
                    </div>
                  </div>
                </div>
              </button>
            </article>
          );
        })}
      </div>

      {/* Fullscreen EXIF Lightbox */}
      {lightboxItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 md:p-8"
          role="dialog"
          aria-modal="true"
        >
          <button
            type="button"
            aria-label="Close lightbox"
            onClick={() => setLightboxItem(null)}
            className="absolute top-5 right-5 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="grid max-w-6xl w-full grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-8 relative overflow-hidden rounded-xl bg-black">
              <button
                type="button"
                aria-pressed={showExifOverlay}
                onClick={() => setShowExifOverlay((v) => !v)}
                className="absolute top-3.5 left-3.5 z-10 inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-black/75 px-3 py-1.5 text-xs font-medium text-white hover:bg-black/90 transition-colors backdrop-blur-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                {showExifOverlay ? (
                  <EyeOff className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Eye className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>
                  {showExifOverlay
                    ? language === 'id'
                      ? 'Sembunyikan Metadata'
                      : 'Hide Metadata'
                    : language === 'id'
                      ? 'Lihat Metadata'
                      : 'View Metadata'}
                </span>
              </button>

              <ResilientPhoto
                src={lightboxItem.imageUrl}
                alt={lightboxItem.title}
                className="max-h-[78vh] w-full object-contain mx-auto"
              />

              {showExifOverlay && (
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/92 via-black/75 to-transparent px-5 pb-4 pt-10 text-white">
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-[11px] font-mono-tabular">
                    <div>
                      <div className="text-zinc-400 uppercase text-[10px]">Camera</div>
                      <div className="font-semibold text-white truncate">
                        {lightboxItem.cameraModel}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-400 uppercase text-[10px]">Lens</div>
                      <div className="font-semibold text-white truncate">
                        {lightboxItem.lens}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-400 uppercase text-[10px]">Aperture</div>
                      <div className="font-semibold text-amber-300">
                        {lightboxItem.aperture}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-400 uppercase text-[10px]">Shutter</div>
                      <div className="font-semibold text-white">
                        {lightboxItem.shutterSpeed}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-400 uppercase text-[10px]">ISO</div>
                      <div className="font-semibold text-white">
                        {lightboxItem.iso}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="lg:col-span-4 rounded-xl border border-white/15 bg-[#121215] p-6 text-white">
              <div className="text-xs text-zinc-400">
                {lightboxItem.category} · {getStudioName(lightboxItem.merchantId)}
              </div>
              <h3 className="mt-2 font-editorial text-2xl font-semibold">
                {lightboxItem.title}
              </h3>
              <div className="mt-2 flex items-center gap-1.5 text-xs text-zinc-300">
                <MapPin className="w-3.5 h-3.5" />
                <span>{lightboxItem.locationName}</span>
              </div>

              <div className="mt-6 border-t border-white/10 pt-4 space-y-2.5 text-xs font-mono-tabular">
                <div className="flex justify-between">
                  <span className="text-zinc-400">Camera</span>
                  <span>{lightboxItem.cameraModel}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-400">Lens</span>
                  <span>{lightboxItem.lens}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-400">Exposure</span>
                  <span>
                    {lightboxItem.aperture} · {lightboxItem.shutterSpeed} · {lightboxItem.iso}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-400">Aspect</span>
                  <span>{lightboxItem.aspectRatio}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const mid = lightboxItem.merchantId;
                  setLightboxItem(null);
                  onBookMerchant(mid);
                }}
                className="mt-6 w-full py-2.5 px-4 rounded-lg bg-amber-500 text-black text-xs font-semibold hover:bg-amber-400 transition-colors cursor-pointer"
              >
                {language === 'id' ? 'Pesan Sesi dengan Studio Ini' : 'Book Session with This Studio'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
