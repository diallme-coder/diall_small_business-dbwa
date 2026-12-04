import "server-only";
import { isTrackedName } from "./analytics";
import { todayISO } from "./business-time";
import { db } from "./db";
import { isUniqueViolation } from "./prisma-errors";

/** One console line per lost count, with the day and the fixed event name (never a value a visitor typed). */
function reportFailure(day: string, name: string, error: unknown): void {
  console.error("Analytics: could not count", day, name, error instanceof Error ? error.message : error);
}

/**
 * Adds one to the counter for that name and today's New York date, and says whether it was written.
 *
 * This never throws: a page or a form must not fail because a number could not be recorded. It does not
 * swallow the failure either — the API answers 503 on false, so a lost count shows up instead of looking
 * like a successful 204. That includes the retry after a duplicate-row race: a second failure is logged,
 * because that is exactly how a day's totals would otherwise drift down unnoticed.
 */
export async function recordAnalytics(name: string): Promise<boolean> {
  // The API rejects any other name before calling this; there is nothing to write and nothing lost.
  if (!isTrackedName(name)) return true;
  const day = todayISO();
  try {
    await db.analyticsCounter.upsert({
      where: { day_name: { day, name } },
      create: { day, name, count: 1 },
      update: { count: { increment: 1 } },
    });
    return true;
  } catch (error) {
    if (!isUniqueViolation(error)) {
      reportFailure(day, name, error);
      return false;
    }
    // Two requests created the row at the same moment; the second adds to the row the first made.
    try {
      await db.analyticsCounter.update({ where: { day_name: { day, name } }, data: { count: { increment: 1 } } });
      return true;
    } catch (retryError) {
      reportFailure(day, name, retryError);
      return false;
    }
  }
}
