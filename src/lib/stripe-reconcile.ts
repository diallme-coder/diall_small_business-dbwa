import "server-only";
import type { Prisma } from "@prisma/client";
import type Stripe from "stripe";
import { logActivity } from "./activity";
import { alertBillingIssue } from "./billing-alert";
import { reverseInvoicePayment } from "./billing-db";
import { queueAutomaticReceiptEmail } from "./billing-receipt-email";
import { customerDisplayName } from "./customers";
import { db } from "./db";
import { formatCents } from "./money";
import { INVOICE_STATUS } from "./status-display";
import { disputeDisposition, disputeStatusLabel, metadataFallbackMatchesPayment, refundDisposition } from "./stripe-reconciliation";
import { stripe } from "./stripe";

type InvoiceWithCustomer = Prisma.InvoiceGetPayload<{ include: { customer: true } }>;
type ReconcileOptions = { fromPending?: boolean };
type PendingFilter = { invoiceId?: string; paymentIntentId?: string | null };

const DISPUTE_EVENTS = new Set([
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
]);

/** A pending event older than this cannot match a payment that is still coming; keep the queue bounded. */
const PENDING_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const PENDING_BATCH = 100;

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === "string" ? value : value?.id ?? null;

const isDisputeEvent = (type: string): boolean => DISPUTE_EVENTS.has(type);

/**
 * The invoice a Stripe payment belongs to, by payment intent first and the metadata id as a fallback. The
 * fallback is deliberately narrow: metadata alone cannot prove which payment a refund belongs to, so it only
 * covers an invoice still waiting to be settled. Once an invoice is paid, the intent must match or a stray
 * online charge could reverse an in-store payment.
 */
async function findInvoiceForPayment(paymentIntentId: string | null, invoiceId: string | null): Promise<InvoiceWithCustomer | null> {
  if (paymentIntentId) {
    const byIntent = await db.invoice.findUnique({ where: { stripePaymentIntentId: paymentIntentId }, include: { customer: true } });
    if (byIntent) return byIntent;
  }
  if (!invoiceId) return null;
  const byMetadata = await db.invoice.findUnique({ where: { id: invoiceId }, include: { customer: true } });
  return byMetadata && metadataFallbackMatchesPayment(byMetadata, paymentIntentId) ? byMetadata : null;
}

async function claimEvent(tx: Prisma.TransactionClient, event: Stripe.Event): Promise<boolean> {
  const recorded = await tx.stripeEvent.createMany({ data: [{ id: event.id, type: event.type }], skipDuplicates: true });
  return recorded.count > 0;
}

/** Records an event that needs no invoice write (a partial refund or a currency mismatch) before alerting. */
async function recordEvent(event: Stripe.Event): Promise<boolean> {
  const recorded = await db.stripeEvent.createMany({ data: [{ id: event.id, type: event.type }], skipDuplicates: true });
  return recorded.count > 0;
}

type HoldDetails = {
  paymentIntentId: string | null;
  invoiceId: string | null;
  invoiceNumber?: string | null;
  customerName?: string | null;
  detail: string;
  amountCents: number | null;
  currency: string | null;
};

/**
 * Keep only the fields reconciliation reads, not Stripe's whole charge/dispute payload. The saved event is a
 * fallback for a replay; a dispute's current state is always read from Stripe when that call succeeds.
 */
function storedEventPayload(event: Stripe.Event): Prisma.InputJsonValue {
  if (event.type === "charge.refunded") {
    const charge = event.data.object as Stripe.Charge;
    return {
      id: event.id,
      type: event.type,
      data: {
        object: {
          id: charge.id,
          object: "charge",
          amount_refunded: charge.amount_refunded,
          currency: charge.currency,
          refunded: charge.refunded,
          payment_intent: idOf(charge.payment_intent),
          metadata: { invoiceId: charge.metadata?.invoiceId ?? null },
        },
      },
    };
  }

  const dispute = event.data.object as Stripe.Dispute;
  return {
    id: event.id,
    type: event.type,
    data: {
      object: {
        id: dispute.id,
        object: "dispute",
        amount: dispute.amount,
        currency: dispute.currency,
        status: dispute.status,
        charge: idOf(dispute.charge),
        payment_intent: idOf(dispute.payment_intent),
        reason: dispute.reason,
      },
    },
  };
}

/**
 * Keeps an event whose invoice is not settled yet. Stripe retries a failed delivery, not an acknowledged
 * one, so the payload has to be remembered here. The first hold is also the owner's alert; replays that are
 * still too early only update the attempt count, and a later checkout settles the invoice and the queue is
 * retried.
 */
async function holdEvent(event: Stripe.Event, details: HoldDetails): Promise<boolean> {
  const saved = await db.stripePendingEvent.createMany({
    data: [{
      id: event.id,
      type: event.type,
      payload: storedEventPayload(event),
      invoiceId: details.invoiceId,
      paymentIntentId: details.paymentIntentId,
    }],
    skipDuplicates: true,
  });
  if (saved.count === 0) return false;

  await logActivity({
    actor: "system",
    kind: "input",
    area: "billing",
    action: "stripe.event_pending",
    summary: `Stripe event ${event.id} is waiting for a settled invoice: ${details.detail}`,
    target: details.invoiceId ? { type: "invoice", id: details.invoiceId } : undefined,
  });
  await alertBillingIssue({
    eventId: event.id,
    eventType: event.type,
    kind: event.type === "charge.refunded" ? "refund_pending" : "dispute_pending",
    detail: details.detail,
    amountCents: details.amountCents,
    currency: details.currency,
    invoiceId: details.invoiceId,
    invoiceNumber: details.invoiceNumber ?? null,
    customerName: details.customerName ?? null,
  });
  return true;
}

/**
 * Replays saved refund/dispute events whose invoice may have settled since. Called after every Stripe
 * webhook, so the checkout event that records the payment intent also releases any event that arrived
 * before it. A failed replay keeps the row for the next delivery instead of losing the reconciliation.
 */
export async function retryPendingStripeEvents(
  filter: PendingFilter = {},
): Promise<{ processed: number; waiting: number; pruned: number }> {
  const pruned = await db.stripePendingEvent
    .deleteMany({ where: { createdAt: { lt: new Date(Date.now() - PENDING_TTL_MS) } } })
    .catch((error) => {
      console.error("Stripe pending events: could not prune old rows", error instanceof Error ? error.message : error);
      return { count: 0 };
    });
  if (pruned.count > 0) {
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "stripe.pending_expired",
      summary: `Dropped ${pruned.count} Stripe refund or dispute event${pruned.count === 1 ? "" : "s"} that never matched an invoice`,
    });
  }

  const clauses: Prisma.StripePendingEventWhereInput[] = [];
  if (filter.invoiceId) clauses.push({ invoiceId: filter.invoiceId });
  if (filter.paymentIntentId) clauses.push({ paymentIntentId: filter.paymentIntentId });
  const where: Prisma.StripePendingEventWhereInput = clauses.length ? { OR: clauses } : {};
  // Least-recently-tried first, with new rows ahead of them, so a large stuck queue cannot hide later events.
  const rows = await db.stripePendingEvent.findMany({
    where,
    orderBy: [{ lastAttemptAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    take: PENDING_BATCH,
  });

  let processed = 0;
  let waiting = 0;
  for (const row of rows) {
    let handled = false;
    try {
      const event = row.payload as unknown as Stripe.Event;
      if (event.type === "charge.refunded") {
        handled = await reconcileChargeRefund(event, event.data.object as Stripe.Charge, { fromPending: true });
      } else if (isDisputeEvent(event.type)) {
        handled = await reconcileDispute(event, event.data.object as Stripe.Dispute, { fromPending: true });
      } else {
        handled = true;
      }
    } catch (error) {
      console.error(`Stripe pending event ${row.id} could not be replayed`, error instanceof Error ? error.message : error);
    }

    if (handled) {
      await db.stripePendingEvent.delete({ where: { id: row.id } }).catch(() => undefined);
      processed++;
    } else {
      await db.stripePendingEvent
        .update({ where: { id: row.id }, data: { attempts: { increment: 1 }, lastAttemptAt: new Date() } })
        .catch(() => undefined);
      waiting++;
    }
  }
  return { processed, waiting, pruned: pruned.count };
}

export async function reconcileChargeRefund(event: Stripe.Event, charge: Stripe.Charge, options: ReconcileOptions = {}): Promise<boolean> {
  const paymentIntentId = idOf(charge.payment_intent);
  const invoice = await findInvoiceForPayment(paymentIntentId, charge.metadata?.invoiceId ?? null);
  const amountCents = charge.amount_refunded;
  const currency = charge.currency || null;

  if (!invoice) {
    if (options.fromPending) return false;
    await holdEvent(event, {
      paymentIntentId,
      invoiceId: charge.metadata?.invoiceId ?? null,
      detail: paymentIntentId
        ? `Stripe refunded ${formatCents(amountCents, currency ?? "usd")}, but no invoice carries payment intent ${paymentIntentId} yet. The event is saved and will be replayed when the checkout settles.`
        : "Stripe refunded a charge that carries no payment intent, so no invoice could be matched yet. The event is saved for a later retry.",
      amountCents,
      currency,
    });
    return false;
  }

  if (invoice.status === "OPEN") {
    if (options.fromPending) return false;
    await holdEvent(event, {
      paymentIntentId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName: customerDisplayName(invoice.customer),
      detail: `Stripe refunded ${formatCents(amountCents, invoice.currency)} on invoice ${invoice.number}, which is still open. The event is saved and will be replayed when the payment is recorded.`,
      amountCents,
      currency,
    });
    return false;
  }

  const customerName = customerDisplayName(invoice.customer);
  if (currency !== invoice.currency) {
    if (!(await recordEvent(event))) return true;
    await alertBillingIssue({
      eventId: event.id,
      eventType: event.type,
      kind: "refund_mismatch",
      detail: `Stripe refunded in ${currency ?? "an unknown currency"}, but invoice ${invoice.number} is in ${invoice.currency}.`,
      amountCents,
      currency,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return true;
  }

  const disposition = refundDisposition({
    amountRefunded: amountCents,
    chargeRefunded: charge.refunded,
    invoiceTotalCents: invoice.totalCents,
  });
  if (disposition === "none") {
    await recordEvent(event);
    return true;
  }

  if (disposition === "partial") {
    // Keep the cumulative amount on the invoice even though the payment is still PAID. This is the durable
    // record that part of the money is already back; a later full refund still reverses the whole payment.
    const partial = await db.$transaction(async (tx) => {
      if (!(await claimEvent(tx, event))) return { kind: "duplicate" as const };
      const current = await tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, select: { refundedCents: true } });
      const next = Math.min(invoice.totalCents, Math.max(current.refundedCents, amountCents));
      await tx.invoice.update({ where: { id: invoice.id }, data: { refundedCents: next } });
      return { kind: "partial" as const, changed: next > current.refundedCents };
    });
    if (partial.kind === "duplicate" || !partial.changed) return true;

    const detail = `Stripe refunded ${formatCents(amountCents, invoice.currency)} of ${formatCents(invoice.totalCents, invoice.currency)} on invoice ${invoice.number}. The amount is recorded on the invoice, but a refund receipt is not issued because it covers the whole payment. Refund the rest or adjust the books by hand.`;
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.refund_partial",
      summary: `Stripe sent a partial refund for invoice ${invoice.number}`,
      target: { type: "invoice", id: invoice.id },
      details: { amountCents },
    });
    await alertBillingIssue({
      eventId: event.id,
      eventType: event.type,
      kind: "refund_partial",
      detail,
      amountCents,
      currency,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return true;
  }

  // Event record and reversal commit together: a failure rolls both back so the replay can retry it.
  const outcome = await db.$transaction(async (tx) => {
    if (!(await claimEvent(tx, event))) return { kind: "duplicate" as const };
    const receipt = await reverseInvoicePayment(tx, {
      invoiceId: invoice.id,
      status: "REFUNDED",
      method: "STRIPE",
      from: ["PAID", "DISPUTED"],
      refundedCents: invoice.totalCents,
    });
    if (receipt) return { kind: "refunded" as const, receipt };
    const current = await tx.invoice.findUnique({ where: { id: invoice.id }, select: { status: true } });
    return { kind: "closed" as const, status: current?.status ?? invoice.status };
  });

  if (outcome.kind === "duplicate") return true;
  if (outcome.kind === "refunded") {
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.refunded_online",
      summary: `Stripe refunded ${formatCents(amountCents, invoice.currency)} on invoice ${invoice.number} and issued reversal receipt ${outcome.receipt.number}`,
      target: { type: "invoice", id: invoice.id },
      details: { amountCents },
    });
    await queueAutomaticReceiptEmail(outcome.receipt.id);
    return true;
  }

  // An invoice already refunded is the expected race with a staff refund; it needs no alert. Any other closed
  // state means Stripe moved money that the books did not expect, so a person has to look.
  if (outcome.status === "REFUNDED") return true;
  await alertBillingIssue({
    eventId: event.id,
    eventType: event.type,
    kind: "refund_closed",
    detail: `Stripe refunded ${formatCents(amountCents, invoice.currency)} on invoice ${invoice.number}, which is ${INVOICE_STATUS[outcome.status].label.toLowerCase()} and was not changed.`,
    amountCents,
    currency,
    invoiceId: invoice.id,
    invoiceNumber: invoice.number,
    customerName,
  });
  return true;
}

export async function reconcileDispute(event: Stripe.Event, dispute: Stripe.Dispute, options: ReconcileOptions = {}): Promise<boolean> {
  // Read the dispute's current state rather than trusting the event's snapshot: a delayed `created` or
  // `updated` delivery must not reopen a dispute that has already closed.
  let latest = dispute;
  try {
    latest = await stripe().disputes.retrieve(dispute.id);
  } catch (error) {
    console.error(`Stripe webhook: could not read the current state of dispute ${dispute.id}:`, error instanceof Error ? error.message : error);
    if (!options.fromPending) throw error;
    // A pending replay should not stay stuck forever if the API is briefly unavailable; use the saved snapshot.
  }

  const expandedCharge = typeof latest.charge === "object" ? latest.charge : null;
  let paymentIntentId = idOf(latest.payment_intent) ?? idOf(expandedCharge?.payment_intent);
  let invoice = await findInvoiceForPayment(paymentIntentId, expandedCharge?.metadata?.invoiceId ?? null);

  // A dispute normally names the payment intent. Older events can carry only the charge, so fetch it once to
  // find the intent (and the invoice metadata) instead of treating the dispute as unmatched.
  if (!invoice && typeof latest.charge === "string") {
    try {
      const charge = await stripe().charges.retrieve(latest.charge);
      paymentIntentId = paymentIntentId ?? idOf(charge.payment_intent);
      invoice = await findInvoiceForPayment(paymentIntentId, charge.metadata?.invoiceId ?? null);
    } catch (error) {
      console.error(`Stripe webhook: could not read charge ${latest.charge} for dispute ${dispute.id}:`, error instanceof Error ? error.message : error);
    }
  }

  const amountCents = latest.amount;
  const currency = latest.currency || null;
  if (!invoice) {
    if (options.fromPending) return false;
    await holdEvent(event, {
      paymentIntentId,
      invoiceId: expandedCharge?.metadata?.invoiceId ?? null,
      detail: `Stripe opened dispute ${dispute.id} (${disputeStatusLabel(latest.status) ?? latest.status}) for ${formatCents(amountCents, currency ?? "usd")}, but no invoice matched the payment yet. The event is saved and will be replayed when the checkout settles.`,
      amountCents,
      currency,
    });
    return false;
  }

  if (invoice.status === "OPEN") {
    if (options.fromPending) return false;
    await holdEvent(event, {
      paymentIntentId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName: customerDisplayName(invoice.customer),
      detail: `Stripe dispute ${dispute.id} (${disputeStatusLabel(latest.status) ?? latest.status}) arrived for invoice ${invoice.number}, which is still open. The event is saved and will be replayed when the payment is recorded.`,
      amountCents,
      currency,
    });
    return false;
  }

  const customerName = customerDisplayName(invoice.customer);
  if (currency !== invoice.currency) {
    if (!(await recordEvent(event))) return true;
    await alertBillingIssue({
      eventId: event.id,
      eventType: event.type,
      kind: "dispute_mismatch",
      detail: `Stripe dispute ${dispute.id} is in ${currency ?? "an unknown currency"}, but invoice ${invoice.number} is in ${invoice.currency}.`,
      amountCents,
      currency,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return true;
  }

  // Funds reinstated is authoritative even if the embedded status lags behind; otherwise the current Stripe
  // status decides whether the invoice is open, won, or lost.
  const disposition = event.type === "charge.dispute.funds_reinstated"
    ? "won" as const
    : disputeDisposition(latest.status, amountCents, invoice.totalCents);
  const now = new Date();
  const outcome = await db.$transaction(async (tx) => {
    if (!(await claimEvent(tx, event))) return { kind: "duplicate" as const };
    const current = await tx.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: {
        status: true,
        disputedAt: true,
        stripeDisputeId: true,
        disputeStatus: true,
        disputeLossCents: true,
        currentDisputeLossCents: true,
      },
    });
    const sameDispute = current.stripeDisputeId === latest.id;
    const currentLoss = sameDispute ? current.currentDisputeLossCents : 0;

    // Winning a dispute is terminal for that dispute id. A delayed `created`/`updated`/`closed` delivery that
    // still carries `lost` must not reverse a payment after `funds_reinstated` already returned the money.
    if (current.stripeDisputeId === latest.id && current.disputeStatus === "won" && disposition !== "won") {
      return { kind: "recorded" as const };
    }
    // A staff member has already accepted a partial loss. A delayed partial update must not reopen it; a
    // genuinely full loss or a reinstatement still has to be applied.
    if (
      current.stripeDisputeId === latest.id &&
      current.disputeStatus === "lost_accepted" &&
      disposition !== "won" &&
      disposition !== "lost_full"
    ) {
      return { kind: "recorded" as const };
    }

    const fields = {
      stripeDisputeId: latest.id,
      // Persist the authoritative outcome, not the possibly stale status embedded in a reinstatement event.
      disputeStatus: disposition === "won" ? "won" : latest.status,
      disputeAmountCents: amountCents,
      disputedAt: current.disputedAt ?? now,
    };

    if (disposition === "won") {
      const data = {
        ...fields,
        disputeLossCents: Math.max(0, current.disputeLossCents - currentLoss),
        currentDisputeLossCents: 0,
      };
      if (current.status === "DISPUTED") {
        await tx.invoice.update({ where: { id: invoice.id }, data: { ...data, status: "PAID" } });
        return { kind: "won" as const };
      }
      await tx.invoice.update({ where: { id: invoice.id }, data });
      return current.status === "REFUNDED" ? { kind: "late_win" as const } : { kind: "recorded" as const };
    }

    if (disposition === "lost_full") {
      const nextCurrent = amountCents;
      const nextTotal = Math.min(invoice.totalCents, current.disputeLossCents + (nextCurrent - currentLoss));
      const lossFields = { ...fields, disputeLossCents: nextTotal, currentDisputeLossCents: nextCurrent };
      if (current.status === "REFUNDED") {
        await tx.invoice.update({ where: { id: invoice.id }, data: lossFields });
        return { kind: "already_refunded" as const };
      }
      const receipt = await reverseInvoicePayment(tx, {
        invoiceId: invoice.id,
        status: "REFUNDED",
        method: "STRIPE",
        from: ["PAID", "DISPUTED"],
        disputeLossCents: nextTotal,
        currentDisputeLossCents: nextCurrent,
      });
      await tx.invoice.update({ where: { id: invoice.id }, data: lossFields });
      if (receipt) return { kind: "lost" as const, receipt };
      const after = await tx.invoice.findUniqueOrThrow({ where: { id: invoice.id }, select: { status: true } });
      return { kind: "closed" as const, status: after.status };
    }

    // An open dispute, or a lost dispute that took only part of the payment, keeps the invoice flagged. A
    // partial loss cannot use the whole-payment reversal receipt, so staff acknowledge it after adjusting.
    const nextCurrent = disposition === "lost_partial" ? Math.max(currentLoss, amountCents) : currentLoss;
    const nextTotal = Math.min(invoice.totalCents, current.disputeLossCents + (nextCurrent - currentLoss));
    if (current.status === "PAID" || current.status === "DISPUTED") {
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { ...fields, disputeLossCents: nextTotal, currentDisputeLossCents: nextCurrent, status: "DISPUTED" },
      });
      return disposition === "lost_partial"
        ? { kind: "lost_partial" as const, changed: nextCurrent > currentLoss }
        : { kind: "disputed" as const, newly: current.status !== "DISPUTED" || !sameDispute };
    }
    await tx.invoice.update({
      where: { id: invoice.id },
      data: { ...fields, disputeLossCents: nextTotal, currentDisputeLossCents: nextCurrent },
    });
    return current.status === "REFUNDED" ? { kind: "already_refunded" as const } : { kind: "closed" as const, status: current.status };
  });

  if (outcome.kind === "duplicate" || outcome.kind === "recorded" || outcome.kind === "already_refunded") return true;

  const statusLabel = disputeStatusLabel(latest.status) ?? latest.status;
  if (outcome.kind === "won") {
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.dispute_won",
      summary: `Stripe dispute ${dispute.id} on invoice ${invoice.number} was won; the invoice returned to paid`,
      target: { type: "invoice", id: invoice.id },
    });
    return true;
  }

  if (outcome.kind === "lost") {
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.dispute_lost",
      summary: `Stripe dispute ${dispute.id} on invoice ${invoice.number} was lost and issued reversal receipt ${outcome.receipt.number}`,
      target: { type: "invoice", id: invoice.id },
    });
    await queueAutomaticReceiptEmail(outcome.receipt.id);
    await alertBillingIssue({
      eventId: event.id,
      eventType: event.type,
      kind: "dispute_lost",
      detail: `The bank decided dispute ${dispute.id} against the business. ${formatCents(amountCents, invoice.currency)} was taken back; invoice ${invoice.number} is now Refunded and a refund receipt was issued.`,
      amountCents,
      currency,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return true;
  }

  if (outcome.kind === "lost_partial") {
    if (!outcome.changed) return true;
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.dispute_lost_partial",
      summary: `Stripe dispute ${dispute.id} on invoice ${invoice.number} was partly lost`,
      target: { type: "invoice", id: invoice.id },
    });
    await alertBillingIssue({
      eventId: event.id,
      eventType: event.type,
      kind: "dispute_lost_partial",
      detail: `The bank decided dispute ${dispute.id} against the business for ${formatCents(amountCents, invoice.currency)}, only part of invoice ${invoice.number} (${formatCents(invoice.totalCents, invoice.currency)}). The loss is recorded, but the invoice stays Disputed because a refund receipt would reverse the whole payment. Adjust the books, then mark the partial dispute resolved on the invoice.`,
      amountCents,
      currency,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return true;
  }

  if (outcome.kind === "late_win") {
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.dispute_late_win",
      summary: `Stripe dispute ${dispute.id} on invoice ${invoice.number} changed from lost to won after the refund`,
      target: { type: "invoice", id: invoice.id },
    });
    await alertBillingIssue({
      eventId: event.id,
      eventType: event.type,
      kind: "dispute_late_win",
      detail: `Stripe says dispute ${dispute.id} was won after it had been lost. The funds came back, but invoice ${invoice.number} is still Refunded with a refund receipt; correct the books by hand.`,
      amountCents,
      currency,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
    return true;
  }

  if (outcome.kind === "disputed") {
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.disputed",
      summary: `Stripe dispute ${dispute.id} (${statusLabel}) opened on invoice ${invoice.number}`,
      target: { type: "invoice", id: invoice.id },
      details: { amountCents, reason: latest.reason },
    });
    if (outcome.newly) {
      await alertBillingIssue({
        eventId: event.id,
        eventType: event.type,
        kind: "dispute_opened",
        detail: `Stripe dispute ${dispute.id} (${statusLabel}, ${latest.reason}) opened for ${formatCents(amountCents, invoice.currency)} on invoice ${invoice.number}. The invoice is marked Disputed. Respond in Stripe; a full loss becomes a refund.`,
        amountCents,
        currency,
        invoiceId: invoice.id,
        invoiceNumber: invoice.number,
        customerName,
      });
    }
    return true;
  }

  // Closed covers a dispute on an invoice that is already void, refunded or unpaid. It is recorded and, unless
  // the invoice is already refunded, escalated rather than changing a closed bill.
  if (outcome.status !== "REFUNDED") {
    await logActivity({
      actor: "system",
      kind: "input",
      area: "billing",
      action: "invoice.dispute_closed",
      summary: `Stripe dispute ${dispute.id} arrived for invoice ${invoice.number}, which is ${INVOICE_STATUS[outcome.status].label.toLowerCase()}`,
      target: { type: "invoice", id: invoice.id },
    });
    await alertBillingIssue({
      eventId: event.id,
      eventType: event.type,
      kind: "dispute_closed",
      detail: `Stripe dispute ${dispute.id} (${statusLabel}) for ${formatCents(amountCents, invoice.currency)} arrived for invoice ${invoice.number}, which is already ${INVOICE_STATUS[outcome.status].label.toLowerCase()}. It was not changed.`,
      amountCents,
      currency,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName,
    });
  }
  return true;
}
