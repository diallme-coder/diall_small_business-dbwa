import { test } from "node:test";
import assert from "node:assert/strict";
import { TAXABLE_LINE_KIND, buildReceiptData, formatCardSummary, formatTaxRatePercent, invoiceTotals, kindFeeLabel, parseTaxRatePercent, summarize, taxMarker } from "../src/lib/billing";
import { parseDollarsToCents } from "../src/lib/money";
import { formatDocumentNumber } from "../src/lib/numbering-format";
import { containsCardLike, containsSsnLike } from "../src/lib/sensitive-data";
import { isAllowedUploadType, matchesMagicBytes } from "../src/lib/upload-rules";
import { contentDispositionName, sanitizeFileName } from "../src/lib/file-names";

test("receipt summary separates tax service and shipping fees", () => {
  const s = summarize([
    { kind: "TAX_SERVICE", quantity: 1, unitAmountCents: 12_000 },
    { kind: "SHIPPING", quantity: 2, unitAmountCents: 2_500 },
    { kind: "NOTARY", quantity: 1, unitAmountCents: 1_000 },
  ]);
  assert.equal(s.taxServiceCents, 12_000);
  assert.equal(s.shippingCents, 5_000);
  assert.equal(s.otherCents, 1_000);
  assert.equal(s.totalCents, 18_000);
  assert.equal(s.serviceType, "Tax preparation + Shipping + Notary");
  assert.equal(summarize([]).totalCents, 0);
});

test("sales tax is charged on taxable line kinds only and rounds once to the cent", () => {
  const items = [
    { kind: "TAX_SERVICE" as const, quantity: 1, unitAmountCents: 20_000 },
    { kind: "SHIPPING" as const, quantity: 1, unitAmountCents: 5_000 },
    { kind: "NOTARY" as const, quantity: 1, unitAmountCents: 1_000 },
    { kind: "PRINTING" as const, quantity: 2, unitAmountCents: 1_000 },
    { kind: "OTHER" as const, quantity: 1, unitAmountCents: 3_000 },
  ];
  const totals = invoiceTotals(items, 88_750); // 8.875%
  assert.equal(totals.subtotalCents, 31_000);
  assert.equal(totals.taxableCents, 2_000);
  assert.equal(totals.taxCents, 178); // 2,000 * 8.875% = 177.5 -> 178
  assert.equal(totals.totalCents, 31_178);

  // The exemption policy the invoice form and the server share. Other charges stand for services such as
  // money transfer fees, so a taxable printed item has to be entered as printing.
  assert.equal(TAXABLE_LINE_KIND.TAX_SERVICE, false);
  assert.equal(TAXABLE_LINE_KIND.SHIPPING, false);
  assert.equal(TAXABLE_LINE_KIND.NOTARY, false);
  assert.equal(TAXABLE_LINE_KIND.PRINTING, true);
  assert.equal(TAXABLE_LINE_KIND.OTHER, false);

  // No rate, or no taxable line, leaves the total untouched.
  assert.deepEqual(invoiceTotals(items, 0), { subtotalCents: 31_000, taxableCents: 2_000, taxCents: 0, totalCents: 31_000 });
  const exemptOnly = items.filter((item) => item.kind !== "PRINTING");
  assert.equal(invoiceTotals(exemptOnly, 88_750).taxCents, 0);
});

test("each line kind carries a taxable or exempt marker for the form and the receipt", () => {
  assert.equal(taxMarker("PRINTING"), "Taxable");
  assert.equal(taxMarker("TAX_SERVICE"), "Exempt");
  for (const kind of ["TAX_SERVICE", "SHIPPING", "NOTARY", "PRINTING", "OTHER"] as const) {
    assert.equal(taxMarker(kind) === "Taxable", TAXABLE_LINE_KIND[kind]);
  }
  assert.equal(kindFeeLabel("PRINTING"), "Printing Fee (taxable)");
  assert.equal(kindFeeLabel("SHIPPING"), "Shipping Fee (exempt)");
});

test("tax rates parse from percent to parts per million and back", () => {
  assert.equal(parseTaxRatePercent("8.875"), 88_750);
  assert.equal(parseTaxRatePercent(" 8.5 "), 85_000);
  assert.equal(parseTaxRatePercent("0"), 0);
  assert.equal(parseTaxRatePercent("100"), 1_000_000);
  assert.equal(parseTaxRatePercent("8.8755"), null);
  assert.equal(parseTaxRatePercent("100.001"), null);
  assert.equal(parseTaxRatePercent("-1"), null);
  assert.equal(parseTaxRatePercent(""), null);
  assert.equal(parseTaxRatePercent("abc"), null);
  assert.equal(formatTaxRatePercent(88_750), "8.875");
  assert.equal(formatTaxRatePercent(85_000), "8.5");
  assert.equal(formatTaxRatePercent(0), "0");
});

test("receipts print the stored totals, and a reversal negates the tax too", () => {
  const invoice = {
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
  const payment = { number: "RCT-2026-000007", kind: "PAYMENT" as const, issuedAt: new Date("2026-12-01T16:00:00Z"), paymentMethod: "CASH" as const, cardSummary: null };

  const receipt = buildReceiptData(invoice, payment);
  assert.equal(receipt.title, "Receipt");
  assert.equal(receipt.summary.totalCents, 22_000, "the fee rows still add up to the lines only");
  assert.equal(receipt.subtotalCents, 22_000);
  assert.equal(receipt.taxCents, 178);
  assert.equal(receipt.totalCents, 22_178);

  const partial = buildReceiptData({ ...invoice, refundedCents: 2_500 }, payment);
  assert.ok(partial.notes[0]?.includes("$25.00"));
  assert.ok(partial.notes[0]?.includes("No separate refund receipt"));
  assert.deepEqual(buildReceiptData(invoice, payment).notes, [], "a full payment needs no partial note");

  const partialLoss = buildReceiptData({ ...invoice, status: "DISPUTED", disputeLossCents: 2_500 }, payment);
  assert.ok(partialLoss.notes.some((note) => note.includes("Card dispute: $25.00")));

  const refund = buildReceiptData({ ...invoice, status: "REFUNDED" }, { ...payment, kind: "REVERSAL" }, payment.number);
  assert.equal(refund.title, "Refund receipt");
  assert.equal(refund.subtotalCents, -22_000);
  assert.equal(refund.taxCents, -178);
  assert.equal(refund.totalCents, -22_178);

  // An invoice written before tax keeps its old total and shows no tax. The stored total is what prints, even
  // when it differs from the sum of the lines: documents never re-add the lines to decide what was charged.
  const legacy = buildReceiptData({ ...invoice, subtotalCents: 22_500, taxRatePpm: 0, taxCents: 0, totalCents: 22_500 }, payment);
  assert.equal(legacy.totalCents, 22_500);
  assert.equal(legacy.subtotalCents, 22_500);
  assert.equal(legacy.taxCents, 0);
  assert.equal(legacy.taxRatePpm, 0);
  assert.equal(legacy.summary.totalCents, 22_000, "the line summary is not the amount charged");
});

test("dollar amounts parse to exact cents and reject bad input", () => {
  assert.equal(parseDollarsToCents("12.50"), 1_250);
  assert.equal(parseDollarsToCents("$1,234.5"), 123_450);
  assert.equal(parseDollarsToCents("0.1"), 10);
  assert.equal(parseDollarsToCents("1.234"), null);
  assert.equal(parseDollarsToCents("abc"), null);
});

test("document numbers are zero-padded per year", () => {
  assert.equal(formatDocumentNumber("INV", 2026, 42), "INV-2026-000042");
});

test("card summary shows brand and last four only", () => {
  assert.equal(formatCardSummary("amex", "0005"), "American Express ending 0005");
});

test("SSN/ITIN-like numbers are caught; phones, ZIPs and tracking numbers are not", () => {
  assert.ok(containsSsnLike("my ssn is 123-45-6789"));
  assert.ok(containsSsnLike("123456789"));
  assert.ok(!containsSsnLike("call (718) 555-0142"));
  assert.ok(!containsSsnLike("zip 10451"));
  assert.ok(!containsSsnLike("tracking 794644790138"));
});

test("card-like numbers are caught; phones and long tracking-style numbers are not", () => {
  assert.ok(containsCardLike("4242 4242 4242 4242"));
  assert.ok(containsCardLike("4242-4242-4242-4242"));
  assert.ok(!containsCardLike("(718) 555-0142"));
  assert.ok(!containsCardLike("9400111899223197428490"));
});

test("only PDF, JPG and PNG uploads are allowed, checked by their first bytes", () => {
  assert.ok(isAllowedUploadType("application/pdf"));
  assert.ok(!isAllowedUploadType("image/gif"));
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(matchesMagicBytes("application/pdf", pdf));
  assert.ok(matchesMagicBytes("image/png", png));
  assert.ok(!matchesMagicBytes("image/png", pdf));
});

test("file names can't carry paths or header-breaking characters", () => {
  const cleaned = sanitizeFileName("../../etc/passwd");
  assert.ok(!cleaned.includes("/") && !cleaned.includes("\\"));
  assert.ok(!cleaned.startsWith("."));
  const header = contentDispositionName('W-2 "2026"\r\n.pdf');
  assert.ok(!/["\r\n]/.test(header));
});
