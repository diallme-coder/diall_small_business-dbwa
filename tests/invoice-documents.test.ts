// The invoice PDF and the email cover note: the invoice keeps its own number and date even when paid, and the
// email quotes the attached document and links to online payment only while the invoice is open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInvoiceData, canPayOnline, detailRows, documentTitleFor, receiptEmailChoices, receiptForKind, receiptsFor } from "../src/lib/billing";
import { DEFAULT_PROFILE, deriveBusiness } from "../src/lib/business-profile";
import { invoiceEmailMessage } from "../src/lib/invoice-email-message";
import { emailRequestBody } from "../src/lib/email-payload";

const BUSINESS = deriveBusiness(DEFAULT_PROFILE);
const INVOICE = {
  number: "INV-2026-000042",
  status: "PAID" as const,
  currency: "usd",
  createdAt: new Date("2026-12-01T15:00:00Z"),
  subtotalCents: 22_000,
  taxRatePpm: 88_750,
  taxCents: 178,
  totalCents: 22_178,
  customer: { firstName: "Ana", lastName: "Diall" },
  items: [
    { kind: "TAX_SERVICE" as const, description: "Tax preparation", quantity: 1, unitAmountCents: 20_000 },
    { kind: "PRINTING" as const, description: "Printed copies", quantity: 2, unitAmountCents: 1_000 },
  ],
};
const PAYMENT = { number: "RCT-2026-000007", kind: "PAYMENT" as const, issuedAt: new Date("2026-12-01T16:00:00Z"), paymentMethod: "CASH" as const, cardSummary: null };

test("the invoice document keeps the invoice number and date, and shows the payment method once paid", () => {
  const paid = buildInvoiceData(INVOICE, PAYMENT);
  assert.equal(paid.title, "Invoice");
  assert.equal(paid.number, INVOICE.number);
  assert.equal(paid.issuedAt, INVOICE.createdAt);
  assert.equal(paid.paymentLabel, "Cash (in store)");
  assert.equal(paid.totalCents, 22_178);
  assert.equal(paid.originalNumber, null);
  assert.equal(paid.status, "PAID");
  assert.ok(detailRows(paid).some(([label, value]) => label === "Invoice Number" && value === INVOICE.number));
  assert.ok(detailRows(paid).some(([label, value]) => label === "Status" && value === "Paid"));

  const open = buildInvoiceData({ ...INVOICE, status: "OPEN" }, null);
  assert.equal(open.title, "Invoice");
  assert.equal(open.paymentLabel, null);
  assert.equal(open.number, INVOICE.number);
  assert.ok(detailRows(open).some(([label, value]) => label === "Status" && value === "Open"));
});

test("an emailed invoice names the attachment, the amount and the online payment link only while open", () => {
  const open = invoiceEmailMessage({
    title: "Invoice",
    number: INVOICE.number,
    customerName: "Ana Diall",
    business: BUSINESS,
    totalCents: INVOICE.totalCents,
    currency: "usd",
    payUrl: "https://www.diall.dev/dashboard/invoices",
  });
  assert.equal(open.subject, `Invoice ${INVOICE.number} from ${BUSINESS.name}`);
  for (const part of ["Hi Ana,", INVOICE.number, "$221.78", "dashboard/invoices"]) {
    assert.ok(open.text.includes(part), `text is missing: ${part}`);
  }
  assert.ok(open.html.includes("Pay this invoice online"));

  const office = invoiceEmailMessage({
    title: "Invoice",
    number: INVOICE.number,
    customerName: "Ana Diall",
    business: BUSINESS,
    totalCents: INVOICE.totalCents,
    currency: "usd",
    payAtOffice: true,
  });
  assert.ok(office.text.includes("pay it at the office"), "a customer without a login is not sent to the dashboard");
  assert.ok(!office.text.includes("dashboard/invoices"));

  const paid = invoiceEmailMessage({
    title: "Invoice",
    number: INVOICE.number,
    customerName: "Ana Diall",
    business: BUSINESS,
    totalCents: INVOICE.totalCents,
    currency: "usd",
    invoiceStatus: "PAID",
  });
  assert.ok(paid.text.includes("paid in full"), "the email says a paid invoice is settled");
  assert.ok(!paid.text.includes("dashboard/invoices"), "a paid invoice does not ask for payment again");
  assert.ok(!paid.html.includes("Pay this invoice online"));
});

test("an open invoice is offered online payment only when Stripe, a login and the minimum amount allow it", () => {
  assert.equal(canPayOnline({ status: "OPEN", totalCents: 100 }, true, true), true);
  assert.equal(canPayOnline({ status: "OPEN", totalCents: 100 }, false, true), false, "no login means pay at the office");
  assert.equal(canPayOnline({ status: "OPEN", totalCents: 100 }, true, false), false, "Stripe must be configured");
  assert.equal(canPayOnline({ status: "OPEN", totalCents: 49 }, true, true), false, "Stripe refuses charges below $0.50");
  assert.equal(canPayOnline({ status: "PAID", totalCents: 100 }, true, true), false);
});

test("paid, disputed, refunded and void invoices carry a clear status note in the email", () => {
  const base = { title: "Invoice" as const, number: INVOICE.number, customerName: "Ana Diall", business: BUSINESS, totalCents: INVOICE.totalCents, currency: "usd" };
  assert.ok(invoiceEmailMessage({ ...base, invoiceStatus: "PAID" }).text.includes("paid in full"));
  assert.ok(invoiceEmailMessage({ ...base, invoiceStatus: "DISPUTED" }).text.includes("disputed with the card issuer"));
  assert.ok(invoiceEmailMessage({ ...base, invoiceStatus: "REFUNDED" }).text.includes("has been refunded"));
  assert.ok(invoiceEmailMessage({ ...base, invoiceStatus: "VOID" }).text.includes("has been voided"));
  assert.ok(!invoiceEmailMessage({ ...base, invoiceStatus: "OPEN" }).text.includes("This invoice is"));
});

test("the current receipt and its document title follow the invoice state", () => {
  const payment = receiptsFor([PAYMENT]);
  assert.equal(payment.document, PAYMENT);
  assert.equal(documentTitleFor("PAID", payment.document), "Receipt");
  assert.equal(documentTitleFor("OPEN", null), "Invoice");

  const reversal = { ...PAYMENT, kind: "REVERSAL" as const };
  const refunded = receiptsFor([PAYMENT, reversal]);
  assert.equal(refunded.document, reversal);
  assert.equal(documentTitleFor("REFUNDED", refunded.document), "Refund receipt");
  assert.equal(documentTitleFor("VOID", refunded.document), "Void receipt");
});

test("staff can email the payment receipt and, after a refund or void, the reversal as separate choices", () => {
  assert.deepEqual(receiptEmailChoices("PAID", [PAYMENT]), [{ kind: "PAYMENT", title: "Receipt", number: PAYMENT.number }]);
  assert.deepEqual(receiptEmailChoices("OPEN", []), []);

  const reversal = { ...PAYMENT, number: "RFD-2026-000003", kind: "REVERSAL" as const };
  assert.deepEqual(receiptEmailChoices("REFUNDED", [PAYMENT, reversal]), [
    { kind: "PAYMENT", title: "Receipt", number: PAYMENT.number },
    { kind: "REVERSAL", title: "Refund receipt", number: reversal.number },
  ]);
  assert.deepEqual(receiptEmailChoices("VOID", [PAYMENT, reversal]), [
    { kind: "PAYMENT", title: "Receipt", number: PAYMENT.number },
    { kind: "REVERSAL", title: "Void receipt", number: reversal.number },
  ]);
});

test("an email request picks the named receipt, or the current one when it names none", () => {
  const reversal = { ...PAYMENT, number: "RFD-2026-000003", kind: "REVERSAL" as const };
  assert.equal(receiptForKind([PAYMENT, reversal], "PAYMENT"), PAYMENT);
  assert.equal(receiptForKind([PAYMENT, reversal], "REVERSAL"), reversal);
  assert.equal(receiptForKind([PAYMENT, reversal]), reversal, "the page's current document is the default");
  assert.equal(receiptForKind([PAYMENT]), PAYMENT);
  assert.equal(receiptForKind([PAYMENT], "REVERSAL"), null, "a missing reversal cannot be emailed");
  assert.equal(receiptForKind([]), null);
});

test("emailing the original payment receipt after a dispute or refund explains what happened", () => {
  const base = { title: "Receipt" as const, number: PAYMENT.number, customerName: "Ana Diall", business: BUSINESS, totalCents: INVOICE.totalCents, currency: "usd" };
  const disputed = invoiceEmailMessage({ ...base, invoiceStatus: "DISPUTED" });
  assert.ok(disputed.text.includes("original payment"));
  assert.ok(disputed.text.includes("under a card dispute"));

  const refunded = invoiceEmailMessage({ ...base, invoiceStatus: "REFUNDED" });
  assert.ok(refunded.text.includes("original payment"));
  assert.ok(refunded.text.includes("has since been refunded"));
  assert.ok(refunded.html.includes("original payment"));

  const voided = invoiceEmailMessage({ ...base, invoiceStatus: "VOID" });
  assert.ok(voided.text.includes("original payment"));
  assert.ok(voided.text.includes("has since been voided"));

  assert.ok(!invoiceEmailMessage({ ...base, invoiceStatus: "PAID" }).text.includes("original payment"), "an ordinary receipt needs no reversal note");
  assert.ok(!invoiceEmailMessage(base).text.includes("original payment"));
  const reversalEmail = invoiceEmailMessage({ ...base, title: "Refund receipt", invoiceStatus: "REFUNDED" });
  assert.ok(!reversalEmail.text.includes("original payment"), "the refund receipt explains itself");
});

test("a partial refund or dispute loss is explained in the customer email", () => {
  const base = { title: "Receipt" as const, number: PAYMENT.number, customerName: "Ana Diall", business: BUSINESS, totalCents: INVOICE.totalCents, currency: "usd" };
  const partialRefund = invoiceEmailMessage({
    ...base,
    title: "Receipt",
    invoiceStatus: "PAID",
    refundedCents: 2_500,
  });
  assert.ok(partialRefund.text.includes("$25.00 has since been refunded"));
  assert.ok(partialRefund.text.includes("no separate refund receipt"));

  const partialLoss = invoiceEmailMessage({
    ...base,
    title: "Invoice",
    invoiceStatus: "DISPUTED",
    disputeLossCents: 2_500,
  });
  assert.ok(partialLoss.text.includes("bank decided $25.00"));
  assert.ok(partialLoss.text.includes("adjusting"));
});

test("a refund receipt email quotes the amount as a positive sum and escapes saved text", () => {
  const email = invoiceEmailMessage({
    title: "Refund receipt",
    number: "RFD-2026-000003",
    customerName: "<b>Ana</b> Diall",
    business: { ...BUSINESS, name: "Diall & Co" },
    totalCents: -22_178,
    currency: "usd",
  });
  assert.equal(email.subject, "Refund receipt RFD-2026-000003 from Diall & Co");
  assert.ok(email.text.includes("refund receipt RFD-2026-000003"));
  assert.ok(email.text.includes("$221.78"));
  assert.ok(email.html.includes("&lt;b&gt;Ana&lt;/b&gt;"));
  assert.ok(email.html.includes("Diall &amp; Co"));
});

test("the Resend request carries base64 attachments only when one is present", () => {
  const base = { from: "hello@example.com", to: "ana@example.com", subject: "Invoice INV-2026-000042", text: "Attached", html: "<p>Attached</p>" };
  const withAttachment = emailRequestBody({ ...base, attachments: [{ filename: "INV-2026-000042.pdf", content: "aGVsbG8=" }] });
  assert.deepEqual(withAttachment.to, ["ana@example.com"]);
  assert.deepEqual(withAttachment.attachments, [{ filename: "INV-2026-000042.pdf", content: "aGVsbG8=" }]);
  const plain = emailRequestBody(base);
  assert.equal("attachments" in plain, false);
  assert.equal("reply_to" in plain, false);
  assert.equal(emailRequestBody({ ...base, replyTo: "office@example.com" }).reply_to, "office@example.com");
});
