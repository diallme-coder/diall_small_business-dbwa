import Link from "next/link";
import type { InvoiceStatus } from "@prisma/client";
import { InvoicePayAction } from "@/components/billing/InvoicePayAction";
import { PaymentPendingRefresh } from "@/components/billing/PaymentPendingRefresh";
import { StatusBadge } from "@/components/billing/StatusBadge";
import { ButtonLink, Card, EmptyState, Notice, PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { formatBusinessDate } from "@/lib/business-time";
import { db } from "@/lib/db";
import { formatCents } from "@/lib/money";

export const dynamic = "force-dynamic";

/** The customer-facing name of a receipt file: the payment, or the reversal a refund or void issued. */
function receiptLabel(kind: "PAYMENT" | "REVERSAL", status: InvoiceStatus): string {
  if (kind === "PAYMENT") return "Download receipt (PDF)";
  return status === "VOID" ? "Void receipt (PDF)" : "Refund receipt (PDF)";
}

/** A partial dispute loss leaves the invoice flagged for staff, but the bank has already decided. */
function disputeCustomerNote(invoice: { disputeStatus: string | null; disputeLossCents: number; currency: string }): string {
  if (invoice.disputeStatus === "lost") {
    return invoice.disputeLossCents > 0
      ? `The bank decided this dispute for ${formatCents(invoice.disputeLossCents, invoice.currency)}; our office is adjusting the invoice.`
      : "The bank decided this dispute; our office is adjusting the invoice.";
  }
  return "This payment is under a card dispute.";
}

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<{ paid?: string | string[] }> }) {
  const user = await requireUser();
  const { paid } = await searchParams;
  const returnedSession = (Array.isArray(paid) ? paid[0] : paid) ?? null;

  const invoices = await db.invoice.findMany({
    where: { customerId: user.customerId, status: { in: ["OPEN", "PAID", "DISPUTED", "REFUNDED"] } },
    include: { receipts: { select: { id: true, kind: true }, orderBy: { issuedAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
  const open = invoices.filter((i) => i.status === "OPEN");
  const settled = invoices.filter((i) => i.status === "PAID");
  const disputed = invoices.filter((i) => i.status === "DISPUTED");
  const refunded = invoices.filter((i) => i.status === "REFUNDED");

  // Only trust the banner when the session belongs to one of this customer's invoices.
  const returnedInvoice = returnedSession ? invoices.find((i) => i.stripeCheckoutSessionId === returnedSession) : undefined;
  const awaitingWebhook = returnedInvoice?.status === "OPEN";

  return (
    <>
      <PageHeader title="Invoices" description="Pay open invoices online and download your receipts." />

      {returnedInvoice && (
        <div className="mb-6">
          <Notice tone="success">
            {awaitingWebhook ? "Payment received - your receipt will appear shortly." : `Payment received. Your receipt for ${returnedInvoice.number} is below.`}
          </Notice>
          {awaitingWebhook && <PaymentPendingRefresh />}
        </div>
      )}

      <section aria-labelledby="open-heading" className="mb-10">
        <h2 id="open-heading" className="mb-3 text-xl font-semibold">Open invoices</h2>
        {open.length === 0 ? (
          <EmptyState title="Nothing to pay right now" />
        ) : (
          <ul className="space-y-3">
            {open.map((invoice) => (
              <li key={invoice.id}>
                <Card className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="font-semibold">{invoice.number}</p>
                    <p className="text-sm text-ink-muted">Issued {formatBusinessDate(invoice.createdAt)}</p>
                    <Link href={`/dashboard/invoices/${invoice.id}`} className="text-sm text-navy underline">View details</Link>
                  </div>
                  <div className="flex items-center gap-4">
                    <p className="text-lg font-bold tabular-nums">{formatCents(invoice.totalCents, invoice.currency)}</p>
                    <InvoicePayAction invoiceId={invoice.id} />
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="paid-heading">
        <h2 id="paid-heading" className="mb-3 text-xl font-semibold">Paid invoices</h2>
        {settled.length === 0 ? (
          <EmptyState title="No paid invoices yet" />
        ) : (
          <ul className="space-y-3">
            {settled.map((invoice) => (
              <li key={invoice.id}>
                <Card className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="font-semibold">{invoice.number} <StatusBadge status={invoice.status} /></p>
                    <p className="text-sm text-ink-muted">
                      Paid {invoice.paidAt ? formatBusinessDate(invoice.paidAt) : ""} - {formatCents(invoice.totalCents, invoice.currency)}
                      {invoice.refundedCents > 0 ? ` (${formatCents(invoice.refundedCents, invoice.currency)} refunded)` : ""}
                      {invoice.disputeLossCents > 0 ? ` (${formatCents(invoice.disputeLossCents, invoice.currency)} lost to a card dispute)` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {invoice.receipts.map((receipt) => (
                      <ButtonLink key={receipt.id} href={`/api/receipts/${receipt.id}`} variant="secondary" size="sm" prefetch={false}>
                        {receiptLabel(receipt.kind, invoice.status)}
                      </ButtonLink>
                    ))}
                    <ButtonLink href={`/dashboard/invoices/${invoice.id}`} variant="ghost" size="sm">View / print</ButtonLink>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      {disputed.length > 0 && (
        <section aria-labelledby="disputed-heading" className="mt-10">
          <h2 id="disputed-heading" className="mb-3 text-xl font-semibold">Disputed invoices</h2>
          <ul className="space-y-3">
            {disputed.map((invoice) => (
              <li key={invoice.id}>
                <Card className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="font-semibold">{invoice.number} <StatusBadge status={invoice.status} /></p>
                    <p className="text-sm text-ink-muted">
                      {formatCents(invoice.totalCents, invoice.currency)} - {disputeCustomerNote(invoice)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {invoice.receipts.map((receipt) => (
                      <ButtonLink key={receipt.id} href={`/api/receipts/${receipt.id}`} variant="secondary" size="sm" prefetch={false}>
                        {receiptLabel(receipt.kind, invoice.status)}
                      </ButtonLink>
                    ))}
                    <ButtonLink href={`/dashboard/invoices/${invoice.id}`} variant="ghost" size="sm">View / print</ButtonLink>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}

      {refunded.length > 0 && (
        <section aria-labelledby="refunded-heading" className="mt-10">
          <h2 id="refunded-heading" className="mb-3 text-xl font-semibold">Refunded invoices</h2>
          <ul className="space-y-3">
            {refunded.map((invoice) => (
              <li key={invoice.id}>
                <Card className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="font-semibold">{invoice.number} <StatusBadge status={invoice.status} /></p>
                    <p className="text-sm text-ink-muted">
                      Refunded {invoice.paidAt ? formatBusinessDate(invoice.paidAt) : ""} - {formatCents(invoice.totalCents, invoice.currency)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {invoice.receipts.map((receipt) => (
                      <ButtonLink key={receipt.id} href={`/api/receipts/${receipt.id}`} variant="secondary" size="sm" prefetch={false}>
                        {receiptLabel(receipt.kind, invoice.status)}
                      </ButtonLink>
                    ))}
                    <ButtonLink href={`/dashboard/invoices/${invoice.id}`} variant="ghost" size="sm">View / print</ButtonLink>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
