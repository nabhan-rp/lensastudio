import React from 'react';
import {
  AppLanguage,
  Merchant,
  SupportTicket,
  SupportTicketCategory,
  SupportTicketPriority,
  UserProfile,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { formatRoleBadge } from '../lib/rbac.ts';
import { MessageSquare, Plus, Search, Send, TicketCheck } from 'lucide-react';

interface SupportTicketPageProps {
  language: AppLanguage;
  user: UserProfile | null;
  merchants: Merchant[];
  initialTickets?: SupportTicket[];
  onRefreshData: () => Promise<void>;
}

const CATEGORY_OPTIONS: Array<{ id: SupportTicketCategory; labelId: string; labelEn: string }> = [
  { id: 'booking', labelId: 'Jadwal & Booking', labelEn: 'Booking & Schedule' },
  { id: 'payment_qris', labelId: 'Pembayaran QRIS / Invoice', labelEn: 'QRIS & Invoices' },
  { id: 'domain_ssl', labelId: 'Custom Domain & SSL', labelEn: 'Custom Domain & SSL' },
  { id: 'cdn_drive', labelId: 'Google Drive CDN & Galeri', labelEn: 'Google Drive CDN' },
  { id: 'technical', labelId: 'Teknis & API', labelEn: 'Technical & API' },
  { id: 'general', labelId: 'Pertanyaan Umum', labelEn: 'General Inquiry' },
];

export const SupportTicketPage: React.FC<SupportTicketPageProps> = ({
  language,
  user,
  merchants,
  initialTickets = [],
  onRefreshData,
}) => {
  const isId = language === 'id';
  const [tickets, setTickets] = React.useState<SupportTicket[]>(initialTickets);
  const [selectedId, setSelectedId] = React.useState<number | null>(
    initialTickets[0]?.id ?? null
  );
  const [lookupCode, setLookupCode] = React.useState('');
  const [loading, setLoading] = React.useState(false);

  // Create Ticket form
  const [showForm, setShowForm] = React.useState(false);
  const [subject, setSubject] = React.useState('');
  const [category, setCategory] = React.useState<SupportTicketCategory>('booking');
  const [priority, setPriority] = React.useState<SupportTicketPriority>('normal');
  const [merchantId, setMerchantId] = React.useState<string>('');
  const [bookingCode, setBookingCode] = React.useState('');
  const [requesterName, setRequesterName] = React.useState(user?.fullName || '');
  const [requesterEmail, setRequesterEmail] = React.useState(user?.email || '');
  const [message, setMessage] = React.useState('');

  // Reply box
  const [replyText, setReplyText] = React.useState('');
  const [replyName, setReplyName] = React.useState(user?.fullName || '');
  const [submitting, setSubmitting] = React.useState(false);
  const [feedback, setFeedback] = React.useState('');
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    setTickets(initialTickets);
    if (!selectedId && initialTickets.length > 0) {
      setSelectedId(initialTickets[0].id);
    }
  }, [initialTickets, selectedId]);

  React.useEffect(() => {
    if (user) {
      if (!requesterName) setRequesterName(user.fullName);
      if (!requesterEmail) setRequesterEmail(user.email);
      if (!replyName) setReplyName(user.fullName);
    }
  }, [user, requesterName, requesterEmail, replyName]);

  const loadTickets = React.useCallback(async (ticketCodeFilter?: string) => {
    setLoading(true);
    setError('');
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const url = ticketCodeFilter?.trim()
        ? `/api/tickets?ticketCode=${encodeURIComponent(ticketCodeFilter.trim())}`
        : '/api/tickets';
      const res = await fetch(url, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load tickets');
      const list: SupportTicket[] = data.tickets || [];
      setTickets(list);
      if (list.length > 0) setSelectedId(list[0].id);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadTickets();
  }, [loadTickets, user?.uid]);

  const activeTicket = tickets.find((t) => t.id === selectedId) || tickets[0] || null;

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    setFeedback('');
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/tickets', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          subject,
          category,
          priority,
          merchantId: merchantId ? Number(merchantId) : null,
          bookingCode,
          requesterName: user?.fullName || requesterName || 'Customer',
          requesterEmail: user?.email || requesterEmail,
          message,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to submit ticket');
      setSubject('');
      setBookingCode('');
      setMessage('');
      setShowForm(false);
      setFeedback(
        isId
          ? `Tiket ${data.ticket.ticketCode} berhasil dibuat.`
          : `Support ticket ${data.ticket.ticketCode} created.`
      );
      await loadTickets();
      setSelectedId(data.ticket.id);
      await onRefreshData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTicket || !replyText.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`/api/tickets/${activeTicket.id}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          senderName: user?.fullName || replyName || activeTicket.requesterName,
          message: replyText,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reply failed');
      setReplyText('');
      await loadTickets(lookupCode);
      await onRefreshData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const canStaffUpdate =
    user &&
    ['super_admin', 'admin', 'merchant', 'photographer', 'staff'].includes(user.role);

  const handleStatusChange = async (ticketId: number, status: SupportTicket['status']) => {
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in required');
      const res = await fetch(`/api/tickets/${ticketId}/status`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Status update failed');
      await loadTickets(lookupCode);
      await onRefreshData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <section className="mx-auto max-w-[1360px] px-6 py-12 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-6">
        <div>
          <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--text-primary)]">
            {isId ? 'Pusat Bantuan & Tiket Dukungan' : 'Support & Ticket Resolution Center'}
          </h1>
          <p className="mt-2 text-sm text-[var(--text-muted)] max-w-2xl">
            {isId
              ? 'Laporkan kendala booking, verifikasi pembayaran QRIS, custom domain SSL, atau pengiriman galeri Google Drive.'
              : 'Track booking assistance, QRIS payment settlement checks, custom domain SSL verification, or Drive CDN delivery.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadTickets(lookupCode);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={lookupCode}
              onChange={(e) => setLookupCode(e.target.value)}
              placeholder="TCK-2026-0001"
              className="w-40 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 font-mono-tabular"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{isId ? 'Lacak' : 'Lookup'}</span>
            </button>
          </form>

          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{isId ? 'Buat Tiket Baru' : 'New Ticket'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleCreateTicket}
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
            <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              {isId ? 'Kirim Tiket Dukungan Baru' : 'Submit Support Request'}
            </h2>
            <span className="font-mono-tabular text-[var(--text-muted)]">
              {formatRoleBadge(user, language)}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <input
              type="text"
              required
              placeholder={isId ? 'Subjek kendala / pertanyaan' : 'Subject'}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="md:col-span-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {isId ? opt.labelId : opt.labelEn}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as SupportTicketPriority)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="low">Low Priority</option>
              <option value="normal">Normal Priority</option>
              <option value="high">High Priority</option>
              <option value="urgent">Urgent</option>
            </select>
            <select
              value={merchantId}
              onChange={(e) => setMerchantId(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="">{isId ? 'Tim Platform Pusat' : 'Platform Support Desk'}</option>
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.studioName}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder={isId ? 'Kode Booking (opsional)' : 'Booking Code (optional)'}
              value={bookingCode}
              onChange={(e) => setBookingCode(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
            />
            <input
              type="email"
              required
              placeholder="Email aktif"
              value={requesterEmail}
              onChange={(e) => setRequesterEmail(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            />
          </div>

          {!user && (
            <input
              type="text"
              required
              placeholder={isId ? 'Nama lengkap Anda' : 'Your full name'}
              value={requesterName}
              onChange={(e) => setRequesterName(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            />
          )}

          <textarea
            rows={3}
            required
            placeholder={isId ? 'Jelaskan detail kendala Anda...' : 'Describe your request in detail...'}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 rounded-lg border border-[var(--border-hairline)] cursor-pointer"
            >
              {isId ? 'Batal' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
            >
              {submitting ? 'Submitting...' : isId ? 'Kirim Tiket' : 'Submit Ticket'}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left List */}
        <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] divide-y divide-[var(--border-hairline)]">
          <div className="px-4 py-3 flex items-center justify-between text-xs font-medium text-[var(--text-muted)]">
            <span>{isId ? 'Daftar Tiket' : 'Support Queue'}</span>
            <span className="font-mono-tabular">{tickets.length}</span>
          </div>
          {loading ? (
            <div className="p-6 text-xs text-[var(--text-muted)]">Loading tickets...</div>
          ) : tickets.length === 0 ? (
            <div className="p-6 text-xs text-[var(--text-muted)]">
              {isId ? 'Belum ada tiket dukungan ditemukan.' : 'No support tickets found.'}
            </div>
          ) : (
            tickets.map((ticket) => {
              const active = activeTicket?.id === ticket.id;
              return (
                <button
                  key={ticket.id}
                  type="button"
                  onClick={() => setSelectedId(ticket.id)}
                  className={`w-full text-left p-4 space-y-1.5 transition-colors cursor-pointer ${
                    active ? 'bg-[var(--bg-subtle)]' : 'hover:bg-[var(--bg-subtle)]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-[var(--text-muted)]">
                    <span>
                      {ticket.ticketCode} · {ticket.category} · {ticket.priority}
                    </span>
                    <span className="font-semibold text-[var(--text-primary)] uppercase">
                      {ticket.status}
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-[var(--text-primary)] line-clamp-1">
                    {ticket.subject}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
                    {ticket.requesterName} · {ticket.messages.length} msgs
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Conversation Thread */}
        <div className="lg:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5">
          {activeTicket ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-mono-tabular text-xs text-[var(--text-muted)]">
                    <TicketCheck className="w-4 h-4 text-[var(--accent-primary)]" />
                    <span>
                      {activeTicket.ticketCode} · {activeTicket.category} · {activeTicket.priority}
                      {activeTicket.bookingCode ? ` · ${activeTicket.bookingCode}` : ''}
                    </span>
                  </div>
                  <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                    {activeTicket.subject}
                  </h2>
                  <p className="text-xs text-[var(--text-muted)] font-mono-tabular">
                    {activeTicket.requesterName} ({activeTicket.requesterEmail})
                  </p>
                </div>

                {canStaffUpdate ? (
                  <select
                    value={activeTicket.status}
                    onChange={(e) =>
                      handleStatusChange(activeTicket.id, e.target.value as SupportTicket['status'])
                    }
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-mono-tabular"
                  >
                    <option value="open">OPEN</option>
                    <option value="in_progress">IN PROGRESS</option>
                    <option value="resolved">RESOLVED</option>
                    <option value="closed">CLOSED</option>
                  </select>
                ) : (
                  <span className="font-mono-tabular text-xs font-semibold uppercase text-[var(--text-primary)]">
                    {activeTicket.status}
                  </span>
                )}
              </div>

              <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
                {activeTicket.messages.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                      <span>
                        <strong className="text-[var(--text-primary)]">{m.senderName}</strong> ·{' '}
                        {m.senderRole}
                      </span>
                      <span>{new Date(m.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
                      {m.message}
                    </p>
                  </div>
                ))}
              </div>

              <form onSubmit={handleSendReply} className="space-y-3 border-t border-[var(--border-hairline)] pt-4 text-xs">
                {!user && (
                  <input
                    type="text"
                    placeholder={isId ? 'Nama pengirim balasan' : 'Your display name'}
                    value={replyName}
                    onChange={(e) => setReplyName(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                  />
                )}
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    placeholder={isId ? 'Tulis balasan tiket...' : 'Write a reply to this ticket...'}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{isId ? 'Balas' : 'Reply'}</span>
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="py-12 text-center text-xs text-[var(--text-muted)] space-y-2">
              <MessageSquare className="w-6 h-6 mx-auto opacity-50" />
              <p>{isId ? 'Pilih tiket untuk membaca percakapan.' : 'Select a ticket to inspect thread.'}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
