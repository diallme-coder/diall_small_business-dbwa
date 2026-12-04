// Pure billing helpers: no database, no Stripe. Safe to import from client components.
import type { InvoiceStatus, LineKind, PaymentMethod, ReceiptKind } from "@prisma/client";
import { formatBusinessDateTime } from "./business-time";
import { customerDisplayName } from "./customers";
import { formatCents } from "./money";
import { INVOICE_STATUS, PAYMENT_METHOD } from "./status-display";

/** Stripe Checkout refuses charges below $0.50. */
export const STRIPE_MIN_CENTS = 50;

export const LINE_KINDS = ["TAX_SERVICE", "SHIPPING", "NOTARY", "PRINTING", "OTHER"] as const satisfies readonly LineKind[];

/** Label for the per-kind subtotal shown on receipts and in the invoice form. */
export const FEE_LABEL: Record<LineKind, string> = {
  TAX_SERVICE: "Tax Service Fee",
  SHIPPING: "Shipping Fee",
  NOTARY: "Notary Fee",
  PRINTING: "Printing Fee",
  OTHER: "Other Charges",
};

const SERVICE_NAME: Record<LineKind, string> = {
  TAX_SERVICE: "Tax preparation",
  SHIPPING: "Shipping",
  NOTARY: "Notary",
  PRINTING: "Printing",
  OTHER: "Other services",
};

export type PricedLine = { kind: LineKind; quantity: number; unitAmountCents: number };

export type Summary = {
  byKind: Record<LineKind, number>;
  taxServiceCents: number;
  shippingCents: number;
  /** Notary + printing + other. */
  otherCents: number;
  totalCents: number;
  /** e.g. "Tax preparation + Shipping". */
  serviceType: string;
};

export function lineTotalCents(line: Pick<PricedLine, "quantity" | "unitAmountCents">): number {
  return line.quantity * line.unitAmountCents;
}

export function summarize(items: readonly PricedLine[]): Summary {
  const byKind: Record<LineKind, number> = { TAX_SERVICE: 0, SHIPPING: 0, NOTARY: 0, PRINTING: 0, OTHER: 0 };
  for (const item of items) byKind[item.kind] += lineTotalCents(item);

  const present = LINE_KINDS.filter((kind) => items.some((item) => item.kind === kind));
  return {
    byKind,
    taxServiceCents: byKind.TAX_SERVICE,
    shippingCents: byKind.SHIPPING,
    otherCents: byKind.NOTARY + byKind.PRINTING + byKind.OTHER,
    totalCents: LINE_KINDS.reduce((sum, kind) => sum + byKind[kind], 0),
    serviceType: present.length ? present.map((kind) => SERVICE_NAME[kind]).join(" + ") : "Services",
  };
}

// ─── Sales tax ─────────────────────────────────────────────────────────────

/**
 * Rates are stored in parts per million of the price: 1,000,000 is 100%, so 8.875% is 88,750. Basis points
 * cannot hold the third decimal New York's combined rate needs.
 */
export const TAX_RATE_SCALE = 1_000_000;

/**
 * Which line kinds carry New York sales tax, as the office classifies them. Tax preparation, notary work and
 * shipping are services and are not taxed; printing produces tangible property and is. Other charges stand for
 * services such as money transfer fees and are not taxed either, so a taxable printed item belongs under
 * Printing. The rate is entered on each invoice; an accountant should confirm both for the business.
 */
export const TAXABLE_LINE_KIND: Record<LineKind, boolean> = {
  TAX_SERVICE: false,
  SHIPPING: false,
  NOTARY: false,
  PRINTING: true,
  OTHER: false,
};

/** The classification shown beside a line kind: "Taxable" for printing, "Exempt" for the services. */
export function taxMarker(kind: LineKind): "Taxable" | "Exempt" {
  return TAXABLE_LINE_KIND[kind] ? "Taxable" : "Exempt";
}

/** "Printing Fee (taxable)" — one label for the invoice form and both receipt renderers. */
export function kindFeeLabel(kind: LineKind): string {
  return `${FEE_LABEL[kind]} (${taxMarker(kind).toLowerCase()})`;
}

/** "8.875" -> 88,750. Up to three decimals and at most 100%; null for anything else. */
export function parseTaxRatePercent(value: string): number | null {
  const text = value.trim();
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const ppm = Number(whole) * 10_000 + Number(fraction.padEnd(3, "0")) * 10;
  return ppm <= TAX_RATE_SCALE ? ppm : null;
}

/** The stored rate as a percent without trailing zeros: 88,750 -> "8.875". */
export function formatTaxRatePercent(ppm: number): string {
  return (ppm / 10_000).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

export type InvoiceTotals = {
  /** What the lines add up to before tax. */
  subtotalCents: number;
  /** The part of the subtotal that carries tax. */
  taxableCents: number;
  taxCents: number;
  totalCents: number;
};

/** Whether this invoice can be paid through Stripe Checkout right now: open, at least $0.50, a login, and Stripe set up. */
export function canPayOnline(invoice: { status: InvoiceStatus; totalCents: number }, hasLogin: boolean, paymentsReady: boolean): boolean {
  return paymentsReady && hasLogin && invoice.status === "OPEN" && invoice.totalCents >= STRIPE_MIN_CENTS;
}

/**
 * The money on an invoice: the line subtotal, the taxable part of it, the tax rounded once to the cent, and
 * the total charged. The rate comes from parseTaxRatePercent, so it is already 0–100%.
 */
export function invoiceTotals(items: readonly PricedLine[], taxRatePpm: number): InvoiceTotals {
  let subtotalCents = 0;
  let taxableCents = 0;
  for (const item of items) {
    const line = lineTotalCents(item);
    subtotalCents += line;
    if (TAXABLE_LINE_KIND[item.kind]) taxableCents += line;
  }
  const taxCents = Math.round((taxableCents * taxRatePpm) / TAX_RATE_SCALE);
  return { subtotalCents, taxableCents, taxCents, totalCents: subtotalCents + taxCents };
}

// ─── Card and payment labels ───────────────────────────────────────────────

const CARD_BRAND: Record<string, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
  diners: "Diners Club",
  jcb: "JCB",
  unionpay: "UnionPay",
};

/** The only card data we keep: brand and last four digits, e.g. "Visa ending 4242". */
export function formatCardSummary(brand: string, last4: string): string {
  const name = CARD_BRAND[brand] ?? "Card";
  return /^\d{4}$/.test(last4) ? `${name} ending ${last4}` : name;
}

export function paymentLabel(method: PaymentMethod, cardSummary: string | null): string {
  if (method !== "STRIPE") return PAYMENT_METHOD[method].label;
  return cardSummary ? `${PAYMENT_METHOD.STRIPE.label} - ${cardSummary}` : `${PAYMENT_METHOD.STRIPE.label} payment`;
}

// ─── Receipt data ──────────────────────────────────────────────────────────

export type ReceiptLine = PricedLine & { description: string; totalCents: number };

export type ReceiptTitle = "Receipt" | "Invoice" | "Refund receipt" | "Void receipt";

type ReceiptRef = { kind: ReceiptKind };

/** The payment receipt, its reversal, and the one the pages and documents show now. */
export function receiptsFor<T extends ReceiptRef>(receipts: readonly T[]): { payment: T | null; reversal: T | null; document: T | null } {
  const payment = receipts.find((receipt) => receipt.kind === "PAYMENT") ?? null;
  const reversal = receipts.find((receipt) => receipt.kind === "REVERSAL") ?? null;
  return { payment, reversal, document: reversal ?? payment };
}

/** The title of the document for this invoice and receipt. */
export function documentTitleFor(status: InvoiceStatus, receipt: ReceiptRef | null): ReceiptTitle {
  if (!receipt) return "Invoice";
  if (receipt.kind === "REVERSAL") return status === "VOID" ? "Void receipt" : "Refund receipt";
  return "Receipt";
}

/** One receipt staff can email: the payment, or the refund/void receipt that reverses it. */
export type ReceiptEmailChoice = {
  kind: ReceiptKind;
  title: ReceiptTitle;
  number: string;
};

/**
 * The receipts staff can email for this invoice, in the order they happened: the original payment receipt
 * first, then its reversal once the invoice is refunded or voided. An open invoice, or one whose receipt is
 * missing, offers none.
 */
export function receiptEmailChoices<T extends ReceiptRef & { number: string }>(status: InvoiceStatus, receipts: readonly T[]): ReceiptEmailChoice[] {
  const { payment, reversal } = receiptsFor(receipts);
  const choices: ReceiptEmailChoice[] = [];
  for (const receipt of [payment, reversal]) {
    if (receipt) choices.push({ kind: receipt.kind, title: documentTitleFor(status, receipt), number: receipt.number });
  }
  return choices;
}

/**
 * The receipt a staff email request names, so the server builds the same document the button offered. With
 * no kind the current one goes, keeping older callers that only sent "receipt" working.
 */
export function receiptForKind<T extends ReceiptRef>(receipts: readonly T[], kind?: ReceiptKind | null): T | null {
  const { payment, reversal, document: current } = receiptsFor(receipts);
  if (kind === "PAYMENT") return payment;
  if (kind === "REVERSAL") return reversal;
  return current;
}

export type ReceiptData = {
  title: ReceiptTitle;
  /** Receipt number once paid, otherwise the invoice number. */
  number: string;
  invoiceNumber: string;
  /** Shown on an invoice document so a paid, refunded or void bill is not mistaken for an open one. */
  status: InvoiceStatus;
  issuedAt: Date;
  customerName: string;
  currency: string;
  lines: ReceiptLine[];
  summary: Summary;
  /** The lines before tax; negative on a reversal, like every amount on it. */
  subtotalCents: number;
  taxRatePpm: number;
  taxCents: number;
  /** The money the document is for: subtotal plus tax, or the negative of that on a reversal. */
  totalCents: number;
  /** Null while the invoice is unpaid. */
  paymentLabel: string | null;
  /** On a reversal, the receipt it undoes. */
  originalNumber: string | null;
  /** Partial refund or dispute-loss facts printed with the document, not just in the cover email. */
  notes: string[];
};

/** The receipt row a document is built from: the payment, or the reversal that undoes one. */
export type ReceiptForData = {
  number: string;
  kind: ReceiptKind;
  issuedAt: Date;
  paymentMethod: PaymentMethod;
  cardSummary: string | null;
};

export type InvoiceForReceipt = {
  number: string;
  status: InvoiceStatus;
  currency: string;
  createdAt: Date;
  /** Stored totals, so the document shows what was charged even if the line arithmetic changed since. */
  subtotalCents: number;
  taxRatePpm: number;
  taxCents: number;
  totalCents: number;
  /** Stripe money already returned, and money a closed dispute took, when part of the payment is affected. */
  refundedCents?: number;
  disputeLossCents?: number;
  customer: { firstName: string; lastName: string };
  items: ReadonlyArray<PricedLine & { description: string }>;
};

/**
 * The document for one invoice: the unpaid invoice, its receipt, or the reversal written when it is
 * refunded or voided. A reversal repeats the invoice lines with negative amounts, so its printed total is
 * the money that went back, and a payment reversed for a void reads "Void receipt" rather than a refund.
 */
export function buildReceiptData(invoice: InvoiceForReceipt, receipt: ReceiptForData | null, originalNumber: string | null = null): ReceiptData {
  const reversal = receipt?.kind === "REVERSAL";
  const refundedCents = invoice.refundedCents ?? 0;
  const disputeLossCents = invoice.disputeLossCents ?? 0;
  const notes: string[] = [];
  if (!reversal) {
    if (refundedCents > 0 && refundedCents < invoice.totalCents) {
      notes.push(`Partial refund: ${formatCents(refundedCents, invoice.currency)} of this payment has been returned. No separate refund receipt is issued for a partial refund.`);
    }
    if (disputeLossCents > 0 && (invoice.status === "PAID" || invoice.status === "DISPUTED")) {
      notes.push(`Card dispute: ${formatCents(disputeLossCents, invoice.currency)} of this payment was taken by a closed dispute.`);
    }
  }
  const lines = invoice.items.map((item) => {
    const totalCents = lineTotalCents(item);
    return {
      kind: item.kind,
      description: item.description,
      quantity: item.quantity,
      unitAmountCents: reversal ? -item.unitAmountCents : item.unitAmountCents,
      totalCents: reversal ? -totalCents : totalCents,
    };
  });
  return {
    title: documentTitleFor(invoice.status, receipt),
    number: receipt?.number ?? invoice.number,
    invoiceNumber: invoice.number,
    status: invoice.status,
    issuedAt: receipt?.issuedAt ?? invoice.createdAt,
    customerName: customerDisplayName(invoice.customer),
    currency: invoice.currency,
    lines,
    summary: summarize(lines),
    subtotalCents: reversal ? -invoice.subtotalCents : invoice.subtotalCents,
    taxRatePpm: invoice.taxRatePpm,
    taxCents: reversal ? -invoice.taxCents : invoice.taxCents,
    totalCents: reversal ? -invoice.totalCents : invoice.totalCents,
    paymentLabel: receipt ? paymentLabel(receipt.paymentMethod, receipt.cardSummary) : null,
    originalNumber: reversal ? originalNumber : null,
    notes,
  };
}

/**
 * The invoice itself, paid or not: the bill a customer keeps, separate from the receipt that proves payment.
 * The payment receipt is used only for its method label; the document keeps the invoice's number and date.
 */
export function buildInvoiceData(invoice: InvoiceForReceipt, payment: ReceiptForData | null): ReceiptData {
  const data = buildReceiptData(invoice, payment);
  return { ...data, title: "Invoice", number: invoice.number, issuedAt: invoice.createdAt, originalNumber: null };
}

/**
 * Label/value rows shared by the print view and the PDF. An unpaid invoice shows "Invoice Number" only;
 * a receipt shows its own number, the invoice it settled and, when it is a reversal, what it undoes.
 */
export function detailRows(data: ReceiptData): Array<[label: string, value: string]> {
  const isReceipt = data.title !== "Invoice";
  const methodLabel = data.title === "Refund receipt" ? "Refund Method" : data.title === "Void receipt" ? "Payment Reversed" : "Payment Method";
  return [
    [isReceipt ? "Receipt Number" : "Invoice Number", data.number],
    ...(isReceipt ? [["Invoice Number", data.invoiceNumber] as [string, string]] : []),
    ...(data.originalNumber ? [["Original Receipt", data.originalNumber] as [string, string]] : []),
    ...(data.title === "Invoice" ? [["Status", INVOICE_STATUS[data.status].label] as [string, string]] : []),
    ["Date", `${formatBusinessDateTime(data.issuedAt)} (New York time)`],
    ["Customer Name", data.customerName],
    ["Service Type", data.summary.serviceType],
    [methodLabel, data.paymentLabel ?? "Unpaid"],
  ];
}

/** "Total Amount" for a sale, "Total Refunded" for money returned, "Total Reversed" for a voided payment. */
export function totalLabel(data: Pick<ReceiptData, "title">): string {
  if (data.title === "Refund receipt") return "Total Refunded";
  if (data.title === "Void receipt") return "Total Reversed";
  return "Total Amount";
}

/** How the money moved, phrased for the document: paid, refunded to, or reversed. */
export function paymentSentence(data: Pick<ReceiptData, "title" | "paymentLabel">): string | null {
  if (!data.paymentLabel) return null;
  if (data.title === "Refund receipt") return `Refunded to ${data.paymentLabel}.`;
  if (data.title === "Void receipt") return `Payment reversed (${data.paymentLabel}).`;
  return `Paid: ${data.paymentLabel}.`;
}

/** The line under a reversal that says which invoice it belongs to; null on a normal receipt. */
export function closingLine(data: Pick<ReceiptData, "title" | "invoiceNumber">): string | null {
  if (data.title === "Refund receipt") return `Invoice ${data.invoiceNumber} is refunded.`;
  if (data.title === "Void receipt") return `Invoice ${data.invoiceNumber} is void.`;
  return null;
}
