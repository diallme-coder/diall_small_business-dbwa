import { notFound } from "next/navigation";
import { InvoiceActions } from "@/components/billing/InvoiceActions";
import { InvoiceEmailButtons } from "@/components/billing/InvoiceEmailButtons";
import { PrintButton } from "@/components/billing/PrintButton";
import { PrintableReceipt } from "@/components/billing/PrintableReceipt";
import { ResolvePartialDispute } from "@/components/billing/ResolvePartialDispute";
import { StatusBadge } from "@/components/billing/StatusBadge";
import { ButtonLink, Notice, PageHeader } from "@/components/ui";
import { requireStaff } from "@/lib/auth";
import { buildReceiptData, receiptEmailChoices, receiptsFor } from "@/lib/billing";
import { invoiceDetailInclude } from "@/lib/billing-db";
import { customerDisplayName } from "@/lib/customers";
import { db } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { disputeStatusLabel } from "@/lib/stripe-reconciliation";

export const dynamic = "force-dynamic";

export default async function AdminInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const { id } = await params;
  const invoice = await db.invoice.findUnique({
    where: { id },
    include: { ...invoiceDetailInclude, customer: { include: { user: { select: { id: true } } } } },
  });
  if (!invoice) notFound();

  const { payment, reversal, document: currentReceipt } = receiptsFor(invoice.receipts);
  // Printing a refunded or voided invoice shows the reversal; the payment receipt stays downloadable beside it.
  const document = buildReceiptData(invoice, currentReceipt, payment?.number ?? null);

  return (
    <>
      <div className="no-print">
        <PageHeader
          title={`Invoice ${invoice.number}`}
          description={customerDisplayName(invoice.customer)}
          actions={
            <>
              <StatusBadge status={invoice.status} />
              <PrintButton />
              <ButtonLink href={`/api/invoices/${invoice.id}`} variant="secondary" prefetch={false}>Invoice (PDF)</ButtonLink>
              {payment && <ButtonLink href={`/api/receipts/${payment.id}`} variant="secondary" prefetch={false}>Receipt (PDF)</ButtonLink>}
              {reversal && <ButtonLink href={`/api/receipts/${reversal.id}`} variant="secondary" prefetch={false}>{document.title} (PDF)</ButtonLink>}
              <ButtonLink href="/admin/billing" variant="ghost">All invoices</ButtonLink>
            </>
          }
        />
        <div className="mb-6">
          <InvoiceEmailButtons invoiceId={invoice.id} customerEmail={invoice.customer.email} receipts={receiptEmailChoices(invoice.status, invoice.receipts)} />
        </div>
        {invoice.status === "OPEN" && (
          <div className="mb-6 space-y-3">
            {!invoice.customer.user && (
              <Notice tone="warning">
                This customer has no online login yet, so they cannot pay online. They can sign up with {invoice.customer.email ?? "the email on their record (none saved)"}, or you can record an in-store payment.
              </Notice>
            )}
            <InvoiceActions invoiceId={invoice.id} invoiceNumber={invoice.number} status="OPEN" />
          </div>
        )}
        {invoice.status === "PAID" && (
          <div className="mb-6 space-y-3">
            {invoice.refundedCents > 0 && (
              <Notice tone="warning">
                Stripe has refunded {formatCents(invoice.refundedCents, invoice.currency)} of this invoice. The remaining {formatCents(Math.max(0, invoice.totalCents - invoice.refundedCents), invoice.currency)} is still paid; no refund receipt exists for a partial refund.
              </Notice>
            )}
            {invoice.disputeLossCents > 0 && (
              <Notice tone="warning">
                A closed card dispute took {formatCents(invoice.disputeLossCents, invoice.currency)} from this payment. The invoice is back to paid for the amount kept; adjust the books if needed.
              </Notice>
            )}
            <InvoiceActions
              invoiceId={invoice.id}
              invoiceNumber={invoice.number}
              status="PAID"
              paymentMethod={invoice.paymentMethod}
              amountLabel={formatCents(Math.max(0, invoice.totalCents - invoice.refundedCents), invoice.currency)}
            />
          </div>
        )}
        {invoice.status === "VOID" && (
          <p className="mb-6 text-sm text-ink-muted">
            {reversal ? "This invoice was voided after it was paid, and its receipt was reversed." : "This invoice was voided and can no longer be paid."}
          </p>
        )}
        {invoice.status === "DISPUTED" && (
          <div className="mb-6 space-y-3 text-sm text-ink-muted">
            <p>
              This invoice is disputed with the card issuer
              {invoice.disputeAmountCents !== null ? ` for ${formatCents(invoice.disputeAmountCents, invoice.currency)}` : ""}.
              {invoice.disputeStatus ? ` Stripe status: ${disputeStatusLabel(invoice.disputeStatus)}.` : ""}
            </p>
            {invoice.disputeLossCents > 0 && (
              <p>
                The bank closed the dispute against the business for {formatCents(invoice.disputeLossCents, invoice.currency)}, part of the payment.
                The loss is recorded; adjust the books, then mark the partial loss resolved.
              </p>
            )}
            <p>
              {invoice.stripeDisputeId && (
                <a
                  href={`https://dashboard.stripe.com/disputes/${invoice.stripeDisputeId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  Open this dispute in Stripe
                </a>
              )}
              {invoice.disputeStatus !== "lost" && " Respond in Stripe."}
            </p>
            {invoice.disputeStatus === "lost" && invoice.disputeLossCents > 0 && (
              <ResolvePartialDispute
                invoiceId={invoice.id}
                invoiceNumber={invoice.number}
                lossLabel={formatCents(invoice.disputeLossCents, invoice.currency)}
              />
            )}
          </div>
        )}
        {invoice.status === "REFUNDED" && (
          <p className="mb-6 text-sm text-ink-muted">This invoice was refunded, or its payment was reversed after a lost dispute. The payment receipt and the reversal receipt are both below.</p>
        )}
      </div>
      <PrintableReceipt data={document} />
    </>
  );
}
