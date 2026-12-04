// Pure decisions for Stripe refunds and disputes: no database, no Stripe client, so the edge cases can be
// tested without a payment account.

/**
 * Whether the invoice id in Stripe metadata can identify a payment when the payment-intent lookup missed.
 * An invoice already carrying a different intent, or one paid without Stripe, is not a match: a stray online
 * charge must never reverse an in-store payment. An open invoice is still waiting for its payment, so a
 * refund or dispute that arrived early can be held for it and replayed after settlement.
 */
export function metadataFallbackMatchesPayment(
  invoice: { status: string; stripePaymentIntentId: string | null },
  paymentIntentId: string | null,
): boolean {
  if (invoice.stripePaymentIntentId) return invoice.stripePaymentIntentId === paymentIntentId;
  return invoice.status === "OPEN";
}

export type RefundDisposition = "none" | "partial" | "full";

/**
 * How a `charge.refunded` event maps onto the invoice. Stripe emits the event for partial refunds too, so a
 * charge is only a full reversal when Stripe says it is fully refunded or the refunded total reaches the
 * invoice total. Zero means the event did not move money.
 */
export function refundDisposition({
  amountRefunded,
  chargeRefunded,
  invoiceTotalCents,
}: {
  amountRefunded: number;
  chargeRefunded: boolean;
  invoiceTotalCents: number;
}): RefundDisposition {
  if (chargeRefunded || amountRefunded >= invoiceTotalCents) return "full";
  return amountRefunded > 0 ? "partial" : "none";
}

export type DisputeDisposition = "open" | "won" | "lost_full" | "lost_partial";

const WON_DISPUTE_STATUSES = new Set(["won", "warning_closed", "prevented"]);

/**
 * What a dispute means for the invoice. `warning_*` is an inquiry before a chargeback; closed in the
 * business's favour is a win. A lost dispute only produces a full reversal when it takes the whole payment;
 * a partial loss is left flagged for a person because the receipt model reverses a payment as a whole.
 */
export function disputeDisposition(status: string, amountCents: number, invoiceTotalCents: number): DisputeDisposition {
  if (WON_DISPUTE_STATUSES.has(status)) return "won";
  if (status === "lost") return amountCents >= invoiceTotalCents ? "lost_full" : "lost_partial";
  return "open";
}

const DISPUTE_STATUS_LABEL: Record<string, string> = {
  warning_needs_response: "Warning, needs response",
  warning_under_review: "Warning, under review",
  warning_closed: "Warning closed",
  needs_response: "Needs response",
  under_review: "Under review",
  won: "Won",
  lost: "Lost",
  lost_accepted: "Lost, accepted",
  prevented: "Prevented",
};

/** A readable label for Stripe's dispute status, with a safe fallback for a newer status. */
export function disputeStatusLabel(status: string | null | undefined): string | null {
  if (!status) return null;
  return DISPUTE_STATUS_LABEL[status] ?? status.replace(/_/g, " ");
}
