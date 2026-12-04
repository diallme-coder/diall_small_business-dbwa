import { notFound } from "next/navigation";
import { InvoicePayAction } from "@/components/billing/InvoicePayAction";
import { PrintButton } from "@/components/billing/PrintButton";
import { PrintableReceipt } from "@/components/billing/PrintableReceipt";
import { ButtonLink, Notice, PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { buildReceiptData, receiptsFor } from "@/lib/billing";
import { invoiceDetailInclude } from "@/lib/billing-db";
import { db } from "@/lib/db";
import { formatCents } from "@/lib/money";

export const dynamic = "force-dynamic";

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  // Ownership is part of the query; void invoices are not shown to customers.
  const invoice = await db.invoice.findFirst({
    where: { id, customerId: user.customerId, status: { in: ["OPEN", "PAID", "DISPUTED", "REFUNDED"] } },
    include: invoiceDetailInclude,
  });
  if (!invoice) notFound();

  const { payment, reversal, document: currentReceipt } = receiptsFor(invoice.receipts);
  // A refunded invoice prints its refund receipt; the payment receipt stays downloadable beside it.
  const document = buildReceiptData(invoice, currentReceipt, payment?.number ?? null);

  return (
    <>
      <div className="no-print">
        <PageHeader
          title={document.title}
          actions={
            <>
              {invoice.status === "OPEN" && <InvoicePayAction invoiceId={invoice.id} />}
              <PrintButton />
              <ButtonLink href={`/api/invoices/${invoice.id}`} variant="secondary" prefetch={false}>Invoice (PDF)</ButtonLink>
              {payment && <ButtonLink href={`/api/receipts/${payment.id}`} variant="secondary" prefetch={false}>Receipt (PDF)</ButtonLink>}
              {reversal && <ButtonLink href={`/api/receipts/${reversal.id}`} variant="secondary" prefetch={false}>{document.title} (PDF)</ButtonLink>}
              <ButtonLink href="/dashboard/invoices" variant="ghost">All invoices</ButtonLink>
            </>
          }
        />
      </div>
      {invoice.status === "DISPUTED" && (
        <div className="mb-6 no-print">
          <Notice tone="warning">
            This payment is under a card dispute.
            {invoice.disputeStatus === "lost" && invoice.disputeLossCents > 0
              ? ` The bank decided ${formatCents(invoice.disputeLossCents, invoice.currency)} of it against the business; our office is adjusting the invoice.`
              : " Our office is handling it with the card issuer."}
          </Notice>
        </div>
      )}
      {invoice.status === "PAID" && invoice.refundedCents > 0 && (
        <div className="mb-6 no-print">
          <Notice tone="warning">
            {formatCents(invoice.refundedCents, invoice.currency)} of this payment has been refunded to your card. The rest remains paid.
          </Notice>
        </div>
      )}
      {invoice.status === "PAID" && invoice.disputeLossCents > 0 && (
        <div className="mb-6 no-print">
          <Notice tone="warning">
            A closed card dispute took {formatCents(invoice.disputeLossCents, invoice.currency)} from this payment; the rest was kept.
          </Notice>
        </div>
      )}
      <PrintableReceipt data={document} />
    </>
  );
}
