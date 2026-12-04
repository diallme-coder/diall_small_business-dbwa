import type { Metadata } from "next";
import { EmptyState, PageHeader, TableWrap } from "@/components/ui";
import { StatCard } from "@/components/shell/StatCard";
import {
  ANALYTICS_RECENT_DAYS,
  ANALYTICS_REPORT_DAYS,
  promotionComparisonQueryRange,
  promotionComparisonRange,
  promotionComparisonWindows,
  summarizeCounters,
  summarizePromotionComparisons,
  type CounterRow,
} from "@/lib/analytics";
import { requirePermission } from "@/lib/auth";
import { getBusiness } from "@/lib/business-settings";
import { addDaysISO, formatBusinessDateISO, todayISO } from "@/lib/business-time";
import { db } from "@/lib/db";
import { ButtonTapsView } from "./ButtonTapsView";
import { FunnelView } from "./FunnelView";
import { PromotionComparisonView } from "./PromotionComparisonView";

export const metadata: Metadata = { title: "Site analytics" };
export const dynamic = "force-dynamic";

export default async function AdminAnalyticsPage() {
  await requirePermission("analytics.view");

  const today = todayISO();
  const from = addDaysISO(today, -(ANALYTICS_REPORT_DAYS - 1));
  const business = await getBusiness();
  const promotionWindows = promotionComparisonWindows(business.promotions);
  const promotionRange = promotionComparisonRange(promotionWindows);
  const promotionQuery = promotionComparisonQueryRange(promotionRange, today);
  const skippedPromotions = business.promotions.length - promotionWindows.length;
  const [rows, promotionRows] = await Promise.all([
    db.analyticsCounter.findMany({
      where: { day: { gte: from, lte: today } },
      select: { day: true, name: true, count: true },
      orderBy: { day: "desc" },
    }),
    promotionQuery
      ? db.analyticsCounter.findMany({
          where: { day: { gte: promotionQuery.from, lte: promotionQuery.to } },
          select: { day: true, name: true, count: true },
          orderBy: { day: "asc" },
        })
      : Promise.resolve([] as CounterRow[]),
  ]);
  const summary = summarizeCounters(rows);
  const promotionComparisons = summarizePromotionComparisons(promotionRows, promotionWindows, today);
  const actionCounts = summary.funnels.flatMap((funnel) => funnel.actions);
  const countOf = (name: string) => actionCounts.find((action) => action.name === name)?.count ?? 0;
  const views = summary.pages.reduce((sum, page) => sum + page.count, 0);
  const number = (value: number) => value.toLocaleString("en-US");

  return (
    <div className="space-y-8">
      <PageHeader
        title="Site analytics"
        description={`Totals for the last ${ANALYTICS_REPORT_DAYS} days, counted on our own server. Promotion windows compare seven days before and after each dated promotion. No cookies, no visitor identifiers, and nothing typed into a form is stored.`}
      />

      <section className="space-y-3">
        <h2 className="text-xl font-bold text-ink">Promotion windows</h2>
        <p className="text-sm text-ink-muted">
          Page views and completions for seven days before, the whole promotion, and seven days after. Totals sit above
          a daily average, so a longer promotion is not mistaken for a bigger one. A partially elapsed window averages
          only the days that have happened so far.
        </p>
        <PromotionComparisonView comparisons={promotionComparisons} skippedPromotions={skippedPromotions} />
      </section>

      {summary.total === 0 ? (
        <EmptyState title={`No counts in the last ${ANALYTICS_REPORT_DAYS} days yet`}>
          Counts appear here as soon as the site is used. If this stays empty after a day of visits, check that the database migration for this
          release has run.
        </EmptyState>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatCard label="Page views" value={number(views)} />
            <StatCard label="Booking requests" value={number(countOf("booking.submitted"))} />
            <StatCard label="Quote requests" value={number(countOf("quote.requested"))} />
            <StatCard label="Tracking lookups" value={number(countOf("tracking.lookup"))} />
            <StatCard label="Refund estimates" value={number(countOf("refund.calculated"))} />
          </div>

          <section className="space-y-3">
            <h2 className="text-xl font-bold text-ink">Page views</h2>
            <TableWrap>
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Views per public page in the last {ANALYTICS_REPORT_DAYS} days</caption>
                <thead className="bg-mist text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-semibold">Page</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Path</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Views</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {summary.pages.map((page) => (
                    <tr key={page.path}>
                      <td className="px-4 py-3 font-semibold text-ink">{page.label}</td>
                      <td className="px-4 py-3 font-mono text-ink-muted">{page.path}</td>
                      <td className="px-4 py-3">{number(page.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-bold text-ink">Funnels</h2>
            <p className="text-sm text-ink-muted">
              Each step appears once, with conversion rates and the fixed reasons attempts stopped.
            </p>
            <FunnelView funnels={summary.funnels} />
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-bold text-ink">Button taps</h2>
            <p className="text-sm text-ink-muted">Entry points that are not part of any funnel, so they are counted here and not as a funnel step.</p>
            <ButtonTapsView taps={summary.buttonTaps} />
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-bold text-ink">Recent days</h2>
            <TableWrap>
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Daily totals for the last {ANALYTICS_RECENT_DAYS} days with counts</caption>
                <thead className="bg-mist text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-semibold">Day</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Page views</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Events</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {summary.days.slice(0, ANALYTICS_RECENT_DAYS).map((day) => (
                    <tr key={day.day}>
                      <td className="px-4 py-3 font-semibold text-ink">{formatBusinessDateISO(day.day)}</td>
                      <td className="px-4 py-3">{number(day.views)}</td>
                      <td className="px-4 py-3">{number(day.events)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </section>
        </>
      )}
    </div>
  );
}
