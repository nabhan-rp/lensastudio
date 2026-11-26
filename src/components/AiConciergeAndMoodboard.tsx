import React from 'react';
import { AiFeatureConfig, AppLanguage } from '../types/platform.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import { ExternalLink, Image as ImageIcon, MessageSquare, Send, Sparkles } from 'lucide-react';

interface AiConciergeAndMoodboardProps {
  language: AppLanguage;
  aiConfig: AiFeatureConfig;
}

const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'] as const;

interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  model?: string;
  sources?: Array<{ title: string; uri: string }>;
}

const FAQ_DATA: Record<AppLanguage, Array<{ q: string; a: string }>> = {
  id: [
    {
      q: 'Bagaimana sistem pembayaran QRIS GoPay & kartu internasional bekerja?',
      a: 'Setelah memilih paket dan jadwal, sistem membuat kode QRIS dinamis berstandar EMVCo dengan nominal IDR tepat. Pembayaran terkonfirmasi otomatis melalui webhook dan langsung mengirim invoice ke WhatsApp serta email Anda. Klien internasional juga dapat memilih Stripe (USD).',
    },
    {
      q: 'Apakah jadwal pemotretan tersinkron dengan Google Calendar?',
      a: 'Ya. Saat terhubung dengan Google SSO, pelanggan dan fotografer dapat memeriksa ketersediaan kalender (FreeBusy) serta menambahkan acara pemotretan ke Google Calendar lengkap dengan titik lokasi dan kode booking.',
    },
    {
      q: 'Di mana hasil foto resolusi penuh disimpan dan dikirimkan?',
      a: 'Studio dapat mengirimkan galeri akhir melalui folder Google Drive terenkripsi, AWS S3, Cloudflare R2, Google Cloud Storage, atau Azure Blob yang disajikan melalui edge CDN.',
    },
    {
      q: 'Apa perbedaan mode Multi-Merchant SaaS dan Single-Merchant Studio?',
      a: 'Mode Multi-Merchant SaaS memungkinkan banyak studio/fotografer membuka etalase terisolasi layaknya marketplace dengan komisi platform otomatis. Mode Single-Merchant mengubah seluruh website menjadi etalase resmi satu studio flagship.',
    },
  ],
  en: [
    {
      q: 'How do QRIS GoPay and international card payments work?',
      a: 'Upon reserving a slot, LensaStudio generates a dynamic EMVCo-compliant QRIS payload for exact IDR settlement via GoPay, OVO, Dana, or banking apps, alongside Stripe for USD card payments. Webhooks immediately trigger WhatsApp and email receipts.',
    },
    {
      q: 'Does booking availability sync with Google Calendar?',
      a: 'Yes. Authenticated users can verify Google Calendar FreeBusy conflicts before booking and push confirmed shoot events with venue details directly to their calendar.',
    },
    {
      q: 'How are high-resolution client galleries delivered and backed up?',
      a: 'Studios deliver final sets via Google Drive client folders backed by configurable AWS S3, S3-compatible R2/MinIO, Google Cloud Storage, or Azure Blob storage and CDN edge caching.',
    },
    {
      q: 'How does Multi-Merchant SaaS mode differ from Single-Merchant mode?',
      a: 'Multi-Merchant SaaS isolates storefronts, packages, payouts, and real-time sales stats per independent studio. Single-Merchant mode locks the entire platform to one flagship photography brand.',
    },
  ],
};

export const AiConciergeAndMoodboard: React.FC<AiConciergeAndMoodboardProps> = ({
  language,
  aiConfig,
}) => {
  const t = TRANSLATIONS[language];
  const moodboardAllowed = Boolean(aiConfig.globalAiEnabled && aiConfig.moodboardEnabled);
  const conciergeAllowed = Boolean(aiConfig.globalAiEnabled && aiConfig.conciergeEnabled);

  // Moodboard state
  const [moodPrompt, setMoodPrompt] = React.useState(
    language === 'id'
      ? 'Potret editorial pengantin di halaman batu tropis saat senja dengan pencahayaan lentera hangat'
      : 'Editorial twilight courtyard wedding portrait with warm lantern rim light and filmic depth'
  );
  const [aspectRatio, setAspectRatio] = React.useState<(typeof ASPECT_RATIOS)[number]>('4:3');
  const [highQuality, setHighQuality] = React.useState(false);
  const [generatingImg, setGeneratingImg] = React.useState(false);
  const [generatedUrl, setGeneratedUrl] = React.useState<string>('');
  const [imgError, setImgError] = React.useState<string>('');

  // Chat state
  const [chatMode, setChatMode] = React.useState<'fast' | 'concierge' | 'strategist'>('concierge');
  const [useSearch, setUseSearch] = React.useState(true);
  const [chatInput, setChatInput] = React.useState('');
  const [sendingChat, setSendingChat] = React.useState(false);
  const [messages, setMessages] = React.useState<ChatMessage[]>([
    {
      role: 'model',
      text:
        language === 'id'
          ? 'Halo! Saya asisten studio LensaStudio. Tanyakan paket pemotretan, tips pencahayaan golden hour, atau estimasi anggaran sesi Anda.'
          : 'Hello! I am the LensaStudio photography concierge. Ask me about shoot packages, golden-hour lighting windows, or session planning.',
    },
  ]);

  const [openFaq, setOpenFaq] = React.useState<number | null>(0);

  const handleGenerateMoodboard = async (e: React.FormEvent) => {
    e.preventDefault();
    setGeneratingImg(true);
    setImgError('');
    try {
      const res = await fetch('/api/ai/moodboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: moodPrompt, aspectRatio, highQuality }),
      });
      const parsed = await safeParseJsonResponse<{ imageDataUrl?: string; error?: string }>(res);
      if (!res.ok || !parsed.data?.imageDataUrl) {
        throw new Error(parsed.errorMessage || 'Moodboard generation failed');
      }
      setGeneratedUrl(parsed.data.imageDataUrl);
    } catch (err: any) {
      setImgError(err.message || 'Unable to generate moodboard preview');
    } finally {
      setGeneratingImg(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || sendingChat) return;
    const userText = chatInput.trim();
    setChatInput('');
    const updatedHistory = [...messages, { role: 'user' as const, text: userText }];
    setMessages(updatedHistory);
    setSendingChat(true);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: userText,
          history: messages.map((m) => ({ role: m.role, text: m.text })),
          mode: chatMode,
          language,
          useSearchGrounding: useSearch && chatMode === 'concierge',
        }),
      });
      const parsed = await safeParseJsonResponse<{
        text?: string;
        model?: string;
        sources?: Array<{ title: string; uri: string }>;
        error?: string;
      }>(res);
      if (!res.ok || !parsed.data) {
        throw new Error(parsed.errorMessage || 'Chat request failed');
      }
      const data = parsed.data;
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text: data.text || '',
          model: data.model,
          sources: data.sources,
        },
      ]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text: err.message || 'Unable to reach AI Concierge right now.',
        },
      ]);
    } finally {
      setSendingChat(false);
    }
  };

  return (
    <section className="mx-auto max-w-[1360px] px-6 py-16 space-y-16 border-b border-[var(--border-hairline)]">
      {!moodboardAllowed && !conciergeAllowed && (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
          {language === 'id'
            ? 'Fitur asisten AI & Moodboard sedang dinonaktifkan oleh Administrator studio.'
            : 'AI Photography Concierge and Moodboard Studio are currently turned off by the studio Administrator.'}
        </div>
      )}

      {/* Row 1: AI Moodboard Studio + AI Concierge Split */}
      {(moodboardAllowed || conciergeAllowed) && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Aspect-Ratio Moodboard Studio */}
        {moodboardAllowed && (
        <div className={`${conciergeAllowed ? 'lg:col-span-6' : 'lg:col-span-12'} rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 flex flex-col justify-between`}>
          <div>
            <h2 className="font-editorial text-2xl font-semibold text-[var(--text-primary)]">
              {t.sections.moodboardTitle}
            </h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">{t.sections.moodboardSub}</p>

            <form onSubmit={handleGenerateMoodboard} className="mt-5 space-y-4">
              <textarea
                rows={2}
                value={moodPrompt}
                onChange={(e) => setMoodPrompt(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm"
              />

              <div>
                <span className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                  Aspect Ratio
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ASPECT_RATIOS.map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      className={`px-2.5 py-1 rounded-md border text-xs font-mono-tabular cursor-pointer ${
                        aspectRatio === ratio
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-4">
                <label className="flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={highQuality}
                    onChange={(e) => setHighQuality(e.target.checked)}
                    className="rounded"
                  />
                  <span>Studio 1K/2K Pro Mode (Nano Banana 2.1)</span>
                </label>

                <button
                  type="submit"
                  disabled={generatingImg}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] text-xs font-semibold hover:opacity-90 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>
                    {generatingImg
                      ? language === 'id'
                        ? 'Memproses...'
                        : 'Generating...'
                      : language === 'id'
                        ? 'Buat Moodboard'
                        : 'Generate Moodboard'}
                  </span>
                </button>
              </div>
            </form>

            {imgError && (
              <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
                {imgError}
              </div>
            )}
          </div>

          <div className="mt-5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] min-h-[220px] flex items-center justify-center overflow-hidden">
            {generatedUrl ? (
              <img
                src={generatedUrl}
                alt="Generated Moodboard Concept"
                className="max-h-[300px] w-full object-contain"
              />
            ) : (
              <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                <Sparkles className="w-5 h-5 mx-auto mb-2 opacity-50" />
                <span>
                  {language === 'id'
                    ? `Pratinjau rasio ${aspectRatio} akan tampil di sini.`
                    : `Aspect ratio ${aspectRatio} concept preview will render here.`}
                </span>
              </div>
            )}
          </div>
        </div>
        )}

        {/* Multi-Turn AI Photography Concierge */}
        {conciergeAllowed && (
        <div className={`${moodboardAllowed ? 'lg:col-span-6' : 'lg:col-span-12'} rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 flex flex-col justify-between`}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-[var(--accent-primary)]" />
              <h2 className="font-display text-base font-semibold text-[var(--text-primary)]">
                {language === 'id' ? 'Asisten Konsultasi Fotografi AI' : 'AI Photography Concierge'}
              </h2>
            </div>

            <div className="flex items-center gap-1 p-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[11px]">
              {(
                [
                  { id: 'fast', label: 'Fast FAQ' },
                  { id: 'concierge', label: 'Search' },
                  { id: 'strategist', label: 'Deep Plan' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setChatMode(m.id)}
                  className={`px-2 py-1 rounded-md cursor-pointer ${
                    chatMode === m.id
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="my-4 h-[290px] overflow-y-auto space-y-3 pr-1">
            {messages.map((msg, idx) => (
              <div
                key={idx}
                className={`rounded-lg p-3 text-xs leading-relaxed ${
                  msg.role === 'user'
                    ? 'ml-8 bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                    : 'mr-8 border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                }`}
              >
                <p className="whitespace-pre-wrap">{msg.text}</p>
                {msg.sources && msg.sources.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-[var(--border-hairline)] flex flex-wrap gap-2">
                    {msg.sources.slice(0, 3).map((src, sIdx) => (
                      <a
                        key={sIdx}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-primary)] hover:underline"
                      >
                        <span className="truncate max-w-[160px]">{src.title}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={handleSendChat} className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useSearch}
                  onChange={(e) => setUseSearch(e.target.checked)}
                />
                <span>Google Search Grounding</span>
              </label>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={
                  language === 'id'
                    ? 'Tanya waktu golden hour Bali, paket prewedding, atau konsep produk...'
                    : 'Ask about Bali golden hour times, commercial shoot prep, or packages...'
                }
                className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={sendingChat}
                className="px-4 py-2 rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{sendingChat ? '...' : language === 'id' ? 'Kirim' : 'Send'}</span>
              </button>
            </div>
          </form>
        </div>
        )}
      </div>
      )}

      {/* Row 2: FAQ Section */}
      <div id="faq" className="pt-4">
        <h2 className="font-editorial text-3xl font-semibold text-[var(--text-primary)] mb-6">
          {t.sections.faqTitle}
        </h2>
        <div className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
          {FAQ_DATA[language].map((item, idx) => {
            const expanded = openFaq === idx;
            return (
              <div key={idx} className="py-4">
                <button
                  type="button"
                  onClick={() => setOpenFaq(expanded ? null : idx)}
                  className="flex w-full items-center justify-between text-left text-sm font-semibold text-[var(--text-primary)] cursor-pointer"
                >
                  <span>{item.q}</span>
                  <span className="font-mono-tabular text-xs text-[var(--text-muted)] ml-4">
                    {expanded ? '−' : '+'}
                  </span>
                </button>
                {expanded && (
                  <p className="mt-2.5 text-sm text-[var(--text-muted)] leading-relaxed max-w-3xl">
                    {item.a}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
