"use server";

import { revalidatePath } from "next/cache";
import { LineKind, type InvoiceStatus } from "@prisma/client";
import { z } from "zod";
import { fail, fromZodError, ok, type ActionResult } from "@/lib/action-result";
import { requireStaff } from "@/lib/auth";
import { STRIPE_MIN_CENTS, invoiceTotals, parseTaxRatePercent } from "@/lib/billing";
import { expireCheckoutSession, reverseInvoicePayment, settleInvoice } from "@/lib/billing-db";
import { queueAutomaticReceiptEmail } from "@/lib/billing-receipt-email";
import { db } from "@/lib/db";
import { nextNumber } from "@/lib/numbering";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { sendReviewRequest } from "@/lib/review-email";
import { logInput } from "@/lib/activity";
import { formatCents } from "@/lib/money";
import { stripe } from "@/lib/stripe";

const MAX_UNIT_CENTS = 1_000_000; // $10,000 per unit
const MAX_INVOICE_CENTS = 10_000_000; // $100,000 per invoice

const itemSchema = z.object({
  kind: z.nativeEnum(LineKind),
  description: z.string().trim().min(1, "Describe this line.").max(200),
  quantity: z.number().int("Whole numbers only.").min(1).max(999),
  unitAmountCents: z.number().int().min(1, "Enter a price above $0.00.").max(MAX_UNIT_CENTS),
});

const createSchema = z.object({
  customerId: z.string().min(1, "Choose a customer."),
  /** SEND leaves the invoice open for the customer to pay online; the others record an in-store payment now. */
  settlement: z.enum(["SEND", "CASH", "CARD_IN_STORE"]),
  /** A percent as typed, such as "8.875"; the server parses and rounds it, never the client's arithmetic. */
  taxRatePercent: z.string().trim().max(10).optional().default("0"),
  items: z.array(itemSchema).min(1, "Add at least one line.").max(50),
});

const invoiceIdSchema = z.object({ invoiceId: z.string().min(1) });
const paymentSchema = invoiceIdSchema.extend({ method: z.enum(["CASH", "CARD_IN_STORE"]) });

const NUMBER_TAKEN = "That number was just issued to another record. Please try again.";

function revalidateBilling(invoiceId: string) {
  revalidatePath("/admin/billing");
  revalidatePath(`/admin/billing/${invoiceId}`);
  revalidatePath("/dashboard/invoices");
}

/** Totals are always recomputed here from the line items; the client's numbers are never used. */
export async function createInvoiceAction(raw: unknown): Promise<ActionResult<{ id: string }>> {
  const staff = await requireStaff();
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return fromZodError(parsed.error);
  const { customerId, settlement, taxRatePercent, items } = parsed.data;

  // An empty field is no tax, the same as the form previews it.
  const taxRatePpm = taxRatePercent === "" ? 0 : parseTaxRatePercent(taxRatePercent);
  if (taxRatePpm === null) {
    return fail("Enter a sales tax rate between 0 and 100, with up to three decimals.", { taxRatePercent: "Enter a rate such as 8.875, or leave it empty." });
  }

  const customer = await db.customer.findFirst({ where: { id: customerId, deletedAt: null }, select: { id: true } });
  if (!customer) return fail("Customer not found.", { customerId: "Choose a customer." });

  const totals = invoiceTotals(items, taxRatePpm);
  if (totals.totalCents > MAX_INVOICE_CENTS) return fail("An invoice cannot be more than $100,000.00.");
  if (settlement === "SEND" && totals.totalCents < STRIPE_MIN_CENTS) return fail("Online payment needs a total of at least $0.50.");

  let created;
  try {
    created = await db.$transaction(async (tx) => {
      const invoice = await tx.invoice.create({
        data: {
          number: await nextNumber(tx, "INV"),
          customerId,
          createdById: staff.id,
          subtotalCents: totals.subtotalCents,
          taxRatePpm,
          taxCents: totals.taxCents,
          totalCents: totals.totalCents,
          items: { create: items },
        },
      });
      const receipt = settlement !== "SEND" ? await settleInvoice(tx, { invoiceId: invoice.id, method: settlement }) : null;
      return { invoice, receipt };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return fail(NUMBER_TAKEN);
    throw error;
  }
  const { invoice, receipt } = created;

  await logInput(
    staff,
    "billing",
    "invoice.created",
    `Created invoice ${invoice.number} for ${formatCents(totals.totalCents)}${totals.taxCents > 0 ? ` including ${formatCents(totals.taxCents)} sales tax` : ""}${settlement === "SEND" ? " (sent to pay online)" : ` and recorded payment (${settlement === "CASH" ? "cash" : "card in store"})`}`,
    { type: "invoice", id: invoice.id },
    { lines: items.length },
  );
  revalidateBilling(invoice.id);
  if (receipt) await queueAutomaticReceiptEmail(receipt.id);
  // Paid at the counter, so the service is over: ask for a review after this answer (once per invoice).
  if (settlement !== "SEND") sendReviewRequest({ kind: "invoice", id: invoice.id });
  return ok({ id: invoice.id }, settlement === "SEND" ? "Invoice sent to the customer's dashboard." : "Invoice created and payment recorded.");
}

export async function recordInStorePaymentAction(raw: unknown): Promise<ActionResult<{ receiptId: string }>> {
  const staff = await requireStaff();
  const parsed = paymentSchema.safeParse(raw);
  if (!parsed.success) return fromZodError(parsed.error);
  const { invoiceId, method } = parsed.data;

  const before = await db.invoice.findUnique({ where: { id: invoiceId }, select: { stripeCheckoutSessionId: true } });
  let receipt;
  try {
    receipt = await db.$transaction((tx) => settleInvoice(tx, { invoiceId, method }));
  } catch (error) {
    if (isUniqueViolation(error)) return fail(NUMBER_TAKEN);
    throw error;
  }
  if (!receipt) return fail("Only open invoices can be marked paid.");

  await expireCheckoutSession(before?.stripeCheckoutSessionId ?? null);
  await logInput(staff, "billing", "invoice.paid_in_store", `Recorded an in-store payment (${method === "CASH" ? "cash" : "card"}) and issued a receipt`, { type: "invoice", id: invoiceId });
  revalidateBilling(invoiceId);
  await queueAutomaticReceiptEmail(receipt.id);
  sendReviewRequest({ kind: "invoice", id: invoiceId });
  return ok({ receiptId: receipt.id }, "Payment recorded and receipt issued.");
}

type PaidInvoice = {
  id: string;
  number: string;
  status: InvoiceStatus;
  totalCents: number;
  currency: string;
  paymentMethod: "STRIPE" | "CASH" | "CARD_IN_STORE" | null;
};

/** Statuses a paid invoice can move to: money returned, or the payment reversed because it was recorded by mistake. */
type ReversalStatus = "REFUNDED" | "VOID";

/** Moves a PAID invoice to REFUNDED or VOID and writes the reversing receipt, in one transaction. */
async function reversePaidInvoice(
  staff: Awaited<ReturnType<typeof requireStaff>>,
  invoice: PaidInvoice,
  status: ReversalStatus,
): Promise<ActionResult<{ receiptId: string }>> {
  let receipt;
  try {
    receipt = await db.$transaction((tx) =>
      reverseInvoicePayment(tx, {
        invoiceId: invoice.id,
        status,
        refundedCents: status === "REFUNDED" ? invoice.totalCents : undefined,
      }),
    );
  } catch (error) {
    if (isUniqueViolation(error)) return fail(NUMBER_TAKEN);
    throw error;
  }
  if (!receipt) {
    // A Stripe webhook can record the reversal between this action's Stripe refund and its local write. If
    // that happened, the books are already correct, so report success and point at the existing receipt.
    const current = await db.invoice.findUnique({
      where: { id: invoice.id },
      select: { status: true, receipts: { where: { kind: "REVERSAL" }, select: { id: true }, orderBy: { issuedAt: "desc" }, take: 1 } },
    });
    const existing = current?.status === status ? current.receipts[0] : null;
    if (!existing) return fail("This invoice has already been refunded or voided.");
    revalidateBilling(invoice.id);
    return ok(
      { receiptId: existing.id },
      status === "REFUNDED" ? "Refund recorded. The refund receipt is ready." : "Invoice voided and its receipt reversed.",
    );
  }

  const summary =
    status === "REFUNDED"
      ? `Refunded ${formatCents(invoice.totalCents, invoice.currency)} on invoice ${invoice.number} and issued reversal receipt ${receipt.number}`
      : `Voided paid invoice ${invoice.number} and issued reversal receipt ${receipt.number}`;
  await logInput(staff, "billing", status === "REFUNDED" ? "invoice.refunded" : "invoice.voided", summary, { type: "invoice", id: invoice.id });
  revalidateBilling(invoice.id);
  return ok({ receiptId: receipt.id }, status === "REFUNDED" ? "Refund recorded and the receipt reversed." : "Invoice voided and its receipt reversed.");
}

/**
 * Voids an unpaid invoice, or a paid one recorded by mistake in the store, which also reverses its receipt.
 * An online payment is never voided here: Stripe has to send the money back, so that is a refund.
 */
export async function voidInvoiceAction(raw: unknown): Promise<ActionResult> {
  const staff = await requireStaff();
  const parsed = invoiceIdSchema.safeParse(raw);
  if (!parsed.success) return fromZodError(parsed.error);
  const { invoiceId } = parsed.data;

  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    select: { id: true, number: true, status: true, totalCents: true, currency: true, paymentMethod: true, stripeCheckoutSessionId: true },
  });
  if (!invoice) return fail("Invoice not found.");

  if (invoice.status === "PAID") {
    if (invoice.paymentMethod === "STRIPE") {
      return fail("This invoice was paid online, so refund it instead: voiding alone would leave the money with Stripe.");
    }
    const result = await reversePaidInvoice(staff, invoice, "VOID");
    if (result.ok) await queueAutomaticReceiptEmail(result.data.receiptId);
    return result.ok ? ok(undefined, result.message) : result;
  }
  if (invoice.status === "DISPUTED") return fail("This invoice is disputed with the card issuer, so it cannot be voided here. Resolve it in Stripe.");
  if (invoice.status !== "OPEN") return fail("This invoice has already been voided or refunded.");

  const voided = await db.invoice.updateMany({ where: { id: invoiceId, status: "OPEN" }, data: { status: "VOID" } });
  if (voided.count === 0) return fail("This invoice has already been paid or voided.");

  await expireCheckoutSession(invoice.stripeCheckoutSessionId);
  await logInput(staff, "billing", "invoice.voided", "Voided an invoice", { type: "invoice", id: invoiceId });
  revalidateBilling(invoiceId);
  return ok(undefined, "Invoice voided.");
}

/**
 * Refunds a paid invoice: Stripe returns an online payment to the card, and an in-store payment is recorded
 * as handed back. Either way the invoice moves to REFUNDED and a reversal receipt is issued beside the
 * original, so the books and the customer both have the whole story.
 */
export async function refundInvoiceAction(raw: unknown): Promise<ActionResult<{ receiptId: string }>> {
  const staff = await requireStaff();
  const parsed = invoiceIdSchema.safeParse(raw);
  if (!parsed.success) return fromZodError(parsed.error);

  const invoice = await db.invoice.findUnique({
    where: { id: parsed.data.invoiceId },
    select: { id: true, number: true, status: true, totalCents: true, currency: true, paymentMethod: true, stripePaymentIntentId: true, refundedCents: true, disputeLossCents: true },
  });
  if (!invoice) return fail("Invoice not found.");
  if (invoice.status === "REFUNDED" || invoice.status === "VOID") return fail("This invoice has already been refunded or voided.");
  if (invoice.status === "DISPUTED") return fail("This invoice is disputed with the card issuer. Resolve the dispute in Stripe before refunding or voiding it.");
  if (invoice.status !== "PAID") return fail("Only a paid invoice can be refunded. Void an unpaid invoice instead.");
  if (invoice.disputeLossCents > 0) {
    return fail("This payment had a partial dispute loss. Refund or adjust it in Stripe so the disputed amount is handled correctly.");
  }

  if (invoice.paymentMethod === "STRIPE") {
    if (!invoice.stripePaymentIntentId) {
      return fail("This online payment has no Stripe reference, so refund it in the Stripe dashboard. Nothing was changed here.");
    }
    const remainingCents = Math.max(0, invoice.totalCents - invoice.refundedCents);
    if (remainingCents === 0) return fail("Stripe has already refunded the whole payment.");
    try {
      // The invoice id is the idempotency key, so a retry after a failed save cannot refund the card twice.
      // Stripe refunds the remaining amount, which also covers a partial refund made in its dashboard.
      await stripe().refunds.create({ payment_intent: invoice.stripePaymentIntentId }, { idempotencyKey: `invoice-refund:${invoice.id}` });
    } catch (error) {
      console.error("Refund: Stripe refused", invoice.id, error instanceof Error ? error.message : error);
      return fail("Stripe did not accept the refund, so nothing was changed. Try again, or refund it in the Stripe dashboard.");
    }
  }

  const result = await reversePaidInvoice(staff, invoice, "REFUNDED");
  if (!result.ok) return result;
  await queueAutomaticReceiptEmail(result.data.receiptId);
  return ok(
    result.data,
    invoice.paymentMethod === "STRIPE" ? "Refund sent through Stripe and the receipt reversed." : "Refund recorded. Hand the money back and keep the reversal receipt.",
  );
}

/**
 * Clears a closed partial dispute once staff have accepted the loss. Stripe already decided; this only moves
 * the invoice out of DISPUTED so it stops blocking refunds and reads as paid for the part the business kept.
 */
export async function resolvePartialDisputeAction(raw: unknown): Promise<ActionResult> {
  const staff = await requireStaff();
  const parsed = invoiceIdSchema.safeParse(raw);
  if (!parsed.success) return fromZodError(parsed.error);
  const { invoiceId } = parsed.data;

  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    select: { status: true, disputeStatus: true, disputeLossCents: true, number: true },
  });
  if (!invoice) return fail("Invoice not found.");
  if (invoice.status !== "DISPUTED" || invoice.disputeStatus !== "lost" || invoice.disputeLossCents <= 0) {
    return fail("Only a closed partial dispute can be marked resolved.");
  }

  // The status and loss amount are part of the condition, so a concurrent Stripe event cannot be overwritten.
  const resolved = await db.invoice.updateMany({
    where: { id: invoiceId, status: "DISPUTED", disputeStatus: "lost", disputeLossCents: { gt: 0 } },
    data: { status: "PAID", disputeStatus: "lost_accepted" },
  });
  if (resolved.count === 0) return fail("This dispute changed before it could be resolved. Refresh and check it again.");

  await logInput(
    staff,
    "billing",
    "invoice.partial_dispute_resolved",
    `Accepted a partial dispute loss and returned invoice ${invoice.number} to paid`,
    { type: "invoice", id: invoiceId },
    { disputeLossCents: invoice.disputeLossCents },
  );
  revalidateBilling(invoiceId);
  return ok(undefined, "Partial dispute resolved. The invoice is back to paid for the amount kept.");
}
