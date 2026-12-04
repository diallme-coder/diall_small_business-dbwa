"use client";

import { useEffect, useRef } from "react";
import { trackEvent } from "@/lib/analytics-client";

export type TrackLookupOutcome = "none" | "invalid" | "rate_limited" | "not_found" | "found";

/**
 * Counts a tracking outcome from the browser, the same side as the page view. The server passes only
 * this fixed outcome, never the number typed. An accepted lookup is counted whether or not the package
 * exists; not-found and invalid-number are separate stopping reasons. A ref keeps one set per mount
 * when React runs effects twice in development.
 */
export function TrackLookup({ outcome }: { outcome: TrackLookupOutcome }) {
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current || outcome === "none" || outcome === "rate_limited") return;
    sent.current = true;
    if (outcome === "invalid") {
      trackEvent("tracking.invalid");
      return;
    }
    trackEvent("tracking.lookup");
    if (outcome === "not_found") trackEvent("tracking.not_found");
  }, [outcome]);

  return null;
}
