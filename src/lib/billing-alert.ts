import "server-only";
import { logActivity } from "./activity";
import { getBusiness } from "./business-settings";
import { sendEmail } from "./email";
import { siteUrl } from "./site-url";
import { billingIssueMessage, unsettledPaymentMessage, type BillingIssue, type UnsettledPayment } from "./billing-alert-message";

/**
 * Records the payment a person has to look at and emails the business address, so a checkout that could not
 * be put on an invoice is not only a line in the server log. Never throws: the webhook still has to answer
 * Stripe, and the Stripe dashboard stays the fallback when no email service is set up.
 */
export async function alertUnsettledPayment(issue: UnsettledPayment): Promise<void> {
  const business = await getBusiness();
  await logActivity({
    actor: "system",
    kind: "input",
    area: "billing",
    action: "invoice.payment_unsettled",
    summary: `Online payment ${issue.eventId} needs a look: ${issue.detail}`,
    target: issue.invoiceId ? { type: "invoice", id: issue.invoiceId } : undefined,
  });

  let message: ReturnType<typeof unsettledPaymentMessage>;
  try {
    message = unsettledPaymentMessage(issue, business, siteUrl());
  } catch (error) {
    console.error("Billing alert: could not build the owner email", error instanceof Error ? error.message : error);
    return;
  }
  const outcome = await sendEmail({ to: business.email, ...message, replyTo: business.email });
  if (!outcome.sent) console.warn(`Owner alert for Stripe event ${issue.eventId} was not emailed: ${outcome.reason}`);
}

/**
 * Records and emails a refund or dispute that needs a person: a partial amount, a lost or late-won dispute, or
 * an event for an invoice that is already closed. Never throws, so the webhook can still answer Stripe.
 */
export async function alertBillingIssue(issue: BillingIssue): Promise<void> {
  let business: Awaited<ReturnType<typeof getBusiness>>;
  try {
    business = await getBusiness();
  } catch (error) {
    console.error("Billing alert: could not read the business settings", error instanceof Error ? error.message : error);
    return;
  }
  await logActivity({
    actor: "system",
    kind: "input",
    area: "billing",
    action: issue.kind.startsWith("dispute_") ? "invoice.dispute_attention" : "invoice.refund_attention",
    summary: `Stripe ${issue.kind.replace(/_/g, " ")} for ${issue.invoiceNumber ?? "an unmatched invoice"}: ${issue.detail}`,
    target: issue.invoiceId ? { type: "invoice", id: issue.invoiceId } : undefined,
  });

  let message: ReturnType<typeof billingIssueMessage>;
  try {
    message = billingIssueMessage(issue, business, siteUrl());
  } catch (error) {
    console.error("Billing alert: could not build the owner email", error instanceof Error ? error.message : error);
    return;
  }
  const outcome = await sendEmail({ to: business.email, ...message, replyTo: business.email });
  if (!outcome.sent) console.warn(`Owner alert for Stripe event ${issue.eventId} was not emailed: ${outcome.reason}`);
}
