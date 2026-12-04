"use client";

import { useEffect } from "react";
import { CTA_EVENTS, type CtaEvent } from "@/lib/analytics";
import { trackEvent } from "@/lib/analytics-client";

// Only the tap names are accepted here, so a stray or misspelt data-track attribute sends nothing and
// cannot label a button tap as a page view.
const CTA_NAMES = new Set<string>(CTA_EVENTS.map((event) => event.name));
const isCtaTap = (name: string): name is CtaEvent => CTA_NAMES.has(name);

/**
 * Counts taps on the buttons marked with data-track, which keeps those buttons server-rendered in the
 * header, the phone quick bar and the mobile menu. One listener on the document catches them all.
 */
export function CtaTracking() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest("[data-track]") : null;
      const name = target?.getAttribute("data-track");
      if (name && isCtaTap(name)) trackEvent(name);
    };
    // Capture, so a handler further down that stops propagation cannot hide the tap from the count.
    // Nothing here is prevented or stopped, so the tap still reaches the link and navigates.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  return null;
}
