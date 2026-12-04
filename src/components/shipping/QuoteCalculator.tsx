"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { ShipmentDirection } from "@prisma/client";
import { requestQuote } from "@/app/actions/quotes";
import { Button, Card, Field, Input, Notice, Textarea } from "@/components/ui";
import { Honeypot } from "@/components/forms/Honeypot";
import { ActionNotice, fieldError, objectFromForm, useActionRunner } from "@/components/forms/action-runner";
import type { ShippingRates } from "@/lib/business-profile";
import { DISCLAIMERS } from "@/lib/disclaimers";
import { trackEvent } from "@/lib/analytics-client";
import { useFunnelStart } from "@/components/analytics/useFunnelStart";
import { formatCents } from "@/lib/money";
import { DIRECTION_LABEL, DIRECTIONS, MAX_WEIGHT_LB, rateSummary, shippingPriceCents } from "@/lib/niger-shipping";

type Props = {
  rates: ShippingRates;
  /** Where each direction's package is dropped off and picked up. */
  offices: { us: string; niger: string };
};

export function QuoteCalculator({ rates, offices }: Props) {
  const id = useId();
  const [direction, setDirection] = useState<ShipmentDirection>("US_TO_NIGER");
  const [weightLb, setWeightLb] = useState("");
  const { pending, result, run } = useActionRunner(requestQuote);
  const { countStarted, resetStarted } = useFunnelStart("quote.started");
  const priceShown = useRef(false);
  const invalidWeightCounted = useRef<string | null>(null);
  const failedResult = useRef<typeof result>(null);

  const weight = Number(weightLb);
  const price = weightLb ? shippingPriceCents(direction, weight, rates) : null;
  const rate = rateSummary(direction, rates);
  const [dropOff, pickup] = direction === "US_TO_NIGER" ? [offices.us, offices.niger] : [offices.niger, offices.us];
  const minimumApplies = price !== null && price === rate.minimumCents && Math.ceil(weight * rate.perLbCents) < rate.minimumCents;

  // One price-shown step per quote session, as soon as a real price is on screen.
  useEffect(() => {
    if (price === null || priceShown.current) return;
    priceShown.current = true;
    countStarted();
    trackEvent("quote.calculated");
  }, [price, countStarted]);

  /** One invalid-weight event per weight tried, whether the visitor leaves the field or submits it. */
  function countInvalidWeight() {
    if (!weightLb || price !== null || invalidWeightCounted.current === weightLb) return;
    invalidWeightCounted.current = weightLb;
    trackEvent("quote.invalid_weight");
  }

  // A failed request with field errors is invalid input, not a sent request. A weight-only error is
  // the price-step reason; other field errors are invalid request details. The ref keeps one event per
  // result when React runs effects twice in development.
  useEffect(() => {
    if (!result || result.ok || !result.fieldErrors || Object.keys(result.fieldErrors).length === 0) return;
    if (failedResult.current === result) return;
    failedResult.current = result;
    if (result.fieldErrors.weightLb) countInvalidWeight();
    if (Object.keys(result.fieldErrors).some((field) => field !== "weightLb")) trackEvent("quote.invalid");
  }, [result]);

  function onRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    countStarted();
    const form = event.currentTarget;
    // A sent request is a step only when the server accepts it; failed validation is not counted.
    run({ ...objectFromForm(form), direction, weightLb }, () => {
      trackEvent("quote.requested");
      form.reset();
      setWeightLb("");
      priceShown.current = false;
      invalidWeightCounted.current = null;
      resetStarted();
    });
  }

  return (
    <div className="space-y-8" onFocusCapture={countStarted}>
      <Card className="space-y-5">
        <h2 className="text-xl font-bold text-ink">Your package</h2>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-ink">Where is it going?</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {DIRECTIONS.map((d) => {
              const r = rateSummary(d, rates);
              const checked = d === direction;
              return (
                <label
                  key={d}
                  className={`flex cursor-pointer flex-col rounded-xl border-2 p-4 transition ${checked ? "border-navy bg-navy/5" : "border-slate-200 hover:border-slate-300"}`}
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={`${id}-direction`}
                      value={d}
                      checked={checked}
                      onChange={() => setDirection(d)}
                      className="h-4 w-4 accent-navy"
                    />
                    <span className="font-bold text-ink">{DIRECTION_LABEL[d]}</span>
                  </span>
                  <span className="mt-1 pl-6 text-sm text-ink-muted">
                    {formatCents(r.perLbCents)} per lb · minimum {formatCents(r.minimumCents)}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="max-w-xs">
          <Field id={`${id}-weight`} label="Weight (lb)" hint={`Up to ${MAX_WEIGHT_LB} lb per package.`} required error={fieldError(result, "weightLb")}>
            <Input
              id={`${id}-weight`}
              value={weightLb}
              onChange={(e) => setWeightLb(e.target.value)}
              onBlur={countInvalidWeight}
              inputMode="decimal"
              placeholder="e.g. 12"
            />
          </Field>
        </div>
      </Card>

      <section aria-labelledby={`${id}-price`} aria-live="polite" className="space-y-4">
        <h2 id={`${id}-price`} className="text-xl font-bold text-ink">
          Your price
        </h2>
        <Card className="space-y-3">
          {price !== null ? (
            <>
              <p className="text-4xl font-bold text-navy">{formatCents(price)}</p>
              <p className="text-ink-muted">
                {weight} lb × {formatCents(rate.perLbCents)} per lb{minimumApplies ? ` is below the ${formatCents(rate.minimumCents)} minimum, so the minimum applies` : ""}.
              </p>
            </>
          ) : (
            <p className="text-ink-muted">{weightLb ? `Enter a weight between 0 and ${MAX_WEIGHT_LB} lb.` : "Enter the weight to see your price."}</p>
          )}
          <dl className="grid gap-3 border-t border-slate-100 pt-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="font-semibold text-ink">Drop off at</dt>
              <dd className="text-ink-muted">{dropOff}</dd>
            </div>
            <div>
              <dt className="font-semibold text-ink">Recipient picks up at</dt>
              <dd className="text-ink-muted">{pickup}</dd>
            </div>
          </dl>
        </Card>
        <Notice tone="warning">{DISCLAIMERS.shippingEstimate}</Notice>
      </section>

      <section id="request" aria-labelledby={`${id}-request`} className="scroll-mt-24">
        <Card>
          <h2 id={`${id}-request`} className="text-xl font-bold text-ink">
            Ask us to confirm
          </h2>
          <p className="mt-1 text-ink-muted">Send us the details and our office will reply with a firm price. Please do not include card, bank, Social Security or ITIN numbers.</p>
          <form onSubmit={onRequest} noValidate className="relative mt-4 space-y-4">
            <Honeypot />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id={`${id}-name`} label="Name" required error={fieldError(result, "name")}>
                <Input id={`${id}-name`} name="name" autoComplete="name" maxLength={100} required />
              </Field>
              <Field id={`${id}-email`} label="Email" required error={fieldError(result, "email")}>
                <Input id={`${id}-email`} name="email" type="email" autoComplete="email" maxLength={200} required />
              </Field>
              <Field id={`${id}-phone`} label="Phone (optional)" error={fieldError(result, "phone")}>
                <Input id={`${id}-phone`} name="phone" type="tel" autoComplete="tel" maxLength={30} />
              </Field>
            </div>
            <Field id={`${id}-contents`} label="What are you sending? (optional)" hint="For example: clothes, documents, phone accessories." error={fieldError(result, "contents")}>
              <Textarea id={`${id}-contents`} name="contents" rows={2} maxLength={300} />
            </Field>
            {fieldError(result, "direction") ? (
              <p role="alert" className="text-sm font-medium text-red-700">
                {fieldError(result, "direction")}
              </p>
            ) : null}
            <ActionNotice result={result} />
            <Button type="submit" disabled={pending}>
              {pending ? "Sending…" : "Send my request"}
            </Button>
          </form>
        </Card>
      </section>
    </div>
  );
}
