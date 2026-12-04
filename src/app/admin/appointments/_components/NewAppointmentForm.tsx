"use client";

import { useState, type FormEvent } from "react";
import { createAppointmentForCustomer } from "@/app/actions/appointments";
import { ActionNotice, fieldError, objectFromForm, useActionRunner } from "@/components/forms/action-runner";
import { Button, Card, Field, Input, Select } from "@/components/ui";
import { useAvailableSlots } from "@/components/booking/useAvailableSlots";
import { BUSINESS } from "@/lib/business";
import { APPOINTMENT_SERVICE } from "@/lib/status-display";

type Customer = { id: string; label: string; email: string | null };

export function NewAppointmentForm({ customers, defaultDate }: { customers: Customer[]; defaultDate: string }) {
  const [customerId, setCustomerId] = useState("");
  const [email, setEmail] = useState("");
  const [service, setService] = useState("TAX_FILING");
  const [date, setDate] = useState(defaultDate);
  const { pending, result, run } = useActionRunner(createAppointmentForCustomer);
  const { slots, isLoading } = useAvailableSlots(date, service);

  function chooseCustomer(id: string) {
    setCustomerId(id);
    setEmail(customers.find((customer) => customer.id === id)?.email ?? "");
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = objectFromForm(form);
    run(
      {
        customerId: values.customerId ?? "",
        email: values.email ?? "",
        service: values.service ?? "",
        date,
        time: values.time ?? "",
        language: values.language ?? "",
        notes: values.notes ?? "",
        smsOptIn: values.smsOptIn === "on",
      },
      () => {
        form.reset();
        setCustomerId("");
        setEmail("");
      },
    );
  }

  return (
    <Card>
      <h2 className="mb-4 text-xl font-bold text-ink">Create an appointment</h2>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <ActionNotice result={result} />
        </div>
        <Field id="new-customer" label="Customer" required error={fieldError(result, "customerId")}>
          <Select id="new-customer" name="customerId" required value={customerId} onChange={(e) => chooseCustomer(e.target.value)}>
            <option value="" disabled>Choose a customer</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </Select>
        </Field>
        <Field id="new-email" label="Email" required error={fieldError(result, "email")} hint="The confirmation is sent here.">
          <Input id="new-email" name="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />
        </Field>
        <Field id="new-service" label="Service" required error={fieldError(result, "service")}>
          <Select id="new-service" name="service" required value={service} onChange={(e) => setService(e.target.value)}>
            {Object.entries(APPOINTMENT_SERVICE).map(([value, { label }]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </Field>
        <Field id="new-date" label="Date" required error={fieldError(result, "date")}>
          <Input id="new-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field id="new-time" label="Time" required error={fieldError(result, "time")} hint={isLoading ? "Checking available times…" : slots.length === 0 ? "No open times that day" : "New York time"}>
          <Select id="new-time" name="time" required defaultValue="" key={`${date}-${service}`} disabled={isLoading || slots.length === 0}>
            <option value="" disabled>Choose a time</option>
            {slots.map((s) => (
              <option key={s.time} value={s.time}>{s.label}</option>
            ))}
          </Select>
        </Field>
        <Field id="new-language" label="Language" required error={fieldError(result, "language")}>
          <Select id="new-language" name="language" required defaultValue={BUSINESS.languages[0]}>
            {BUSINESS.languages.map((l) => (
              <option key={l} value={l}>{l}</option>
            ))}
          </Select>
        </Field>
        <Field id="new-notes" label="Notes (optional)" error={fieldError(result, "notes")}>
          <Input id="new-notes" name="notes" maxLength={500} />
        </Field>
        <label className="flex items-start gap-2 text-sm text-ink sm:col-span-2">
          <input type="checkbox" name="smsOptIn" className="mt-0.5 size-5 shrink-0 accent-navy" />
          <span>
            The customer agreed to appointment texts at the phone on file. Message and data rates may apply. Reply STOP to opt out.
          </span>
        </label>
        <div className="sm:col-span-2">
          <Button type="submit" disabled={pending}>{pending ? "Creating…" : "Create appointment"}</Button>
        </div>
      </form>
    </Card>
  );
}
