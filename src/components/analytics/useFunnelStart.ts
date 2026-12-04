"use client";

import { useCallback, useRef } from "react";
import type { FunnelStartEvent } from "@/lib/analytics";
import { trackEvent } from "@/lib/analytics-client";

/**
 * Counts one funnel entry when the visitor first focuses or submits the form. The ref makes the
 * start once per form session, including forms shared by the homepage and a dedicated page. A form
 * that completes a request calls resetStarted so the next attempt is a new session, not a second
 * completion of the first.
 */
export function useFunnelStart(event: FunnelStartEvent): {
  countStarted: () => void;
  resetStarted: () => void;
} {
  const started = useRef(false);
  const countStarted = useCallback(() => {
    if (started.current) return;
    started.current = true;
    trackEvent(event);
  }, [event]);
  const resetStarted = useCallback(() => {
    started.current = false;
  }, []);
  return { countStarted, resetStarted };
}
