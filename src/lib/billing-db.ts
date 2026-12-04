import "server-only";
import type { InvoiceStatus, PaymentMethod, Prisma } from "@prisma/client";
import { buildInvoiceData, buildReceiptData, type ReceiptData } from "./billing";
import { db } from "./db";
import { nextNumber } from "./numbering";
import { stripe } from "./stripe";

type Tx = Prisma.TransactionClient;

export const invoiceDetailInclude = {
  items: { orderBy: { id: "asc" } },
  customer: true,
  // The payment, then its reversal when the invoice was refunded or voided after payment.
  receipts: { orderBy: { issuedAt: "asc" } },
} satisfies Prisma.InvoiceInclude;

/** Receipt PDF data plus the owning customer, so the caller can check access. */
export async function loadReceiptForPdf(receiptId: string): Promise<{ customerId: string; data: ReceiptData } | null> {
  const receipt = await db.receipt.findUnique({
    where: { id: receiptId },
    include: {
      customer: true,
      reverses: { select: { number: true } },
      invoice: { include: { items: { orderBy: { id: "asc" } } } },
    },
  });
  if (!receipt) return null;
  return {
    customerId: receipt.customerId,
    data: buildReceiptData({ ...receipt.invoice, customer: receipt.customer }, receipt, receipt.reverses?.number ?? null),
  };
}

/** Invoice PDF data plus the owning customer and status, so the caller can check access. */
export async function loadInvoiceForPdf(invoiceId: string): Promise<{ customerId: string; status: InvoiceStatus; data: ReceiptData } | null> {
  const invoice = await db.invoice.findUnique({ where: { id: invoiceId }, include: invoiceDetailInclude });
  if (!invoice) return null;
  const payment = invoice.receipts.find((receipt) => receipt.kind === "PAYMENT") ?? null;
  return { customerId: invoice.customerId, status: invoice.status, data: buildInvoiceData(invoice, payment) };
}

type Settlement = {
  invoiceId: string;
  method: PaymentMethod;
  stripePaymentIntentId?: string;
  cardSummary?: string | null;
  now?: Date;
};

/**
 * Marks an OPEN invoice PAID and issues its receipt. Run inside a transaction.
 * The conditional update means concurrent payments cannot both succeed.
 * Returns null when the invoice was not OPEN.
 */
export async function settleInvoice(tx: Tx, { invoiceId, method, stripePaymentIntentId, cardSummary, now = new Date() }: Settlement) {
  const claimed = await tx.invoice.updateMany({
    where: { id: invoiceId, status: "OPEN" },
    data: { status: "PAID", paymentMethod: method, paidAt: now, stripePaymentIntentId },
  });
  if (claimed.count === 0) return null;

  const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  return tx.receipt.create({
    data: {
      number: await nextNumber(tx, "RCT", now),
      invoiceId,
      customerId: invoice.customerId,
      amountCents: invoice.totalCents,
      currency: invoice.currency,
      paymentMethod: method,
      cardSummary: cardSummary ?? null,
      issuedAt: now,
      // Queued in the same transaction as the payment, so a request that dies before it can schedule the
      // after() callback is still found by the hourly receipt retry.
      emailQueuedAt: now,
    },
  });
}

type Reversal = {
  invoiceId: string;
  /** REFUNDED when the money goes back, VOID when the payment was recorded by mistake. */
  status: "REFUNDED" | "VOID";
  /** How the money went back; the original method unless the refund came another way. */
  method?: PaymentMethod;
  /** The states this reversal may move from. Staff refunds and voids use PAID; a lost dispute may also
   * reverse an invoice that is already flagged DISPUTED. */
  from?: InvoiceStatus[];
  /** Money Stripe returned, or money a lost dispute took, recorded on the invoice beside the receipt. */
  refundedCents?: number;
  disputeLossCents?: number;
  currentDisputeLossCents?: number;
  now?: Date;
};

/**
 * Moves a PAID invoice to REFUNDED or VOID and writes the reversing receipt for its payment. Run inside a
 * transaction: the conditional update means two clicks, or a refund racing a void, can reverse a payment
 * only once. Returns null unless the invoice was PAID.
 */
export async function reverseInvoicePayment(
  tx: Tx,
  { invoiceId, status, method, from = ["PAID"], refundedCents, disputeLossCents, currentDisputeLossCents, now = new Date() }: Reversal,
) {
  const original = await tx.receipt.findFirst({ where: { invoiceId, kind: "PAYMENT" }, orderBy: { issuedAt: "asc" } });
  if (!original) return null;

  const claimed = await tx.invoice.updateMany({
    where: { id: invoiceId, status: { in: from } },
    data: {
      status,
      ...(refundedCents !== undefined ? { refundedCents } : {}),
      ...(disputeLossCents !== undefined ? { disputeLossCents } : {}),
      ...(currentDisputeLossCents !== undefined ? { currentDisputeLossCents } : {}),
    },
  });
  if (claimed.count === 0) return null;

  const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  return tx.receipt.create({
    data: {
      number: await nextNumber(tx, "RFD", now),
      invoiceId,
      customerId: invoice.customerId,
      kind: "REVERSAL",
      reversesId: original.id,
      amountCents: -invoice.totalCents,
      currency: invoice.currency,
      paymentMethod: method ?? invoice.paymentMethod ?? original.paymentMethod,
      cardSummary: original.cardSummary,
      issuedAt: now,
      // Durable outbox marker: a crash between the reversal commit and queueAutomaticReceiptEmail must not
      // strand the refund receipt.
      emailQueuedAt: now,
    },
  });
}

/** Stops a customer paying online after staff settled or voided the invoice. Best effort: the session may already be finished. */
export async function expireCheckoutSession(sessionId: string | null): Promise<void> {
  if (!sessionId) return;
  try {
    await stripe().checkout.sessions.expire(sessionId);
  } catch (error) {
    console.warn(`Could not expire checkout session ${sessionId}:`, error instanceof Error ? error.message : error);
  }
}
