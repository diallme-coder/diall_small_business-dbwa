"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { bookAppointment, type BookingConfirmation } from "@/app/actions/appointments";
import { Button, ButtonLink, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { ActionNotice, fieldError, useActionRunner } from "@/components/forms/action-runner";
import { Honeypot } from "@/components/forms/Honeypot";
import { bookableSlots, bookingWindow, nextOpenDate, type ScheduleContext } from "@/lib/appointments";
import { BUSINESS, type BookableService } from "@/lib/business";
import { formatBusinessDateISO, formatBusinessDateTime } from "@/lib/business-time";
import { APPOINTMENT_SERVICE } from "@/lib/status-display";
import { trackEvent } from "@/lib/analytics-client";
import { useFunnelStart } from "@/components/analytics/useFunnelStart";
import { useAvailableSlots } from "./useAvailableSlots";

type BookingFormProps = {
  hoursText: string;
  phone: string;
  phoneE164: string;
  services: ReadonlyArray<BookableService>;
  /** Opening hours and the days the office is closed, so a closed day can be skipped before asking the server. */
  schedule: ScheduleContext;
};

export function BookingForm({ hoursText, phone, phoneE164, services, schedule }: BookingFormProps) {
  const [now] = useState(() => new Date());
  const [bookable] = useState(() => bookingWindow(now));
  const [service, setService] = useState<BookableService | "">("");
  const [date, setDate] = useState("");
  const [skippedDate, setSkippedDate] = useState<string | null>(null);
  const { pending, result, run } = useActionRunner(bookAppointment);
  const { slots, error: slotsError, isLoading } = useAvailableSlots(date, service);
  const { countStarted } = useFunnelStart("booking.started");

  const errorOf = (id: string) => fieldError(result, id);
  const fieldProps = (id: string) => ({
    id,
    name: id,
    "aria-invalid": errorOf(id) ? true : undefined,
    "aria-describedby": errorOf(id) ? `${id}-error` : undefined,
  });

  /**
   * Sets the day, moving past the ones the office is closed on (holidays, closed weekdays, a day whose
   * times have all passed) to the next day that has times, so the visitor is never left on a dead end.
   */
  function chooseDate(value: string, forService: BookableService | "") {
    setSkippedDate(null);
    setDate(value);
    if (value === "" || forService === "") return;
    if (bookableSlots(value, now, schedule, forService).length > 0) return;
    const next = nextOpenDate(value, now, schedule, forService);
    if (next === null || next === value) return;
    setSkippedDate(value);
    setDate(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    countStarted();
    const form = event.currentTarget;
    // Count the completed step only after the server accepts the appointment, never a failed attempt.
    run(new FormData(form), () => trackEvent("booking.submitted"));
  }

  const noTimes = date !== "" && service !== "" && !isLoading && !slotsError && slots.length === 0;
  const noSlotsCounted = useRef<string | null>(null);
  const failedResult = useRef<typeof result>(null);

  /** One no-times reason per date and service, whether it came from the slots fetch or the server. */
  function countNoSlots(key: string) {
    if (noSlotsCounted.current === key) return;
    noSlotsCounted.current = key;
    trackEvent("booking.no_slots");
  }

  // A date with no open times is a stopping reason before the form is submitted.
  useEffect(() => {
    if (noTimes) countNoSlots(`${date}|${service}`);
  }, [noTimes, date, service]);

  // A stable server code separates an unavailable time from ordinary invalid input. The ref keeps
  // one event per result; a missing time has no code and is invalid details, not no open times.
  useEffect(() => {
    if (!result || result.ok || !result.fieldErrors || failedResult.current === result) return;
    failedResult.current = result;
    if (result.code === "no_slots") {
      countNoSlots(`${date}|${service}`);
      return;
    }
    if (Object.keys(result.fieldErrors).length > 0) trackEvent("booking.invalid");
  }, [result, date, service]);

  if (result?.ok) {
    return <Confirmation confirmation={result.data as BookingConfirmation} phone={phone} phoneE164={phoneE164} />;
  }

  return (
    <form onSubmit={submit} onFocusCapture={countStarted} noValidate className="space-y-5">
      <ActionNotice result={result} />

      <Field id="service" label="Service" required error={errorOf("service")}>
        <Select
          {...fieldProps("service")}
          required
          value={service}
          onChange={(e) => {
            const next = e.target.value as BookableService | "";
            if (next) trackEvent("booking.service_selected");
            setService(next);
            chooseDate(date, next);
          }}
        >
          <option value="" disabled>Choose a service</option>
          {services.map((value) => (
            <option key={value} value={value}>{APPOINTMENT_SERVICE[value].label}</option>
          ))}
        </Select>
      </Field>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="name" label="Name" required error={errorOf("name")} hint="First and last name">
          <Input {...fieldProps("name")} required autoComplete="name" maxLength={120} />
        </Field>
        <Field
          id="phone"
          label="Phone"
          required
          error={errorOf("phone")}
          hint="With area code."
        >
          <Input {...fieldProps("phone")} required type="tel" inputMode="tel" autoComplete="tel" maxLength={30} />
        </Field>
      </div>

      <label className="flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" name="smsOptIn" className="mt-0.5 size-5 shrink-0 accent-navy" />
        <span>
          Text me appointment confirmations and reminders at this number. Message and data rates may apply. Reply STOP to opt out.
        </span>
      </label>

      <Field id="email" label="Email" required error={errorOf("email")}>
        <Input {...fieldProps("email")} required type="email" autoComplete="email" maxLength={200} />
      </Field>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="date" label="Appointment Date" required error={errorOf("date")} hint={`${hoursText}. Up to 60 days ahead.`}>
          <Input
            {...fieldProps("date")}
            required
            type="date"
            min={bookable.min}
            max={bookable.max}
            value={date}
            onChange={(e) => chooseDate(e.target.value, service)}
          />
          {skippedDate && (
            <p role="status" className="text-sm text-ink-muted">
              We are closed on {formatBusinessDateISO(skippedDate)}, so this is the next day with times: {formatBusinessDateISO(date)}.
            </p>
          )}
        </Field>
        <Field
          id="time"
          label="Preferred Time"
          required
          error={errorOf("time") ?? slotsError ?? (noTimes ? "No times are open that day. Please choose another date." : undefined)}
          hint={date && service ? (isLoading ? "Checking available times…" : "New York time") : "Choose a service and date first"}
        >
          <Select
            {...fieldProps("time")}
            required
            defaultValue=""
            disabled={!date || !service || isLoading || slots.length === 0}
            key={`${date}-${service}`}
            onChange={() => trackEvent("booking.time_selected")}
          >
            <option value="" disabled>Choose a time</option>
            {slots.map((slot) => (
              <option key={slot.time} value={slot.time}>{slot.label}</option>
            ))}
          </Select>
        </Field>
      </div>

      <Field id="language" label="Preferred language" required error={errorOf("language")}>
        <Select {...fieldProps("language")} required defaultValue={BUSINESS.languages[0]}>
          {BUSINESS.languages.map((language) => (
            <option key={language} value={language}>{language}</option>
          ))}
        </Select>
      </Field>

      <Field
        id="notes"
        label="Notes (optional)"
        error={errorOf("notes")}
        hint="Up to 500 characters. Never type Social Security, ITIN, bank or card numbers here."
      >
        <Textarea {...fieldProps("notes")} rows={3} maxLength={500} />
      </Field>

      <Honeypot />

      <Button type="submit" size="lg" disabled={pending} className="w-full sm:w-auto">
        {pending ? "Requesting…" : "Request appointment"}
      </Button>
    </form>
  );
}

function Confirmation({ confirmation, phone, phoneE164 }: { confirmation: BookingConfirmation; phone: string; phoneE164: string }) {
  return (
    <Card className="space-y-4" role="status">
      <h2 className="text-2xl font-bold text-ink">Appointment requested</h2>
      <p className="text-lg text-ink">
        {APPOINTMENT_SERVICE[confirmation.service].label} on{" "}
        <strong>{formatBusinessDateTime(new Date(confirmation.startsAtISO))}</strong> (New York time)
      </p>
      <p className="text-ink-muted">
        We will call you to confirm. Until then, your time is held but not final. Need to change it? Call{" "}
        <a className="font-semibold text-navy underline" href={`tel:${phoneE164}`}>{phone}</a>.
      </p>
      <p>
        <Link href="/faq#bring" className="font-semibold text-navy underline">What to bring to your appointment</Link>
      </p>
      <ButtonLink href="/" variant="secondary">Back to home</ButtonLink>
    </Card>
  );
}
