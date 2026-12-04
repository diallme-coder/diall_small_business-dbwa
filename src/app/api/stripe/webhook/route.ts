import type Stripe from "stripe";
import { logActivity } from "@/lib/activity";
import { alertUnsettledPayment } from "@/lib/billing-alert";
import { formatCardSummary } from "@/lib/billing";
import { settleInvoice } from "@/lib/billing-db";
import { customerDisplayName } from "@/lib/customers";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { jsonError, jsonResponse } from "@/lib/http";
import { formatCents } from "@/lib/money";
import { queueAutomaticReceiptEmail } from "@/lib/billing-receipt-email";
import { sendReviewRequest } from "@/lib/review-email";
import { INVOICE_STATUS } from "@/lib/status-display";
import { reconcileChargeRefund, reconcileDispute, retryPendingStripeEvents } from "@/lib/stripe-reconcile";
import { stripe } from "@/lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Brand and last four digits only; a lookup failure must not block recording the payment. */
async function cardSummaryFor(paymentIntentId: string | null): Promise<string | null> {
  if (!paymentIntentId) return null;
  try {
    const intent = await stripe().paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
    const charge = intent.latest_charge;
    const card = typeof charge === "object" && charge ? charge.payment_method_details?.card : null;
    return card ? formatCardSummary(card.brand ?? "card", card.last4 ?? "") : null;
  } catch (error) {
    console.error(`Stripe webhook: could not read card details for ${paymentIntentId}:`, error);
    return null;
  }
}

/**
 * Records a paid checkout on its invoice. When that is impossible — no matching invoice, an amount that does
 * not match, or an invoice that is no longer open — the owner is alerted: the money is really in the Stripe
 * account, and somebody has to decide whether it is refunded.
 */
async function recordPaidSession(event: Stripe.Event, session: Stripe.Checkout.Session): Promise<void> {
  if (session.payment_status !== "paid") return; // Async methods report success in a later event.

  const invoiceId = session.metadata?.invoiceId ?? null;
  const invoice = invoiceId ? await db.invoice.findUnique({ where: { id: invoiceId }, include: { customer: true } }) : null;
  const amountCents = session.amount_total;
  const currency = session.currency ?? "";
  const customerName = invoice ? customerDisplayName(invoice.customer) : null;

  if (!invoice) {
    console.error(`Stripe webhook: ${event.id} has no matching invoice (metadata.invoiceId=${invoiceId ?? "missing"}).`);
    await alertUnsettledPayment({
      eventId: event.id,
      eventType: event.type,
      reason: "missing_invoice",
      detail: invoiceId ? `The payment names invoice ${invoiceId}, which is not in the books.` : "The payment carries no invoice in its metadata.",
      amountCents,
      currency: currency || null,
      invoiceId,
      customerName: null,
    });
    return;
  }

  // Compare against our own record; never settle an amount we did not bill.
  if (amountCents !== invoice.totalCents || currency !== invoice.currency) {
    console.error(`Stripe webhook: ${event.id} amount mismatch for ${invoice.number}: session ${amountCents} ${currency}, invoice ${invoice.totalCents} ${invoice.currency}.`);
    await alertUnsettledPayment({
      eventId: event.id,
      eventType: event.type,
      reason: "amount_mismatch",
      detail: `Stripe charged ${formatCents(amountCents ?? 0, currency || invoice.currency)}, but invoice ${invoice.number} is for ${formatCents(invoice.totalCents, invoice.currency)}.`,
      amountCents,
      currency: currency || null,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return;
  }

  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null);
  const cardSummary = await cardSummaryFor(paymentIntentId);

  // Event record and payment commit together: a failure rolls both back so Stripe's retry reprocesses it.
  const outcome = await db.$transaction(async (tx) => {
    const recorded = await tx.stripeEvent.createMany({ data: [{ id: event.id, type: event.type }], skipDuplicates: true });
    if (recorded.count === 0) return { kind: "duplicate" as const };

    const receipt = await settleInvoice(tx, {
      invoiceId: invoice.id,
      method: "STRIPE",
      stripePaymentIntentId: paymentIntentId ?? undefined,
      cardSummary,
    });
    if (receipt) return { kind: "settled" as const, receipt };
    const current = await tx.invoice.findUnique({ where: { id: invoice.id }, select: { status: true } });
    return { kind: "not_open" as const, status: current?.status ?? invoice.status };
  });

  // Any refund or dispute that arrived while this invoice was still open can now be matched to it.
  await retryPendingStripeEvents({ invoiceId: invoice.id, paymentIntentId });

  if (outcome.kind === "duplicate") {
    // The payment committed on an earlier delivery, but the scheduled receipt email may not have survived
    // that request. Re-queue it; the receipt's emailedAt marker makes this harmless when it did send.
    const receipt = await db.receipt.findFirst({ where: { invoiceId: invoice.id, kind: "PAYMENT" }, select: { id: true } });
    if (receipt) await queueAutomaticReceiptEmail(receipt.id);
  }

  if (outcome.kind === "not_open") {
    console.error(`Stripe webhook: ${event.id} paid ${invoice.number}, which is ${outcome.status}. Refund may be needed.`);
    await alertUnsettledPayment({
      eventId: event.id,
      eventType: event.type,
      reason: "invoice_not_open",
      detail: `Invoice ${invoice.number} is already ${INVOICE_STATUS[outcome.status].label.toLowerCase()}, so this payment was not recorded.`,
      amountCents,
      currency: currency || null,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return;
  }

  if (outcome.kind === "settled") {
    await logActivity({ actor: "system", kind: "input", area: "billing", action: "invoice.paid_online", summary: `Online card payment received for invoice ${invoice.number}`, target: { type: "invoice", id: invoice.id } });
    await queueAutomaticReceiptEmail(outcome.receipt.id);
    // The service is paid for: ask for a review after this answer (once per invoice, even if Stripe retries).
    sendReviewRequest({ kind: "invoice", id: invoice.id });
  }
}

export async function POST(req: Request) {
  const signature = req.headers.get("stripe-signature");
  if (!signature) return jsonError(400, "Missing signature.");

  const rawBody = await req.text(); // Signature verification needs the exact bytes.
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(rawBody, signature, env("stripe").STRIPE_WEBHOOK_SECRET);
  } catch {
    return jsonError(400, "Invalid signature.");
  }

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    await recordPaidSession(event, event.data.object);
  } else if (event.type === "charge.refunded") {
    await reconcileChargeRefund(event, event.data.object);
  } else if (
    event.type === "charge.dispute.created" ||
    event.type === "charge.dispute.updated" ||
    event.type === "charge.dispute.closed" ||
    event.type === "charge.dispute.funds_withdrawn" ||
    event.type === "charge.dispute.funds_reinstated"
  ) {
    await reconcileDispute(event, event.data.object as Stripe.Dispute);
  }
  // The checkout event that just settled an invoice may release a refund or dispute that arrived before it.
  await retryPendingStripeEvents();
  return jsonResponse({ received: true });
}
