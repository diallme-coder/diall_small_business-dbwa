// Pure text for the owner alert: no database, no email client, so the wording and escaping are testable.
import type { Business } from "./business-profile";
import { escapeHtml } from "./escape-html";
import { formatCents } from "./money";

export type UnsettledPayment = {
  /** The Stripe event, so the payment can be found in the dashboard. */
  eventId: string;
  eventType: string;
  reason: "missing_invoice" | "amount_mismatch" | "invoice_not_open";
  /** One sentence a person can act on, e.g. "Invoice INV-2026-000004 is already refunded." */
  detail: string;
  /** What Stripe charged, when the event says. */
  amountCents: number | null;
  currency: string | null;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  customerName?: string | null;
};

const SUBJECT: Record<UnsettledPayment["reason"], string> = {
  missing_invoice: "a card payment matched no invoice",
  amount_mismatch: "a card payment did not match its invoice",
  invoice_not_open: "a card payment arrived for a closed invoice",
};

export type BillingIssueKind =
  | "refund_partial"
  | "refund_closed"
  | "refund_pending"
  | "refund_mismatch"
  | "dispute_opened"
  | "dispute_lost"
  | "dispute_lost_partial"
  | "dispute_closed"
  | "dispute_pending"
  | "dispute_mismatch"
  | "dispute_late_win";

export type BillingIssue = {
  /** The Stripe event, so the payment can be found in the dashboard. */
  eventId: string;
  eventType: string;
  kind: BillingIssueKind;
  /** One or two sentences a person can act on. */
  detail: string;
  amountCents: number | null;
  currency: string | null;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  customerName?: string | null;
};

const ISSUE_SUBJECT: Record<BillingIssueKind, string> = {
  refund_partial: "a Stripe refund was only partial",
  refund_closed: "a Stripe refund arrived for a closed invoice",
  refund_pending: "a Stripe refund is waiting for its invoice",
  refund_mismatch: "a Stripe refund did not match its invoice",
  dispute_opened: "a card dispute needs a response",
  dispute_lost: "a card dispute was lost",
  dispute_lost_partial: "a card dispute was only partly lost",
  dispute_closed: "a card dispute arrived for a closed invoice",
  dispute_pending: "a card dispute is waiting for its invoice",
  dispute_mismatch: "a card dispute did not match its invoice",
  dispute_late_win: "a lost dispute was reversed in your favor",
};

/** The owner's email for refunds and disputes the books cannot finish without a person. */
export function billingIssueMessage(issue: BillingIssue, business: Business, site: string): { subject: string; text: string; html: string } {
  const amount = issue.amountCents === null ? null : formatCents(issue.amountCents, issue.currency ?? "usd");
  const invoice = issue.invoiceNumber
    ? `Invoice ${issue.invoiceNumber}${issue.customerName ? ` for ${issue.customerName}` : ""}`
    : "No invoice matched";
  const billingUrl = `${site}/admin/billing`;
  const stripeUrl = "https://dashboard.stripe.com/disputes";

  const text = [
    "A Stripe refund or dispute needs attention in the billing books.",
    "",
    `What happened: ${issue.detail}`,
    ...(amount ? [`Amount: ${amount}`] : []),
    invoice,
    `Stripe event: ${issue.eventId} (${issue.eventType})`,
    "",
    "Open billing to see the invoice and its receipts.",
    billingUrl,
    ...(issue.kind.startsWith("dispute_") ? [`Stripe disputes: ${stripeUrl}`] : []),
    "",
    business.name,
  ].join("\n");

  const html = [
    "<p>A Stripe refund or dispute needs attention in the billing books.</p>",
    `<p><strong>What happened:</strong> ${escapeHtml(issue.detail)}</p>`,
    "<ul>",
    ...(amount ? [`<li><strong>Amount:</strong> ${escapeHtml(amount)}</li>`] : []),
    `<li><strong>Invoice:</strong> ${escapeHtml(invoice)}</li>`,
    `<li><strong>Stripe event:</strong> ${escapeHtml(issue.eventId)} (${escapeHtml(issue.eventType)})</li>`,
    "</ul>",
    `<p><a href="${escapeHtml(billingUrl)}">Open billing</a></p>`,
    ...(issue.kind.startsWith("dispute_") ? [`<p><a href="${escapeHtml(stripeUrl)}">Open Stripe disputes</a></p>`] : []),
    `<p>— ${escapeHtml(business.name)}</p>`,
  ].join("\n");

  return { subject: `Action needed: ${ISSUE_SUBJECT[issue.kind]}${amount ? ` (${amount})` : ""}`, text, html };
}

/** The owner's email: subject, plain text and HTML. Everything that came from Stripe is escaped in the HTML. */
export function unsettledPaymentMessage(issue: UnsettledPayment, business: Business, site: string): { subject: string; text: string; html: string } {
  const amount = issue.amountCents === null ? null : formatCents(issue.amountCents, issue.currency ?? "usd");
  const invoice = issue.invoiceNumber
    ? `Invoice ${issue.invoiceNumber}${issue.customerName ? ` for ${issue.customerName}` : ""}`
    : "No invoice matched";
  const billingUrl = `${site}/admin/billing`;

  const text = [
    "A card payment came in through Stripe that the site could not record on an invoice.",
    "",
    `What happened: ${issue.detail}`,
    ...(amount ? [`Amount: ${amount}`] : []),
    invoice,
    `Stripe event: ${issue.eventId} (${issue.eventType})`,
    "",
    "Open the Stripe dashboard, find this payment, and refund it if the invoice was already paid, refunded or cancelled. If it should have been paid, record it in billing first.",
    billingUrl,
    "",
    business.name,
  ].join("\n");

  const html = [
    "<p>A card payment came in through Stripe that the site could not record on an invoice.</p>",
    `<p><strong>What happened:</strong> ${escapeHtml(issue.detail)}</p>`,
    "<ul>",
    ...(amount ? [`<li><strong>Amount:</strong> ${escapeHtml(amount)}</li>`] : []),
    `<li><strong>Invoice:</strong> ${escapeHtml(invoice)}</li>`,
    `<li><strong>Stripe event:</strong> ${escapeHtml(issue.eventId)} (${escapeHtml(issue.eventType)})</li>`,
    "</ul>",
    "<p>Open the Stripe dashboard, find this payment, and refund it if the invoice was already paid, refunded or cancelled. If it should have been paid, record it in billing first.</p>",
    `<p><a href="${escapeHtml(billingUrl)}">Open billing</a></p>`,
    `<p>— ${escapeHtml(business.name)}</p>`,
  ].join("\n");

  return { subject: `Action needed: ${SUBJECT[issue.reason]}${amount ? ` (${amount})` : ""}`, text, html };
}
