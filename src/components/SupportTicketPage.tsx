import React from 'react';
import {
  AppLanguage,
  Merchant,
  SupportTicket,
  SupportTicketCategory,
  SupportTicketPriority,
  SupportTicketStatus,
  UserProfile,
} from '../types/platform.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { formatRoleBadge } from '../lib/rbac.ts';
import { safeParseJsonResponse } from '../lib/safe-json.ts';
import { Clock, MessageSquare, Plus, Search, Send, TicketCheck } from 'lucide-react';

interface SupportTicketPageProps {
  language: AppLanguage;
  user: UserProfile | null;
  merchants: Merchant[];
  initialTickets?: SupportTicket[];
  embedded?: boolean;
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
  embedded = false,
  onRefreshData,
}) => {
  const isId = language === 'id';
  const [tickets, setTickets] = React.useState<SupportTicket[]>(initialTickets);
  const [statusFilter, setStatusFilter] = React.useState<'all' | SupportTicketStatus>('all');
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

  // Independent per-ticket reply drafts and busy states
  const [replyDrafts, setReplyDrafts] = React.useState<Record<number, string>>({});
  const [guestReplyNames, setGuestReplyNames] = React.useState<Record<number, string>>({});
  const [submitting, setSubmitting] = React.useState(false);
  const [submittingReplyId, setSubmittingReplyId] = React.useState<number | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = React.useState<number | null>(null);
  const [feedback, setFeedback] = React.useState('');
  const [error, setError] = React.useState('');
  const loadedFromApiRef = React.useRef(false);

  React.useEffect(() => {
    if (!loadedFromApiRef.current && initialTickets.length > 0) {
      setTickets(initialTickets);
    }
  }, [initialTickets]);

  React.useEffect(() => {
    if (user) {
      if (!requesterName) setRequesterName(user.fullName);
      if (!requesterEmail) setRequesterEmail(user.email);
    }
  }, [user, requesterName, requesterEmail]);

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
      const { data, errorMessage } = await safeParseJsonResponse<{ tickets?: SupportTicket[] }>(res);
      if (!res.ok || !data) throw new Error(errorMessage || 'Failed to load tickets');
      const list: SupportTicket[] = data.tickets || [];
      loadedFromApiRef.current = true;
      setTickets(list);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadTickets();
  }, [loadTickets, user?.uid]);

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
      const { data, errorMessage } = await safeParseJsonResponse<{ ticket?: SupportTicket }>(res);
      if (!res.ok || !data?.ticket) throw new Error(errorMessage || 'Failed to submit ticket');
      setSubject('');
      setBookingCode('');
      setMessage('');
      setShowForm(false);
      setFeedback(
        isId
          ? `Tiket ${data.ticket.ticketCode} berhasil dibuat.`
          : `Support ticket ${data.ticket.ticketCode} created.`
      );
      await loadTickets(lookupCode);
      await onRefreshData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent, ticket: SupportTicket) => {
    e.preventDefault();
    const draft = (replyDrafts[ticket.id] || '').trim();
    if (!draft) return;
    setSubmittingReplyId(ticket.id);
    setError('');
    setFeedback('');
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`/api/tickets/${ticket.id}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          senderName: user?.fullName || guestReplyNames[ticket.id] || ticket.requesterName,
          message: draft,
        }),
      });
      const { errorMessage } = await safeParseJsonResponse(res);
      if (!res.ok) throw new Error(errorMessage || 'Reply failed');
      setReplyDrafts((prev) => ({ ...prev, [ticket.id]: '' }));
      setFeedback(
        isId
          ? `Balasan terkirim ke tiket ${ticket.ticketCode}.`
          : `Reply posted to ticket ${ticket.ticketCode}.`
      );
      await loadTickets(lookupCode);
      await onRefreshData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmittingReplyId(null);
    }
  };

  const canStaffUpdate =
    user &&
    ['super_admin', 'admin', 'merchant', 'photographer', 'staff'].includes(user.role);

  const handleStatusChange = async (ticketId: number, status: SupportTicketStatus) => {
    setUpdatingStatusId(ticketId);
    setError('');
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
      const { errorMessage } = await safeParseJsonResponse(res);
      if (!res.ok) throw new Error(errorMessage || 'Status update failed');
      await loadTickets(lookupCode);
      await onRefreshData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const filteredTickets = React.useMemo(() => {
    if (statusFilter === 'all') return tickets;
    return tickets.filter((t) => t.status === statusFilter);
  }, [tickets, statusFilter]);

  const statusTone = (status: SupportTicketStatus) => {
    if (status === 'resolved' || status === 'closed') {
      return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    }
    if (status === 'in_progress') {
      return 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    }
    return 'border-[var(--accent-primary)]/40 bg-[var(--accent-primary)]/10 text-[var(--text-primary)]';
  };

  return (
    <section
      className={
        embedded
          ? 'space-y-6'
          : 'mx-auto max-w-[1360px] px-6 py-12 space-y-8'
      }
    >
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div>
          {embedded ? (
            <h2 className="font-editorial text-2xl font-semibold text-[var(--text-primary)]">
              {isId ? 'Pusat Tiket Dukungan (1 Tiket per Kotak)' : 'Support Tickets Queue (1 Card per Ticket)'}
            </h2>
          ) : (
            <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--text-primary)]">
              {isId ? 'Pusat Bantuan & Tiket Dukungan' : 'Support & Ticket Resolution Center'}
            </h1>
          )}
          <p className="mt-1.5 text-xs sm:text-sm text-[var(--text-muted)] max-w-2xl">
            {isId
              ? 'Setiap tiket ditampilkan dalam kotak bagian terpisah lengkap dengan riwayat pesan, status, dan balasan langsung.'
              : 'Every ticket renders in its own standalone section card with full thread history, inline status controls, and direct reply.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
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

      {/* Status Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', labelId: 'Semua Tiket', labelEn: 'All Tickets' },
              { id: 'open', labelId: 'Open', labelEn: 'Open' },
              { id: 'in_progress', labelId: 'In Progress', labelEn: 'In Progress' },
              { id: 'resolved', labelId: 'Resolved', labelEn: 'Resolved' },
              { id: 'closed', labelId: 'Closed', labelEn: 'Closed' },
            ] as const
          ).map((tab) => {
            const count =
              tab.id === 'all'
                ? tickets.length
                : tickets.filter((t) => t.status === tab.id).length;
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg border font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isId ? tab.labelId : tab.labelEn} ({count})
              </button>
            );
          })}
        </div>

        <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
          {filteredTickets.length}{' '}
          {isId ? 'kotak tiket ditampilkan' : 'ticket section cards displayed'}
        </span>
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
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              {isId ? 'Kirim Tiket Dukungan Baru' : 'Submit Support Request'}
            </h3>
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

      {/* Stacked 1-Ticket-Per-Section Cards */}
      {loading && tickets.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-muted)]">
          {isId ? 'Memuat tiket dukungan...' : 'Loading support tickets...'}
        </div>
      ) : filteredTickets.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-10 text-center text-xs text-[var(--text-muted)] space-y-2">
          <MessageSquare className="w-6 h-6 mx-auto opacity-50" />
          <p>
            {isId
              ? 'Belum ada tiket dukungan pada filter ini.'
              : 'No support tickets match the active filter.'}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {filteredTickets.map((ticket) => {
            const studio = merchants.find((m) => m.id === ticket.merchantId);
            const draft = replyDrafts[ticket.id] || '';
            const isReplying = submittingReplyId === ticket.id;
            const isUpdatingStatus = updatingStatusId === ticket.id;

            return (
              <article
                key={ticket.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 sm:p-6 space-y-4"
              >
                {/* Ticket Header Bar */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                      <TicketCheck className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                      <span className="font-semibold text-[var(--text-primary)]">
                        {ticket.ticketCode}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{ticket.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="uppercase">{ticket.priority}</span>
                      {ticket.bookingCode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Booking {ticket.bookingCode}</span>
                        </>
                      )}
                      {studio && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{studio.studioName}</span>
                        </>
                      )}
                    </div>

                    <h3 className="font-display text-base sm:text-lg font-semibold text-[var(--text-primary)]">
                      {ticket.subject}
                    </h3>

                    <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                      <span>
                        {ticket.requesterName} ({ticket.requesterEmail})
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(ticket.updatedAt || ticket.createdAt).toLocaleString()}
                      </span>
                      <span>{ticket.messages.length} msgs</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {canStaffUpdate ? (
                      <select
                        aria-label={`Status for ${ticket.ticketCode}`}
                        disabled={isUpdatingStatus}
                        value={ticket.status}
                        onChange={(e) =>
                          handleStatusChange(ticket.id, e.target.value as SupportTicketStatus)
                        }
                        className={`rounded-lg border px-3 py-1.5 text-xs font-mono-tabular font-semibold uppercase cursor-pointer ${statusTone(
                          ticket.status
                        )}`}
                      >
                        <option value="open">OPEN</option>
                        <option value="in_progress">IN PROGRESS</option>
                        <option value="resolved">RESOLVED</option>
                        <option value="closed">CLOSED</option>
                      </select>
                    ) : (
                      <span
                        className={`rounded-md border px-2.5 py-1 font-mono-tabular text-[11px] font-semibold uppercase ${statusTone(
                          ticket.status
                        )}`}
                      >
                        {ticket.status}
                      </span>
                    )}
                  </div>
                </div>

                {/* Full Ticket Conversation Thread */}
                <div className="space-y-2.5 max-h-[320px] overflow-y-auto pr-1">
                  {ticket.messages.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-1 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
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

                {/* Inline Per-Ticket Reply Form */}
                <form
                  onSubmit={(e) => handleSendReply(e, ticket)}
                  className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3.5 text-xs"
                >
                  {!user && (
                    <input
                      type="text"
                      placeholder={isId ? 'Nama pengirim balasan' : 'Your display name'}
                      value={guestReplyNames[ticket.id] || ''}
                      onChange={(e) =>
                        setGuestReplyNames((prev) => ({
                          ...prev,
                          [ticket.id]: e.target.value,
                        }))
                      }
                      className="w-full sm:w-64 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5"
                    />
                  )}
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      required
                      placeholder={
                        isId
                          ? `Tulis balasan untuk ${ticket.ticketCode}...`
                          : `Reply inline to ${ticket.ticketCode}...`
                      }
                      value={draft}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({
                          ...prev,
                          [ticket.id]: e.target.value,
                        }))
                      }
                      className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                    />
                    <button
                      type="submit"
                      disabled={isReplying}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{isReplying ? '...' : isId ? 'Kirim Balasan' : 'Send Reply'}</span>
                    </button>
                  </div>
                </form>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
