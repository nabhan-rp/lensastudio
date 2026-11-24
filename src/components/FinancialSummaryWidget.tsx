import React from 'react';
import { AppCurrency, AppLanguage, Booking, Payment } from '../types/platform.ts';
import { formatCurrency } from '../i18n/translations.ts';
import { Archive, ChevronDown, Download, FileText } from 'lucide-react';

interface FinancialSummaryWidgetProps {
  bookings: Booking[];
  payments: Payment[];
  currency: AppCurrency;
  language: AppLanguage;
  exportLoading: '' | 'pdf' | 'zip' | 'csv';
  onQuickBatchExport: (format: 'pdf' | 'zip' | 'csv') => Promise<void>;
}

interface DailyPoint {
  date: string;
  shortLabel: string;
  paidIdr: number;
  pendingIdr: number;
  invoiceCount: number;
}

const PAID_STATUSES = new Set(['paid', 'confirmed', 'in_progress', 'completed']);

function toDateKey(isoOrDate?: string | null): string {
  const m = String(isoOrDate || '').match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function addDays(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 11) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function formatShortDay(dateStr: string): string {
  const parts = dateStr.split('-');
  return parts.length === 3 ? `${parts[1]}/${parts[2]}` : dateStr;
}

export const FinancialSummaryWidget: React.FC<FinancialSummaryWidgetProps> = ({
  bookings,
  payments,
  currency,
  language,
  exportLoading,
  onQuickBatchExport,
}) => {
  const [windowDays, setWindowDays] = React.useState<14 | 30>(14);
  const [hoveredIdx, setHoveredIdx] = React.useState<number | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const onDocClick = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Build daily Paid Invoice Totals vs Pending Payments series anchored on the active dataset window
  const dailySeries = React.useMemo<DailyPoint[]>(() => {
    const collectedDates: string[] = [];
    for (const p of payments) {
      const k = toDateKey(p.paidAt);
      if (k) collectedDates.push(k);
    }
    for (const b of bookings) {
      const k = toDateKey(b.sessionDate);
      if (k) collectedDates.push(k);
    }
    collectedDates.sort();
    const anchorEndDate =
      collectedDates.length > 0
        ? collectedDates[collectedDates.length - 1]
        : new Date().toISOString().slice(0, 10);

    const bucketMap = new Map<string, { paidIdr: number; pendingIdr: number; invoiceCount: number }>();
    for (let i = windowDays - 1; i >= 0; i -= 1) {
      const key = addDays(anchorEndDate, -i);
      bucketMap.set(key, { paidIdr: 0, pendingIdr: 0, invoiceCount: 0 });
    }

    const firstKey = addDays(anchorEndDate, -(windowDays - 1));
    const paymentByBooking = new Map<number, Payment>();
    for (const p of payments) {
      paymentByBooking.set(p.bookingId, p);
    }

    for (const b of bookings) {
      const linkedPayment = paymentByBooking.get(b.id);
      const paidDate = linkedPayment?.paidAt ? toDateKey(linkedPayment.paidAt) : '';
      const rawKey = PAID_STATUSES.has(b.status) && paidDate ? paidDate : toDateKey(b.sessionDate);
      const effectiveKey =
        rawKey && bucketMap.has(rawKey)
          ? rawKey
          : rawKey && rawKey < firstKey
            ? ''
            : anchorEndDate;
      if (!effectiveKey || !bucketMap.has(effectiveKey)) continue;

      const entry = bucketMap.get(effectiveKey)!;
      const amountIdr =
        b.currency === 'USD' ? Math.round((b.totalAmountUsd || 0) * 15800) : b.totalAmountIdr || 0;

      if (PAID_STATUSES.has(b.status)) {
        entry.paidIdr += amountIdr;
        entry.invoiceCount += 1;
      } else if (b.status === 'pending_payment') {
        entry.pendingIdr += amountIdr;
        entry.invoiceCount += 1;
      }
    }

    return Array.from(bucketMap.entries()).map(([date, vals]) => ({
      date,
      shortLabel: formatShortDay(date),
      paidIdr: vals.paidIdr,
      pendingIdr: vals.pendingIdr,
      invoiceCount: vals.invoiceCount,
    }));
  }, [bookings, payments, windowDays]);

  // Compute totals across all loaded bookings as well as the active window
  const summaryStats = React.useMemo(() => {
    let paidIdr = 0;
    let pendingIdr = 0;
    let paidCount = 0;
    let pendingCount = 0;

    for (const b of bookings) {
      const amt =
        b.currency === 'USD' ? Math.round((b.totalAmountUsd || 0) * 15800) : b.totalAmountIdr || 0;
      if (PAID_STATUSES.has(b.status)) {
        paidIdr += amt;
        paidCount += 1;
      } else if (b.status === 'pending_payment') {
        pendingIdr += amt;
        pendingCount += 1;
      }
    }

    const total = paidIdr + pendingIdr;
    const settledRatePct = total > 0 ? Math.round((paidIdr / total) * 100) : 100;
    return { paidIdr, pendingIdr, paidCount, pendingCount, settledRatePct };
  }, [bookings]);

  // SVG chart coordinate math
  const width = 760;
  const height = 220;
  const padLeft = 58;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const maxValIdr = Math.max(
    1000000,
    ...dailySeries.map((d) => Math.max(d.paidIdr, d.pendingIdr))
  );

  const points = dailySeries.map((d, idx) => {
    const x =
      dailySeries.length <= 1
        ? padLeft + plotWidth / 2
        : padLeft + (idx / (dailySeries.length - 1)) * plotWidth;
    const yPaid = padTop + plotHeight - (d.paidIdr / maxValIdr) * plotHeight;
    const yPending = padTop + plotHeight - (d.pendingIdr / maxValIdr) * plotHeight;
    return { ...d, idx, x, yPaid, yPending };
  });

  const paidPolyline = points.map((p) => `${p.x.toFixed(1)},${p.yPaid.toFixed(1)}`).join(' ');
  const pendingPolyline = points.map((p) => `${p.x.toFixed(1)},${p.yPending.toFixed(1)}`).join(' ');
  const paidAreaPath =
    points.length > 1
      ? `M ${points[0].x.toFixed(1)},${(padTop + plotHeight).toFixed(1)} ` +
        points.map((p) => `L ${p.x.toFixed(1)},${p.yPaid.toFixed(1)}`).join(' ') +
        ` L ${points[points.length - 1].x.toFixed(1)},${(padTop + plotHeight).toFixed(1)} Z`
      : '';

  const yTicks = [0, 0.5, 1].map((ratio) => {
    const val = Math.round(maxValIdr * ratio);
    const y = padTop + plotHeight - ratio * plotHeight;
    const label =
      currency === 'USD'
        ? `$${Math.round(val / 15800)}`
        : val >= 1000000
          ? `${(val / 1000000).toFixed(1)}M`
          : `${Math.round(val / 1000)}K`;
    return { val, y, label };
  });

  const activePoint = hoveredIdx !== null ? points[hoveredIdx] : null;
  const labelStride = windowDays === 30 ? 5 : 2;

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="font-display text-base font-semibold text-[var(--text-primary)]">
            {language === 'id' ? 'Ringkasan Keuangan Harian' : 'Financial Summary'}
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
            <span>
              {language === 'id'
                ? 'Total invoice lunas harian vs. pembayaran tertunda'
                : 'Daily paid invoice totals vs. pending receivables'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
              <span className="inline-block w-3 h-0.5 bg-[#16A34A]" />
              Paid Invoices
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
              <span className="inline-block w-3 h-0.5 border-t-2 border-dashed border-[#D97706]" />
              Pending Payments
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {/* 14D / 30D Window Toggle */}
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={() => setWindowDays(14)}
              className={`px-3 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                windowDays === 14
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              14D
            </button>
            <button
              type="button"
              onClick={() => setWindowDays(30)}
              className={`px-3 py-1 rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                windowDays === 30
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              30D
            </button>
          </div>

          {/* Quick-Action Batch Accounting Export Dropdown */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              disabled={exportLoading !== ''}
              onClick={() => setExportMenuOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold whitespace-nowrap shrink-0 cursor-pointer hover:opacity-90 disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {exportLoading
                  ? `Exporting ${exportLoading.toUpperCase()}...`
                  : 'Quick Batch Export'}
              </span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {exportMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-52 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-lg py-1 z-30">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onQuickBatchExport('pdf');
                  }}
                  className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs hover:bg-[var(--bg-subtle)] whitespace-nowrap cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  <span>Export Merged PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onQuickBatchExport('zip');
                  }}
                  className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs hover:bg-[var(--bg-subtle)] whitespace-nowrap cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  <span>Export Invoices ZIP</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onQuickBatchExport('csv');
                  }}
                  className="w-full flex items-center gap-2 px-3.5 py-2 text-left text-xs hover:bg-[var(--bg-subtle)] whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  <span>Export Accounting CSV</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Key Tabular Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-y border-[var(--border-hairline)] py-3.5 text-xs">
        <div>
          <div className="text-[var(--text-muted)]">
            {language === 'id' ? 'Total Invoice Lunas' : 'Paid Invoice Totals'}
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono-tabular">
            <span className="text-lg font-semibold text-emerald-700 dark:text-emerald-400">
              {formatCurrency(
                summaryStats.paidIdr,
                Math.round(summaryStats.paidIdr / 15800),
                currency
              )}
            </span>
            <span className="text-[var(--text-muted)]">· {summaryStats.paidCount} paid</span>
          </div>
        </div>

        <div>
          <div className="text-[var(--text-muted)]">
            {language === 'id' ? 'Pembayaran Tertunda' : 'Pending Payments'}
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono-tabular">
            <span className="text-lg font-semibold text-amber-700 dark:text-amber-400">
              {formatCurrency(
                summaryStats.pendingIdr,
                Math.round(summaryStats.pendingIdr / 15800),
                currency
              )}
            </span>
            <span className="text-[var(--text-muted)]">· {summaryStats.pendingCount} unpaid</span>
          </div>
        </div>

        <div>
          <div className="text-[var(--text-muted)]">
            {language === 'id' ? 'Rasio Penyelesaian' : 'Collection Settlement Rate'}
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono-tabular">
            <span className="text-lg font-semibold text-[var(--text-primary)]">
              {summaryStats.settledRatePct}%
            </span>
            <span className="text-[var(--text-muted)]">· {windowDays}-day view</span>
          </div>
        </div>
      </div>

      {/* Interactive Dual-Series SVG Line Chart */}
      <div className="relative">
        {activePoint && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-xs font-mono-tabular">
            <span className="font-semibold text-[var(--text-primary)]">{activePoint.date}</span>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-emerald-700 dark:text-emerald-400">
                Paid:{' '}
                {formatCurrency(
                  activePoint.paidIdr,
                  Math.round(activePoint.paidIdr / 15800),
                  currency
                )}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 dark:text-amber-400">
                Pending:{' '}
                {formatCurrency(
                  activePoint.pendingIdr,
                  Math.round(activePoint.pendingIdr / 15800),
                  currency
                )}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-[var(--text-muted)]">{activePoint.invoiceCount} invoices</span>
            </div>
          </div>
        )}

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-56 overflow-visible select-none"
          role="img"
          aria-label="Daily paid invoice totals and pending payments line chart"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <defs>
            <linearGradient id="paidAreaFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#16A34A" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#16A34A" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal Gridlines & Y Labels */}
          {yTicks.map((tick) => (
            <g key={tick.y}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={tick.y}
                y2={tick.y}
                stroke="currentColor"
                className="text-[var(--border-hairline)]"
                strokeDasharray="3 3"
              />
              <text
                x={padLeft - 8}
                y={tick.y + 4}
                textAnchor="end"
                className="fill-[var(--text-muted)] text-[10px] font-mono-tabular"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Hover Vertical Crosshair */}
          {activePoint && (
            <line
              x1={activePoint.x}
              x2={activePoint.x}
              y1={padTop}
              y2={padTop + plotHeight}
              stroke="currentColor"
              className="text-[var(--text-muted)] opacity-50"
              strokeWidth="1"
            />
          )}

          {/* Area & Line Series */}
          {paidAreaPath && <path d={paidAreaPath} fill="url(#paidAreaFill)" />}
          <polyline
            fill="none"
            stroke="#16A34A"
            strokeWidth="2.25"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={paidPolyline}
          />
          <polyline
            fill="none"
            stroke="#D97706"
            strokeWidth="2"
            strokeDasharray="6 4"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={pendingPolyline}
          />

          {/* Data Nodes + X-axis Labels + Hover Hit Columns */}
          {points.map((p, idx) => {
            const isHovered = hoveredIdx === idx;
            const colWidth = plotWidth / Math.max(1, points.length);
            return (
              <g key={p.date}>
                {(p.paidIdr > 0 || isHovered) && (
                  <circle
                    cx={p.x}
                    cy={p.yPaid}
                    r={isHovered ? 4.5 : 3}
                    fill="#16A34A"
                    stroke="var(--bg-surface)"
                    strokeWidth="1.5"
                  />
                )}
                {(p.pendingIdr > 0 || isHovered) && (
                  <rect
                    x={p.x - (isHovered ? 4 : 2.5)}
                    y={p.yPending - (isHovered ? 4 : 2.5)}
                    width={isHovered ? 8 : 5}
                    height={isHovered ? 8 : 5}
                    transform={`rotate(45 ${p.x} ${p.yPending})`}
                    fill="#D97706"
                    stroke="var(--bg-surface)"
                    strokeWidth="1.2"
                  />
                )}

                {(idx % labelStride === 0 || idx === points.length - 1) && (
                  <text
                    x={p.x}
                    y={height - 8}
                    textAnchor="middle"
                    className="fill-[var(--text-muted)] text-[10px] font-mono-tabular"
                  >
                    {p.shortLabel}
                  </text>
                )}

                <rect
                  x={p.x - colWidth / 2}
                  y={padTop}
                  width={colWidth}
                  height={plotHeight}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoveredIdx(idx)}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
