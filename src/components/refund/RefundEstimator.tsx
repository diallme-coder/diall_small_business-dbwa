"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ButtonLink, Button, Card, Field, Input, Notice, Select } from "@/components/ui";
import { trackEvent } from "@/lib/analytics-client";
import { useFunnelStart } from "@/components/analytics/useFunnelStart";
import { DISCLAIMERS } from "@/lib/disclaimers";
import { formatCents, parseDollarsToCents } from "@/lib/money";
import {
  estimateRefund,
  FILING_STATUS_LABELS,
  MAX_CHILDREN,
  TAX_FIGURES,
  type FilingStatus,
  type RefundEstimate,
} from "@/lib/refund-estimator";

type FieldErrors = Partial<Record<"income" | "withholding" | "dependents", string>>;
type Parsed = { ok: true; estimate: RefundEstimate } | { ok: false; errors: FieldErrors };

const MAX_AMOUNT_CENTS = 1_000_000_000; // $10 million keeps the arithmetic well inside safe integers.

function parseAmount(raw: string, label: string): { cents: number } | { error: string } {
  const cents = parseDollarsToCents(raw);
  if (cents === null) return { error: `Enter ${label} as a dollar amount, like 42000.` };
  if (cents > MAX_AMOUNT_CENTS) return { error: "That amount is too large for this estimator." };
  return { cents };
}

function parseDependents(raw: string): { count: number } | { error: string } {
  const count = raw.trim() === "" ? 0 : Number(raw);
  if (!Number.isInteger(count) || count < 0 || count > MAX_CHILDREN) {
    return { error: `Enter a whole number from 0 to ${MAX_CHILDREN}.` };
  }
  return { count };
}

function compute(form: FormData): Parsed {
  const income = parseAmount(String(form.get("income") ?? ""), "your income");
  const withholding = parseAmount(String(form.get("withholding") ?? "0") || "0", "the tax withheld");
  const dependents = parseDependents(String(form.get("dependents") ?? ""));
  const errors: FieldErrors = {
    ...("error" in income && { income: income.error }),
    ...("error" in withholding && { withholding: withholding.error }),
    ...("error" in dependents && { dependents: dependents.error }),
  };
  if ("error" in income || "error" in withholding || "error" in dependents) return { ok: false, errors };
  return {
    ok: true,
    estimate: estimateRefund({
      filingStatus: String(form.get("filingStatus")) as FilingStatus,
      wagesCents: income.cents,
      withheldCents: withholding.cents,
      children: dependents.count,
    }),
  };
}

export function RefundEstimator() {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [estimate, setEstimate] = useState<RefundEstimate | null>(null);
  const { countStarted } = useFunnelStart("refund.started");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    countStarted();
    const result = compute(new FormData(event.currentTarget));
    if (result.ok) trackEvent("refund.calculated");
    else trackEvent("refund.invalid");
    setErrors(result.ok ? {} : result.errors);
    setEstimate(result.ok ? result.estimate : null);
  }

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <form onSubmit={submit} onFocusCapture={countStarted} noValidate className="space-y-5">
        <Field id="filingStatus" label="Filing status" required>
          <Select id="filingStatus" name="filingStatus" defaultValue="SINGLE">
            {Object.entries(FILING_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </Field>
        <Field id="income" label="Income (wages, before tax)" required error={errors.income} hint="Total from box 1 of your W-2 forms, in dollars.">
          <Input id="income" name="income" inputMode="decimal" autoComplete="off" placeholder="42000" aria-invalid={errors.income ? true : undefined} aria-describedby={errors.income ? "income-error" : "income-hint"} />
        </Field>
        <Field id="withholding" label="Federal tax withheld" error={errors.withholding} hint="From box 2 of your W-2 forms, in dollars.">
          <Input id="withholding" name="withholding" inputMode="decimal" autoComplete="off" placeholder="4200" aria-invalid={errors.withholding ? true : undefined} aria-describedby={errors.withholding ? "withholding-error" : "withholding-hint"} />
        </Field>
        <Field id="dependents" label="Number of dependents (children under 17)" error={errors.dependents} hint="Only children under 17 at the end of the year who have a Social Security number.">
          <Input id="dependents" name="dependents" inputMode="numeric" autoComplete="off" defaultValue="0" aria-invalid={errors.dependents ? true : undefined} aria-describedby={errors.dependents ? "dependents-error" : "dependents-hint"} />
        </Field>
        <Button type="submit" size="lg">Estimate my refund</Button>
      </form>

      <div aria-live="polite">
        {estimate ? <Result estimate={estimate} /> : <Placeholder />}
      </div>
    </div>
  );
}

function Placeholder() {
  return (
    <Card className="bg-mist">
      <p className="text-ink-muted">
        Fill in the form to see an estimate for tax year {TAX_FIGURES.taxYear} federal returns. Nothing you type here is saved or sent.
      </p>
    </Card>
  );
}

function Result({ estimate }: { estimate: RefundEstimate }) {
  const isRefund = estimate.balanceCents >= 0;
  return (
    <div className="space-y-4">
      <Card className={isRefund ? "border-green-700" : "border-amber-600"}>
        <p className="text-sm font-semibold uppercase tracking-wide text-ink-muted">
          {isRefund ? "Estimated federal refund" : "Estimated amount you may owe"}
        </p>
        <p className="mt-1 text-5xl font-bold text-ink">{formatCents(Math.abs(estimate.balanceCents))}</p>
        <p className="mt-2 text-sm text-ink-muted">For tax year {TAX_FIGURES.taxYear}, federal only.</p>
      </Card>

      <Card>
        <h2 className="mb-3 text-lg font-bold text-ink">How we got there</h2>
        <dl className="divide-y divide-line text-sm">
          <Step label="Standard deduction" value={`− ${formatCents(estimate.standardDeductionCents)}`} />
          <Step label="Taxable income" value={formatCents(estimate.taxableIncomeCents)} />
          <Step label="Tax before credits" value={formatCents(estimate.taxBeforeCreditsCents)} />
          <Step label="Child Tax Credit used against tax" value={`− ${formatCents(estimate.creditAppliedToTaxCents)}`} />
          <Step label="Tax after credits" value={formatCents(estimate.taxAfterCreditsCents)} />
          <Step label="Refundable Child Tax Credit" value={`+ ${formatCents(estimate.refundableCreditCents)}`} />
          <Step label="Federal tax withheld" value={`+ ${formatCents(estimate.withheldCents)}`} />
        </dl>
      </Card>

      <Notice tone="warning">
        Not included: Earned Income Tax Credit, New York State and city tax, self-employment tax, and other credits or deductions.
        For an exact figure, book an appointment.
      </Notice>
      <p className="text-sm text-ink-muted">{DISCLAIMERS.refundEstimate}</p>
      <ButtonLink href="/book">Book an appointment</ButtonLink>
      <p className="text-sm">
        <Link href="/faq#bring" className="font-semibold text-navy underline">What to bring to your appointment</Link>
      </p>
    </div>
  );
}

function Step({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="font-semibold text-ink">{value}</dd>
    </div>
  );
}
