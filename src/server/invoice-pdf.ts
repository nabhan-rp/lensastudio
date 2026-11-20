import PDFDocument from 'pdfkit';
import JSZip from 'jszip';
import type {
  Booking,
  InvoiceTaxMode,
  Merchant,
  PackageItem,
  Payment,
} from '../types/platform.ts';

export interface WhmcsInvoiceData {
  invoiceNumber: string;
  bookingCode: string;
  issueDate: string;
  dueDate: string;
  paidDate: string;
  status: 'PAID' | 'UNPAID' | 'CANCELLED';
  merchant: {
    studioName: string;
    city: string;
    address: string;
    qrisMerchantId: string;
  };
  customer: {
    name: string;
    email: string;
    whatsapp: string;
  };
  currency: 'IDR' | 'USD';
  lineItems: Array<{
    description: string;
    amount: number;
  }>;
  taxMode: InvoiceTaxMode;
  taxRatePct: number;
  subtotal: number;
  taxAmount: number;
  creditAmount: number;
  totalAmount: number;
  transactions: Array<{
    date: string;
    gateway: string;
    transactionId: string;
    amount: number;
  }>;
}

export type InvoiceBookingLike = Omit<Booking, 'status' | 'currency'> & {
  status: string;
  currency: string;
};

export type InvoicePaymentLike = Omit<Payment, 'gateway' | 'status' | 'currency'> & {
  gateway: string;
  status: string;
  currency: string;
};

export function buildSequentialInvoiceNumber(booking: InvoiceBookingLike): string {
  const yearMatch = String(booking.sessionDate || '').match(/^(\d{4})/);
  const year = yearMatch ? yearMatch[1] : String(new Date().getFullYear());
  const codeSuffix = String(booking.bookingCode || '').split('-').pop();
  const numericSeq =
    codeSuffix && /^\d+$/.test(codeSuffix)
      ? codeSuffix.padStart(4, '0')
      : String(booking.id).padStart(4, '0');
  return `INV-${year}-${numericSeq}`;
}

export function formatMoney(amount: number, currency: 'IDR' | 'USD'): string {
  if (currency === 'USD') {
    return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`;
  }
  return `Rp ${Math.round(amount).toLocaleString('id-ID')}`;
}

export function buildWhmcsInvoiceRecord(input: {
  booking: InvoiceBookingLike;
  payment?: InvoicePaymentLike;
  merchant?: Merchant;
  pkg?: PackageItem;
  taxMode?: InvoiceTaxMode;
  taxRatePct?: number;
}): WhmcsInvoiceData {
  const { booking, payment, merchant, pkg } = input;
  const currency: 'IDR' | 'USD' =
    payment?.currency === 'USD' || booking.currency === 'USD' ? 'USD' : 'IDR';
  const baseRaw =
    payment?.amount ??
    (currency === 'USD' ? booking.totalAmountUsd : booking.totalAmountIdr);

  const taxMode: InvoiceTaxMode = input.taxMode === 'exclusive' ? 'exclusive' : 'inclusive';
  const taxRatePct = typeof input.taxRatePct === 'number' ? input.taxRatePct : 11;

  let subtotal = baseRaw;
  let taxAmount = 0;
  let totalAmount = baseRaw;

  if (taxRatePct > 0) {
    if (taxMode === 'inclusive') {
      subtotal = Math.round(baseRaw / (1 + taxRatePct / 100));
      taxAmount = baseRaw - subtotal;
      totalAmount = baseRaw;
    } else {
      subtotal = baseRaw;
      taxAmount = Math.round(baseRaw * (taxRatePct / 100));
      totalAmount = subtotal + taxAmount;
    }
  }

  const isPaid =
    payment?.status === 'paid' ||
    booking.status === 'paid' ||
    booking.status === 'confirmed' ||
    booking.status === 'in_progress' ||
    booking.status === 'completed';

  const status: WhmcsInvoiceData['status'] =
    booking.status === 'cancelled' ? 'CANCELLED' : isPaid ? 'PAID' : 'UNPAID';

  const paidDate = payment?.paidAt
    ? payment.paidAt.slice(0, 10)
    : isPaid
      ? booking.sessionDate
      : '';

  const issueDate = booking.sessionDate || new Date().toISOString().slice(0, 10);

  return {
    invoiceNumber: buildSequentialInvoiceNumber(booking),
    bookingCode: booking.bookingCode,
    issueDate,
    dueDate: issueDate,
    paidDate,
    status,
    merchant: {
      studioName: merchant?.studioName || 'LensaStudio Partner Studio',
      city: merchant?.city || 'Jakarta',
      address: merchant?.address || 'Indonesia Studio Network',
      qrisMerchantId: merchant?.qrisMerchantId || 'ID1020030040500',
    },
    customer: {
      name: booking.customerName,
      email: booking.customerEmail,
      whatsapp: booking.customerWhatsapp,
    },
    currency,
    lineItems: [
      {
        description: `${pkg?.title || 'Photography Session'} (${booking.bookingCode})\nSession: ${booking.sessionDate} ${booking.startTime}-${booking.endTime} · Venue: ${booking.venueName}`,
        amount: subtotal,
      },
    ],
    taxMode,
    taxRatePct,
    subtotal,
    taxAmount,
    creditAmount: 0,
    totalAmount,
    transactions:
      isPaid && payment
        ? [
            {
              date: payment.paidAt ? payment.paidAt.replace('T', ' ').slice(0, 19) : issueDate,
              gateway: payment.gateway.toUpperCase().replace('_', ' '),
              transactionId: payment.externalRef || booking.bookingCode,
              amount: totalAmount,
            },
          ]
        : [],
  };
}

function drawWhmcsInvoicePage(doc: PDFKit.PDFDocument, inv: WhmcsInvoiceData) {
  const pageW = doc.page.width;
  const margin = 42;
  const contentW = pageW - margin * 2;

  // 1. Dark Slate WHMCS Top Header Banner
  doc.save();
  doc.rect(0, 0, pageW, 86).fill('#111827');
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(18).text(inv.merchant.studioName, margin, 26);
  doc
    .fillColor('#9CA3AF')
    .font('Helvetica')
    .fontSize(9)
    .text(`LensaStudio Accounting · NMID ${inv.merchant.qrisMerchantId}`, margin, 50);

  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(14)
    .text(`INVOICE #${inv.invoiceNumber}`, margin, 26, { width: contentW, align: 'right' });
  doc
    .fillColor('#D1D5DB')
    .font('Helvetica')
    .fontSize(9)
    .text(`Booking Ref: ${inv.bookingCode}`, margin, 46, { width: contentW, align: 'right' })
    .text(`Invoice Date: ${inv.issueDate}  ·  Due Date: ${inv.dueDate}`, margin, 59, {
      width: contentW,
      align: 'right',
    });
  doc.restore();

  // 2. Rotated WHMCS PAID / UNPAID / CANCELLED Stamp (top-right body area)
  const stampColor =
    inv.status === 'PAID' ? '#16A34A' : inv.status === 'UNPAID' ? '#DC2626' : '#6B7280';
  doc.save();
  doc.translate(pageW - 118, 128);
  doc.rotate(-10);
  doc.lineWidth(2.2).roundedRect(-46, -15, 92, 30, 4).strokeColor(stampColor).stroke();
  doc
    .fillColor(stampColor)
    .font('Helvetica-Bold')
    .fontSize(13)
    .text(inv.status, -46, -7, { width: 92, align: 'center' });
  doc.restore();

  // 3. Two-Column "Invoiced To" & "Pay To" Blocks
  let y = 112;
  const colW = (contentW - 24) / 2;

  doc.fillColor('#6B7280').font('Helvetica-Bold').fontSize(8.5).text('INVOICED TO', margin, y);
  doc
    .fillColor('#6B7280')
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text('PAY TO', margin + colW + 24, y);

  y += 14;
  doc
    .fillColor('#111827')
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text(inv.customer.name, margin, y, { width: colW });
  doc
    .fillColor('#111827')
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text(inv.merchant.studioName, margin + colW + 24, y, { width: colW });

  y += 15;
  doc
    .fillColor('#374151')
    .font('Helvetica')
    .fontSize(9)
    .text(`${inv.customer.email}\nWhatsApp: ${inv.customer.whatsapp || '-'}`, margin, y, {
      width: colW,
      lineGap: 2,
    });
  doc
    .fillColor('#374151')
    .font('Helvetica')
    .fontSize(9)
    .text(`${inv.merchant.address}\n${inv.merchant.city}, Indonesia`, margin + colW + 24, y, {
      width: colW,
      lineGap: 2,
    });

  // 4. Status Metadata Bar
  y = 192;
  doc.rect(margin, y, contentW, 34).fillAndStroke('#F9FAFB', '#E5E7EB');
  doc
    .fillColor('#374151')
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text(`Invoice Number: ${inv.invoiceNumber}`, margin + 12, y + 12)
    .text(`Status: ${inv.status}`, margin + 190, y + 12)
    .text(
      inv.paidDate ? `Paid Date: ${inv.paidDate}` : `Payment Due: ${inv.dueDate}`,
      margin + 330,
      y + 12,
      { width: contentW - 342, align: 'right' }
    );

  // 5. WHMCS Line Items Table
  y += 52;
  const amtColW = 140;
  const descColW = contentW - amtColW;

  doc.rect(margin, y, contentW, 24).fill('#1F2937');
  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(9)
    .text('Description', margin + 10, y + 7, { width: descColW - 12 })
    .text('Amount', margin + descColW, y + 7, { width: amtColW - 10, align: 'right' });

  y += 24;
  for (const item of inv.lineItems) {
    const rowH = 44;
    doc.rect(margin, y, contentW, rowH).fillAndStroke('#FFFFFF', '#E5E7EB');
    doc
      .fillColor('#111827')
      .font('Helvetica')
      .fontSize(9)
      .text(item.description, margin + 10, y + 10, { width: descColW - 20, lineGap: 2 });
    doc
      .fillColor('#111827')
      .font('Courier-Bold')
      .fontSize(9.5)
      .text(formatMoney(item.amount, inv.currency), margin + descColW, y + 15, {
        width: amtColW - 10,
        align: 'right',
      });
    y += rowH;
  }

  // Subtotal / PPN 11% / Credit / Total Summary Rows
  const summaryRows = [
    { label: 'Sub Total', val: formatMoney(inv.subtotal, inv.currency), bold: false },
    {
      label: `PPN ${inv.taxRatePct}% (${inv.taxMode === 'inclusive' ? 'Inclusive' : 'Exclusive'})`,
      val: formatMoney(inv.taxAmount, inv.currency),
      bold: false,
    },
    { label: 'Credit', val: formatMoney(inv.creditAmount, inv.currency), bold: false },
    { label: 'Total', val: formatMoney(inv.totalAmount, inv.currency), bold: true },
  ];

  for (const row of summaryRows) {
    const rowH = row.bold ? 28 : 22;
    doc
      .rect(margin, y, contentW, rowH)
      .fillAndStroke(row.bold ? '#F3F4F6' : '#FAFAFA', '#E5E7EB');
    doc
      .fillColor('#111827')
      .font(row.bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(row.bold ? 10 : 9)
      .text(row.label, margin + 10, y + (row.bold ? 8 : 6), {
        width: descColW - 16,
        align: 'right',
      });
    doc
      .fillColor('#111827')
      .font(row.bold ? 'Courier-Bold' : 'Courier')
      .fontSize(row.bold ? 10.5 : 9)
      .text(row.val, margin + descColW, y + (row.bold ? 8 : 6), {
        width: amtColW - 10,
        align: 'right',
      });
    y += rowH;
  }

  // 6. WHMCS Transactions Ledger Table
  y += 28;
  doc
    .fillColor('#111827')
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Transactions', margin, y);
  y += 16;

  doc.rect(margin, y, contentW, 22).fill('#F3F4F6').strokeColor('#E5E7EB').stroke();
  doc
    .fillColor('#374151')
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text('Transaction Date', margin + 8, y + 7, { width: 120 })
    .text('Gateway', margin + 132, y + 7, { width: 100 })
    .text('Transaction / QRIS Ref ID', margin + 236, y + 7, { width: 155 })
    .text('Amount', margin + contentW - 115, y + 7, { width: 105, align: 'right' });

  y += 22;
  if (inv.transactions.length === 0) {
    doc.rect(margin, y, contentW, 26).fillAndStroke('#FFFFFF', '#E5E7EB');
    doc
      .fillColor('#6B7280')
      .font('Helvetica')
      .fontSize(8.5)
      .text('No related transactions recorded yet (Awaiting QRIS/Gateway settlement).', margin, y + 8, {
        width: contentW,
        align: 'center',
      });
    y += 26;
  } else {
    for (const tx of inv.transactions) {
      doc.rect(margin, y, contentW, 24).fillAndStroke('#FFFFFF', '#E5E7EB');
      doc
        .fillColor('#111827')
        .font('Courier')
        .fontSize(8.2)
        .text(tx.date, margin + 8, y + 7, { width: 120 })
        .text(tx.gateway, margin + 132, y + 7, { width: 100 })
        .text(tx.transactionId, margin + 236, y + 7, { width: 155 })
        .text(formatMoney(tx.amount, inv.currency), margin + contentW - 115, y + 7, {
          width: 105,
          align: 'right',
        });
      y += 24;
    }
  }

  // Footer
  doc
    .fillColor('#9CA3AF')
    .font('Helvetica')
    .fontSize(8)
    .text(
      `PDF Generated on ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC · LensaStudio Billing System`,
      margin,
      doc.page.height - 46,
      { width: contentW, align: 'center' }
    );
}

function drawAccountingSummaryPage(
  doc: PDFKit.PDFDocument,
  invoices: WhmcsInvoiceData[],
  meta: { periodLabel: string; studioLabel: string; statusFilter: string }
) {
  const pageW = doc.page.width;
  const margin = 42;
  const contentW = pageW - margin * 2;

  doc.rect(0, 0, pageW, 74).fill('#111827');
  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(16)
    .text('LensaStudio — Batch Accounting & Invoice Ledger', margin, 22);
  doc
    .fillColor('#9CA3AF')
    .font('Helvetica')
    .fontSize(9)
    .text(
      `Period: ${meta.periodLabel} · Scope: ${meta.studioLabel} · Status: ${meta.statusFilter.toUpperCase()}`,
      margin,
      46
    );

  const paid = invoices.filter((i) => i.status === 'PAID');
  const unpaid = invoices.filter((i) => i.status === 'UNPAID');
  const idrGross = paid
    .filter((i) => i.currency === 'IDR')
    .reduce((sum, i) => sum + i.totalAmount, 0);
  const idrTax = paid
    .filter((i) => i.currency === 'IDR')
    .reduce((sum, i) => sum + i.taxAmount, 0);
  const usdGross = paid
    .filter((i) => i.currency === 'USD')
    .reduce((sum, i) => sum + i.totalAmount, 0);

  let y = 96;
  doc.rect(margin, y, contentW, 48).fillAndStroke('#F9FAFB', '#E5E7EB');
  doc
    .fillColor('#111827')
    .font('Helvetica-Bold')
    .fontSize(9.5)
    .text(`Invoices Count: ${invoices.length} (${paid.length} PAID / ${unpaid.length} UNPAID)`, margin + 12, y + 10)
    .text(
      `IDR Settled: ${formatMoney(idrGross, 'IDR')} (PPN 11%: ${formatMoney(idrTax, 'IDR')})`,
      margin + 12,
      y + 27
    )
    .text(`USD Settled: ${formatMoney(usdGross, 'USD')}`, margin + 350, y + 27, {
      width: contentW - 362,
      align: 'right',
    });

  y += 66;
  doc.rect(margin, y, contentW, 22).fill('#1F2937');
  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(8)
    .text('Invoice #', margin + 6, y + 7, { width: 85 })
    .text('Date', margin + 94, y + 7, { width: 62 })
    .text('Customer', margin + 158, y + 7, { width: 115 })
    .text('Status', margin + 276, y + 7, { width: 52 })
    .text('PPN 11%', margin + 332, y + 7, { width: 85, align: 'right' })
    .text('Total', margin + contentW - 95, y + 7, { width: 89, align: 'right' });

  y += 22;
  for (const inv of invoices.slice(0, 26)) {
    doc.rect(margin, y, contentW, 20).fillAndStroke('#FFFFFF', '#E5E7EB');
    doc
      .fillColor('#111827')
      .font('Courier')
      .fontSize(7.8)
      .text(inv.invoiceNumber, margin + 6, y + 6, { width: 85 })
      .text(inv.issueDate, margin + 94, y + 6, { width: 62 });
    doc
      .font('Helvetica')
      .text(inv.customer.name.slice(0, 22), margin + 158, y + 6, { width: 115 });
    doc
      .font('Helvetica-Bold')
      .fillColor(inv.status === 'PAID' ? '#16A34A' : '#DC2626')
      .text(inv.status, margin + 276, y + 6, { width: 52 });
    doc
      .fillColor('#111827')
      .font('Courier')
      .text(formatMoney(inv.taxAmount, inv.currency), margin + 332, y + 6, {
        width: 85,
        align: 'right',
      })
      .text(formatMoney(inv.totalAmount, inv.currency), margin + contentW - 95, y + 6, {
        width: 89,
        align: 'right',
      });
    y += 20;
  }
}

export async function generateSingleInvoicePdfBuffer(inv: WhmcsInvoiceData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 42 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    drawWhmcsInvoicePage(doc, inv);
    doc.end();
  });
}

export async function generateBatchMergedPdfBuffer(
  invoices: WhmcsInvoiceData[],
  meta: { periodLabel: string; studioLabel: string; statusFilter: string }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 42 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    drawAccountingSummaryPage(doc, invoices, meta);
    for (const inv of invoices) {
      doc.addPage({ size: 'A4', margin: 42 });
      drawWhmcsInvoicePage(doc, inv);
    }
    doc.end();
  });
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function generateAccountingCsv(invoices: WhmcsInvoiceData[]): string {
  const headers = [
    'Invoice Number',
    'Booking Code',
    'Issue Date',
    'Paid Date',
    'Status',
    'Studio Name',
    'Customer Name',
    'Customer Email',
    'Gateway',
    'QRIS / Transaction Ref',
    'Currency',
    'Tax Mode',
    'Subtotal',
    'PPN 11% Tax',
    'Total Amount',
  ];

  const rows = invoices.map((inv) => {
    const tx = inv.transactions[0];
    return [
      inv.invoiceNumber,
      inv.bookingCode,
      inv.issueDate,
      inv.paidDate || '',
      inv.status,
      inv.merchant.studioName,
      inv.customer.name,
      inv.customer.email,
      tx?.gateway || 'PENDING',
      tx?.transactionId || '',
      inv.currency,
      inv.taxMode,
      inv.subtotal,
      inv.taxAmount,
      inv.totalAmount,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}

export async function generateBatchInvoicesZipBuffer(
  invoices: WhmcsInvoiceData[]
): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('accounting-ledger.csv', generateAccountingCsv(invoices));

  const folder = zip.folder('invoices');
  for (const inv of invoices) {
    const pdfBuf = await generateSingleInvoicePdfBuffer(inv);
    folder?.file(`${inv.invoiceNumber}.pdf`, pdfBuf);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
