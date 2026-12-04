import { TableWrap } from "@/components/ui";
import {
  hasPromotionComparisonCounts,
  PROMOTION_COMPARISON_DAYS,
  PROMOTION_COMPLETIONS,
  type PromotionComparison,
  type PromotionPeriod,
  type PromotionPeriodSummary,
  type PromotionStatus,
} from "@/lib/analytics";
import { formatBusinessDateISO } from "@/lib/business-time";

const PERIODS: ReadonlyArray<{ key: PromotionPeriod; label: string }> = [
  { key: "before", label: `${PROMOTION_COMPARISON_DAYS} days before` },
  { key: "during", label: "During promotion" },
  { key: "after", label: `${PROMOTION_COMPARISON_DAYS} days after` },
];

const number = (value: number) => value.toLocaleString("en-US");
const average = (value: number, days: number) => {
  if (days === 0 || value === 0) return "0";
  const perDay = value / days;
  // A real but tiny average should not look like no activity at all.
  return perDay < 0.05 ? "<0.1" : perDay.toLocaleString("en-US", { maximumFractionDigits: 1 });
};

const dateRange = (from: string, to: string) => `${formatBusinessDateISO(from)} – ${formatBusinessDateISO(to)}`;
const dayCount = (days: number) => (days === 1 ? "1 day" : `${days} days`);
const PROMOTION_STATUS_LABEL: Record<PromotionStatus, string> = {
  upcoming: "Upcoming",
  running: "Running",
  ended: "Ended",
};

const periodDetail = (period: PromotionPeriodSummary) => {
  if (period.status === "not-started") return "Not started";
  if (period.status === "in-progress") return `${period.observedDays} of ${dayCount(period.days)} so far`;
  return dayCount(period.days);
};

function CountCell({ count, period }: { count: number; period: PromotionPeriodSummary }) {
  if (period.status === "not-started") {
    return (
      <>
        <span className="font-semibold text-ink-muted">—</span>
        <span className="mt-0.5 block text-xs text-ink-muted">Not started</span>
      </>
    );
  }
  return (
    <>
      <span className="font-semibold tabular-nums">{number(count)}</span>
      <span className="mt-0.5 block text-xs text-ink-muted">
        {average(count, period.observedDays)} per day{period.status === "in-progress" ? " so far" : ""}
      </span>
    </>
  );
}

/**
 * One table per dated promotion: page views and the final action of each funnel, side by side for
 * equal seven-day look-arounds before and after and for the promotion itself. The promotion can run
 * any number of days, so each count also shows its daily average.
 */
export function PromotionComparisonView({
  comparisons,
  skippedPromotions = 0,
}: {
  comparisons: ReadonlyArray<PromotionComparison>;
  /** Promotions without a usable pair of dates; they are named here rather than silently disappearing. */
  skippedPromotions?: number;
}) {
  const skippedLabel =
    skippedPromotions === 1 ? "One promotion is" : `${skippedPromotions} promotions are`;
  if (comparisons.length === 0) {
    return (
      <p className="text-sm text-ink-muted">
        No promotion has both a first and last day yet. Add both dates to a promotion in Business settings to compare
        its window.
        {skippedPromotions > 0 ? ` ${skippedLabel} waiting for both dates, with the end on or after the start.` : ""}
      </p>
    );
  }

  const hasCounts = hasPromotionComparisonCounts(comparisons);

  return (
    <div className="space-y-6">
      {comparisons.map((comparison) => (
        <div key={comparison.key} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-bold text-ink">{comparison.title}</h3>
              <span className="rounded-full bg-mist px-2.5 py-1 text-xs font-semibold text-ink-muted">
                {PROMOTION_STATUS_LABEL[comparison.status]}
              </span>
            </div>
            <p className="text-sm text-ink-muted">
              Promotion window: {dateRange(comparison.startsOn, comparison.endsOn)}
            </p>
          </div>
          <TableWrap>
            <table className="w-full min-w-[44rem] text-left text-sm">
              <caption className="sr-only">
                Page views and completions before, during and after the {comparison.title} promotion
              </caption>
              <thead className="bg-mist text-ink-muted">
                <tr>
                  <th scope="col" className="px-4 py-3 font-semibold">Measure</th>
                  {PERIODS.map(({ key, label }) => (
                    <th key={key} scope="col" className="px-4 py-3 font-semibold">
                      <span className="block">{label}</span>
                      <span className="mt-1 block text-xs font-normal">
                        {dateRange(comparison.periods[key].from, comparison.periods[key].to)} ·{" "}
                        {periodDetail(comparison.periods[key])}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                <tr>
                  <th scope="row" className="px-4 py-3 font-semibold text-ink">Page views</th>
                  {PERIODS.map(({ key }) => (
                    <td key={key} className="px-4 py-3">
                      <CountCell count={comparison.periods[key].pageViews} period={comparison.periods[key]} />
                    </td>
                  ))}
                </tr>
                <tr className="bg-mist">
                  <th scope="rowgroup" colSpan={4} className="px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Pages
                  </th>
                </tr>
                {comparison.periods.before.pages.map((page, index) => (
                  <tr key={page.name}>
                    <th scope="row" className="px-4 py-3 pl-8 font-normal text-ink">{page.label}</th>
                    {PERIODS.map(({ key }) => (
                      <td key={key} className="px-4 py-3">
                        <CountCell count={comparison.periods[key].pages[index]!.count} period={comparison.periods[key]} />
                      </td>
                    ))}
                  </tr>
                ))}
                <tr className="bg-mist">
                  <th scope="rowgroup" colSpan={4} className="px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Completions
                  </th>
                </tr>
                {PROMOTION_COMPLETIONS.map((completion, index) => (
                  <tr key={completion.name}>
                    <th scope="row" className="px-4 py-3 font-normal text-ink">{completion.label}</th>
                    {PERIODS.map(({ key }) => (
                      <td key={key} className="px-4 py-3">
                        <CountCell
                          count={comparison.periods[key].completions[index]!.count}
                          period={comparison.periods[key]}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      ))}
      {skippedPromotions > 0 && (
        <p className="text-sm text-ink-muted">
          {skippedLabel} not compared because each needs a first and last day, with the end on or after the start. Add
          the missing dates in Business settings to include {skippedPromotions === 1 ? "it" : "them"}.
        </p>
      )}
      {!hasCounts && (
        <p className="text-sm text-ink-muted">No counts have been recorded in these promotion periods yet.</p>
      )}
    </div>
  );
}
