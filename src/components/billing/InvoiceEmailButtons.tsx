"use client";

import { emailInvoiceDocumentAction } from "@/app/actions/billing-email";
import { ActionNotice, useActionRunner } from "@/components/forms/action-runner";
import { Button } from "@/components/ui";
import type { ReceiptEmailChoice } from "@/lib/billing";

type EmailTarget = { document: "invoice" } | { document: "receipt"; receiptKind: ReceiptEmailChoice["kind"] };

/**
 * Staff buttons that send the invoice or a receipt PDF to the customer on file. The invoice button is always
 * there; each receipt gets its own button, so after a refund or void the original payment receipt and the
 * refund/void receipt can be sent separately.
 */
export function InvoiceEmailButtons({
  invoiceId,
  customerEmail,
  receipts,
  showMissingEmailHint = true,
}: {
  invoiceId: string;
  customerEmail: string | null;
  /** The payment receipt and, once the invoice is refunded or voided, its reversal. */
  receipts: readonly ReceiptEmailChoice[];
  /** The billing list suppresses the per-row hint; the detail page has room for it. */
  showMissingEmailHint?: boolean;
}) {
  const { pending, result, run } = useActionRunner((input: EmailTarget) => emailInvoiceDocumentAction(input));

  function send(target: EmailTarget, label: string) {
    if (window.confirm(`Email the ${label} to ${customerEmail}?`)) run(target);
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" disabled={pending || !customerEmail} title={!customerEmail ? "No email address on file" : undefined} onClick={() => send({ document: "invoice" }, "invoice")}>
          Email invoice
        </Button>
        {receipts.map((receipt) => (
          <Button
            key={receipt.kind}
            type="button"
            variant="secondary"
            disabled={pending || !customerEmail}
            title={!customerEmail ? "No email address on file" : undefined}
            onClick={() => send({ document: "receipt", receiptKind: receipt.kind }, `${receipt.title.toLowerCase()} ${receipt.number}`)}
          >
            Email {receipt.title.toLowerCase()}
          </Button>
        ))}
        {!customerEmail && (
          <span className="text-sm text-ink-muted">
            {showMissingEmailHint ? "Add an email address to this customer to send documents." : "No email on file."}
          </span>
        )}
      </div>
      <ActionNotice result={result} />
    </div>
  );
}
