import Stripe from "stripe";
import { logInput, logOutput } from "@/lib/activity";
import type { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { STRIPE_MIN_CENTS, formatTaxRatePercent } from "@/lib/billing";
import { db } from "@/lib/db";
import { jsonError, jsonResponse } from "@/lib/http";
import { siteUrl } from "@/lib/site-url";
import { paymentsEnabled, stripe } from "@/lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ invoiceId: z.string().min(1) });

type CheckoutInvoice = NonNullable<Awaited<ReturnType<typeof findInvoice>>>;

function findInvoice(invoiceId: string, customerId: string) {
  // Ownership is part of the query: another customer's invoice looks like a missing one.
  return db.invoice.findFirst({ where: { id: invoiceId, customerId }, include: { items: { orderBy: { id: "asc" } } } });
}

/** An unfinished session is reused so one invoice never has two live payment pages. */
async function findExistingSession(sessionId: string | null) {
  if (!sessionId) return null;
  try {
    return await stripe().checkout.sessions.retrieve(sessionId);
  } catch (error) {
    // Only "no such session" means gone; any other Stripe failure must not start a second payment page.
    if (error instanceof Stripe.errors.StripeError && error.code === "resource_missing") return null;
    throw error;
  }
}

async function startCheckout(invoice: CheckoutInvoice, customerEmail: string): Promise<NextResponse> {
  const existing = await findExistingSession(invoice.stripeCheckoutSessionId);
  if (existing?.status === "complete") return jsonError(409, "A payment for this invoice is already being processed.");
  if (existing?.status === "open" && existing.url) return jsonResponse({ url: existing.url });

  const baseUrl = siteUrl();
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = invoice.items.map((item) => ({
    quantity: item.quantity,
    price_data: { currency: invoice.currency, unit_amount: item.unitAmountCents, product_data: { name: item.description } },
  }));
  // The tax is its own line so the amount Stripe charges is the invoice total the webhook checks it against.
  if (invoice.taxCents > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: invoice.currency,
        unit_amount: invoice.taxCents,
        product_data: { name: `Sales tax (${formatTaxRatePercent(invoice.taxRatePpm)}%)` },
      },
    });
  }
  const session = await stripe().checkout.sessions.create(
    {
      mode: "payment",
      line_items: lineItems,
      customer_email: customerEmail,
      client_reference_id: invoice.id,
      metadata: { invoiceId: invoice.id },
      payment_intent_data: { metadata: { invoiceId: invoice.id } },
      success_url: `${baseUrl}/dashboard/invoices?paid={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/dashboard/invoices`,
    },
    // Keyed on the session being replaced: concurrent clicks share one new session, a later replacement gets a fresh key.
    { idempotencyKey: `checkout-${invoice.id}-${invoice.stripeCheckoutSessionId ?? "first"}` },
  );
  if (!session.url) return jsonError(502, "Could not start checkout.");

  await db.invoice.update({ where: { id: invoice.id }, data: { stripeCheckoutSessionId: session.id } });
  return jsonResponse({ url: session.url });
}

export async function POST(req: Request) {
  if (!paymentsEnabled()) return jsonError(503, "Online payment isn't available yet. Please pay at the office.");
  const user = await getCurrentUser();
  if (!user) return jsonError(401, "Please sign in.");
  if (!user.customerId) return jsonError(403, "This login is not linked to a customer record.");

  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return jsonError(400, "Invalid request.");

  const invoice = await findInvoice(body.data.invoiceId, user.customerId);
  if (!invoice) return jsonError(404, "Invoice not found.");
  if (invoice.status !== "OPEN") return jsonError(409, "This invoice is not open for payment.");
  if (invoice.totalCents < STRIPE_MIN_CENTS) return jsonError(409, "Please pay this invoice at the office.");

  try {
    const started = await startCheckout(invoice, user.email);
    if (started.ok) await logInput(user, "billing", "invoice.checkout_started", `Started paying invoice ${invoice.number} online`, { type: "invoice", id: invoice.id });
    return started;
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeError)) throw error;
    console.error(`Checkout: Stripe error for ${invoice.number}:`, error.code ?? error.message);
    return jsonError(502, "Payment service is unavailable. Please try again in a moment.");
  }
}
