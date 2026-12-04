// Site analytics: only the pages and steps in the lists are counted, nothing typed into a form can be
// counted, and the report adds the daily rows up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CTA_EVENTS, FUNNEL_EVENTS, FUNNEL_FAILURE_EVENTS, FUNNEL_START_EVENTS, FUNNELS, PROMOTION_COMPARISON_DAYS, PROMOTION_COMPLETIONS, TRACKED_PAGES, formatRate, hasFunnelCounts, isSameOriginRequest, isTrackedName, pageviewName, promotionComparisonQueryRange, promotionComparisonRange, promotionComparisonWindows, summarizeCounters, summarizePromotionComparisons, trackingRefused } from "../src/lib/analytics";

const funnelIn = (summary: ReturnType<typeof summarizeCounters>, key: string) => {
  const found = summary.funnels.find((candidate) => candidate.key === key);
  assert.ok(found, key);
  return found;
};

const promo = (title: string, startsOn: string, endsOn: string) => ({ title, text: `Details for ${title}.`, startsOn, endsOn });

test("public pages have a counter name and everything else is ignored", () => {
  assert.equal(pageviewName("/"), "page.home");
  assert.equal(pageviewName("/pricing"), "page.pricing");
  assert.equal(pageviewName("/pricing/"), "page.pricing");
  assert.equal(pageviewName("/refund-estimator"), "page.refund-estimator");
  assert.equal(pageviewName("/admin"), null);
  assert.equal(pageviewName("/dashboard/appointments"), null);
  assert.equal(pageviewName("/sign-in"), null);
  assert.equal(pageviewName("/not-a-page"), null);
});

test("a query string or hash never reaches the counter name", () => {
  assert.equal(pageviewName("/track?number=DN7K4M9QX2"), "page.track");
  assert.equal(pageviewName("/book?email=ana@example.com#form"), "page.book");
});

test("only the listed names can be counted", () => {
  for (const page of TRACKED_PAGES) assert.equal(isTrackedName(page.name), true, page.name);
  for (const event of FUNNEL_START_EVENTS) assert.equal(isTrackedName(event), true, event);
  for (const event of FUNNEL_EVENTS) assert.equal(isTrackedName(event.name), true, event.name);
  for (const event of FUNNEL_FAILURE_EVENTS) assert.equal(isTrackedName(event.name), true, event.name);
  assert.equal(isTrackedName("page.pricing "), false);
  assert.equal(isTrackedName("DN7K4M9QX2"), false);
  assert.equal(isTrackedName("ana@example.com"), false);
  assert.equal(isTrackedName("=== page.home ==="), false);
});

test("button taps are counted as events, never as page views", () => {
  for (const event of CTA_EVENTS) assert.equal(isTrackedName(event.name), true, event.name);

  const summary = summarizeCounters([{ day: "2026-12-03", name: "cta.header.book", count: 3 }]);
  assert.equal(summary.buttonTaps.find((event) => event.name === "cta.header.book")?.count, 3);
  assert.equal(summary.days[0]?.events, 3);
  assert.equal(summary.days[0]?.views, 0);
  assert.equal(summary.pages.find((page) => page.path === "/book")?.count, 0);

  // The report shows each count once: a button tap is never also a funnel action or failure.
  const funnelNames: ReadonlyArray<string> = FUNNELS.flatMap((funnel) => [...funnel.actions, ...funnel.failures]);
  for (const event of CTA_EVENTS) assert.equal(funnelNames.includes(event.name), false, event.name);
});

test("pre-surface button taps stay visible as one combined legacy total", () => {
  const summary = summarizeCounters([
    { day: "2026-12-03", name: "cta.book", count: 2 },
    { day: "2026-12-03", name: "cta.call", count: 3 },
    { day: "2026-12-03", name: "cta.whatsapp", count: 4 },
    { day: "2026-12-03", name: "cta.header.book", count: 5 },
  ]);

  assert.deepEqual(summary.buttonTaps.find((event) => event.name === "cta.legacy"), {
    name: "cta.legacy",
    label: "Button taps from before surface tracking",
    count: 9,
  });
  assert.equal(summary.buttonTaps.length, CTA_EVENTS.length + 1);
  assert.equal(summary.total, 14, "the legacy taps still count toward the report total");
  assert.deepEqual(summary.days, [{ day: "2026-12-03", views: 0, events: 14 }]);
  for (const old of ["cta.book", "cta.call", "cta.whatsapp"]) {
    assert.equal(isTrackedName(old), false, `${old} is readable history, not a writable event`);
  }
});

test("the CTA list keeps each surface's fixed names", () => {
  assert.deepEqual(
    CTA_EVENTS.map((event) => event.name),
    ["cta.header.book", "cta.header.call", "cta.phone.book", "cta.phone.call", "cta.phone.whatsapp", "cta.menu.book"],
  );
  // A surface-less tap can no longer be read as one of the three surfaces, so it is refused.
  for (const old of ["cta.book", "cta.call", "cta.whatsapp"]) {
    assert.equal(isTrackedName(old), false, `${old} must not survive without its surface`);
  }
});

test("every funnel has a counted entry and each action appears in exactly one funnel", () => {
  for (const funnel of FUNNELS) {
    const isPageEntry = funnel.entry === "page.track";
    assert.ok(isPageEntry || FUNNEL_START_EVENTS.some((event) => event === funnel.entry), `${funnel.key} entry`);
    for (const action of funnel.actions) {
      assert.ok(FUNNEL_EVENTS.some((event) => event.name === action), `${funnel.key} ${action}`);
    }
    for (const failure of funnel.failures) {
      assert.ok(FUNNEL_FAILURE_EVENTS.some((event) => event.name === failure), `${funnel.key} ${failure}`);
    }
    assert.ok(funnel.actions.length >= 1, funnel.key);
  }
  for (const event of FUNNEL_START_EVENTS) {
    assert.equal(FUNNELS.filter((funnel) => funnel.entry === event).length, 1, event);
  }
  const actionNames = FUNNELS.flatMap((funnel) => funnel.actions);
  for (const event of FUNNEL_EVENTS) {
    assert.equal(actionNames.filter((name) => name === event.name).length, 1, event.name);
  }
  const failureNames = FUNNELS.flatMap((funnel) => funnel.failures);
  for (const event of FUNNEL_FAILURE_EVENTS) {
    assert.equal(failureNames.filter((name) => name === event.name).length, 1, event.name);
  }
});

test("step-to-step conversion divides each action by the one before it, starting from its entry", () => {
  const day = "2026-12-03";
  // A page view is counted separately from the form entry: 1000 views of /book do not make 1000 starts.
  const summary = summarizeCounters([
    { day, name: "page.book", count: 1000 },
    { day, name: "booking.started", count: 200 },
    { day, name: "booking.service_selected", count: 120 },
    { day, name: "booking.time_selected", count: 60 },
    { day, name: "booking.submitted", count: 30 },
    { day, name: "quote.started", count: 100 },
    { day, name: "quote.calculated", count: 40 },
    { day, name: "quote.requested", count: 10 },
    { day, name: "page.track", count: 50 },
    { day, name: "tracking.lookup", count: 20 },
    { day, name: "refund.started", count: 40 },
    { day, name: "refund.calculated", count: 10 },
  ]);

  const booking = funnelIn(summary, "booking");
  assert.equal(booking.entryCount, 200);
  assert.equal(summary.pages.find((page) => page.path === "/book")?.count, 1000);
  assert.equal(booking.entryKind, "form");
  assert.equal(booking.actions.length, 3);
  assert.equal(booking.actions[0]?.label, "Booking: service chosen");
  assert.equal(booking.actions.some((action) => action.name === "page.book"), false);
  assert.deepEqual(booking.actions.map((action) => action.rate), [0.6, 0.5, 0.5]);
  assert.equal(booking.actions.at(-1)?.count, 30);

  const quote = funnelIn(summary, "quote");
  assert.deepEqual(quote.actions.map((action) => action.rate), [0.4, 0.25]);
  assert.equal(quote.actions[0]?.label, "Quote: price shown");

  const tracking = funnelIn(summary, "tracking");
  assert.equal(tracking.entryCount, 50);
  assert.equal(tracking.entryKind, "page");
  assert.deepEqual(tracking.actions.map((action) => action.rate), [0.4]);
  assert.equal(tracking.actions[0]?.label, "Tracking: number looked up");

  const refund = funnelIn(summary, "refund");
  assert.deepEqual(refund.actions.map((action) => action.rate), [0.25]);

});

test("a zero denominator has no rate instead of a made-up percentage", () => {
  // A later action can be counted without its entry (a reload, an old tab); there is no honest rate.
  const booking = funnelIn(summarizeCounters([{ day: "2026-12-03", name: "booking.submitted", count: 3 }]), "booking");
  assert.equal(booking.entryCount, 0);
  assert.deepEqual(booking.actions.map((action) => action.rate), [null, null, null]);
  assert.equal(booking.actions.at(-1)?.count, 3);

  // Failures without entries are counts without a share, not 0%.
  const failedBooking = funnelIn(
    summarizeCounters([{ day: "2026-12-03", name: "booking.no_slots", count: 2 }]),
    "booking",
  );
  assert.deepEqual(failedBooking.failures.map((failure) => failure.ofEntry), [null, null]);
  assert.equal(failedBooking.failures[0]?.count, 2);
});

test("an empty funnel table gives way to the note, but a failure alone keeps it", () => {
  assert.equal(hasFunnelCounts(summarizeCounters([]).funnels), false);
  // The other contributing fields are exercised by the rendered table tests.
  assert.equal(hasFunnelCounts(summarizeCounters([{ day: "2026-12-03", name: "booking.no_slots", count: 1 }]).funnels), true);
});

test("a displayed rate never claims a certainty the counts do not have", () => {
  assert.equal(formatRate(null), "—");
  assert.equal(formatRate(0), "0%");
  assert.equal(formatRate(0.004), "<1%");
  assert.equal(formatRate(0.6), "60%");
  assert.equal(formatRate(0.999), ">99%");
  assert.equal(formatRate(1), "100%");
  assert.equal(formatRate(1.004), ">100%");
  assert.equal(formatRate(1.5), "150%");
});

test("failure reasons are counted separately from the steps", () => {
  const day = "2026-12-03";
  const summary = summarizeCounters([
    { day, name: "booking.started", count: 100 },
    { day, name: "booking.no_slots", count: 20 },
    { day, name: "booking.invalid", count: 10 },
    { day, name: "quote.started", count: 50 },
    { day, name: "quote.invalid_weight", count: 6 },
    { day, name: "quote.invalid", count: 5 },
    { day, name: "page.track", count: 40 },
    { day, name: "tracking.lookup", count: 30 },
    { day, name: "tracking.not_found", count: 8 },
    { day, name: "tracking.invalid", count: 4 },
    { day, name: "refund.started", count: 20 },
    { day, name: "refund.invalid", count: 2 },
  ]);

  const booking = funnelIn(summary, "booking");
  assert.equal(booking.failures[0]?.label, "Booking: no open times");
  assert.deepEqual(booking.failures.map((failure) => [failure.name, failure.count, failure.ofEntry]), [
    ["booking.no_slots", 20, 0.2],
    ["booking.invalid", 10, 0.1],
  ]);
  assert.equal(booking.actions.some((action) => action.name.startsWith("booking.invalid")), false);

  assert.deepEqual(funnelIn(summary, "quote").failures.map((failure) => [failure.name, failure.count, failure.ofEntry]), [
    ["quote.invalid_weight", 6, 0.12],
    ["quote.invalid", 5, 0.1],
  ]);
  assert.deepEqual(funnelIn(summary, "tracking").failures.map((failure) => [failure.name, failure.count, failure.ofEntry]), [
    ["tracking.not_found", 8, 0.2],
    ["tracking.invalid", 4, 0.1],
  ]);
  assert.deepEqual(funnelIn(summary, "refund").failures.map((failure) => [failure.count, failure.ofEntry]), [[2, 0.1]]);
});

const countRequest = (init: { origin?: string; site?: string; url?: string; host?: string; forwardedHost?: string; forwardedProto?: string } = {}) => {
  const headers = new Headers();
  if (init.origin !== undefined) headers.set("origin", init.origin);
  if (init.site !== undefined) headers.set("sec-fetch-site", init.site);
  if (init.host !== undefined) headers.set("host", init.host);
  if (init.forwardedHost !== undefined) headers.set("x-forwarded-host", init.forwardedHost);
  if (init.forwardedProto !== undefined) headers.set("x-forwarded-proto", init.forwardedProto);
  return new Request(init.url ?? "https://www.diall.dev/api/analytics", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "page.home" }),
  });
};

test("a count is accepted only from this site", () => {
  // A browser on the site: Origin and Sec-Fetch-Site both agree with the request's own origin.
  assert.equal(isSameOriginRequest(countRequest({ origin: "https://www.diall.dev", site: "same-origin" })), true);
  assert.equal(isSameOriginRequest(countRequest({ origin: "https://www.diall.dev" })), true);
  assert.equal(isSameOriginRequest(countRequest({ site: "same-origin" })), true);
  // A preview deployment is its own origin, not the public site.
  assert.equal(
    isSameOriginRequest(
      countRequest({ origin: "https://diall-git-main.vercel.app", url: "https://diall-git-main.vercel.app/api/analytics" }),
    ),
    true,
  );
  // Next builds request.url from its configured hostname, so the browser's Host decides, not that URL.
  assert.equal(
    isSameOriginRequest(countRequest({ origin: "http://127.0.0.1:3100", url: "http://localhost:3100/api/analytics", host: "127.0.0.1:3100" })),
    true,
  );
  // A proxy that rewrites Host still tells us the public host and scheme.
  assert.equal(
    isSameOriginRequest(
      countRequest({
        origin: "https://preview-abc.vercel.app",
        url: "http://10.0.0.4:3000/api/analytics",
        host: "10.0.0.4:3000",
        forwardedHost: "preview-abc.vercel.app",
        forwardedProto: "https",
      }),
    ),
    true,
  );
  // A proxy that reports https makes an http Origin cross-origin (a downgrade).
  assert.equal(
    isSameOriginRequest(countRequest({ origin: "http://www.diall.dev", host: "www.diall.dev", forwardedProto: "https" })),
    false,
  );
  // The reverse is accepted: Next synthesizes x-forwarded-proto from its own socket, so a TLS proxy
  // can leave an https page looking like http, and refusing that would zero every count.
  assert.equal(
    isSameOriginRequest(countRequest({ origin: "https://www.diall.dev", host: "www.diall.dev", forwardedProto: "http" })),
    true,
  );
  // Forwarded hosts are comma lists; the last (proxy-appended) value is the one to trust.
  assert.equal(
    isSameOriginRequest(
      countRequest({
        origin: "https://www.diall.dev",
        url: "http://internal:3000/api/analytics",
        host: "internal:3000",
        forwardedHost: "evil.example, www.diall.dev",
      }),
    ),
    true,
  );
  assert.equal(
    isSameOriginRequest(
      countRequest({
        origin: "https://evil.example",
        url: "http://internal:3000/api/analytics",
        host: "internal:3000",
        forwardedHost: "evil.example, www.diall.dev",
      }),
    ),
    false,
  );
  // Host case and a default port do not change the site.
  assert.equal(
    isSameOriginRequest(countRequest({ origin: "https://WWW.DIALL.DEV:443", url: "http://internal:3000/api/analytics", host: "WWW.DIALL.DEV:443" })),
    true,
  );
  // A server-side caller sends neither header; the per-address limit covers that case.
  assert.equal(isSameOriginRequest(countRequest()), true);

  // Anything the browser marks as another site is refused, even with a matching Origin header.
  assert.equal(isSameOriginRequest(countRequest({ origin: "https://ads.example", site: "cross-site" })), false);
  assert.equal(isSameOriginRequest(countRequest({ origin: "https://ads.example", site: "same-origin" })), false);
  assert.equal(isSameOriginRequest(countRequest({ site: "cross-site" })), false);
  assert.equal(isSameOriginRequest(countRequest({ origin: "https://www.diall.dev", site: "same-site" })), false);
  // "Origin: null" (a sandboxed frame or a local file), a look-alike host and a different port are not this site.
  assert.equal(isSameOriginRequest(countRequest({ origin: "null" })), false);
  assert.equal(isSameOriginRequest(countRequest({ origin: "https://www.diall.dev.evil.example" })), false);
  assert.equal(isSameOriginRequest(countRequest({ origin: "https://www.diall.dev:444" })), false);
  // With no proxy-reported scheme the host decides: an http page on this same host is still this site.
  // (With `forwardedProto: "https"` the same Origin is refused, asserted above.)
  assert.equal(isSameOriginRequest(countRequest({ origin: "http://www.diall.dev" })), true);
});

test("Do Not Track and Global Privacy Control stop the count", () => {
  assert.equal(trackingRefused("1", null), true);
  assert.equal(trackingRefused(null, "1"), true);
  assert.equal(trackingRefused("0", "0"), false);
  assert.equal(trackingRefused(null, null), false);
});

test("the promotion completion list is the final action of every funnel", () => {
  assert.deepEqual(
    PROMOTION_COMPLETIONS.map((completion) => completion.name),
    FUNNELS.map((funnel) => funnel.actions.at(-1)),
  );
});

test("a dated promotion gets seven days before and after, and its full window in between", () => {
  const windows = promotionComparisonWindows([promo("Spring filing", "2026-03-10", "2026-03-20")]);
  assert.equal(windows.length, 1);
  assert.deepEqual(windows[0]!.periods, {
    before: { from: "2026-03-03", to: "2026-03-09", days: PROMOTION_COMPARISON_DAYS },
    during: { from: "2026-03-10", to: "2026-03-20", days: 11 },
    after: { from: "2026-03-21", to: "2026-03-27", days: PROMOTION_COMPARISON_DAYS },
  });
  assert.deepEqual(promotionComparisonRange(windows), { from: "2026-03-03", to: "2026-03-27" });

  const oneDay = promotionComparisonWindows([promo("Deadline day", "2026-04-15", "2026-04-15")])[0]!;
  assert.equal(oneDay.periods.during.days, 1);
  assert.deepEqual(oneDay.periods.before, { from: "2026-04-08", to: "2026-04-14", days: PROMOTION_COMPARISON_DAYS });
  assert.deepEqual(oneDay.periods.after, { from: "2026-04-16", to: "2026-04-22", days: PROMOTION_COMPARISON_DAYS });
});

test("an open or backwards promotion is left out of the comparison", () => {
  assert.deepEqual(
    promotionComparisonWindows([
      promo("Open", "", ""),
      promo("No end", "2026-01-01", ""),
      promo("No start", "", "2026-01-01"),
      promo("Backwards", "2026-03-10", "2026-03-01"),
    ]),
    [],
  );
  assert.equal(promotionComparisonRange([]), null);
});

test("a promotion across New Year keeps the before, during and after boundaries", () => {
  const window = promotionComparisonWindows([promo("New Year", "2026-12-29", "2027-01-02")])[0]!;
  assert.deepEqual(window.periods.before, { from: "2026-12-22", to: "2026-12-28", days: 7 });
  assert.deepEqual(window.periods.during, { from: "2026-12-29", to: "2027-01-02", days: 5 });
  assert.deepEqual(window.periods.after, { from: "2027-01-03", to: "2027-01-09", days: 7 });
  assert.deepEqual(promotionComparisonRange([window]), { from: "2026-12-22", to: "2027-01-09" });
});

test("the comparison query stops at today and skips a range that has not started", () => {
  const range = { from: "2026-03-03", to: "2026-03-27" };
  assert.equal(promotionComparisonQueryRange(null, "2026-03-12"), null);
  assert.equal(promotionComparisonQueryRange(range, "2026-03-01"), null);
  assert.deepEqual(promotionComparisonQueryRange(range, "2026-03-12"), {
    from: "2026-03-03",
    to: "2026-03-12",
  });
  assert.deepEqual(promotionComparisonQueryRange(range, "2026-04-01"), range);
});

test("the comparison range spans every dated window", () => {
  const windows = promotionComparisonWindows([
    promo("Early", "2026-02-01", "2026-02-02"),
    promo("Spring", "2026-03-10", "2026-03-20"),
  ]);
  assert.deepEqual(promotionComparisonRange(windows), { from: "2026-01-25", to: "2026-03-27" });
});

test("promotion periods say how much of their range has actually happened", () => {
  const window = promotionComparisonWindows([promo("Spring filing", "2026-03-10", "2026-03-20")])[0]!;
  const at = (today: string) => summarizePromotionComparisons([], [window], today)[0]!;

  const upcoming = at("2026-03-05");
  assert.equal(upcoming.status, "upcoming");
  assert.equal(upcoming.periods.before.status, "in-progress");
  assert.equal(upcoming.periods.before.observedDays, 3);
  assert.equal(upcoming.periods.during.status, "not-started");
  assert.equal(upcoming.periods.after.status, "not-started");

  const running = at("2026-03-12");
  assert.equal(running.status, "running");
  assert.equal(running.periods.before.status, "complete");
  assert.equal(running.periods.before.observedDays, 7);
  assert.equal(running.periods.during.status, "in-progress");
  assert.equal(running.periods.during.observedDays, 3);
  assert.equal(running.periods.after.status, "not-started");

  const firstDayAfter = at("2026-03-21");
  assert.equal(firstDayAfter.status, "ended");
  assert.equal(firstDayAfter.periods.during.status, "complete");
  assert.equal(firstDayAfter.periods.during.observedDays, 11);
  assert.equal(firstDayAfter.periods.after.status, "in-progress");
  assert.equal(firstDayAfter.periods.after.observedDays, 1);

  const fullyObserved = at("2026-03-28");
  assert.equal(fullyObserved.periods.after.status, "complete");
  assert.equal(fullyObserved.periods.after.observedDays, 7);
});

test("each promotion period counts page views and the four funnel completions, with inclusive edges", () => {
  const window = promotionComparisonWindows([promo("Spring filing", "2026-03-10", "2026-03-20")])[0]!;
  const rows = [
    { day: "2026-03-02", name: "page.home", count: 99 }, // just before the before period
    { day: "2026-03-03", name: "page.home", count: 10 },
    { day: "2026-03-04", name: "page.services", count: 2 },
    { day: "2026-03-09", name: "page.home", count: 3 },
    { day: "2026-03-10", name: "page.home", count: 20 },
    { day: "2026-03-10", name: "booking.submitted", count: 1 },
    { day: "2026-03-11", name: "quote.requested", count: 2 },
    { day: "2026-03-20", name: "tracking.lookup", count: 3 },
    { day: "2026-03-20", name: "refund.calculated", count: 4 },
    { day: "2026-03-21", name: "page.home", count: 7 },
    { day: "2026-03-21", name: "booking.submitted", count: 5 },
    { day: "2026-03-27", name: "page.pricing", count: 8 },
    { day: "2026-03-28", name: "page.home", count: 100 }, // just after the after period
    { day: "2026-03-10", name: "event.retired", count: 50 }, // not a tracked name
  ];
  const [comparison] = summarizePromotionComparisons(rows, [window], "2026-04-01");
  assert.ok(comparison);
  assert.equal(comparison.periods.before.pageViews, 15);
  assert.equal(comparison.periods.during.pageViews, 20);
  assert.equal(comparison.periods.after.pageViews, 15);
  const page = (period: "before" | "during" | "after", path: string) =>
    comparison.periods[period].pages.find((item) => item.path === path)?.count;
  assert.equal(page("before", "/"), 13);
  assert.equal(page("before", "/services"), 2);
  assert.equal(page("during", "/"), 20);
  assert.equal(page("after", "/pricing"), 8);
  assert.deepEqual(
    comparison.periods.before.pages.map((item) => item.path),
    TRACKED_PAGES.map((item) => item.path),
    "every tracked page stays listed, including the zeroes",
  );

  const completion = (period: "before" | "during" | "after", name: string) =>
    comparison.periods[period].completions.find((item) => item.name === name)?.count;
  assert.equal(completion("before", "booking.submitted"), 0);
  assert.equal(completion("during", "booking.submitted"), 1);
  assert.equal(completion("during", "quote.requested"), 2);
  assert.equal(completion("during", "tracking.lookup"), 3);
  assert.equal(completion("during", "refund.calculated"), 4);
  assert.equal(completion("after", "booking.submitted"), 5);
  assert.deepEqual(
    comparison.periods.before.completions.map((item) => item.name),
    PROMOTION_COMPLETIONS.map((item) => item.name),
    "every completion stays listed, including the zeroes",
  );
  assert.deepEqual(comparison.periods.before.completions.map((item) => item.label), [
    "Booking requests",
    "Quote requests",
    "Tracking lookups",
    "Refund estimates",
  ]);
});

test("the report adds up days, keeps pages and steps apart, and ignores retired names", () => {
  const rows = [
    { day: "2026-12-02", name: "page.pricing", count: 4 },
    { day: "2026-12-02", name: "page.pricing", count: 3 },
    { day: "2026-12-01", name: "page.home", count: 10 },
    { day: "2026-12-01", name: "booking.submitted", count: 2 },
    { day: "2026-12-01", name: "tracking.lookup", count: 1 },
    { day: "2026-12-01", name: "event.retired", count: 99 },
  ];
  const summary = summarizeCounters(rows);

  assert.equal(summary.total, 20);
  assert.equal(summary.pages.find((page) => page.path === "/pricing")?.count, 7);
  assert.equal(summary.pages.find((page) => page.path === "/")?.count, 10);
  const actions = summary.funnels.flatMap((funnel) => funnel.actions);
  assert.equal(actions.find((action) => action.name === "booking.submitted")?.count, 2);
  assert.equal(actions.find((action) => action.name === "quote.requested")?.count, 0);
  assert.equal(summary.pages.length, TRACKED_PAGES.length);
  assert.deepEqual(summary.days, [
    { day: "2026-12-02", views: 7, events: 0 },
    { day: "2026-12-01", views: 10, events: 3 },
  ]);
});
