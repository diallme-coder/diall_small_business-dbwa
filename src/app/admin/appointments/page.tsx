import type { Metadata } from "next";
import type { AppointmentStatus, Prisma } from "@prisma/client";
import Link from "next/link";
import { AppointmentStatusBadge } from "@/components/booking/AppointmentStatusBadge";
import { Badge, Button, EmptyState, Field, Input, PageHeader, Select, TableWrap } from "@/components/ui";
import { requireStaff } from "@/lib/auth";
import { dayBoundsUtc, formatBusinessDateTime, formatBusinessTime, isValidDateISO, todayISO } from "@/lib/business-time";
import { customerDisplayName } from "@/lib/customers";
import { db } from "@/lib/db";
import { APPOINTMENT_SERVICE, APPOINTMENT_STATUS } from "@/lib/status-display";
import { AppointmentEditor } from "./_components/AppointmentEditor";
import { ConfirmMatchButton } from "./_components/ConfirmMatchButton";
import { NewAppointmentForm } from "./_components/NewAppointmentForm";
import { PhoneOptOutClearButton } from "./_components/PhoneOptOutClearButton";

export const metadata: Metadata = { title: "Appointments" };
export const dynamic = "force-dynamic";

const CUSTOMER_PICKER_LIMIT = 500;

type SearchParams = Record<string, string | string[] | undefined>;

function firstString(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value) || undefined;
}

function parseStatus(value: string | undefined): AppointmentStatus | undefined {
  return value && value in APPOINTMENT_STATUS ? (value as AppointmentStatus) : undefined;
}

export default async function AdminAppointmentsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireStaff();
  const params = await searchParams;
  const today = todayISO();
  const customerId = firstString(params.customerId);
  const dateParam = firstString(params.date);
  const status = parseStatus(firstString(params.status));
  // A customer's list spans every day until the staff member picks one.
  const date = dateParam && isValidDateISO(dateParam) ? dateParam : customerId ? undefined : today;

  const where: Prisma.AppointmentWhereInput = {
    ...(date ? { startsAt: { gte: dayBoundsUtc(date).start, lt: dayBoundsUtc(date).end } } : {}),
    ...(status ? { status } : {}),
    ...(customerId ? { customerId } : {}),
  };

  const [appointments, customers, filteredCustomer, optedOutPhones] = await Promise.all([
    db.appointment.findMany({
      where,
      include: { customer: { select: { firstName: true, lastName: true, phone: true, email: true } } },
      orderBy: { startsAt: customerId && !date ? "desc" : "asc" },
    }),
    db.customer.findMany({
      where: { deletedAt: null },
      select: { id: true, firstName: true, lastName: true, email: true, phone: true },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      take: CUSTOMER_PICKER_LIMIT,
    }),
    customerId ? db.customer.findUnique({ where: { id: customerId }, select: { firstName: true, lastName: true } }) : null,
    db.phoneOptOut.findMany({ select: { phone: true }, orderBy: { createdAt: "desc" } }),
  ]);
  const optedOut = new Set(optedOutPhones.map((row) => row.phone));

  return (
    <div className="space-y-8">
      <PageHeader title="Appointments" description="Times are shown in New York time." />

      {customerId && (
        <p className="text-sm text-ink-muted">
          Showing records for <strong className="text-ink">{filteredCustomer ? customerDisplayName(filteredCustomer) : "unknown customer"}</strong>
          {" · "}
          <Link href="/admin/appointments" className="font-semibold text-navy underline">Clear</Link>
        </p>
      )}

      <form method="get" className="flex flex-wrap items-end gap-4">
        {customerId && <input type="hidden" name="customerId" value={customerId} />}
        <Field id="filter-date" label="Date">
          <Input id="filter-date" name="date" type="date" defaultValue={date ?? ""} required={!customerId} />
        </Field>
        <Field id="filter-status" label="Status">
          <Select id="filter-status" name="status" defaultValue={status ?? ""}>
            <option value="">All statuses</option>
            {Object.entries(APPOINTMENT_STATUS).map(([value, { label }]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="secondary">Apply</Button>
      </form>

      {appointments.length === 0 ? (
        <EmptyState title="No appointments match">Try another date or status.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full min-w-[56rem] text-left text-sm">
            <caption className="sr-only">Appointments{date ? ` on ${date}` : ""}</caption>
            <thead className="bg-mist text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold">{date ? "Time" : "Date and time"}</th>
                <th scope="col" className="px-4 py-3 font-semibold">Client</th>
                <th scope="col" className="px-4 py-3 font-semibold">Service</th>
                <th scope="col" className="px-4 py-3 font-semibold">Status</th>
                <th scope="col" className="px-4 py-3 font-semibold">Update</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line align-top">
              {appointments.map((a) => (
                <tr key={a.id}>
                  <td className="whitespace-nowrap px-4 py-3 font-semibold text-ink">{date ? formatBusinessTime(a.startsAt) : formatBusinessDateTime(a.startsAt)}</td>
                  <td className="px-4 py-3">
                    <p className="font-semibold text-ink">{customerDisplayName(a.customer)}</p>
                    {a.source === "GUEST" && (
                      <div className="my-1 space-y-1">
                        <Badge tone="warning">Website guest</Badge>
                        <p className="text-ink">Booked as: {a.contactName} · {a.contactPhone}</p>
                        <ConfirmMatchButton appointmentId={a.id} />
                      </div>
                    )}
                    {a.customer.phone && <p className="text-ink-muted">{a.customer.phone}</p>}
                    {a.smsOptInPhone && optedOut.has(a.smsOptInPhone) && (
                      <p className="mt-1 text-sm font-medium text-amber-800">Texts stopped by this number</p>
                    )}
                    {a.customer.email && <p className="text-ink-muted">{a.customer.email}</p>}
                    <p className="text-ink-muted">Language: {a.language}</p>
                    {a.notes && <p className="mt-1 max-w-xs text-ink-muted">Notes: {a.notes}</p>}
                  </td>
                  <td className="px-4 py-3">{APPOINTMENT_SERVICE[a.service].label}</td>
                  <td className="px-4 py-3"><AppointmentStatusBadge status={a.status} /></td>
                  <td className="px-4 py-3"><AppointmentEditor id={a.id} status={a.status} staffNote={a.staffNote} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      {optedOutPhones.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xl font-bold text-ink">Appointment-text opt-outs</h2>
          <p className="text-sm text-ink-muted">
            These numbers replied STOP. Removing one clears only this site's list; Twilio keeps blocking until the customer replies START.
          </p>
          <TableWrap>
            <table className="w-full min-w-[28rem] text-left text-sm">
              <thead className="border-b border-line bg-mist text-xs uppercase text-ink-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">Number</th>
                  <th scope="col" className="px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {optedOutPhones.map((row) => (
                  <tr key={row.phone} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 font-semibold tabular-nums">{row.phone}</td>
                    <td className="px-4 py-3"><PhoneOptOutClearButton phone={row.phone} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </section>
      )}

      <NewAppointmentForm
        defaultDate={date && date >= today ? date : today}
        customers={customers.map((c) => ({
          id: c.id,
          label: `${c.lastName}, ${c.firstName}${c.phone ? ` (${c.phone})` : ""}`,
          email: c.email,
        }))}
      />
    </div>
  );
}
