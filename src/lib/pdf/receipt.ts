// Pure PDF renderer: ReceiptData in, bytes out. No IO.
import { PDFDocument, StandardFonts, rgb, type Color, type PDFFont, type PDFPage } from "pdf-lib";
import type { Business } from "../business-profile";

/** Who issues the receipt: the saved business details. */
export type ReceiptIssuer = Pick<Business, "name" | "fullAddress" | "phone">;
import { DISCLAIMERS } from "../disclaimers";
import { FEE_LABEL, LINE_KINDS, closingLine, detailRows, formatTaxRatePercent, kindFeeLabel, paymentSentence, totalLabel, type ReceiptData } from "../billing";
import { formatCents } from "../money";
import { toWinAnsi, wrapText } from "./text";

const PAGE = { width: 612, height: 792 }; // US Letter
const MARGIN = 54;
const CONTENT_WIDTH = PAGE.width - MARGIN * 2;
const INK = rgb(0.06, 0.11, 0.18);
const MUTED = rgb(0.29, 0.35, 0.44);
const RULE = rgb(0.75, 0.78, 0.83);

type Writer = ReturnType<typeof createWriter>;

function createWriter(doc: PDFDocument, regular: PDFFont, bold: PDFFont) {
  let page: PDFPage = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;

  const safe = (text: string, font: PDFFont) => toWinAnsi(text, font);

  return {
    skip(points: number) {
      y -= points;
    },
    /** Starts a new page when fewer than `needed` points remain above the bottom margin. */
    ensureSpace(needed: number) {
      if (y - needed < MARGIN) {
        page = doc.addPage([PAGE.width, PAGE.height]);
        y = PAGE.height - MARGIN;
      }
    },
    text(text: string, opts: { x?: number; size?: number; bold?: boolean; color?: Color; align?: "left" | "right" } = {}) {
      const font = opts.bold ? bold : regular;
      const size = opts.size ?? 10;
      const clean = safe(text, font);
      const width = font.widthOfTextAtSize(clean, size);
      const x = opts.align === "right" ? (opts.x ?? PAGE.width - MARGIN) - width : (opts.x ?? MARGIN);
      page.drawText(clean, { x, y: y - size, size, font, color: opts.color ?? INK });
    },
    paragraph(text: string, size: number, color = MUTED, leading = size + 3) {
      const lines = wrapText(safe(text, regular), regular, size, CONTENT_WIDTH);
      for (const line of lines) {
        this.ensureSpace(leading);
        page.drawText(line, { x: MARGIN, y: y - size, size, font: regular, color });
        y -= leading;
      }
    },
    rule() {
      page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE.width - MARGIN, y }, thickness: 0.75, color: RULE });
    },
    width(text: string, size: number, useBold = false) {
      const font = useBold ? bold : regular;
      return font.widthOfTextAtSize(safe(text, font), size);
    },
    wrap(text: string, size: number, maxWidth: number) {
      return wrapText(safe(text, regular), regular, size, maxWidth);
    },
  };
}

function drawHeader(w: Writer, data: ReceiptData, issuer: ReceiptIssuer) {
  w.text(issuer.name, { size: 18, bold: true });
  w.text(data.title.toUpperCase(), { size: 18, bold: true, align: "right" });
  w.skip(24);
  w.text(issuer.fullAddress, { size: 9, color: MUTED });
  w.text(`No. ${data.number}`, { size: 11, bold: true, align: "right" });
  w.skip(13);
  w.text(issuer.phone, { size: 9, color: MUTED });
  w.skip(20);
  w.rule();
  w.skip(16);
}

function drawDetails(w: Writer, data: ReceiptData) {
  const valueX = MARGIN + 120;
  for (const [label, value] of detailRows(data)) {
    const lines = w.wrap(value, 10, CONTENT_WIDTH - 120);
    w.ensureSpace(14 * lines.length);
    w.text(label, { size: 10, color: MUTED });
    lines.forEach((line, i) => {
      w.text(line, { x: valueX, size: 10, bold: i === 0 && label === "Customer Name" });
      w.skip(14);
    });
  }
  w.skip(8);
}

const COL = {
  qtyRight: PAGE.width - MARGIN - 150,
  unitRight: PAGE.width - MARGIN - 80,
  amountRight: PAGE.width - MARGIN,
  descriptionWidth: CONTENT_WIDTH - 170,
};

function drawItems(w: Writer, data: ReceiptData) {
  const money = (cents: number) => formatCents(cents, data.currency);
  w.text("Description", { size: 9, bold: true, color: MUTED });
  w.text("Qty", { x: COL.qtyRight, size: 9, bold: true, color: MUTED, align: "right" });
  w.text("Unit", { x: COL.unitRight, size: 9, bold: true, color: MUTED, align: "right" });
  w.text("Amount", { x: COL.amountRight, size: 9, bold: true, color: MUTED, align: "right" });
  w.skip(14);
  w.rule();
  w.skip(8);

  for (const line of data.lines) {
    const descriptionLines = w.wrap(line.description, 10, COL.descriptionWidth);
    w.ensureSpace(14 * descriptionLines.length + 4);
    w.text(String(line.quantity), { x: COL.qtyRight, align: "right" });
    w.text(money(line.unitAmountCents), { x: COL.unitRight, align: "right" });
    w.text(money(line.totalCents), { x: COL.amountRight, align: "right" });
    for (const text of descriptionLines) {
      w.text(text);
      w.skip(14);
    }
    w.skip(2);
  }
  w.rule();
  w.skip(12);
}

function drawTotals(w: Writer, data: ReceiptData) {
  const { summary } = data;
  const money = (cents: number) => formatCents(cents, data.currency);
  const row = (label: string, cents: number, opts: { bold?: boolean; size?: number } = {}) => {
    w.ensureSpace(20);
    w.text(label, { x: COL.unitRight - 90, size: opts.size ?? 10, bold: opts.bold });
    w.text(money(cents), { x: COL.amountRight, size: opts.size ?? 10, bold: opts.bold, align: "right" });
    w.skip((opts.size ?? 10) + 6);
  };

  if (data.taxRatePpm > 0) {
    // One row per kind on a taxed invoice, so the taxable marker is visible beside the line it applies to.
    for (const kind of LINE_KINDS) {
      if (kind === "TAX_SERVICE" || kind === "SHIPPING" || summary.byKind[kind] !== 0) row(kindFeeLabel(kind), summary.byKind[kind]);
    }
    row("Subtotal", data.subtotalCents);
    row(`Sales tax (${formatTaxRatePercent(data.taxRatePpm)}%)`, data.taxCents);
  } else {
    row(FEE_LABEL.TAX_SERVICE, summary.taxServiceCents);
    row(FEE_LABEL.SHIPPING, summary.shippingCents);
    if (summary.otherCents !== 0) row("Other Charges", summary.otherCents);
  }
  w.rule();
  w.skip(8);
  row(totalLabel(data), data.totalCents, { bold: true, size: 13 });
  w.skip(10);
}

function drawFooter(w: Writer, data: ReceiptData) {
  const reversal = data.title === "Refund receipt" || data.title === "Void receipt";
  w.ensureSpace(90);
  for (const note of data.notes) {
    w.paragraph(note, 9, INK);
    w.skip(2);
  }
  const payment = paymentSentence(data);
  if (payment) w.paragraph(payment, 10, INK);
  const closing = closingLine(data);
  if (closing) w.paragraph(closing, 9);
  w.skip(6);
  if (!reversal) {
    w.paragraph("Thank you for your business!", 12, INK, 18);
    w.skip(8);
    w.paragraph(DISCLAIMERS.tax, 7.5);
  }
}

export async function renderReceiptPdf(data: ReceiptData, issuer: ReceiptIssuer): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${data.title} ${data.number}`);
  doc.setAuthor(issuer.name);
  const [regular, bold] = await Promise.all([doc.embedFont(StandardFonts.Helvetica), doc.embedFont(StandardFonts.HelveticaBold)]);
  const writer = createWriter(doc, regular, bold);

  drawHeader(writer, data, issuer);
  drawDetails(writer, data);
  drawItems(writer, data);
  drawTotals(writer, data);
  drawFooter(writer, data);

  return doc.save();
}
