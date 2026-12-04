import React from "react";
import { TableWrap } from "@/components/ui";
import { ANALYTICS_REPORT_DAYS, formatRate, hasFunnelCounts, type FunnelEntryKind, type FunnelSummary } from "@/lib/analytics";

const entryNoun = (kind: FunnelEntryKind, count: number) => {
  const noun = kind === "form" ? "form start" : "page view";
  return count === 1 ? noun : `${noun}s`;
};

const number = (value: number) => value.toLocaleString("en-US");

/**
 * The funnel table: each step once, its rate, and the fixed reasons attempts stopped. Pure, so the
 * rates and the no-counts note can be rendered in tests without a database or an admin session.
 */
export function FunnelView({ funnels }: { funnels: ReadonlyArray<FunnelSummary> }) {
  if (!hasFunnelCounts(funnels)) {
    return <p className="text-sm text-ink-muted">No funnel entries, steps or failures have been counted in this period yet.</p>;
  }

  return (
    <>
      <TableWrap>
        <table className="w-full text-left text-sm">
          <caption className="sr-only">
            Counts, step-to-step conversion and failure reasons for every booking, quote, tracking and refund funnel in the last{" "}
            {ANALYTICS_REPORT_DAYS} days
          </caption>
          <thead className="bg-mist text-ink-muted">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">Step</th>
              <th scope="col" className="px-4 py-3 font-semibold">Count</th>
              <th scope="col" className="px-4 py-3 font-semibold">Rate</th>
            </tr>
          </thead>
          {funnels.map((funnel) => (
            <tbody key={funnel.key} className="divide-y divide-line">
              <tr className="bg-kraft-light">
                <th scope="rowgroup" colSpan={3} className="px-4 py-2 text-left font-semibold text-ink">
                  {funnel.label}
                  <span className="ml-2 font-normal text-ink-muted">
                    {number(funnel.entryCount)} {entryNoun(funnel.entryKind, funnel.entryCount)}
                  </span>
                </th>
              </tr>
              {funnel.actions.map((action, index) => (
                <tr key={action.name}>
                  <th scope="row" className="px-4 py-3 font-semibold text-ink">{action.label}</th>
                  <td className="px-4 py-3">{number(action.count)}</td>
                  <td className="px-4 py-3">
                    {formatRate(action.rate)}
                    {action.rate !== null && (
                      <span className="ml-1 text-xs text-ink-muted">
                        {index === 0 ? `of ${entryNoun(funnel.entryKind, funnel.entryCount)}` : "of previous step"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {funnel.failures.some((failure) => failure.count > 0) && (
                <>
                  <tr className="bg-mist">
                    <td colSpan={3} className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">
                      Why attempts stopped
                    </td>
                  </tr>
                  {funnel.failures.filter((failure) => failure.count > 0).map((failure) => (
                    <tr key={failure.name}>
                      <th scope="row" className="px-4 py-3 font-normal text-ink-muted">{failure.label}</th>
                      <td className="px-4 py-3">{number(failure.count)}</td>
                      <td className="px-4 py-3">
                        {formatRate(failure.ofEntry)}
                        {failure.ofEntry !== null && (
                          <span className="ml-1 text-xs text-ink-muted">
                            of {entryNoun(funnel.entryKind, funnel.entryCount)}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </>
              )}
            </tbody>
          ))}
        </table>
      </TableWrap>
      <p className="text-sm text-ink-muted">
        Counts are actions, not people, so someone who changes the service twice counts twice and a rate can pass 100%. A dash means there was
        nothing to compare with, so no rate is shown. Failure rows count attempts that stopped; they are not steps, and one attempt can fail
        while a later one completes.
      </p>
    </>
  );
}
