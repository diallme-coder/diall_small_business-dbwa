import React from "react";
import { TableWrap } from "@/components/ui";
import { ANALYTICS_REPORT_DAYS, type AnalyticsSummary } from "@/lib/analytics";

const number = (value: number) => value.toLocaleString("en-US");

/**
 * The button-tap table: one row per fixed CTA, labelled with the surface it came from, plus one combined
 * row for older taps recorded before the surface was known. Pure, so the rows can be rendered in tests
 * without a database or an admin session.
 */
export function ButtonTapsView({ taps }: { taps: AnalyticsSummary["buttonTaps"] }) {
  return (
    <TableWrap>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Button taps in the last {ANALYTICS_REPORT_DAYS} days, with older taps combined</caption>
        <thead className="bg-mist text-ink-muted">
          <tr>
            <th scope="col" className="px-4 py-3 font-semibold">Button</th>
            <th scope="col" className="px-4 py-3 font-semibold">Taps</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {taps.map((event) => (
            <tr key={event.name}>
              <th scope="row" className="px-4 py-3 font-semibold text-ink">{event.label}</th>
              <td className="px-4 py-3">{number(event.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}
