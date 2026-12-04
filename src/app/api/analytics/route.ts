import { isSameOriginRequest, isTrackedName, trackingRefused } from "@/lib/analytics";
import { recordAnalytics } from "@/lib/analytics-store";
import { jsonError, readJsonBody } from "@/lib/http";
import { recordHitAndCheckLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_NAME_LENGTH = 60;
const NO_CONTENT = () => new Response(null, { status: 204 });

/**
 * Counts one pageview or funnel step. The body is only `{ name }`, checked against the short list in
 * src/lib/analytics.ts, so no form value, address or tracking number can be recorded.
 *
 * A request from another site is refused (403) before its body is read, so a page cannot inflate the
 * totals the funnel rates divide. A Do Not Track or Global Privacy Control header stops the count
 * entirely. An accepted count answers 204; a write that fails answers 503, so a lost count is visible
 * instead of looking like a successful one.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return jsonError(403, "Analytics are accepted from this site only.");
  if (trackingRefused(request.headers.get("dnt"), request.headers.get("sec-gpc"))) return NO_CONTENT();

  const body = await readJsonBody(request);
  const name = body && typeof body === "object" && !Array.isArray(body) ? (body as { name?: unknown }).name : null;
  if (typeof name !== "string" || name.length > MAX_NAME_LENGTH || !isTrackedName(name)) return jsonError(400, "Unknown event.");

  // One page can send a pageview plus a few steps; anything far above that is a script, not a visitor.
  if (await recordHitAndCheckLimit("analytics", 120, 60_000)) return NO_CONTENT();

  const recorded = await recordAnalytics(name);
  if (!recorded) return jsonError(503, "The count could not be recorded.");
  return NO_CONTENT();
}
