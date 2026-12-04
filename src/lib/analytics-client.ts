// The browser half of counting: one small request per page or funnel step, to our own /api/analytics.
// Only the name is sent. A count that could not be sent is reported to the console, never thrown:
// tracking must never block a form. A beacon cannot read the reply, so a refusal or failed write shows
// in the endpoint's 403/503 and the server log, not here.
import type { EventName } from "./analytics";

const ENDPOINT = "/api/analytics";

/** Records one funnel step or button tap from an event handler. */
export function trackEvent(name: EventName): void {
  send(name);
}

/** Records a pageview for a name from pageviewName(). */
export function trackPageview(name: string): void {
  send(name);
}

function send(name: string): void {
  try {
    const body = JSON.stringify({ name });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      if (!navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }))) {
        reportFailure(name, "the browser refused the beacon");
      }
      return;
    }
    void fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true })
      .then((response) => {
        if (!response.ok) reportFailure(name, `the server answered ${response.status}`);
      })
      .catch((error: unknown) => reportFailure(name, error));
  } catch (error) {
    reportFailure(name, error);
  }
}

/** One console line per count that could not be delivered, with the fixed name and never a typed value. */
function reportFailure(name: string, reason: unknown): void {
  console.warn("Analytics: could not count", name, reason instanceof Error ? reason.message : reason);
}
