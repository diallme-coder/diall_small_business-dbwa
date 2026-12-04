"use server";

import { z } from "zod";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { logOutput } from "@/lib/activity";
import { requireStaff } from "@/lib/auth";
import { billingEmailInclude, sendBillingDocumentEmail } from "@/lib/billing-document-email";
import { db } from "@/lib/db";

const emailSchema = z.object({
  invoiceId: z.string().min(1),
  /** "invoice" sends the bill; "receipt" sends the payment, refund or void receipt that exists now. */
  document: z.enum(["invoice", "receipt"]),
  /** Which receipt to send when the invoice has both: the original payment or its refund/void reversal. */
  receiptKind: z.enum(["PAYMENT", "REVERSAL"]).optional(),
});

/**
 * Emails an invoice or receipt PDF to the customer on file, through the same Resend helper as the other
 * transactional mail. Staff only; the server rebuilds the PDF from the database, so the attachment is always
 * the current document. Emailing changes nothing in the books, and can be repeated deliberately.
 */
export async function emailInvoiceDocumentAction(input: unknown): Promise<ActionResult> {
  const staff = await requireStaff();
  const parsed = emailSchema.safeParse(input);
  if (!parsed.success) return fail("Invalid request.");
  const { invoiceId, document, receiptKind } = parsed.data;

  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    // The login decides whether the email can send the customer to pay online.
    include: billingEmailInclude,
  });
  if (!invoice) return fail("Invoice not found.");

  const result = await sendBillingDocumentEmail(invoice, { document, receiptKind });
  if (!result.sent) return fail(result.reason);

  // A staff receipt email counts as the receipt's one email, so the automatic send after payment (or after
  // a refund) does not send the same document again if it is still queued.
  if (result.receiptId) {
    await db.receipt.updateMany({
      where: { id: result.receiptId, emailedAt: null },
      data: { emailedAt: new Date(), emailClaimedAt: null },
    });
  }

  await logOutput(staff, "billing", document === "receipt" ? "receipt.emailed" : "invoice.emailed", `Emailed ${result.data.title.toLowerCase()} ${result.data.number} to ${result.email}`, {
    type: "invoice",
    id: invoice.id,
  });
  return ok(undefined, `${result.data.title} emailed to ${result.email}.`);
}
