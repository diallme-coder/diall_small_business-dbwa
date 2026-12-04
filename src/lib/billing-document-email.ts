import "server-only";
import type { Prisma, ReceiptKind } from "@prisma/client";
import { buildInvoiceData, buildReceiptData, canPayOnline, receiptForKind, receiptsFor, type ReceiptData } from "./billing";
import { invoiceDetailInclude } from "./billing-db";
import { getBusiness } from "./business-settings";
import { customerDisplayName } from "./customers";
import { emailConfigured, sendEmail } from "./email";
import { contentDispositionName } from "./file-names";
import { invoiceEmailMessage } from "./invoice-email-message";
import { renderReceiptPdf } from "./pdf/receipt";
import { paymentsEnabled } from "./stripe";
import { siteUrl } from "./site-url";

/**
 * The invoice shape both the staff email action and the automatic receipt email need. The login is included
 * only so an emailed invoice can offer online payment when the customer has a dashboard.
 */
export const billingEmailInclude = {
  ...invoiceDetailInclude,
  customer: { include: { user: { select: { id: true } } } },
} satisfies Prisma.InvoiceInclude;

export type BillingEmailInvoice = Prisma.InvoiceGetPayload<{ include: typeof billingEmailInclude }>;

export type BillingDocumentTarget =
  | { document: "invoice" }
  | { document: "receipt"; receiptKind?: ReceiptKind };

export type BillingDocumentEmailResult =
  | { sent: true; email: string; data: ReceiptData; receiptId: string | null }
  | { sent: false; reason: string };

/**
 * Builds the current invoice or receipt PDF from the database and sends its cover note through Resend. It
 * never throws: a failed send is returned so an action can show the reason and the automatic path can log it.
 */
export async function sendBillingDocumentEmail(invoice: BillingEmailInvoice, target: BillingDocumentTarget): Promise<BillingDocumentEmailResult> {
  const email = invoice.customer.email;
  if (!email) return { sent: false, reason: "This customer has no email address on file, so there is nowhere to send it." };
  if (!emailConfigured()) return { sent: false, reason: "Email is not set up yet, so nothing was sent." };

  const { payment } = receiptsFor(invoice.receipts);
  const selectedReceipt = target.document === "receipt" ? receiptForKind(invoice.receipts, target.receiptKind) : null;
  if (target.document === "receipt" && !selectedReceipt) {
    return {
      sent: false,
      reason:
        target.receiptKind === "REVERSAL"
          ? "This invoice has no refund or void receipt yet."
          : "This invoice has no receipt yet. Record a payment first.",
    };
  }

  try {
    const business = await getBusiness();
    const data = target.document === "invoice" ? buildInvoiceData(invoice, payment) : buildReceiptData(invoice, selectedReceipt, payment?.number ?? null);
    const pdf = await renderReceiptPdf(data, business);
    const onlinePayment = target.document === "invoice" && canPayOnline(invoice, Boolean(invoice.customer.user), paymentsEnabled());
    const sent = await sendEmail({
      to: email,
      ...invoiceEmailMessage({
        title: data.title,
        number: data.number,
        customerName: customerDisplayName(invoice.customer),
        business,
        totalCents: data.totalCents,
        currency: data.currency,
        invoiceStatus: invoice.status,
        refundedCents: invoice.refundedCents,
        disputeLossCents: invoice.disputeLossCents,
        payUrl: onlinePayment ? `${siteUrl()}/dashboard/invoices` : null,
        payAtOffice: target.document === "invoice" && invoice.status === "OPEN" && !onlinePayment,
      }),
      replyTo: business.email,
      attachments: [{ filename: `${contentDispositionName(data.number)}.pdf`, content: Buffer.from(pdf).toString("base64") }],
    });
    if (!sent.sent) return { sent: false, reason: sent.reason };
    return { sent: true, email, data, receiptId: selectedReceipt?.id ?? null };
  } catch (error) {
    console.error("Billing email: could not prepare or send the document", error instanceof Error ? error.message : error);
    return { sent: false, reason: "The document could not be prepared, so nothing was sent." };
  }
}
