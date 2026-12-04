import Link from "next/link";
import { z } from "zod";
import { InvoiceStatus, type Prisma } from "@prisma/client";
import { InvoiceEmailButtons } from "@/components/billing/InvoiceEmailButtons";
import { StatusBadge } from "@/components/billing/StatusBadge";
import { ButtonLink, EmptyState, Field, Input, PageHeader, Select, TableWrap, Button } from "@/components/ui";
import { requireStaff } from "@/lib/auth";
import { formatBusinessDate, businessDayRange } from "@/lib/business-time";
import { customerDisplayName } from "@/lib/customers";
import { db } from "@/lib/db";
import { receiptEmailChoices } from "@/lib/billing";
import { formatCents } from "@/lib/money";
import { INVOICE_STATUS } from "@/lib/status-display";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 100;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined);
const text = (max: number) => z.string().trim().max(max).optional().catch(undefined);
const filterSchema = z.object({
  status: z.nativeEnum(InvoiceStatus).optional().catch(undefined),
  customerId: text(100),
  from: day,
  to: day,
  q: text(100),
});

function buildWhere({ status, customerId, from, to, q }: z.infer<typeof filterSchema>): Prisma.InvoiceWhereInput {
  const range = businessDayRange(from, to);
  const where: Prisma.InvoiceWhereInput = {};
  if (status) where.status = status;
  if (customerId) where.customerId = customerId;
  if (range.gte || range.lt) where.createdAt = range;
  if (q) {
    const contains = { contains: q, mode: "insensitive" as const };
    where.OR = [
      { number: contains },
      { customer: { OR: [{ firstName: contains }, { lastName: contains }, { email: contains }, { phone: contains }] } },
    ];
  }
  return where;
}

/** A query value may repeat (`?q=a&q=b`); take the first. */
const firstParam = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function AdminBillingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireStaff();
  const raw = await searchParams;
  const filters = filterSchema.parse({
    status: firstParam(raw.status),
    customerId: firstParam(raw.customerId),
    from: firstParam(raw.from),
    to: firstParam(raw.to),
    q: firstParam(raw.q),
  });
  const filteredCustomer = filters.customerId
    ? await db.customer.findUnique({ where: { id: filters.customerId }, select: { firstName: true, lastName: true } })
    : null;

  const invoices = await db.invoice.findMany({
    where: buildWhere(filters),
    include: {
      customer: { select: { firstName: true, lastName: true, email: true } },
      receipts: { select: { kind: true, number: true } },
    },
    orderBy: { createdAt: "desc" },
    take: PAGE_SIZE,
  });

  return (
    <>
      <PageHeader
        title="Invoices & receipts"
        description="Create invoices, record in-store payments and print, download or email invoices and receipts."
        actions={<ButtonLink href="/admin/billing/new">New invoice</ButtonLink>}
      />

      {filters.customerId && (
        <p className="mb-4 text-sm text-ink-muted">
          Showing records for <strong className="text-ink">{filteredCustomer ? customerDisplayName(filteredCustomer) : "an unknown customer"}</strong>
          {" · "}
          <Link href="/admin/billing" className="font-semibold text-navy underline">Clear</Link>
        </p>
      )}

      <form method="get" className="mb-6 grid gap-3 rounded-xl border border-line bg-white p-4 sm:grid-cols-2 lg:grid-cols-[1fr_10rem_10rem_10rem_auto] lg:items-end">
        {filters.customerId && <input type="hidden" name="customerId" value={filters.customerId} />}
        <Field id="q" label="Customer or number">
          <Input id="q" name="q" type="search" defaultValue={filters.q ?? ""} />
        </Field>
        <Field id="status" label="Status">
          <Select id="status" name="status" defaultValue={filters.status ?? ""}>
            <option value="">All</option>
            {Object.values(InvoiceStatus).map((status) => (
              <option key={status} value={status}>{INVOICE_STATUS[status].label}</option>
            ))}
          </Select>
        </Field>
        <Field id="from" label="From">
          <Input id="from" name="from" type="date" defaultValue={filters.from ?? ""} />
        </Field>
        <Field id="to" label="To">
          <Input id="to" name="to" type="date" defaultValue={filters.to ?? ""} />
        </Field>
        <Button type="submit">Filter</Button>
      </form>

      {invoices.length === 0 ? (
        <EmptyState title="No invoices match">Try different filters, or create a new invoice.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full min-w-[48rem] text-left text-sm">
            <thead className="border-b border-line bg-mist text-xs uppercase text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3">Invoice</th>
                <th scope="col" className="px-4 py-3">Customer</th>
                <th scope="col" className="px-4 py-3">Created</th>
                <th scope="col" className="px-4 py-3 text-right">Total</th>
                <th scope="col" className="px-4 py-3">Status</th>
                <th scope="col" className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr key={invoice.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3 font-semibold">
                    <Link href={`/admin/billing/${invoice.id}`} className="text-navy underline-offset-2 hover:underline">{invoice.number}</Link>
                  </td>
                  <td className="px-4 py-3">{customerDisplayName(invoice.customer)}</td>
                  <td className="px-4 py-3">{formatBusinessDate(invoice.createdAt)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatCents(invoice.totalCents, invoice.currency)}
                    {invoice.refundedCents > 0 && (
                      <span className="block text-xs text-ink-muted">{formatCents(invoice.refundedCents, invoice.currency)} refunded</span>
                    )}
                    {invoice.disputeLossCents > 0 && (
                      <span className="block text-xs text-ink-muted">{formatCents(invoice.disputeLossCents, invoice.currency)} dispute loss</span>
                    )}
                  </td>
                  <td className="px-4 py-3"><StatusBadge status={invoice.status} /></td>
                  <td className="px-4 py-3 align-top">
                    <div className="space-y-2">
                      <Link href={`/api/invoices/${invoice.id}`} prefetch={false} className="text-sm font-semibold text-navy underline">Invoice PDF</Link>
                      <InvoiceEmailButtons
                        invoiceId={invoice.id}
                        customerEmail={invoice.customer.email}
                        receipts={receiptEmailChoices(invoice.status, invoice.receipts)}
                        showMissingEmailHint={false}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {invoices.length === PAGE_SIZE && <p className="mt-3 text-sm text-ink-muted">Showing the {PAGE_SIZE} most recent matches. Narrow the filters to see others.</p>}
    </>
  );
}
