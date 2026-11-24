import JSZip from 'jszip';
import type {
  Booking,
  InvoiceTaxMode,
  Merchant,
  PackageItem,
  Payment,
} from '../types/platform.ts';
import { buildSequentialInvoiceNumber } from './invoice-pdf.ts';

function csvEscape(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\n');
}

type BulkBookingRow = Omit<Booking, 'status' | 'currency'> & { status: string; currency: string };
type BulkPaymentRow = Omit<Payment, 'gateway' | 'currency' | 'status'> & {
  gateway: string;
  currency: string;
  status: string;
};

export async function generateBulkAccountingZip(params: {
  bookings: BulkBookingRow[];
  payments: BulkPaymentRow[];
  merchants: Merchant[];
  packages: PackageItem[];
  month?: string;
  merchantId?: number | 'all';
  status?: 'all' | 'paid' | 'unpaid';
  taxMode?: InvoiceTaxMode;
  layout?: 'flat' | 'per_merchant';
}) {
  const month = params.month && params.month !== 'all' ? params.month : 'all';
  const statusFilter = params.status || 'all';
  const taxMode: InvoiceTaxMode = params.taxMode === 'exclusive' ? 'exclusive' : 'inclusive';
  const layout = params.layout === 'per_merchant' ? 'per_merchant' : 'flat';

  const paymentByBookingId = new Map<number, BulkPaymentRow>();
  for (const p of params.payments) {
    paymentByBookingId.set(p.bookingId, p);
  }

  const filteredBookings = params.bookings.filter((b) => {
    if (month !== 'all' && !String(b.sessionDate || '').startsWith(month)) return false;
    if (params.merchantId && params.merchantId !== 'all' && b.merchantId !== params.merchantId) {
      return false;
    }
    const pay = paymentByBookingId.get(b.id);
    const isPaid =
      b.status === 'paid' ||
      b.status === 'confirmed' ||
      b.status === 'completed' ||
      pay?.status === 'paid';
    if (statusFilter === 'paid' && !isPaid) return false;
    if (statusFilter === 'unpaid' && isPaid) return false;
    return true;
  });

  const filteredPayments = filteredBookings
    .map((b) => paymentByBookingId.get(b.id))
    .filter((p): p is BulkPaymentRow => Boolean(p));

  const chartOfAccounts = [
    ['1101', 'Cash & Bank QRIS Clearing', 'Asset', 'Debit', 'GoPay / Midtrans / Xendit Settlement'],
    ['1201', 'Accounts Receivable - Client Shoots', 'Asset', 'Debit', 'Pending Invoices (DP & Balance)'],
    ['2101', 'VAT Output Payable (PPN 11%)', 'Liability', 'Credit', 'Indonesian Value Added Tax 11%'],
    ['4001', 'Photography Session Revenue', 'Revenue', 'Credit', 'Studio & Editorial Packages'],
    ['5101', 'Platform Commission & SaaS Expense', 'Expense', 'Debit', 'LensaStudio Usage & Processing Fee'],
  ];

  const buildInvoicesMetadata = (subsetBookings: BulkBookingRow[]) =>
    subsetBookings.map((b) => {
      const m = params.merchants.find((x) => x.id === b.merchantId);
      const pkg = params.packages.find((x) => x.id === b.packageId);
      const pay = paymentByBookingId.get(b.id);
      const isPaid =
        b.status === 'paid' ||
        b.status === 'confirmed' ||
        b.status === 'completed' ||
        pay?.status === 'paid';
      const billedIdr = pay && pay.currency === 'IDR' ? pay.amount : b.totalAmountIdr;
      const subtotalIdr =
        taxMode === 'inclusive' ? Math.round(billedIdr / 1.11) : billedIdr;
      const ppnIdr =
        taxMode === 'inclusive' ? billedIdr - subtotalIdr : Math.round(subtotalIdr * 0.11);
      const grandTotalIdr = taxMode === 'inclusive' ? billedIdr : subtotalIdr + ppnIdr;
      const commissionIdr = Math.round(grandTotalIdr * ((m?.commissionRateBps || 800) / 10000));

      return {
        invoiceNumber: buildSequentialInvoiceNumber(b),
        bookingCode: b.bookingCode,
        merchantId: b.merchantId,
        merchantSlug: m?.slug || `merchant-${b.merchantId}`,
        studioName: m?.studioName || 'LensaStudio',
        packageTitle: pkg?.title || 'Studio Session',
        customerName: b.customerName,
        customerEmail: b.customerEmail,
        sessionDate: b.sessionDate,
        accountingDate: pay?.paidAt ? String(pay.paidAt).slice(0, 10) : b.sessionDate,
        coaDebitAccount: isPaid ? '1101' : '1201',
        coaCreditRevenue: '4001',
        coaCreditTax: '2101',
        coaExpenseCommission: '5101',
        status: isPaid ? 'PAID' : b.status === 'cancelled' ? 'CANCELLED' : 'UNPAID',
        taxMode,
        subtotalIdr,
        ppn11Idr: ppnIdr,
        grandTotalIdr,
        platformCommissionIdr: commissionIdr,
        netMerchantPayoutIdr: grandTotalIdr - commissionIdr,
        gateway: pay?.gateway || 'qris_gopay',
        qrisRef: pay?.externalRef || b.bookingCode,
      };
    });

  const allInvoices = buildInvoicesMetadata(filteredBookings);

  const zip = new JSZip();

  // Root Chart of Accounts
  zip.file(
    'chart_of_accounts.csv',
    toCsv(['AccountCode', 'AccountName', 'Type', 'NormalBalance', 'Description'], chartOfAccounts)
  );

  const writeBundleFiles = (
    folder: JSZip,
    subsetBookings: BulkBookingRow[],
    subsetPayments: BulkPaymentRow[],
    subsetInvoices: ReturnType<typeof buildInvoicesMetadata>
  ) => {
    folder.file(
      'bookings.csv',
      toCsv(
        [
          'BookingID',
          'BookingCode',
          'MerchantID',
          'CustomerName',
          'CustomerEmail',
          'CustomerWhatsapp',
          'SessionDate',
          'StartTime',
          'EndTime',
          'VenueName',
          'Status',
          'TotalIDR',
          'TotalUSD',
          'Currency',
          'Notes',
        ],
        subsetBookings.map((b) => [
          b.id,
          b.bookingCode,
          b.merchantId,
          b.customerName,
          b.customerEmail,
          b.customerWhatsapp,
          b.sessionDate,
          b.startTime,
          b.endTime,
          b.venueName,
          b.status,
          b.totalAmountIdr,
          b.totalAmountUsd,
          b.currency,
          b.notes,
        ])
      )
    );
    folder.file('bookings.json', JSON.stringify(subsetBookings, null, 2));

    folder.file(
      'payments.csv',
      toCsv(
        ['PaymentID', 'BookingID', 'MerchantID', 'Gateway', 'Amount', 'Currency', 'Status', 'ExternalRef', 'PaidAt'],
        subsetPayments.map((p) => [
          p.id,
          p.bookingId,
          p.merchantId,
          p.gateway,
          p.amount,
          p.currency,
          p.status,
          p.externalRef,
          p.paidAt || '',
        ])
      )
    );
    folder.file('payments.json', JSON.stringify(subsetPayments, null, 2));

    folder.file(
      'invoices_whmcs.csv',
      toCsv(
        [
          'InvoiceNumber',
          'BookingCode',
          'StudioName',
          'CustomerName',
          'AccountingDate',
          'Status',
          'COADebit',
          'COARevenue',
          'COATax',
          'SubtotalIDR',
          'PPN11IDR',
          'GrandTotalIDR',
          'CommissionIDR',
          'NetPayoutIDR',
          'Gateway',
          'QRISRef',
        ],
        subsetInvoices.map((inv) => [
          inv.invoiceNumber,
          inv.bookingCode,
          inv.studioName,
          inv.customerName,
          inv.accountingDate,
          inv.status,
          inv.coaDebitAccount,
          inv.coaCreditRevenue,
          inv.coaCreditTax,
          inv.subtotalIdr,
          inv.ppn11Idr,
          inv.grandTotalIdr,
          inv.platformCommissionIdr,
          inv.netMerchantPayoutIdr,
          inv.gateway,
          inv.qrisRef,
        ])
      )
    );
    folder.file('invoices_whmcs.json', JSON.stringify(subsetInvoices, null, 2));
  };

  if (layout === 'per_merchant') {
    const merchantIds = Array.from(new Set(filteredBookings.map((b) => b.merchantId)));
    for (const mId of merchantIds) {
      const m = params.merchants.find((x) => x.id === mId);
      const slug = m?.slug || `merchant-${mId}`;
      const subFolder = zip.folder(`merchants/${slug}`);
      if (!subFolder) continue;
      const mBookings = filteredBookings.filter((b) => b.merchantId === mId);
      const mPayments = filteredPayments.filter((p) => p.merchantId === mId);
      const mInvoices = allInvoices.filter((inv) => inv.merchantId === mId);
      writeBundleFiles(subFolder, mBookings, mPayments, mInvoices);
    }
    // Also include unified root invoices summary for quick ERP import
    writeBundleFiles(zip, filteredBookings, filteredPayments, allInvoices);
  } else {
    writeBundleFiles(zip, filteredBookings, filteredPayments, allInvoices);
  }

  const manifest = {
    schemaVersion: 'lensastudio-accounting-migration-v1',
    generatedAt: new Date().toISOString(),
    filters: {
      month,
      merchantId: params.merchantId || 'all',
      status: statusFilter,
      taxMode,
      layout,
    },
    counts: {
      bookings: filteredBookings.length,
      payments: filteredPayments.length,
      invoices: allInvoices.length,
      merchantsIncluded: new Set(filteredBookings.map((b) => b.merchantId)).size,
    },
    totals: {
      grossInvoicedIdr: allInvoices.reduce((s, i) => s + i.grandTotalIdr, 0),
      totalPpn11Idr: allInvoices.reduce((s, i) => s + i.ppn11Idr, 0),
      totalCommissionIdr: allInvoices.reduce((s, i) => s + i.platformCommissionIdr, 0),
      netPayoutIdr: allInvoices.reduce((s, i) => s + i.netMerchantPayoutIdr, 0),
    },
    compatibleTargets: ['Jurnal.id', 'Accurate Online', 'Xero', 'QuickBooks Online', 'WHMCS Import'],
  };
  zip.file('migration_manifest.json', JSON.stringify(manifest, null, 2));

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const filename = `lensastudio-accounting-migration-${month}-${layout}.zip`;
  return { buffer, filename, manifest };
}
