// ── Shared print pipeline (v2.6) ─────────────────────────────────────
// ONE pipeline for every printed document in the app: POS receipts,
// kitchen tickets, quotations, EOD / cash reports, fee receipts,
// enrollment receipts, the Settings sample preview, and reprints.
// Day-one output matches the pre-v2.6 templates; the only differences
// are the ones the design orders (optional header line, copy count,
// REPRINT marking, the credit amount-owed line, report paper size).
//
// Transports:
//  - 'dialog': the browser print dialog (works everywhere, including
//    iOS / AirPrint). This is the default.
//  - 'usb': WebUSB ESC/POS raster printing. Chrome / Edge on Windows
//    and Android only. EXPERIMENTAL until confirmed on hardware.
//  - 'bluetooth': Web Bluetooth ESC/POS raster printing. Chrome /
//    Edge on Windows and Android only. EXPERIMENTAL. The service /
//    characteristic UUIDs are settings (XPrinter defaults prefilled
//    from the only published XPrinter BLE values found; UUIDs vary
//    per printer model, so the fields are editable).
// LAN printers cannot be reached directly from a browser (no raw
// TCP sockets). The transport seam is sendToPrinter(doc, destination):
// a future bridge only has to implement that one function.
// Direct ESC/POS output is RASTER (canvas to 1-bit bitmap, GS v 0)
// because printer built-in fonts have no Myanmar glyphs. Dot widths:
// 384 dots (58mm) and 576 dots (80mm). Command reference: the Epson
// ESC/POS Application Programming Guide (GS v 0, ESC d, GS V).
// Pairing identity lives in localStorage ONLY, per device. It must
// NEVER enter the synced settings row (see lib/sync.ts): a paired
// printer on one device must not appear on another device.
// The byte stream below was written against the published command
// reference for generic ESC/POS-compatible 58/80mm thermal receipt
// printers. It has NOT been sent to hardware; no printer model is
// claimed as supported until the user confirms on their own printer.

import { db, getSettings, type AppSettings, type Sale, type SaleItem, type Quotation, type FeeBill, type FeePayment, type Enrollment, type Credit, type StockTake, type StockTakeLine } from '@/lib/db';
import { formatQty } from '@/lib/stock';
import { format } from 'date-fns';

export function escapeHtml(s: string): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export type PrintDocKind = 'receipt' | 'kitchen' | 'quotation' | 'fee' | 'enrollment' | 'sample' | 'eod' | 'cash' | 'refund' | 'stocktake';

export interface PrintRow {
  label: string;
  value: string;
  bold?: boolean;
  sub?: boolean;
  breakBefore?: boolean;
}

export interface PrintSection {
  title?: string;
  rows: PrintRow[];
}

export interface PrintCenterLine {
  text: string;
  big?: boolean;
  color?: string;
  breakBefore?: boolean;
}

export interface PrintDoc {
  kind: PrintDocKind;
  title: string;
  width: string;
  fontSize: string;
  reportPaperSize?: 'a4' | 'a5' | '80mm';
  logoSrc?: string;
  shopName?: string;
  shopAddress?: string;
  shopPhone?: string;
  showShopContact?: boolean;
  headerLine?: string;
  heading?: string;
  // Caller-supplied tier line (v2.7): the fresh-receipt caller sets
  // this; reprint builders never do (the tier at sale time is not
  // stored, and printing today's tier on an old receipt would
  // misstate history). Rendered as one centred line, pipeline-wide.
  loyaltyLine?: string;
  isReprint?: boolean;
  edgeMarkers?: boolean;
  dateLabel?: string;
  metaLines: PrintRow[];
  itemLines: PrintRow[];
  totalLines: PrintRow[];
  sections: PrintSection[];
  postTotals: PrintRow[];
  centerLines: PrintCenterLine[];
  footer?: string;
  noFooterDivider?: boolean;
}

function paperWidthAndSize(paperSize: string): { width: string; fontSize: string } {
  const widths: Record<string, string> = { '80mm': '80mm', '58mm': '58mm', 'a5': '148mm' };
  return { width: widths[paperSize] ?? '80mm', fontSize: paperSize === '58mm' ? '11px' : '13px' };
}

function receiptCss(width: string, fontSize: string): string {
  return '@page { size: ' + width + ' auto; margin: 4mm; } * { box-sizing: border-box; } body { font-family: "Courier New", monospace; font-size: ' + fontSize + '; width: ' + width + '; margin: 0 auto; padding: 6px; background: #fff; } .c { text-align: center; } .b { font-weight: bold; } .line { border-top: 1px dashed #000; margin: 5px 0; } .row { display: flex; justify-content: space-between; gap: 8px; } .row span:last-child { text-align: right; white-space: nowrap; } .row.sub span:first-child { padding-left: 10px; } img.logo { max-width: 65%; max-height: 55px; object-fit: contain; display: block; margin: 0 auto 4px; }';
}

function kitchenCss(width: string, fontSize: string): string {
  return '@page { size: ' + width + ' auto; margin: 4mm; } * { box-sizing: border-box; } body { font-family: ' + "'" + 'Courier New' + "'" + ', monospace; font-size: ' + fontSize + '; width: ' + width + '; margin: 0 auto; padding: 6px; background: #fff; } .c { text-align: center; } .b { font-weight: bold; } .line { border-top: 1px dashed #000; margin: 5px 0; } .row { display: flex; justify-content: space-between; gap: 8px; } .row.sub span:first-child { padding-left: 10px; } img.logo { max-width: 65%; max-height: 55px; object-fit: contain; display: block; margin: 0 auto 4px; }';
}

function sampleCss(width: string, fontSize: string): string {
  return '@page{size:' + width + ' auto;margin:4mm}*{box-sizing:border-box} body{font-family:' + "'Courier New'" + ',monospace;font-size:' + fontSize + ';width:' + width + ';margin:0 auto;padding:6px;background:#fff} .c{text-align:center}.b{font-weight:bold}.line{border-top:1px dashed #000;margin:5px 0} .row{display:flex;justify-content:space-between} img.logo{max-width:70%;max-height:55px;object-fit:contain;display:block;margin:0 auto 4px}';
}

function reportCss(reportPaperSize: 'a4' | 'a5' | '80mm'): string {
  if (reportPaperSize === 'a4') {
    return '@page { size: A4; margin: 10mm; } body { font-family: monospace; font-size: 13px; padding: 16px; max-width: 700px; margin: 0 auto; } .c { text-align: center; } .b { font-weight: bold; } .line { border-top: 1px dashed #000; margin: 6px 0; } .row { display: flex; justify-content: space-between; } .big { font-size: 18px; font-weight: 900; text-align: center; }';
  }
  if (reportPaperSize === 'a5') {
    return '@page { size: A5; margin: 10mm; } body { font-family: monospace; font-size: 13px; padding: 16px; max-width: 480px; margin: 0 auto; } .c { text-align: center; } .b { font-weight: bold; } .line { border-top: 1px dashed #000; margin: 6px 0; } .row { display: flex; justify-content: space-between; } .big { font-size: 18px; font-weight: 900; text-align: center; }';
  }
  return '@page { margin: 10mm; } body { font-family: monospace; font-size: 13px; padding: 16px; max-width: 400px; margin: 0 auto; } .c { text-align: center; } .b { font-weight: bold; } .line { border-top: 1px dashed #000; margin: 6px 0; } .row { display: flex; justify-content: space-between; } .big { font-size: 18px; font-weight: 900; text-align: center; }';
}

function rowHtml(r: PrintRow): string {
  return '<div class="row' + (r.sub ? ' sub' : '') + (r.bold ? ' b' : '') + '"><span>' + escapeHtml(r.label) + '</span><span>' + escapeHtml(r.value) + '</span></div>';
}

function dividerHtml(): string {
  return '<div class="line"></div>';
}

// Renders a PrintDoc to the HTML document the dialog path prints.
// Block order mirrors the pre-v2.6 templates: header, meta, items,
// totals, sections, post-totals, centre lines, footer.
export function buildPrintHtml(doc: PrintDoc): string {
  const isReport = doc.kind === 'eod' || doc.kind === 'cash' || doc.kind === 'stocktake';
  const css = isReport
    ? reportCss(doc.reportPaperSize || 'a4')
    : doc.kind === 'kitchen'
      ? kitchenCss(doc.width, doc.fontSize)
      : doc.kind === 'sample'
        ? sampleCss(doc.width, doc.fontSize)
        : receiptCss(doc.width, doc.fontSize);
  let h = '<!DOCTYPE html><html><head><title>' + escapeHtml(doc.title) + '</title><style>' + css + '</style></head><body>';
  if (doc.edgeMarkers) {
    h += '<div class="row"><span>|</span><span>|</span></div>';
  }
  if (isReport) {
    if (doc.heading) {
      h += '<div class="c b" style="font-size:16px">' + escapeHtml(doc.heading) + '</div>';
    }
    if (doc.dateLabel) {
      h += '<div class="c">' + escapeHtml(doc.dateLabel) + '</div>';
    }
    // The first section's own divider is the separator after the
    // header (EOD) / after the meta block (cash): emitting the
    // report divider here as well doubles it (the pre-v2.6 templates
    // have exactly one divider between blocks). Suppress it when
    // the first section follows directly (no item/total lines
    // between); section-less reports keep the old behaviour.
    const firstSectionFollows = doc.sections.length > 0 && doc.itemLines.length === 0 && doc.totalLines.length === 0;
    if (!firstSectionFollows) {
      h += dividerHtml();
    }
    for (const r of doc.metaLines) {
      h += rowHtml(r);
    }
    if (doc.metaLines.length > 0 && !firstSectionFollows) {
      h += dividerHtml();
    }
  } else {
    if (doc.logoSrc) {
      h += '<img class="logo" src="' + escapeHtml(doc.logoSrc) + '" />';
    }
    if (doc.shopName) {
      h += '<div class="c b">' + escapeHtml(doc.shopName) + '</div>';
    }
    if (doc.headerLine) {
      h += '<div class="c">' + escapeHtml(doc.headerLine) + '</div>';
    }
    if (doc.heading) {
      h += '<div class="c b">' + escapeHtml(doc.heading) + '</div>';
    }
    if (doc.isReprint) {
      h += '<div class="c b">REPRINT / ပြန်ထုတ်ခြင်း</div>';
    }
    if (doc.showShopContact !== false) {
      if (doc.shopAddress) {
        h += '<div class="c" style="font-size:0.9em">' + escapeHtml(doc.shopAddress) + '</div>';
      }
      if (doc.shopPhone) {
        h += '<div class="c" style="font-size:0.9em">Ph: ' + escapeHtml(doc.shopPhone) + '</div>';
      }
    }
    h += dividerHtml();
    for (const r of doc.metaLines) {
      h += rowHtml(r);
    }
    if (doc.metaLines.length > 0) {
      h += dividerHtml();
    }
  }
  for (const r of doc.itemLines) {
    h += rowHtml(r);
  }
  if (doc.itemLines.length > 0 && (doc.totalLines.length > 0 || doc.sections.length > 0 || doc.postTotals.length > 0 || doc.centerLines.length > 0 || doc.footer || doc.kind === 'kitchen')) {
    h += dividerHtml();
  }
  for (const r of doc.totalLines) {
    if (r.breakBefore) {
      h += dividerHtml();
    }
    h += rowHtml(r);
  }
  for (const s of doc.sections) {
    h += dividerHtml();
    if (s.title) {
      h += '<div class="c b">' + escapeHtml(s.title) + '</div>';
    }
    for (const r of s.rows) {
      h += rowHtml(r);
    }
  }
  // Pre-v2.6 templates put the divider AFTER the post-totals block
  // (after the payment / paid rows, before the centre lines and the
  // footer), never before it.
  if (doc.postTotals.length > 0) {
    for (const r of doc.postTotals) {
      h += rowHtml(r);
    }
    if (doc.centerLines.length > 0 || doc.footer) {
      h += dividerHtml();
    }
  }
  if (doc.loyaltyLine) {
    h += '<div class="c b">' + escapeHtml(doc.loyaltyLine) + '</div>';
  }
  for (const cl of doc.centerLines) {
    if (cl.breakBefore) {
      h += dividerHtml();
    }
    h += '<div class="c' + (cl.big ? ' b' : '') + '"' + (cl.color ? ' style="color:' + escapeHtml(cl.color) + '"' : '') + '>' + escapeHtml(cl.text) + '</div>';
  }
  if (doc.footer) {
    // No second divider when the post-totals divider above already
    // separates the footer (receipt/sample/fee/enrollment): the old
    // templates have exactly one divider there. Docs without
    // post-totals (quotation) keep the divider before the footer.
    if (!doc.noFooterDivider && doc.postTotals.length === 0) {
      h += dividerHtml();
    }
    h += '<div class="c">' + escapeHtml(doc.footer) + '</div>';
  }
  if (doc.edgeMarkers) {
    h += '<div class="row"><span>|</span><span>|</span></div>';
  }
  h += '</body></html>';
  return h;
}

function baseDoc(settings: AppSettings, kind: PrintDocKind, title: string): PrintDoc {
  const dims = paperWidthAndSize(settings.paperSize);
  return {
    kind,
    title,
    width: dims.width,
    fontSize: dims.fontSize,
    logoSrc: settings.shopLogoUrl || settings.shopLogo || '',
    shopName: settings.shopName,
    shopAddress: settings.shopAddress,
    shopPhone: settings.shopPhone,
    headerLine: settings.printHeaderLine || '',
    metaLines: [],
    itemLines: [],
    totalLines: [],
    sections: [],
    postTotals: [],
    centerLines: [],
  };
}

function orderTypeLabel(orderType?: string): string {
  if (orderType === 'dine-in') return 'ဆိုင်မှာစား';
  if (orderType === 'takeaway') return 'ယူသွားမည်';
  if (orderType === 'delivery') return 'ပို့ဆောင်မည်';
  return '';
}

function saleItemLines(items: SaleItem[]): PrintRow[] {
  const rows: PrintRow[] = [];
  for (const i of items) {
    rows.push({
      label: i.name + ' ×' + formatQty(i.quantity),
      value: i.isGift ? 'FOC' : ((i.price - i.discountAmount) * i.quantity).toLocaleString() + ' MMK',
    });
    for (const m of i.modifiers ?? []) {
      rows.push({
        label: '  + ' + m.optionName,
        value: m.priceDelta > 0 ? m.priceDelta.toLocaleString() + ' MMK' : 'ပါဝင်',
        sub: true,
      });
    }
    if (i.area) {
      rows.push({
        label: i.area.widthFt + ' ft × ' + i.area.lengthFt + ' ft = ' + i.area.sqFt + ' sq ft @ ' + i.area.ratePerSqFt + '/sq ft',
        value: '',
        sub: true,
      });
    }
  }
  return rows;
}

function paymentLabel(paymentMethod: string, settings: AppSettings, kpayPhone?: string): string {
  if (paymentMethod === 'cash') return 'ငွေသား';
  if (paymentMethod === 'kpay') return 'KPay (' + (settings.kpayPhone || kpayPhone || '') + ')';
  if (paymentMethod === 'credit') return 'အကြွေး';
  return 'Card';
}

export interface ReceiptArgs {
  items: SaleItem[];
  total: number;
  subtotal: number;
  discountAmount: number;
  taxAmount?: number;
  tableName?: string;
  orderType?: 'dine-in' | 'takeaway' | 'delivery';
  pointsEarned: number;
  pointsRedeemed: number;
  loyaltyLine?: string;
  paymentMethod: string;
  kpayPhone?: string;
  customerName?: string;
  createdBy: string;
  createdAt?: number;
  isReprint?: boolean;
  creditRemaining?: number;
  // v3.2 (DQ-5): cash tendered and change given, printed when set.
  tenderedAmount?: number;
  changeAmount?: number;
  saleRef?: string;
}

export function buildReceiptDoc(args: ReceiptArgs, settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'receipt', 'ပြေစာ');
  doc.isReprint = !!args.isReprint;
  if (args.loyaltyLine) doc.loyaltyLine = args.loyaltyLine;
  doc.dateLabel = '';
  doc.metaLines = [
    { label: 'ရက်စွဲ:', value: new Date(args.createdAt ?? Date.now()).toLocaleString('my-MM') },
    { label: 'ရောင်းသူ:', value: args.createdBy },
  ];
  if (args.customerName) {
    doc.metaLines.push({ label: 'ဝယ်သူ:', value: args.customerName });
  }
  if (args.saleRef) {
    doc.metaLines.push({ label: 'အရောင်းနံပါတ်:', value: args.saleRef });
  }
  if (args.tableName || args.orderType) {
    doc.metaLines.push({
      label: 'စားပွဲ:',
      value: (args.tableName ?? '') + (args.tableName && args.orderType ? ' · ' : '') + orderTypeLabel(args.orderType),
    });
  }
  doc.itemLines = saleItemLines(args.items);
  doc.totalLines = [
    { label: 'အသားတင်:', value: args.subtotal.toLocaleString() + ' MMK' },
  ];
  if (args.discountAmount > 0) {
    doc.totalLines.push({ label: 'လျှော့စျေး:', value: '-' + args.discountAmount.toLocaleString() + ' MMK' });
  }
  if (args.taxAmount && args.taxAmount > 0) {
    doc.totalLines.push({ label: 'အခွန်:', value: args.taxAmount.toLocaleString() + ' MMK' });
  }
  if (args.pointsRedeemed > 0) {
    // v2.7: the redeem value is a setting, read here (one of the
    // three former hardcoded-10 sites). Old rows have no stored
    // redeem value, so reprints use the current setting.
    const redeemValue = (settings.pointsRedeemValue ?? 10) > 0 ? (settings.pointsRedeemValue ?? 10) : 10;
    doc.totalLines.push({ label: 'မှတ်ကြေး:', value: '-' + (args.pointsRedeemed * redeemValue).toLocaleString() + ' MMK' });
  }
  doc.totalLines.push({ label: 'ကျသင့်ငွေ', value: args.total.toLocaleString() + ' MMK', bold: true, breakBefore: true });
  if (typeof args.tenderedAmount === 'number') {
    doc.totalLines.push({ label: 'ရငွေ:', value: args.tenderedAmount.toLocaleString() + ' MMK' });
    if (typeof args.changeAmount === 'number') {
      doc.totalLines.push({ label: 'ပြန်အမ်းငွေ:', value: args.changeAmount.toLocaleString() + ' MMK' });
    }
  }
  doc.postTotals = [
    { label: 'ငွေပေး:', value: typeof args.creditRemaining === 'number' ? 'အကြွေး' : paymentLabel(args.paymentMethod, settings, args.kpayPhone) },
  ];
  if (typeof args.creditRemaining === 'number') {
    doc.postTotals.push({ label: 'အကြွေး — ပေးရန် ကျန်ငွေ:', value: args.creditRemaining.toLocaleString() + ' MMK', bold: true });
  }
  if (args.pointsEarned > 0) {
    doc.centerLines.push({ text: 'ရရှိသောအမှတ်: +' + args.pointsEarned });
  }
  // The pre-v2.6 template puts no divider between the points line
  // and the footer; with no points line the divider stays.
  doc.noFooterDivider = args.pointsEarned > 0;
  doc.footer = settings.receiptFooter || 'ကျေးဇူးတင်ပါသည်';
  return doc;
}

export interface KitchenArgs {
  items: SaleItem[];
  tableName?: string;
  orderType?: 'dine-in' | 'takeaway' | 'delivery';
  createdBy: string;
}

export function buildKitchenDoc(args: KitchenArgs, settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'kitchen', 'မီးဖိုချောင်');
  doc.showShopContact = false;
  doc.headerLine = '';
  doc.heading = 'မီးဖိုချောင်';
  doc.metaLines = [
    { label: 'ရက်စွဲ:', value: new Date().toLocaleString('my-MM') },
  ];
  if (args.tableName || args.orderType) {
    doc.metaLines.push({
      label: 'စားပွဲ:',
      value: (args.tableName ?? '') + (args.tableName && args.orderType ? ' · ' : '') + orderTypeLabel(args.orderType),
    });
  }
  for (const i of args.items) {
    if ((i.recipeSnapshot ?? []).length === 0 || i.area) continue;
    doc.itemLines.push({ label: i.name + ' ×' + formatQty(i.quantity), value: '' });
    for (const m of i.modifiers ?? []) {
      doc.itemLines.push({ label: '  + ' + m.optionName, value: '', sub: true });
    }
  }
  doc.footer = '';
  return doc;
}

export function buildQuotationDoc(q: Quotation, settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'quotation', 'Quotation');
  doc.heading = 'Quotation / ဈေးနှုန်းစာရင်း';
  doc.metaLines = [
    { label: 'နံပါတ်:', value: q.quoteNo },
    { label: 'ရက်စွဲ:', value: format(q.createdAt, 'dd/MM/yyyy HH:mm') },
    { label: 'ရောင်းသူ:', value: q.createdBy },
  ];
  if (q.customerName) {
    doc.metaLines.push({ label: 'ဝယ်သူ:', value: q.customerName + (q.customerPhone ? ' (' + q.customerPhone + ')' : '') });
  }
  if (q.tableName || q.orderType) {
    doc.metaLines.push({
      label: 'စားပွဲ:',
      value: (q.tableName ?? '') + (q.tableName && q.orderType ? ' · ' : '') + orderTypeLabel(q.orderType),
    });
  }
  for (const i of q.items) {
    doc.itemLines.push({
      label: i.name + ' ×' + formatQty(i.quantity),
      value: i.isGift ? 'FOC' : ((i.price - i.discountAmount) * i.quantity).toLocaleString() + ' MMK',
    });
    for (const m of i.modifiers ?? []) {
      doc.itemLines.push({
        label: '  + ' + m.optionName,
        value: m.priceDelta > 0 ? m.priceDelta.toLocaleString() + ' MMK' : 'ပါဝင်',
        sub: true,
      });
    }
    if (i.area) {
      doc.itemLines.push({
        label: i.area.widthFt + ' ft × ' + i.area.lengthFt + ' ft = ' + i.area.sqFt + ' sq ft @ ' + i.area.ratePerSqFt + '/sq ft',
        value: '',
        sub: true,
      });
    }
  }
  doc.totalLines = [
    { label: 'အသားတင်:', value: q.subtotal.toLocaleString() + ' MMK' },
  ];
  if (q.discountAmount > 0) {
    doc.totalLines.push({ label: 'လျှော့စျေး:', value: '-' + q.discountAmount.toLocaleString() + ' MMK' });
  }
  if (q.taxAmount && q.taxAmount > 0) {
    doc.totalLines.push({ label: 'အခွန်:', value: q.taxAmount.toLocaleString() + ' MMK' });
  }
  doc.totalLines.push({ label: 'ကျသင့်ငွေ', value: q.total.toLocaleString() + ' MMK', bold: true, breakBefore: true });
  doc.centerLines.push({ text: 'ဤဈေးနှုန်း ' + format(q.validUntil, 'dd/MM/yyyy') + ' အထိ အတည်ဖြစ်သည်', breakBefore: true });
  if (q.notes) {
    doc.centerLines.push({ text: q.notes });
  }
  doc.footer = 'This is an estimate, not a receipt / ဤသည်မှာ ခန့်မှန်းဈေးနှုန်းစာရင်းသာ ဖြစ်ပြီး ငွေလက်ခံဖြတ်ပိုင်းမဟုတ်ပါ';
  return doc;
}

export interface EodTotals {
  cash: number;
  kpay: number;
  card: number;
  total: number;
  txCount: number;
  avgTx: number;
  creditsTotal: number;
  pointsGiven: number;
  staffMap: Record<string, { count: number; total: number }>;
  topItems: Array<[string, number]>;
}

export function buildEodDoc(date: Date, totals: EodTotals, settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'eod', 'EOD ' + format(date, 'dd/MM/yyyy'));
  doc.reportPaperSize = settings.reportPaperSize;
  doc.heading = 'နေ့ပိတ် အစီရင်ခံစာ';
  doc.dateLabel = format(date, 'dd/MM/yyyy');
  const staffRows: PrintRow[] = [];
  for (const entry of Object.entries(totals.staffMap)) {
    staffRows.push({ label: entry[0] + ':', value: entry[1].count + 'ကြိမ် / ' + entry[1].total.toLocaleString() });
  }
  doc.sections = [
    {
      rows: [
        { label: 'ငွေသား:', value: totals.cash.toLocaleString() + ' MMK' },
        { label: 'KPay:', value: totals.kpay.toLocaleString() + ' MMK' },
        { label: 'Card:', value: totals.card.toLocaleString() + ' MMK' },
      ],
    },
    {
      rows: [
        { label: 'စုစုပေါင်း:', value: totals.total.toLocaleString() + ' MMK', bold: true },
        { label: 'အရောင်းကြိမ်:', value: totals.txCount + ' ကြိမ်' },
        { label: 'ပျမ်းမျှ:', value: totals.avgTx.toLocaleString() + ' MMK' },
        { label: 'အကြွေးရောင်း:', value: (totals.creditsTotal ?? 0).toLocaleString() + ' MMK' },
      ],
    },
    { rows: staffRows },
    {
      title: 'အရောင်းရဆုံး ပစ္စည်းများ',
      rows: totals.topItems.map(function (entry) {
        return { label: entry[0], value: String(entry[1]) };
      }),
    },
  ];
  doc.footer = '';
  return doc;
}

export interface CashSessionLike {
  openedBy: string;
  openedAt: number;
  openingCash: number;
}

export interface CashStats {
  cashSales: number;
  kpaySales: number;
  cardSales: number;
  creditsTotal: number;
  totalSales: number;
  dayExpenses: number;
  expectedCash: number;
  movementIn?: number;
  movementOut?: number;
  count: number;
}

export function buildCashDoc(session: CashSessionLike, stats: CashStats, closingCashText: string, settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'cash', 'တစ်ရက်ပိတ်အစီရင်ခံ');
  doc.reportPaperSize = settings.reportPaperSize;
  doc.heading = 'တစ်ရက်ပိတ်အစီရင်ခံ';
  doc.metaLines = [
    { label: session.openedBy, value: format(new Date(session.openedAt), 'dd/MM/yy HH:mm') },
  ];
  const closing = closingCashText ? parseFloat(closingCashText) || 0 : null;
  const diff = closing === null ? 0 : closing - stats.expectedCash;
  const lastRows: PrintRow[] = [
    { label: 'ရှိသင့်သော Cash', value: stats.expectedCash.toLocaleString() + ' Ks', bold: true },
  ];
  if (closing !== null) {
    lastRows.push({ label: 'စစ်ဆေးတွေ့ Cash', value: closing.toLocaleString() + ' Ks', bold: true });
  }
  // v2.7: movement totals (cashMovements, session-id rule) are
  // shown only when the caller supplies them, so pre-v2.7 callers
  // keep byte-identical output.
  const mainRows: PrintRow[] = [
    { label: 'ရောင်းအားစုစုပေါင်း (' + stats.count + ' ကြိမ်)', value: stats.totalSales.toLocaleString() + ' Ks' },
    { label: '— Cash', value: stats.cashSales.toLocaleString() + ' Ks' },
    { label: '— KPay', value: stats.kpaySales.toLocaleString() + ' Ks' },
    { label: '— Card', value: stats.cardSales.toLocaleString() + ' Ks' },
    { label: '— အကြွေးရောင်း', value: stats.creditsTotal.toLocaleString() + ' Ks' },
    { label: 'ကုန်ကျစရိတ်', value: '-' + stats.dayExpenses.toLocaleString() + ' Ks' },
  ];
  if (typeof stats.movementIn === 'number') {
    mainRows.push({ label: 'ငွေဝင် (Movement)', value: '+' + stats.movementIn.toLocaleString() + ' Ks' });
  }
  if (typeof stats.movementOut === 'number') {
    mainRows.push({ label: 'ငွေထွက် (Movement)', value: '-' + stats.movementOut.toLocaleString() + ' Ks' });
  }
  doc.sections = [
    {
      rows: [
        { label: 'ဖွင့်ချိန်ငွေ', value: session.openingCash.toLocaleString() + ' Ks', bold: true },
      ],
    },
    { rows: mainRows },
    { rows: lastRows },
  ];
  if (closing !== null) {
    doc.centerLines.push({
      text: (diff >= 0 ? '+' : '') + diff.toLocaleString() + ' Ks',
      big: true,
      color: diff >= 0 ? 'green' : 'red',
    });
    doc.centerLines.push({
      text: diff === 0 ? 'တိတိကျကျ ကိုက်ညီသည်' : (diff > 0 ? 'ပိုနေသည် ' + diff.toLocaleString() + ' Ks' : 'လိုနေသည် ' + Math.abs(diff).toLocaleString() + ' Ks'),
    });
    doc.centerLines.push({
      text: 'ရေတွက်ထားသော ' + closing.toLocaleString() + ' Ks − ရှိသင့်သော ' + stats.expectedCash.toLocaleString() + ' Ks = ' + (diff >= 0 ? '+' : '') + diff.toLocaleString() + ' Ks',
    });
  }
  doc.footer = '';
  return doc;
}

function methodLabelForPrint(method: string): string {
  if (method === 'cash') return 'ငွေသား';
  if (method === 'kpay') return 'KPay';
  if (method === 'card') return 'Card';
  if (method === 'credit') return 'အကြွေး';
  return method;
}

export function buildFeeDoc(bill: FeeBill, payments: FeePayment[], settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'fee', 'Fee Receipt');
  doc.heading = 'လခပြေစာ / Fee Receipt';
  doc.metaLines = [
    { label: 'လခနံပါတ်:', value: bill.billNo },
    { label: 'ရက်စွဲ:', value: format(bill.createdAt, 'dd/MM/yyyy HH:mm') },
    { label: 'လက်ခံသူ:', value: bill.createdBy },
    { label: 'ကျောင်းသား:', value: bill.studentName + ' · ' + bill.grade },
    { label: 'ကာလ:', value: bill.periodLabel },
    { label: 'လခပုံစံ:', value: bill.planName },
  ];
  if (bill.dueDate) {
    doc.metaLines.push({ label: 'ပေးရမည့်ရက်:', value: format(bill.dueDate, 'dd/MM/yyyy') });
  }
  doc.totalLines = [
    { label: 'လခပမာဏ:', value: bill.amount.toLocaleString() + ' MMK' },
  ];
  if (bill.discountAmount > 0) {
    doc.totalLines.push({
      label: 'လျှော့စျေး:',
      value: '-' + bill.discountAmount.toLocaleString() + ' MMK' + (bill.discountReason ? ' (' + bill.discountReason + ')' : ''),
    });
  }
  doc.totalLines.push({ label: 'ကျသင့်ငွေ', value: bill.total.toLocaleString() + ' MMK', bold: true });
  const sorted = [...payments].sort(function (a, b) { return a.createdAt - b.createdAt; });
  const latest = sorted[sorted.length - 1];
  doc.sections = [
    {
      rows: sorted.map(function (p) {
        return { label: format(p.createdAt, 'dd/MM/yyyy HH:mm') + ' · ' + methodLabelForPrint(p.method), value: p.amount.toLocaleString() + ' MMK' };
      }),
    },
  ];
  doc.postTotals = [
    { label: 'ပေးပြီး:', value: bill.paidAmount.toLocaleString() + ' MMK' },
    { label: 'ကျန်ရှိသော', value: Math.max(0, bill.total - bill.paidAmount).toLocaleString() + ' MMK', bold: true },
  ];
  if (latest) {
    doc.postTotals.push({ label: 'နောက်ဆုံး ငွေပေးပုံ:', value: methodLabelForPrint(latest.method) });
  }
  doc.footer = settings.receiptFooter || 'ကျေးဇူးတင်ပါသည်';
  return doc;
}

export function buildEnrollmentDoc(enr: Enrollment, payments: FeePayment[], schedule: string, startDate: number | undefined, endDate: number | undefined, settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'enrollment', 'Enrollment Receipt');
  doc.heading = 'အပ်နှံမှု ပြေစာ / Enrollment Receipt';
  doc.metaLines = [
    { label: 'ရက်စွဲ:', value: format(enr.createdAt, 'dd/MM/yyyy HH:mm') },
    { label: 'လက်ခံသူ:', value: enr.createdBy },
    { label: 'သင်တန်း:', value: enr.courseName },
    { label: 'အတန်းခွဲ:', value: enr.batchName },
  ];
  if (schedule) {
    doc.metaLines.push({ label: 'အချိန်ဇယား:', value: schedule });
  }
  if (startDate) {
    doc.metaLines.push({ label: 'စတင်ရက်:', value: format(startDate, 'dd/MM/yyyy') });
  }
  if (endDate) {
    doc.metaLines.push({ label: 'ပြီးဆုံးရက်:', value: format(endDate, 'dd/MM/yyyy') });
  }
  doc.metaLines.push({ label: 'သင်ယူသူ:', value: enr.name + (enr.phone ? ' · ' + enr.phone : '') });
  doc.totalLines = [
    { label: 'သင်တန်းကြေး:', value: (enr.total + enr.discountAmount).toLocaleString() + ' MMK' },
  ];
  if (enr.discountAmount > 0) {
    doc.totalLines.push({
      label: 'လျှော့စျေး:',
      value: '-' + enr.discountAmount.toLocaleString() + ' MMK' + (enr.discountReason ? ' (' + enr.discountReason + ')' : ''),
    });
  }
  doc.totalLines.push({ label: 'ကျသင့်ငွေ', value: enr.total.toLocaleString() + ' MMK', bold: true });
  const sorted = [...payments].sort(function (a, b) { return a.createdAt - b.createdAt; });
  const latest = sorted[sorted.length - 1];
  doc.sections = [
    {
      rows: sorted.map(function (p) {
        return { label: format(p.createdAt, 'dd/MM/yyyy HH:mm') + ' · ' + methodLabelForPrint(p.method), value: p.amount.toLocaleString() + ' MMK' };
      }),
    },
  ];
  doc.postTotals = [
    { label: 'ပေးပြီး:', value: enr.paidAmount.toLocaleString() + ' MMK' },
    { label: 'ကျန်ရှိသော', value: Math.max(0, enr.total - enr.paidAmount).toLocaleString() + ' MMK', bold: true },
  ];
  if (latest) {
    doc.postTotals.push({ label: 'နောက်ဆုံး ငွေပေးပုံ:', value: methodLabelForPrint(latest.method) });
  }
  doc.footer = settings.receiptFooter || 'ကျေးဇူးတင်ပါသည်';
  return doc;
}

export function buildSampleReceiptDoc(settings: AppSettings, username: string): PrintDoc {
  const doc = baseDoc(settings, 'sample', 'ပြေစာ Preview');
  doc.metaLines = [
    { label: 'ရက်စွဲ:', value: new Date().toLocaleString('my-MM') },
    { label: 'ရောင်းသူ:', value: username },
  ];
  doc.itemLines = [
    { label: 'Sample Product × 2', value: '4,000' },
    { label: 'Another Item × 1', value: '1,500' },
  ];
  doc.totalLines = [
    { label: 'ကျသင့်ငွေ', value: '5,500 MMK', bold: true },
  ];
  doc.postTotals = [
    { label: 'ငွေပေး', value: 'ငွေသား' },
  ];
  doc.footer = settings.receiptFooter || 'ကျေးဇူးတင်ပါသည်';
  return doc;
}

export type PrintDestination = 'main' | 'kitchen';

type RasterLine =
  | { kind: 'text'; text: string; center: boolean; bold: boolean }
  | { kind: 'row'; label: string; value: string; bold: boolean }
  | { kind: 'divider' };

function rasterLines(doc: PrintDoc): RasterLine[] {
  const lines: RasterLine[] = [];
  const isReport = doc.kind === 'eod' || doc.kind === 'cash' || doc.kind === 'stocktake';
  // Same divider rule as buildPrintHtml: the first section's own
  // divider separates the header/meta blocks (see above).
  const firstSectionFollows = isReport && doc.sections.length > 0 && doc.itemLines.length === 0 && doc.totalLines.length === 0;
  if (isReport) {
    if (doc.heading) lines.push({ kind: 'text', text: doc.heading, center: true, bold: true });
    if (doc.dateLabel) lines.push({ kind: 'text', text: doc.dateLabel, center: true, bold: false });
    if (!firstSectionFollows) {
      lines.push({ kind: 'divider' });
    }
  } else {
    if (doc.shopName) lines.push({ kind: 'text', text: doc.shopName, center: true, bold: true });
    if (doc.headerLine) lines.push({ kind: 'text', text: doc.headerLine, center: true, bold: false });
    if (doc.heading) lines.push({ kind: 'text', text: doc.heading, center: true, bold: true });
    if (doc.isReprint) lines.push({ kind: 'text', text: 'REPRINT / ပြန်ထုတ်ခြင်း', center: true, bold: true });
    if (doc.showShopContact !== false) {
      if (doc.shopAddress) lines.push({ kind: 'text', text: doc.shopAddress, center: true, bold: false });
      if (doc.shopPhone) lines.push({ kind: 'text', text: 'Ph: ' + doc.shopPhone, center: true, bold: false });
    }
    lines.push({ kind: 'divider' });
  }
  for (const r of doc.metaLines) {
    lines.push({ kind: 'row', label: r.label, value: r.value, bold: !!r.bold });
  }
  if (doc.metaLines.length > 0 && !firstSectionFollows) lines.push({ kind: 'divider' });
  for (const r of doc.itemLines) {
    lines.push({ kind: 'row', label: (r.sub ? '  ' : '') + r.label, value: r.value, bold: !!r.bold });
  }
  if (doc.itemLines.length > 0) lines.push({ kind: 'divider' });
  for (const r of doc.totalLines) {
    if (r.breakBefore) lines.push({ kind: 'divider' });
    lines.push({ kind: 'row', label: r.label, value: r.value, bold: !!r.bold });
  }
  for (const s of doc.sections) {
    lines.push({ kind: 'divider' });
    if (s.title) lines.push({ kind: 'text', text: s.title, center: true, bold: true });
    for (const r of s.rows) {
      lines.push({ kind: 'row', label: r.label, value: r.value, bold: !!r.bold });
    }
  }
  // Divider AFTER the post-totals block, as in buildPrintHtml.
  if (doc.postTotals.length > 0) {
    for (const r of doc.postTotals) {
      lines.push({ kind: 'row', label: r.label, value: r.value, bold: !!r.bold });
    }
    if (doc.centerLines.length > 0 || doc.footer) {
      lines.push({ kind: 'divider' });
    }
  }
  if (doc.loyaltyLine) {
    lines.push({ kind: 'text', text: doc.loyaltyLine, center: true, bold: true });
  }
  for (const cl of doc.centerLines) {
    if (cl.breakBefore) lines.push({ kind: 'divider' });
    lines.push({ kind: 'text', text: cl.text, center: true, bold: !!cl.big });
  }
  if (doc.footer) {
    if (!doc.noFooterDivider && doc.postTotals.length === 0) {
      lines.push({ kind: 'divider' });
    }
    lines.push({ kind: 'text', text: doc.footer, center: true, bold: false });
  }
  if (doc.edgeMarkers) {
    const marker: RasterLine = { kind: 'row', label: '|', value: '|', bold: false };
    lines.unshift(marker);
    lines.push(marker);
  }
  return lines;
}

function wrapRasterText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(' ');
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const trial = cur ? cur + ' ' + w : w;
    if (ctx.measureText(trial).width <= maxWidth || !cur) {
      cur = trial;
    } else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  const finalOut: string[] = [];
  for (const line of out) {
    if (ctx.measureText(line).width <= maxWidth) {
      finalOut.push(line);
    } else {
      let rest = line;
      while (rest.length > 0 && ctx.measureText(rest).width > maxWidth) {
        let cut = rest.length - 1;
        while (cut > 0 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut--;
        if (cut <= 0) cut = 1;
        finalOut.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      if (rest) finalOut.push(rest);
    }
  }
  return finalOut;
}

// Renders the document to ESC/POS raster bytes (GS v 0 bands of at
// most 128 rows), then feed + cut. Returns null when canvas is
// unavailable or rendering fails; callers fall back to the dialog.
export function renderDocToBitmap(doc: PrintDoc, settings: AppSettings): Uint8Array | null {
  try {
    if (typeof document === 'undefined') return null;
    const dotWidth = settings.paperSize === '58mm' ? 384 : 576;
    const fontPx = Math.max(20, Math.round(dotWidth * 0.055));
    const lineHeight = Math.round(fontPx * 1.45);
    const fontStack = '"Noto Sans Myanmar", "Myanmar Text", "Padauk", sans-serif';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const flat: Array<{ text: string; center: boolean; bold: boolean; divider: boolean; rowLabel?: string; rowValue?: string }> = [];
    for (const rl of rasterLines(doc)) {
      if (rl.kind === 'divider') {
        flat.push({ text: '', center: false, bold: false, divider: true });
      } else if (rl.kind === 'row') {
        ctx.font = (rl.bold ? 'bold ' : '') + fontPx + 'px ' + fontStack;
        const labelW = ctx.measureText(rl.label).width;
        const valueW = rl.value ? ctx.measureText(rl.value).width : 0;
        if (labelW + valueW + fontPx * 0.5 <= dotWidth) {
          flat.push({ text: '', center: false, bold: rl.bold, divider: false, rowLabel: rl.label, rowValue: rl.value });
        } else {
          const wrapped = wrapRasterText(ctx, rl.label, dotWidth);
          for (const wline of wrapped) {
            flat.push({ text: wline, center: false, bold: rl.bold, divider: false });
          }
          if (rl.value) {
            const vwrapped = wrapRasterText(ctx, rl.value, dotWidth);
            for (const wline of vwrapped) {
              flat.push({ text: wline, center: false, bold: rl.bold, divider: false });
            }
          }
        }
      } else {
        ctx.font = (rl.bold ? 'bold ' : '') + fontPx + 'px ' + fontStack;
        const wrapped = wrapRasterText(ctx, rl.text, dotWidth);
        for (const wline of wrapped) {
          flat.push({ text: wline, center: rl.center, bold: rl.bold, divider: false });
        }
      }
    }
    const height = Math.max(1, flat.length * lineHeight + lineHeight);
    canvas.width = dotWidth;
    canvas.height = height;
    const c2 = canvas.getContext('2d');
    if (!c2) return null;
    c2.fillStyle = '#ffffff';
    c2.fillRect(0, 0, dotWidth, height);
    c2.fillStyle = '#000000';
    c2.textBaseline = 'top';
    for (let idx = 0; idx < flat.length; idx++) {
      const y = idx * lineHeight;
      const item = flat[idx];
      if (item.divider) {
        c2.fillRect(0, y + Math.floor(lineHeight / 2), dotWidth, 1);
        continue;
      }
      c2.font = (item.bold ? 'bold ' : '') + fontPx + 'px ' + fontStack;
      if (item.rowLabel !== undefined) {
        c2.textAlign = 'left';
        c2.fillText(item.rowLabel, 0, y);
        if (item.rowValue) {
          c2.textAlign = 'right';
          c2.fillText(item.rowValue, dotWidth, y);
        }
      } else if (item.center) {
        c2.textAlign = 'center';
        c2.fillText(item.text, Math.floor(dotWidth / 2), y);
      } else {
        c2.textAlign = 'left';
        c2.fillText(item.text, 0, y);
      }
    }
    const img = c2.getImageData(0, 0, dotWidth, height);
    const bytesPerRow = Math.floor(dotWidth / 8);
    const chunks: number[] = [];
    chunks.push(0x1b, 0x40);
    const bandRows = 128;
    for (let bandStart = 0; bandStart < height; bandStart += bandRows) {
      const bandH = Math.min(bandRows, height - bandStart);
      const xL = bytesPerRow & 0xff;
      const xH = (bytesPerRow >> 8) & 0xff;
      const yL = bandH & 0xff;
      const yH = (bandH >> 8) & 0xff;
      chunks.push(0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH);
      for (let row = 0; row < bandH; row++) {
        for (let bx = 0; bx < bytesPerRow; bx++) {
          let byte = 0;
          for (let bit = 0; bit < 8; bit++) {
            const x = bx * 8 + bit;
            const px = (bandStart + row) * dotWidth + x;
            const alpha = img.data[px * 4 + 3];
            const lum = (img.data[px * 4] + img.data[px * 4 + 1] + img.data[px * 4 + 2]) / 3;
            if (alpha > 0 && lum < 128) {
              byte = byte | (0x80 >> bit);
            }
          }
          chunks.push(byte);
        }
      }
    }
    chunks.push(0x1b, 0x64, 0x04);
    chunks.push(0x1d, 0x56, 0x42, 0x00);
    return new Uint8Array(chunks);
  } catch {
    return null;
  }
}

interface UsbDeviceIsh {
  vendorId: number;
  productId: number;
  serialNumber?: string;
  productName?: string;
  manufacturerName?: string;
  configuration: {
    interfaces: Array<{
      interfaceNumber: number;
      alternates: Array<{ endpoints: Array<{ endpointNumber: number; direction: string }> }>;
    }>;
  } | null;
  open(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  transferOut(endpointNumber: number, data: Uint8Array): Promise<unknown>;
  close(): Promise<void>;
}

function navigatorUsb(): {
  getDevices(): Promise<unknown[]>;
  requestDevice(options: unknown): Promise<unknown>;
} | null {
  if (typeof navigator === 'undefined') return null;
  const usb = (navigator as unknown as { usb?: unknown }).usb;
  if (!usb || typeof usb !== 'object') return null;
  const candidate = usb as { getDevices?: unknown; requestDevice?: unknown };
  if (typeof candidate.getDevices !== 'function' || typeof candidate.requestDevice !== 'function') return null;
  return candidate as { getDevices(): Promise<unknown[]>; requestDevice(options: unknown): Promise<unknown> };
}

function asUsbDevice(value: unknown): UsbDeviceIsh | null {
  if (!value || typeof value !== 'object') return null;
  const d = value as { vendorId?: unknown; productId?: unknown; open?: unknown };
  if (typeof d.vendorId !== 'number' || typeof d.productId !== 'number' || typeof d.open !== 'function') return null;
  return value as UsbDeviceIsh;
}

function usbFingerprint(device: UsbDeviceIsh): string {
  return device.vendorId + ':' + device.productId + ':' + (device.serialNumber || '');
}

function usbDisplayName(device: UsbDeviceIsh): string {
  return device.productName || device.manufacturerName || 'USB Printer';
}

interface BleCharIsh {
  writeValueWithoutResponse?(data: BufferSource): Promise<void>;
  writeValue?(data: BufferSource): Promise<void>;
}

interface BleServiceIsh {
  getCharacteristic(uuid: string): Promise<BleCharIsh>;
}

interface BleServerIsh {
  connect(): Promise<unknown>;
  getPrimaryService(uuid: string): Promise<BleServiceIsh>;
}

interface BleDeviceIsh {
  id: string;
  name?: string;
  gatt?: BleServerIsh | null;
}

function navigatorBluetooth(): {
  getDevices?(): Promise<unknown[]>;
  requestDevice(options: unknown): Promise<unknown>;
} | null {
  if (typeof navigator === 'undefined') return null;
  const bt = (navigator as unknown as { bluetooth?: unknown }).bluetooth;
  if (!bt || typeof bt !== 'object') return null;
  const candidate = bt as { requestDevice?: unknown };
  if (typeof candidate.requestDevice !== 'function') return null;
  return candidate as { getDevices?(): Promise<unknown[]>; requestDevice(options: unknown): Promise<unknown> };
}

function asBleDevice(value: unknown): BleDeviceIsh | null {
  if (!value || typeof value !== 'object') return null;
  const d = value as { id?: unknown };
  if (typeof d.id !== 'string') return null;
  return value as BleDeviceIsh;
}

const USB_PAIR_KEY = 'stpos.printer.usb';
const BLE_PAIR_KEY = 'stpos.printer.ble';
const KITCHEN_USB_PAIR_KEY = 'stpos.printer.kitchen.usb';
const KITCHEN_BLE_PAIR_KEY = 'stpos.printer.kitchen.ble';

function pairingKey(connection: string, destination: PrintDestination): string {
  if (destination === 'kitchen') {
    return connection === 'bluetooth' ? KITCHEN_BLE_PAIR_KEY : KITCHEN_USB_PAIR_KEY;
  }
  return connection === 'bluetooth' ? BLE_PAIR_KEY : USB_PAIR_KEY;
}

function readPairing(key: string): Record<string, unknown> | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function writePairing(key: string, value: Record<string, unknown>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: pairing simply does not persist.
  }
}

function clearPairing(key: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(key);
  } catch {
    // Ignore: nothing to clear.
  }
}

export function printSupportsUsb(): boolean {
  return navigatorUsb() !== null;
}

export function printSupportsBluetooth(): boolean {
  return navigatorBluetooth() !== null;
}

export function getPairedPrinterName(destination: PrintDestination = 'main'): string | null {
  const usb = readPairing(pairingKey('usb', destination));
  if (usb && typeof usb.name === 'string' && usb.name) return usb.name;
  const ble = readPairing(pairingKey('bluetooth', destination));
  if (ble && typeof ble.name === 'string' && ble.name) return ble.name;
  return null;
}

// Pairing is a user gesture only (pair buttons). It never runs on
// page load and never writes to the synced settings row.
export async function pairPrinter(connection: string, destination: PrintDestination = 'main'): Promise<string | null> {
  try {
    if (connection === 'usb') {
      const usb = navigatorUsb();
      if (!usb) return null;
      const raw = await usb.requestDevice({ filters: [{}] });
      const device = asUsbDevice(raw);
      if (!device) return null;
      const name = usbDisplayName(device);
      writePairing(pairingKey('usb', destination), {
        fingerprint: usbFingerprint(device),
        vendorId: device.vendorId,
        productId: device.productId,
        serialNumber: device.serialNumber || '',
        name,
      });
      return name;
    }
    if (connection === 'bluetooth') {
      const bt = navigatorBluetooth();
      if (!bt) return null;
      const settings = await getSettings();
      const raw = await bt.requestDevice({
        acceptAllDevices: true,
        optionalServices: [settings.btServiceUuid],
      });
      const device = asBleDevice(raw);
      if (!device) return null;
      const name = device.name || 'Bluetooth Printer';
      writePairing(pairingKey('bluetooth', destination), { id: device.id, name });
      return name;
    }
    return null;
  } catch {
    return null;
  }
}

export function unpairPrinter(destination: PrintDestination = 'main'): void {
  clearPairing(pairingKey('usb', destination));
  clearPairing(pairingKey('bluetooth', destination));
}

async function sendViaUsb(bytes: Uint8Array, settings: AppSettings, destination: PrintDestination): Promise<boolean> {
  const usb = navigatorUsb();
  if (!usb) return false;
  const pairing = readPairing(pairingKey('usb', destination));
  if (!pairing || typeof pairing.fingerprint !== 'string') return false;
  const devices = await usb.getDevices();
  let found: UsbDeviceIsh | null = null;
  for (const raw of devices) {
    const d = asUsbDevice(raw);
    if (d && usbFingerprint(d) === pairing.fingerprint) {
      found = d;
      break;
    }
  }
  if (!found) return false;
  const device = found;
  await device.open();
  try {
    if (!device.configuration) {
      await device.selectConfiguration(1);
    }
    let outEndpoint: number | null = null;
    let ifaceNumber: number | null = null;
    const ifaces = device.configuration ? device.configuration.interfaces : [];
    for (const iface of ifaces) {
      for (const alt of iface.alternates) {
        for (const ep of alt.endpoints) {
          if (ep.direction === 'out') {
            outEndpoint = ep.endpointNumber;
            ifaceNumber = iface.interfaceNumber;
            break;
          }
        }
        if (outEndpoint !== null) break;
      }
      if (outEndpoint !== null) break;
    }
    if (outEndpoint === null || ifaceNumber === null) return false;
    await device.claimInterface(ifaceNumber);
    const chunkSize = 4096;
    for (let off = 0; off < bytes.length; off += chunkSize) {
      await device.transferOut(outEndpoint, bytes.slice(off, off + chunkSize));
    }
    return true;
  } finally {
    try {
      await device.close();
    } catch {
      // Already closed.
    }
  }
}

async function sendViaBluetooth(bytes: Uint8Array, settings: AppSettings, destination: PrintDestination): Promise<boolean> {
  const bt = navigatorBluetooth();
  if (!bt) return false;
  const pairing = readPairing(pairingKey('bluetooth', destination));
  if (!pairing || typeof pairing.id !== 'string') return false;
  if (typeof bt.getDevices !== 'function') return false;
  const devices = await bt.getDevices();
  let found: BleDeviceIsh | null = null;
  for (const raw of devices) {
    const d = asBleDevice(raw);
    if (d && d.id === pairing.id) {
      found = d;
      break;
    }
  }
  if (!found || !found.gatt) return false;
  await found.gatt.connect();
  const service = await found.gatt.getPrimaryService(settings.btServiceUuid);
  const characteristic = await service.getCharacteristic(settings.btWriteUuid);
  const chunkSize = 128;
  for (let off = 0; off < bytes.length; off += chunkSize) {
    const chunk = bytes.slice(off, off + chunkSize);
    if (typeof characteristic.writeValueWithoutResponse === 'function') {
      await characteristic.writeValueWithoutResponse(chunk);
    } else if (typeof characteristic.writeValue === 'function') {
      await characteristic.writeValue(chunk);
    } else {
      return false;
    }
  }
  return true;
}

// Transport seam: the single place that knows how a document reaches
// a direct printer. A future LAN bridge implements this function.
export async function sendToPrinter(doc: PrintDoc, destination: PrintDestination = 'main'): Promise<boolean> {
  const settings = await getSettings();
  if (settings.printConnection === 'dialog') return false;
  let dest = destination;
  if (dest === 'kitchen' && settings.kitchenPrinter === 'same') {
    dest = 'main';
  }
  const bytes = renderDocToBitmap(doc, settings);
  if (!bytes) return false;
  try {
    if (settings.printConnection === 'usb') {
      return await sendViaUsb(bytes, settings, dest);
    }
    if (settings.printConnection === 'bluetooth') {
      return await sendViaBluetooth(bytes, settings, dest);
    }
    return false;
  } catch {
    return false;
  }
}

// Dialog-only print: opens the document in a popup window and, when
// the showPrintPreview setting is on, opens the browser print dialog
// automatically. Returns false when the popup was blocked (D2).
export async function openDialogPrint(doc: PrintDoc): Promise<boolean> {
  try {
    if (typeof window === 'undefined') return false;
    const settings = await getSettings();
    const html = buildPrintHtml(doc);
    const win = window.open('', '_blank', 'width=440,height=680');
    if (!win) return false;
    win.document.write(html);
    win.document.close();
    if (settings.showPrintPreview) {
      await new Promise(function (resolve) { setTimeout(resolve, 400); });
      try {
        win.print();
      } catch {
        // The window stays open and viewable; the user prints by hand.
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function printDocument(doc: PrintDoc, destination: PrintDestination = 'main'): Promise<boolean> {
  const settings = await getSettings();
  if (settings.printConnection !== 'dialog') {
    const first = await sendToPrinter(doc, destination);
    if (first) {
      const copies = Math.min(3, Math.max(1, settings.printCopies || 1));
      for (let i = 1; i < copies; i++) {
        try {
          await sendToPrinter(doc, destination);
        } catch {
          // Extra copies are best-effort: the first copy already printed.
        }
      }
      return true;
    }
  }
  return openDialogPrint(doc);
}

export async function printDocumentOrAlert(doc: PrintDoc, destination: PrintDestination = 'main'): Promise<boolean> {
  const ok = await printDocument(doc, destination);
  if (!ok) {
    alert('Popup ပိတ်ထားပါသည်။ Browser ၏ popup ခွင့်ပြုချက်ကို ဖွင့်ပြီး ထပ်ကြိုးစားပါ။');
  }
  return ok;
}

export async function printSaleReceipt(args: ReceiptArgs): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildReceiptDoc(args, settings));
}

export async function printKitchenTicket(args: KitchenArgs): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildKitchenDoc(args, settings), 'kitchen');
}

export async function printQuotationDocument(q: Quotation): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildQuotationDoc(q, settings));
}

export async function printEodReport(input: { date: Date; totals: EodTotals }): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildEodDoc(input.date, input.totals, settings));
}

export async function printCashReport(input: { session: CashSessionLike; stats: CashStats; closingCashText: string }): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildCashDoc(input.session, input.stats, input.closingCashText, settings));
}

export async function printFeeReceiptDocument(bill: FeeBill, payments: FeePayment[]): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildFeeDoc(bill, payments, settings));
}

export async function printEnrollmentReceiptDocument(enr: Enrollment, payments: FeePayment[], schedule: string, startDate?: number, endDate?: number): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildEnrollmentDoc(enr, payments, schedule, startDate, endDate, settings));
}

// Reprint from the STORED sale: the stored date is printed, the
// document is marked REPRINT, and history toggles never gate it.
export async function printSaleReprint(sale: Sale): Promise<boolean> {
  const settings = await getSettings();
  let customerName: string | undefined;
  if (sale.customerId) {
    try {
      const customer = await db.customers.get(sale.customerId);
      customerName = customer ? customer.name : undefined;
    } catch {
      customerName = undefined;
    }
  }
  const doc = buildReceiptDoc({
    items: sale.items,
    total: sale.total,
    subtotal: sale.subtotal,
    discountAmount: sale.discountAmount,
    taxAmount: sale.taxAmount,
    tableName: sale.tableName,
    orderType: sale.orderType,
    pointsEarned: sale.pointsEarned,
    pointsRedeemed: sale.pointsRedeemed,
    paymentMethod: sale.paymentMethod,
    kpayPhone: sale.kpayPhone,
    customerName,
    createdBy: sale.createdBy,
    createdAt: sale.createdAt,
    isReprint: true,
    saleRef: String(sale.id ?? '').slice(-8) || undefined,
  }, settings);
  return printDocumentOrAlert(doc);
}

// Credit reprint: credit sales have no Sale row, so the stored credit
// row is the source. The amount still owed comes from the stored row
// at print time; no subtotal / tax / points rows exist for credits.
export async function printCreditReprint(credit: Credit): Promise<boolean> {
  const settings = await getSettings();
  const owed = Math.max(0, credit.total - credit.paidAmount);
  const doc = buildReceiptDoc({
    items: credit.items,
    total: credit.total,
    subtotal: credit.total,
    discountAmount: 0,
    tableName: undefined,
    orderType: undefined,
    pointsEarned: 0,
    pointsRedeemed: 0,
    paymentMethod: 'credit',
    customerName: credit.customerName,
    createdBy: credit.createdBy,
    createdAt: credit.createdAt,
    isReprint: true,
    creditRemaining: owed,
    saleRef: String(credit.id ?? '').slice(-8) || undefined,
  }, settings);
  return printDocumentOrAlert(doc);
}

// Refund receipt (v2.7, refund design section 6): a PrintDoc caller,
// never a bespoke window.open function. Fresh prints build from the
// just-computed calcRefund values; reprints build from STORED data
// (return row / credit + audit row / movement) — never from the
// stored return row's inherited taxAmount/discountType. Title is
// never the sale-receipt title. NO tendered/change lines. The points
// line appears only when the caller knows points were deducted.
// Checkout never depends on printing: callers print after commit.
export interface RefundArgs {
  items: SaleItem[];
  refundTotal: number;
  // v2.7 repair (M3): the total-line label. Credit callers pass the
  // debt-reduction label when no cash moved (overpaid == 0, or an
  // audit-row reprint whose amount is the debt reduction, not cash
  // refunded). Unset = the cash-refund label used by every other
  // caller (sale-attached returns, standalone refunds).
  totalLabel?: string;
  refundMethod: string;
  originalMethod?: string;
  originalSaleRef?: string;
  reason: string;
  customerName?: string;
  createdBy: string;
  createdAt?: number;
  isReprint?: boolean;
  pointsReversed?: number;
}

export function buildRefundDoc(args: RefundArgs, settings: AppSettings): PrintDoc {
  const doc = baseDoc(settings, 'refund', 'ပြန်အမ်းငွေ ပြေစာ / REFUND');
  doc.isReprint = !!args.isReprint;
  doc.heading = 'ပြန်အမ်းငွေ ပြေစာ / REFUND';
  doc.metaLines = [
    { label: 'ရက်စွဲ:', value: new Date(args.createdAt ?? Date.now()).toLocaleString('my-MM') },
    { label: 'ရောင်းသူ:', value: args.createdBy },
  ];
  if (args.originalSaleRef) {
    doc.metaLines.push({ label: 'မူရင်းပြေစာ:', value: args.originalSaleRef });
  }
  if (args.customerName) {
    doc.metaLines.push({ label: 'ဝယ်သူ:', value: args.customerName });
  }
  doc.itemLines = saleItemLines(args.items);
  doc.totalLines = [
    { label: args.totalLabel ?? 'ပြန်အမ်းငွေ', value: args.refundTotal.toLocaleString() + ' MMK', bold: true },
  ];
  doc.postTotals = [
    { label: 'ပြန်အမ်းနည်း:', value: methodLabelForPrint(args.refundMethod) },
  ];
  if (args.originalMethod && args.originalMethod !== args.refundMethod) {
    doc.postTotals.push({ label: 'မူရင်းနည်းလမ်း:', value: methodLabelForPrint(args.originalMethod) });
  }
  doc.centerLines.push({ text: 'အကြောင်းရင်း: ' + args.reason });
  if (args.pointsReversed && args.pointsReversed > 0) {
    doc.centerLines.push({ text: 'အမှတ်နုတ်: -' + args.pointsReversed });
  }
  doc.footer = settings.receiptFooter || 'ကျေးဇူးတင်ပါသည်';
  return doc;
}

export async function printRefundDocument(args: RefundArgs): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildRefundDoc(args, settings));
}

// Stock-take documents (v2.8): PrintDoc callers through the
// shared pipeline, never bespoke window.open functions. Both are
// REPORTS (reportPaperSize, A4 default) — the receipt paperSize
// does not apply. Values are built from STORED lines, so
// reprinting a completed take renders history exactly as stored
// regardless of the module toggle. Printing never fails an
// apply: callers print only after the apply commits.
export function buildCountSheetDoc(take: StockTake, lines: StockTakeLine[], settings: AppSettings, showSystemQty: boolean): PrintDoc {
  const doc = baseDoc(settings, 'stocktake', 'စတော့ကောက် စာရွက် ' + take.takeNo);
  doc.reportPaperSize = settings.reportPaperSize;
  doc.heading = 'စတော့ကောက် — ရေတွက်စာရွက်';
  doc.dateLabel = format(new Date(take.startedAt), 'dd/MM/yyyy HH:mm');
  doc.metaLines = [
    { label: 'နံပါတ်:', value: take.takeNo },
    { label: 'စတင်သူ:', value: take.startedBy },
    { label: 'နယ်ပယ်:', value: take.scope === 'all' ? 'အားလုံး' : (take.categoryName || '') },
  ];
  doc.sections = [
    {
      rows: lines.map(function (l) {
        return {
          label: l.productName + (l.unit ? ' (' + l.unit + ')' : '') + (showSystemQty ? ' — စနစ် ' + formatQty(l.systemQty) : ''),
          value: '__________',
        };
      }),
    },
  ];
  doc.centerLines = [
    { text: 'ရေတွက်သူ လက်မှတ်: _______________', breakBefore: true },
  ];
  doc.footer = '';
  return doc;
}

export function buildVarianceDoc(take: StockTake, lines: StockTakeLine[], settings: AppSettings, showValues: boolean): PrintDoc {
  const doc = baseDoc(settings, 'stocktake', 'ကွာခြားမှု အစီရင်ခံစာ ' + take.takeNo);
  doc.reportPaperSize = settings.reportPaperSize;
  doc.heading = 'စတော့ကောက် — ကွာခြားမှု အစီရင်ခံစာ';
  doc.dateLabel = format(new Date(take.completedAt ?? take.startedAt), 'dd/MM/yyyy HH:mm');
  doc.metaLines = [
    { label: 'နံပါတ်:', value: take.takeNo },
    { label: 'စတင်သူ:', value: take.startedBy },
    { label: 'အတည်ပြုသူ:', value: take.completedBy || '' },
  ];
  let varianceCount = 0;
  let zeroCount = 0;
  let uncountedCount = 0;
  for (const l of lines) {
    if (l.countedQty === null) uncountedCount += 1;
    else if (Math.abs((l.countedQty ?? l.systemQty) - l.systemQty) > 0) varianceCount += 1;
    else zeroCount += 1;
  }
  doc.sections = [
    {
      rows: lines.filter(function (l) {
        return l.countedQty !== null && Math.abs((l.countedQty ?? l.systemQty) - l.systemQty) > 0;
      }).map(function (l) {
        const counted = l.countedQty as number;
        const variance = counted - l.systemQty;
        const signed = (variance > 0 ? '+' : '') + formatQty(variance);
        return {
          label: l.productName + ' — ' + formatQty(l.systemQty) + ' → ' + formatQty(counted),
          value: showValues ? signed + ' · ' + (Math.abs(variance) * l.costAtTake).toLocaleString() + ' MMK' : signed,
        };
      }),
    },
  ];
  doc.totalLines = [
    { label: 'ကွာခြားမှု လိုင်းပေါင်း', value: String(varianceCount) },
  ];
  if (showValues) {
    doc.totalLines.push({ label: 'ကွာခြားမှု စုစုပေါင်း တန်ဖိုး', value: take.totalVarianceValue.toLocaleString() + ' MMK', bold: true });
  }
  doc.centerLines = [
    { text: 'ကွာခြားမှုမရှိ ' + zeroCount + ' လိုင်း', breakBefore: true },
    { text: 'မရေရသေး ' + uncountedCount + ' လိုင်း (ရေတွက်မပြီးပါ — ကွာခြားမှု ၀ အဖြစ် မှတ်ထားသည်)' },
  ];
  doc.footer = '';
  return doc;
}

export async function printCountSheetDocument(take: StockTake, lines: StockTakeLine[], showSystemQty: boolean): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildCountSheetDoc(take, lines, settings, showSystemQty));
}

export async function printVarianceDocument(take: StockTake, lines: StockTakeLine[], showValues: boolean): Promise<boolean> {
  const settings = await getSettings();
  return printDocumentOrAlert(buildVarianceDoc(take, lines, settings, showValues));
}

// Test print through the CURRENT connection, forced to one copy,
// with '|' edge markers at both margins. On the direct path there is
// no dialog fallback: an unpaired or unreachable printer must fail
// visibly instead of printing somewhere else.
export async function printTestPage(): Promise<boolean> {
  const settings = await getSettings();
  const doc = buildSampleReceiptDoc(settings, 'Test Print');
  doc.edgeMarkers = true;
  doc.title = 'Test Print';
  if (settings.printConnection !== 'dialog') {
    const sent = await sendToPrinter(doc, 'main');
    return sent;
  }
  return openDialogPrint(doc);
}
