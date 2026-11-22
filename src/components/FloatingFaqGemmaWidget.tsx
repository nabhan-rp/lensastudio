import React from 'react';
import { AiFeatureConfig, AppLanguage } from '../types/platform.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import { HelpCircle, LifeBuoy, MessageSquare, Send, X } from 'lucide-react';

interface FloatingFaqGemmaWidgetProps {
  language: AppLanguage;
  aiConfig: AiFeatureConfig;
  merchantId?: number | null;
  onNavigateSupport: () => void;
}

interface GemmaChatItem {
  role: 'user' | 'model';
  text: string;
  modelUsed?: string;
}

const QUICK_FAQS: Record<AppLanguage, Array<{ q: string; a: string }>> = {
  id: [
    {
      q: 'Bagaimana bayar DP atau lunas via QRIS GoPay?',
      a: 'Klik "Pesan Sesi", pilih paket dan jadwal, lalu pilih nominal Auto atau Custom DP. Kode QRIS dinamis langsung aktif untuk GoPay, OVO, Dana, dan Mobile Banking.',
    },
    {
      q: 'Apakah foto galeri tersimpan di Google Drive terpisah?',
      a: 'Ya. Admin dapat menghubungkan akun Google Drive CDN tersendiri lewat Encrypted Server Vault tanpa bentrok atau me-logout akun Google SSO utama.',
    },
    {
      q: 'Bagaimana melacak kendala booking atau custom domain?',
      a: 'Buka halaman Tiket Dukungan (/support) untuk membuat tiket dan pantau balasan tim teknis secara langsung.',
    },
  ],
  en: [
    {
      q: 'How do dynamic QRIS payments & custom DP deposits work?',
      a: 'Click "Book Session", pick a studio package, and choose Full or Custom DP nominal. Dynamic EMVCo QRIS settles automatically via webhook or poller.',
    },
    {
      q: 'Can Drive CDN use a separate Google account from SSO login?',
      a: 'Yes. LensaStudio stores your dedicated CDN credentials in an AES-256-GCM server vault, persisting across browser resets and devices.',
    },
    {
      q: 'Where can I track support requests or SSL setup?',
      a: 'Open the Support Portal (/support) to submit a ticket and track threaded team responses.',
    },
  ],
};

export const FloatingFaqGemmaWidget: React.FC<FloatingFaqGemmaWidgetProps> = ({
  language,
  aiConfig,
  merchantId,
  onNavigateSupport,
}) => {
  const isId = language === 'id';
  const gemmaAllowed = Boolean(aiConfig.globalAiEnabled && aiConfig.gemmaFaqBotEnabled);
  const [open, setOpen] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState<'faq' | 'gemma'>(
    gemmaAllowed ? 'gemma' : 'faq'
  );
  const [openIdx, setOpenIdx] = React.useState<number | null>(0);
  const [detailedMode, setDetailedMode] = React.useState(false);
  const [question, setQuestion] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [messages, setMessages] = React.useState<GemmaChatItem[]>([
    {
      role: 'model',
      modelUsed: 'gemma-4-26b-a4b-it',
      text: isId
        ? 'Halo! Saya Asisten FAQ Gemma 4. Tanya jadwal, harga paket, pembayaran QRIS, atau cara hubungkan domain.'
        : 'Hi! I am the Gemma 4 FAQ Assistant. Ask about packages, QRIS billing, Google Drive delivery, or studio scheduling.',
    },
  ]);

  React.useEffect(() => {
    if (!gemmaAllowed && activeTab === 'gemma') {
      setActiveTab('faq');
    }
  }, [gemmaAllowed, activeTab]);

  const handleSendGemma = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim() || sending || !gemmaAllowed) return;
    const text = question.trim();
    setQuestion('');
    setMessages((prev) => [...prev, { role: 'user', text }]);
    setSending(true);
    try {
      const res = await fetch('/api/ai/gemma-faq', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: text,
          history: messages.map((m) => ({ role: m.role, text: m.text })),
          language,
          detailed: detailedMode,
          merchantId: merchantId || undefined,
        }),
      });
      const parsed = await safeParseJsonResponse<{ text?: string; model?: string; error?: string }>(res);
      if (!res.ok || !parsed.data) {
        throw new Error(parsed.errorMessage || 'Gemma 4 request failed');
      }
      const data = parsed.data;
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text: data.text || 'Unable to generate an answer.',
          modelUsed: data.model || (detailedMode ? 'gemma-4-31b-it' : 'gemma-4-26b-a4b-it'),
        },
      ]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'model',
          text: err.message || 'Unable to reach Gemma 4 assistant right now.',
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed bottom-4 left-4 z-40">
      {open && (
        <div className="mb-3 w-[calc(100vw-2rem)] max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-xl overflow-hidden text-xs">
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
            <div className="flex items-center gap-1 p-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <button
                type="button"
                onClick={() => setActiveTab('faq')}
                className={`px-2.5 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'faq'
                    ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                {isId ? 'FAQ Cepat' : 'Quick FAQ'}
              </button>
              {gemmaAllowed && (
                <button
                  type="button"
                  onClick={() => setActiveTab('gemma')}
                  className={`px-2.5 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'gemma'
                      ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {isId ? 'Tanya Gemma 4' : 'Ask Gemma 4'}
                </button>
              )}
            </div>

            <button
              type="button"
              aria-label="Close FAQ widget"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-md border border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {activeTab === 'faq' || !gemmaAllowed ? (
            <div className="p-4 space-y-3 max-h-[340px] overflow-y-auto">
              <div className="divide-y divide-[var(--border-hairline)]">
                {QUICK_FAQS[language].map((item, idx) => {
                  const isOpen = openIdx === idx;
                  return (
                    <div key={idx} className="py-2.5 first:pt-0 last:pb-0">
                      <button
                        type="button"
                        onClick={() => setOpenIdx(isOpen ? null : idx)}
                        className="w-full text-left flex items-center justify-between gap-2 font-semibold text-[var(--text-primary)] cursor-pointer"
                      >
                        <span>{item.q}</span>
                        <span className="font-mono-tabular text-[var(--text-muted)]">
                          {isOpen ? '−' : '+'}
                        </span>
                      </button>
                      {isOpen && (
                        <p className="mt-1.5 text-[var(--text-muted)] leading-relaxed">{item.a}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-muted)] border-b border-[var(--border-hairline)] pb-2">
                <span>
                  Gemma 4 · {detailedMode ? 'gemma-4-31b-it' : 'gemma-4-26b-a4b-it'}
                </span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={detailedMode}
                    onChange={(e) => setDetailedMode(e.target.checked)}
                  />
                  <span>31B Pro</span>
                </label>
              </div>

              <div className="h-52 overflow-y-auto space-y-2 pr-1">
                {messages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`rounded-lg p-2.5 leading-relaxed ${
                      m.role === 'user'
                        ? 'ml-6 bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                        : 'mr-4 border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    {m.modelUsed && (
                      <div className="mt-1 font-mono-tabular text-[10px] opacity-70">
                        {m.modelUsed}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <form onSubmit={handleSendGemma} className="flex gap-2">
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={isId ? 'Tanya seputar studio...' : 'Ask Gemma 4 FAQ...'}
                  className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                />
                <button
                  type="submit"
                  disabled={sending}
                  className="px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          )}

          <div className="px-4 py-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex items-center justify-between">
            <span className="text-[11px] text-[var(--text-muted)]">
              {isId ? 'Butuh bantuan manusia?' : 'Need staff support?'}
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onNavigateSupport();
              }}
              className="inline-flex items-center gap-1 font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              <LifeBuoy className="w-3.5 h-3.5" />
              <span>{isId ? 'Buka Tiket /support' : 'Open /support'}</span>
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold text-[var(--text-primary)] shadow-md hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer min-h-[40px] whitespace-nowrap shrink-0"
      >
        {gemmaAllowed ? (
          <MessageSquare className="w-4 h-4 text-[var(--accent-primary)]" />
        ) : (
          <HelpCircle className="w-4 h-4 text-[var(--accent-primary)]" />
        )}
        <span>{gemmaAllowed ? 'FAQ · Gemma 4' : isId ? 'Bantuan & FAQ' : 'Help & FAQ'}</span>
      </button>
    </div>
  );
};
