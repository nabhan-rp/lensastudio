import React from 'react';
import {
  AppCurrency,
  AppLanguage,
  Booking,
  Merchant,
  PackageItem,
  UserProfile,
} from '../types/platform.ts';
import { formatCurrency } from '../i18n/translations.ts';
import {
  AlertTriangle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Eye,
  GripVertical,
  QrCode,
  Save,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';

export interface QuickUpdateBookingPayload {
  status?: Booking['status'];
  sessionDate?: string;
  startTime?: string;
  endTime?: string;
  merchantId?: number;
  notes?: string;
}

interface AdminCalendarPanelProps {
  language: AppLanguage;
  currency: AppCurrency;
  bookings: Booking[];
  merchants: Merchant[];
  packages: PackageItem[];
  usersList?: UserProfile[];
  onPreviewInvoice: (booking: Booking) => void;
  onOpenDynamicQris: (booking: Booking) => void;
  onCancelBooking: (booking: Booking) => Promise<void>;
  onQuickUpdateBooking?: (booking: Booking, updates: QuickUpdateBookingPayload) => Promise<void>;
}

function parseMinutes(hhmm: string): number {
  const m = String(hhmm || '09:00').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return 540;
  return Number(m[1]) * 60 + Number(m[2]);
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const safeAEnd = aEnd > aStart ? aEnd : aStart + 60;
  const safeBEnd = bEnd > bStart ? bEnd : bStart + 60;
  return aStart < safeBEnd && bStart < safeAEnd;
}

export function extractAssignedPhotographer(notes?: string): string {
  const m = String(notes || '').match(/\[Photographer:\s*([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

export function applyAssignedPhotographerToNotes(notes: string, photographer: string): string {
  const cleaned = String(notes || '')
    .replace(/\[Photographer:\s*[^\]]+\]\s*/gi, '')
    .trim();
  const trimmedName = photographer.trim();
  if (!trimmedName) return cleaned;
  return `[Photographer: ${trimmedName}]${cleaned ? ` ${cleaned}` : ''}`;
}

export const AdminCalendarPanel: React.FC<AdminCalendarPanelProps> = ({
  language,
  currency,
  bookings,
  merchants,
  packages,
  usersList = [],
  onPreviewInvoice,
  onOpenDynamicQris,
  onCancelBooking,
  onQuickUpdateBooking,
}) => {
  const initialMonth = React.useMemo(() => {
    const firstActive = bookings.find((b) => b.status !== 'cancelled');
    return firstActive?.sessionDate?.slice(0, 7) || '2026-11';
  }, [bookings]);

  const [selectedMonth, setSelectedMonth] = React.useState(initialMonth);
  const [selectedMerchantFilter, setSelectedMerchantFilter] = React.useState<'all' | number>('all');
  const [resourceMode, setResourceMode] = React.useState<'studio' | 'photographer'>('studio');
  const [selectedDate, setSelectedDate] = React.useState<string>(() => {
    const match = bookings.find((b) => b.sessionDate.startsWith(initialMonth));
    return match?.sessionDate || `${initialMonth}-15`;
  });

  // Drag-and-drop rescheduling state
  const [draggingBookingId, setDraggingBookingId] = React.useState<number | null>(null);
  const [dragOverDate, setDragOverDate] = React.useState<string | null>(null);
  const [savingDrop, setSavingDrop] = React.useState(false);

  // Slide-over Quick Edit Drawer state
  const [drawerBooking, setDrawerBooking] = React.useState<Booking | null>(null);
  const [editDate, setEditDate] = React.useState('');
  const [editStart, setEditStart] = React.useState('09:00');
  const [editEnd, setEditEnd] = React.useState('12:00');
  const [editStatus, setEditStatus] = React.useState<Booking['status']>('confirmed');
  const [editMerchantId, setEditMerchantId] = React.useState<number>(1);
  const [editPhotographer, setEditPhotographer] = React.useState('');
  const [editNotesBody, setEditNotesBody] = React.useState('');
  const [savingDrawer, setSavingDrawer] = React.useState(false);

  const openQuickEdit = (b: Booking) => {
    setDrawerBooking(b);
    setEditDate(b.sessionDate);
    setEditStart(b.startTime);
    setEditEnd(b.endTime);
    setEditStatus(b.status);
    setEditMerchantId(b.merchantId);
    setEditPhotographer(extractAssignedPhotographer(b.notes));
    setEditNotesBody(
      String(b.notes || '')
        .replace(/\[Photographer:\s*[^\]]+\]\s*/gi, '')
        .trim()
    );
  };

  const photographerPresets = React.useMemo(() => {
    const names = new Set<string>([
      'Raka Pradipta (Lead Photographer)',
      'Maya Kusuma (Editorial Shoot)',
      'Dimas Wijaya (Portrait & Lighting)',
      'Nadia Ardianti (Commercial Crew)',
    ]);
    usersList
      .filter((u) => ['photographer', 'merchant', 'staff'].includes(u.role))
      .forEach((u) => {
        if (u.fullName) names.add(u.fullName);
      });
    return Array.from(names);
  }, [usersList]);

  // Compute active bookings & detect resource interval overlaps
  const analysis = React.useMemo(() => {
    const active = bookings.filter((b) => {
      if (b.status === 'cancelled') return false;
      if (selectedMerchantFilter !== 'all' && b.merchantId !== selectedMerchantFilter) return false;
      return true;
    });

    const conflictsByBookingId = new Map<number, Booking[]>();
    const overlappingDates = new Set<string>();

    const byDateAndResource = new Map<string, Booking[]>();
    for (const b of active) {
      const m = merchants.find((x) => x.id === b.merchantId);
      const assignedPhotog = extractAssignedPhotographer(b.notes);
      const resourceKey =
        resourceMode === 'studio'
          ? `studio:${b.merchantId}`
          : `photographer:${assignedPhotog || m?.ownerUid || b.merchantId}`;
      const compositeKey = `${b.sessionDate}|${resourceKey}`;
      const list = byDateAndResource.get(compositeKey) || [];
      list.push(b);
      byDateAndResource.set(compositeKey, list);
    }

    for (const list of byDateAndResource.values()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          const a = list[i];
          const b = list[j];
          const aStart = parseMinutes(a.startTime);
          const aEnd = parseMinutes(a.endTime);
          const bStart = parseMinutes(b.startTime);
          const bEnd = parseMinutes(b.endTime);

          if (intervalsOverlap(aStart, aEnd, bStart, bEnd)) {
            overlappingDates.add(a.sessionDate);
            const arrA = conflictsByBookingId.get(a.id) || [];
            arrA.push(b);
            conflictsByBookingId.set(a.id, arrA);

            const arrB = conflictsByBookingId.get(b.id) || [];
            arrB.push(a);
            conflictsByBookingId.set(b.id, arrB);
          }
        }
      }
    }

    const bookingsByDate = new Map<string, Booking[]>();
    for (const b of active) {
      const list = bookingsByDate.get(b.sessionDate) || [];
      list.push(b);
      bookingsByDate.set(b.sessionDate, list);
    }

    for (const list of bookingsByDate.values()) {
      list.sort((x, y) => parseMinutes(x.startTime) - parseMinutes(y.startTime));
    }

    const sortedConflictDates = Array.from(overlappingDates).sort();
    return {
      activeBookings: active,
      conflictsByBookingId,
      overlappingDates,
      sortedConflictDates,
      bookingsByDate,
    };
  }, [bookings, merchants, selectedMerchantFilter, resourceMode]);

  // Prospective overlap detection inside Quick Edit drawer
  const drawerProspectiveConflicts = React.useMemo(() => {
    if (!drawerBooking || editStatus === 'cancelled') return [];
    const eStart = parseMinutes(editStart);
    const eEnd = parseMinutes(editEnd);
    return bookings.filter((other) => {
      if (other.id === drawerBooking.id || other.status === 'cancelled') return false;
      if (other.sessionDate !== editDate) return false;
      if (other.merchantId !== editMerchantId) return false;
      return intervalsOverlap(eStart, eEnd, parseMinutes(other.startTime), parseMinutes(other.endTime));
    });
  }, [drawerBooking, editDate, editStart, editEnd, editMerchantId, editStatus, bookings]);

  // Build calendar cells for selectedMonth (YYYY-MM)
  const calendarCells = React.useMemo(() => {
    const [yearNum, monthNum] = selectedMonth.split('-').map(Number);
    const y = yearNum || 2026;
    const m = monthNum || 11;
    const firstDayUtc = new Date(Date.UTC(y, m - 1, 1));
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const startOffset = (firstDayUtc.getUTCDay() + 6) % 7;

    const cells: Array<{ date: string | null; dayNum: number | null }> = [];
    for (let i = 0; i < startOffset; i += 1) {
      cells.push({ date: null, dayNum: null });
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      const dateStr = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ date: dateStr, dayNum: d });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ date: null, dayNum: null });
    }
    return cells;
  }, [selectedMonth]);

  const shiftMonth = (delta: number) => {
    const [y, m] = selectedMonth.split('-').map(Number);
    const dt = new Date(Date.UTC(y || 2026, (m || 11) - 1 + delta, 1));
    const nextMonth = dt.toISOString().slice(0, 7);
    setSelectedMonth(nextMonth);
    setSelectedDate(`${nextMonth}-01`);
  };

  const handleDropOnDate = async (targetDate: string) => {
    setDragOverDate(null);
    if (!draggingBookingId || !onQuickUpdateBooking) {
      setDraggingBookingId(null);
      return;
    }
    const dragged = bookings.find((b) => b.id === draggingBookingId);
    setDraggingBookingId(null);
    if (!dragged || dragged.sessionDate === targetDate) return;

    setSavingDrop(true);
    try {
      await onQuickUpdateBooking(dragged, { sessionDate: targetDate });
      setSelectedDate(targetDate);
    } finally {
      setSavingDrop(false);
    }
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawerBooking || !onQuickUpdateBooking) return;
    setSavingDrawer(true);
    try {
      const mergedNotes = applyAssignedPhotographerToNotes(editNotesBody, editPhotographer);
      await onQuickUpdateBooking(drawerBooking, {
        status: editStatus,
        sessionDate: editDate,
        startTime: editStart,
        endTime: editEnd,
        merchantId: editMerchantId,
        notes: mergedNotes,
      });
      setSelectedDate(editDate);
      setDrawerBooking(null);
    } finally {
      setSavingDrawer(false);
    }
  };

  const selectedDayBookings = analysis.bookingsByDate.get(selectedDate) || [];
  const totalConflictedBookings = analysis.conflictsByBookingId.size;

  return (
    <div className="space-y-6 text-xs relative">
      {/* Header & Controls */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display text-base font-semibold text-[var(--text-primary)]">
              <Calendar className="w-4 h-4 text-[var(--accent-primary)]" />
              <span>
                {language === 'id'
                  ? 'Kalender Studio, Drag-and-Drop Reschedule & Quick Edit'
                  : 'Admin Studio Calendar, Drag-and-Drop Reschedule & Quick Edit'}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              Drag any booking onto another date to reschedule instantly, or click a booking for Quick Edit status &amp; photographer assignment.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Month Controls */}
            <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                aria-label="Previous Month"
                className="p-1.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => {
                  setSelectedMonth(e.target.value);
                  setSelectedDate(`${e.target.value}-01`);
                }}
                className="bg-transparent px-2 py-1 font-mono-tabular text-xs outline-none"
              />
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                aria-label="Next Month"
                className="p-1.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Merchant Filter */}
            <select
              value={selectedMerchantFilter}
              onChange={(e) =>
                setSelectedMerchantFilter(
                  e.target.value === 'all' ? 'all' : Number(e.target.value)
                )
              }
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="all">All Studios &amp; Branches</option>
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.studioName}
                </option>
              ))}
            </select>

            {/* Resource Mode Switch */}
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-hairline)]">
              <button
                type="button"
                onClick={() => setResourceMode('studio')}
                className={`px-3 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                  resourceMode === 'studio'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                Studio Slot
              </button>
              <button
                type="button"
                onClick={() => setResourceMode('photographer')}
                className={`px-3 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                  resourceMode === 'photographer'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                Photographer Resource
              </button>
            </div>
          </div>
        </div>

        {/* Conflict Summary Banner */}
        {totalConflictedBookings > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-red-700 dark:text-red-300">
            <div className="flex items-center gap-2 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {totalConflictedBookings} overlapping booking(s) detected across{' '}
                {analysis.sortedConflictDates.length} date(s) ({resourceMode} resource check).
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                const firstDate = analysis.sortedConflictDates[0];
                if (firstDate) {
                  setSelectedMonth(firstDate.slice(0, 7));
                  setSelectedDate(firstDate);
                }
              }}
              className="px-3 py-1.5 rounded-md bg-red-600 text-white font-semibold hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Jump to First Conflict ({analysis.sortedConflictDates[0]})
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-emerald-700 dark:text-emerald-300 font-medium">
            <span>
              No overlapping double-bookings found for active {resourceMode} schedules.
            </span>
            {savingDrop && (
              <span className="font-mono-tabular text-[11px]">Rescheduling drop...</span>
            )}
          </div>
        )}
      </div>

      {/* Calendar Grid + Selected Day Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Monthly Grid */}
        <div className="xl:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
          <div className="grid grid-cols-7 gap-2 mb-2 text-center font-medium text-[var(--text-muted)]">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <div key={d} className="py-1">
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-2">
            {calendarCells.map((cell, idx) => {
              if (!cell.date) {
                return (
                  <div
                    key={`empty-${idx}`}
                    className="min-h-[88px] rounded-lg border border-transparent bg-[var(--bg-subtle)]/30"
                  />
                );
              }
              const dayBookings = analysis.bookingsByDate.get(cell.date) || [];
              const hasOverlap = analysis.overlappingDates.has(cell.date);
              const isSelected = selectedDate === cell.date;
              const isDragTarget = dragOverDate === cell.date;
              const conflictCount = dayBookings.filter((b) =>
                analysis.conflictsByBookingId.has(b.id)
              ).length;

              return (
                <div
                  key={cell.date}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedDate(cell.date!)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedDate(cell.date!);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverDate !== cell.date) setDragOverDate(cell.date!);
                  }}
                  onDragLeave={() => {
                    if (dragOverDate === cell.date) setDragOverDate(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDropOnDate(cell.date!);
                  }}
                  className={`min-h-[88px] rounded-lg border p-2 text-left flex flex-col justify-between transition-colors cursor-pointer ${
                    isDragTarget
                      ? 'border-dashed border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 ring-1 ring-[var(--accent-primary)]'
                      : hasOverlap
                        ? isSelected
                          ? 'border-red-600 bg-red-500/15 ring-1 ring-red-500/50'
                          : 'border-red-500/60 bg-red-500/5 hover:bg-red-500/10'
                        : isSelected
                          ? 'border-[var(--accent-primary)] bg-[var(--bg-subtle)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono-tabular font-semibold text-[var(--text-primary)]">
                      {cell.dayNum}
                    </span>
                    {hasOverlap && (
                      <span
                        className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400"
                        title="Double-booking overlap detected"
                      >
                        <AlertTriangle className="w-3 h-3" />
                        <span>{conflictCount}</span>
                      </span>
                    )}
                  </div>

                  <div className="space-y-1 mt-1 overflow-hidden">
                    {dayBookings.slice(0, 2).map((b) => {
                      const isColliding = analysis.conflictsByBookingId.has(b.id);
                      return (
                        <div
                          key={b.id}
                          draggable
                          onDragStart={(e) => {
                            e.stopPropagation();
                            setDraggingBookingId(b.id);
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', String(b.id));
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedDate(cell.date!);
                            openQuickEdit(b);
                          }}
                          title="Drag to reschedule or click for Quick Edit"
                          className={`flex items-center gap-1 truncate font-mono-tabular text-[10px] px-1 py-0.5 rounded cursor-grab active:cursor-grabbing ${
                            isColliding
                              ? 'bg-red-600/15 text-red-700 dark:text-red-300 font-semibold'
                              : 'bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--accent-primary)] hover:text-[var(--accent-foreground)]'
                          }`}
                        >
                          <GripVertical className="w-2.5 h-2.5 shrink-0 opacity-60" />
                          <span className="truncate">
                            {b.startTime} {b.bookingCode.slice(-4)}
                          </span>
                        </div>
                      );
                    })}
                    {dayBookings.length > 2 && (
                      <div className="text-[10px] text-[var(--text-muted)] font-mono-tabular">
                        +{dayBookings.length - 2} more
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Selected Date Timeline & Conflict Inspector */}
        <div className="xl:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
            <div>
              <h4 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                Schedule for <span className="font-mono-tabular">{selectedDate}</span>
              </h4>
              <p className="text-[var(--text-muted)]">
                {selectedDayBookings.length} booking(s) scheduled · drag cards onto any calendar date
              </p>
            </div>
            {analysis.overlappingDates.has(selectedDate) && (
              <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-semibold">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Double-Booking Alert</span>
              </span>
            )}
          </div>

          {selectedDayBookings.length === 0 ? (
            <div className="py-12 text-center text-[var(--text-muted)]">
              No active bookings on {selectedDate}. Drag a booking onto this cell or pick another date.
            </div>
          ) : (
            <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
              {selectedDayBookings.map((b) => {
                const merchant = merchants.find((m) => m.id === b.merchantId);
                const pkg = packages.find((p) => p.id === b.packageId);
                const collidingWith = analysis.conflictsByBookingId.get(b.id) || [];
                const isConflict = collidingWith.length > 0;
                const assignedPhotographer = extractAssignedPhotographer(b.notes);

                return (
                  <div
                    key={b.id}
                    draggable
                    onDragStart={(e) => {
                      setDraggingBookingId(b.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(b.id));
                    }}
                    className={`rounded-lg border p-3.5 space-y-2.5 transition-colors cursor-grab active:cursor-grabbing ${
                      isConflict
                        ? 'border-red-500/60 bg-red-500/5'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 font-mono-tabular font-semibold text-[var(--text-primary)]">
                          <GripVertical className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <span>
                            {b.startTime} – {b.endTime} · {b.bookingCode}
                          </span>
                        </div>
                        <div className="text-[var(--text-primary)] font-medium">
                          {b.customerName} · {pkg?.title || 'Studio Session'}
                        </div>
                        <div className="text-[var(--text-muted)]">
                          {merchant?.studioName || 'Studio'} · {b.venueName}
                          {assignedPhotographer ? ` · Photog: ${assignedPhotographer}` : ''}
                        </div>
                      </div>
                      <div className="text-right font-mono-tabular">
                        <div className="font-semibold">
                          {formatCurrency(b.totalAmountIdr, b.totalAmountUsd, currency)}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] uppercase">
                          {b.status}
                        </div>
                      </div>
                    </div>

                    {isConflict && (
                      <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-700 dark:text-red-300">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>
                          Overlap detected on {resourceMode === 'studio' ? 'studio slot' : 'photographer'} with{' '}
                          {collidingWith
                            .map((c) => `${c.bookingCode} (${c.startTime}–${c.endTime})`)
                            .join(', ')}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openQuickEdit(b)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Quick Edit</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onPreviewInvoice(b)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>Preview Invoice</span>
                      </button>

                      {b.status === 'pending_payment' && (
                        <button
                          type="button"
                          onClick={() => onOpenDynamicQris(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <QrCode className="w-3 h-3" />
                          <span>Dynamic QRIS</span>
                        </button>
                      )}

                      {isConflict && (
                        <button
                          type="button"
                          onClick={() => onCancelBooking(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-500/40 text-red-700 dark:text-red-300 hover:bg-red-500/10 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <XCircle className="w-3 h-3" />
                          <span>Cancel Duplicate</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Slide-Over Quick Edit Drawer */}
      {drawerBooking && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]" role="dialog" aria-modal="true">
          <div className="w-full max-w-md h-full overflow-y-auto border-l border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] p-6 space-y-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-4">
              <div>
                <h3 className="font-display text-base font-semibold">
                  Quick Edit Booking
                </h3>
                <p className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                  {drawerBooking.bookingCode} · {drawerBooking.customerName}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Quick Edit drawer"
                onClick={() => setDrawerBooking(null)}
                className="p-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {drawerProspectiveConflicts.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-red-700 dark:text-red-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Schedule Overlap Warning</div>
                  <div className="text-[11px]">
                    Overlaps with{' '}
                    {drawerProspectiveConflicts
                      .map((c) => `${c.bookingCode} (${c.startTime}–${c.endTime})`)
                      .join(', ')}
                  </div>
                </div>
              </div>
            )}

            <form onSubmit={handleSaveDrawer} className="space-y-4">
              <div>
                <label className="block text-[var(--text-muted)] mb-1">Booking Status</label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as Booking['status'])}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  <option value="pending_payment">Pending Payment</option>
                  <option value="paid">Paid</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="in_progress">In Progress</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>

              <div>
                <label className="block text-[var(--text-muted)] mb-1">
                  <span className="inline-flex items-center gap-1">
                    <UserCheck className="w-3.5 h-3.5" />
                    Photographer Assignment
                  </span>
                </label>
                <select
                  value={photographerPresets.includes(editPhotographer) ? editPhotographer : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') {
                      setEditPhotographer(e.target.value);
                    }
                  }}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 mb-2"
                >
                  <option value="">Unassigned / Default Studio Lead</option>
                  {photographerPresets.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                  {!photographerPresets.includes(editPhotographer) && editPhotographer && (
                    <option value="__custom__">Custom: {editPhotographer}</option>
                  )}
                </select>
                <input
                  type="text"
                  placeholder="Or type photographer / crew name"
                  value={editPhotographer}
                  onChange={(e) => setEditPhotographer(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-[var(--text-muted)] mb-1">Studio Branch</label>
                <select
                  value={editMerchantId}
                  onChange={(e) => setEditMerchantId(Number(e.target.value))}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                >
                  {merchants.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.studioName} ({m.city})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-3 sm:col-span-1">
                  <label className="block text-[var(--text-muted)] mb-1">Session Date</label>
                  <input
                    type="date"
                    required
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">Start</label>
                  <input
                    type="time"
                    required
                    value={editStart}
                    onChange={(e) => setEditStart(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block text-[var(--text-muted)] mb-1">End</label>
                  <input
                    type="time"
                    required
                    value={editEnd}
                    onChange={(e) => setEditEnd(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono-tabular"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[var(--text-muted)] mb-1">Production Notes</label>
                <textarea
                  rows={2}
                  value={editNotesBody}
                  onChange={(e) => setEditNotesBody(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-4">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onPreviewInvoice(drawerBooking)}
                    className="px-3 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Invoice
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenDynamicQris(drawerBooking)}
                    className="px-3 py-2 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    QRIS
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={savingDrawer || !onQuickUpdateBooking}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingDrawer ? 'Saving...' : 'Save Quick Edit'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
