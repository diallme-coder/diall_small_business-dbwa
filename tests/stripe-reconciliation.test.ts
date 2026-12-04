import { test } from "node:test";
import assert from "node:assert/strict";
import { billingIssueMessage } from "../src/lib/billing-alert-message";
import { DEFAULT_PROFILE, deriveBusiness } from "../src/lib/business-profile";
import {
  disputeDisposition,
  disputeStatusLabel,
  metadataFallbackMatchesPayment,
  refundDisposition,
} from "../src/lib/stripe-reconciliation";

const BUSINESS = deriveBusiness(DEFAULT_PROFILE);

test("a Stripe charge is only fully refunded when its whole total went back", () => {
  assert.equal(refundDisposition({ amountRefunded: 5_000, chargeRefunded: false, invoiceTotalCents: 10_000 }), "partial");
  assert.equal(refundDisposition({ amountRefunded: 10_000, chargeRefunded: false, invoiceTotalCents: 10_000 }), "full");
  assert.equal(refundDisposition({ amountRefunded: 4_000, chargeRefunded: true, invoiceTotalCents: 10_000 }), "full");
  assert.equal(refundDisposition({ amountRefunded: 0, chargeRefunded: false, invoiceTotalCents: 10_000 }), "none");
});

test("metadata matches a payment only while the invoice is open or carries the same intent", () => {
  assert.equal(
    metadataFallbackMatchesPayment({ status: "OPEN", stripePaymentIntentId: null }, "pi_online"),
    true,
    "an early refund can wait for an open invoice to settle",
  );
  assert.equal(
    metadataFallbackMatchesPayment({ status: "OPEN", stripePaymentIntentId: null }, null),
    true,
    "a refund or dispute without an intent can still wait for settlement",
  );
  assert.equal(
    metadataFallbackMatchesPayment({ status: "PAID", stripePaymentIntentId: null }, "pi_stray"),
    false,
    "a stray online charge must not reverse an in-store payment",
  );
  assert.equal(
    metadataFallbackMatchesPayment({ status: "PAID", stripePaymentIntentId: "pi_original" }, "pi_stray"),
    false,
    "an invoice paid by another intent does not match",
  );
  assert.equal(
    metadataFallbackMatchesPayment({ status: "PAID", stripePaymentIntentId: "pi_original" }, "pi_original"),
    true,
  );
});

test("a dispute stays open through review, closes as won in the business's favour, or loses all or part", () => {
  assert.equal(disputeDisposition("needs_response", 10_000, 10_000), "open");
  assert.equal(disputeDisposition("under_review", 10_000, 10_000), "open");
  assert.equal(disputeDisposition("warning_needs_response", 5_000, 10_000), "open");
  assert.equal(disputeDisposition("won", 10_000, 10_000), "won");
  assert.equal(disputeDisposition("warning_closed", 10_000, 10_000), "won");
  assert.equal(disputeDisposition("prevented", 10_000, 10_000), "won");
  assert.equal(disputeDisposition("lost", 10_000, 10_000), "lost_full");
  assert.equal(disputeDisposition("lost", 4_000, 10_000), "lost_partial");
  assert.equal(disputeDisposition("a_new_status", 10_000, 10_000), "open", "an unknown status keeps the invoice flagged");
});

test("dispute statuses are shown as readable labels and newer values degrade safely", () => {
  assert.equal(disputeStatusLabel("needs_response"), "Needs response");
  assert.equal(disputeStatusLabel("warning_under_review"), "Warning, under review");
  assert.equal(disputeStatusLabel("won"), "Won");
  assert.equal(disputeStatusLabel("lost_accepted"), "Lost, accepted");
  assert.equal(disputeStatusLabel("some_new_status"), "some new status");
  assert.equal(disputeStatusLabel(null), null);
});

test("a partial-refund owner alert names the amount, invoice and next step, and escapes Stripe text", () => {
  const message = billingIssueMessage(
    {
      eventId: "evt_123",
      eventType: "charge.refunded",
      kind: "refund_partial",
      detail: `Stripe refunded $50.00 of $100.00 on invoice INV-2026-000042 for <b>Ana</b>.`,
      amountCents: 5_000,
      currency: "usd",
      invoiceId: "inv_1",
      invoiceNumber: "INV-2026-000042",
      customerName: "Ana <b>Diall</b>",
    },
    BUSINESS,
    "https://www.diall.dev",
  );

  assert.equal(message.subject, "Action needed: a Stripe refund was only partial ($50.00)");
  assert.ok(message.text.includes("INV-2026-000042"));
  assert.ok(message.text.includes("https://www.diall.dev/admin/billing"));
  assert.ok(message.html.includes("&lt;b&gt;Ana&lt;/b&gt;"));
  assert.ok(!message.html.includes("<b>Ana</b>"));
});

test("a pending refund alert explains that the event will be replayed", () => {
  const message = billingIssueMessage(
    {
      eventId: "evt_789",
      eventType: "charge.refunded",
      kind: "refund_pending",
      detail: "Stripe refunded $100.00 before the invoice was recorded. The event is saved and will be replayed.",
      amountCents: 10_000,
      currency: "usd",
    },
    BUSINESS,
    "https://www.diall.dev",
  );

  assert.equal(message.subject, "Action needed: a Stripe refund is waiting for its invoice ($100.00)");
  assert.ok(message.text.includes("will be replayed"));
  assert.ok(message.text.includes("https://www.diall.dev/admin/billing"));
});

test("a dispute alert links to Stripe as well as billing", () => {
  const message = billingIssueMessage(
    {
      eventId: "evt_456",
      eventType: "charge.dispute.created",
      kind: "dispute_opened",
      detail: "Stripe opened a dispute.",
      amountCents: 10_000,
      currency: "usd",
      invoiceNumber: "INV-2026-000042",
    },
    BUSINESS,
    "https://www.diall.dev",
  );

  assert.equal(message.subject, "Action needed: a card dispute needs a response ($100.00)");
  assert.ok(message.text.includes("https://dashboard.stripe.com/disputes"));
  assert.ok(message.html.includes("Open Stripe disputes"));
});
