import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CTA_EVENTS } from "../src/lib/analytics";

// These forms are mounted both on the homepage sections and on their dedicated pages. The start lives in
// the form component itself, so every placement feeds the same funnel instead of only one route.
const SHARED_FORMS = [
  { file: "src/components/booking/BookingForm.tsx", event: "booking.started" },
  { file: "src/components/shipping/QuoteCalculator.tsx", event: "quote.started" },
  { file: "src/components/refund/RefundEstimator.tsx", event: "refund.started" },
] as const;

test("every shared form records its funnel start on the page that mounts it", () => {
  for (const form of SHARED_FORMS) {
    const source = readFileSync(join(process.cwd(), form.file), "utf8");
    assert.ok(source.includes(`useFunnelStart("${form.event}")`), `${form.file} must start ${form.event}`);
    assert.match(source, /onFocusCapture=\{countStarted\}/, `${form.file} must start when a visitor first uses it`);
  }
});

test("the quote start covers the price calculator as well as the request form", () => {
  const source = readFileSync(join(process.cwd(), "src/components/shipping/QuoteCalculator.tsx"), "utf8");
  const body = source.indexOf("return (");
  const firstDiv = source.indexOf("<div", body);
  const focusStart = source.indexOf("onFocusCapture={countStarted}", body);
  const firstCard = source.indexOf("<Card", body);
  assert.ok(firstDiv >= 0 && firstDiv < focusStart && focusStart < firstCard);
});

const CTA_WIRING = [
  { file: "src/components/site/SiteHeader.tsx", names: ["cta.header.book", "cta.header.call", "cta.menu.book"] },
  { file: "src/components/site/StickyActionBar.tsx", names: ["cta.phone.book", "cta.phone.call", "cta.phone.whatsapp"] },
] as const;

test("each CTA button carries a fixed name for its surface", () => {
  for (const { file, names } of CTA_WIRING) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    for (const name of names) {
      assert.ok(source.includes(`data-track="${name}"`), `${file} must mark ${name}`);
    }
  }
});

test("the menu book is inside MobileMenu and the header buttons are outside", () => {
  const source = readFileSync(join(process.cwd(), "src/components/site/SiteHeader.tsx"), "utf8");
  const menuStart = source.indexOf("<MobileMenu>");
  const menuEnd = source.indexOf("</MobileMenu>");
  assert.ok(menuStart >= 0 && menuEnd > menuStart, "SiteHeader must render MobileMenu");
  const menuBook = source.indexOf('data-track="cta.menu.book"');
  assert.ok(menuBook > menuStart && menuBook < menuEnd, "cta.menu.book must sit inside MobileMenu");
  for (const name of ["cta.header.book", "cta.header.call"]) {
    const index = source.indexOf(`data-track="${name}"`);
    assert.ok(index >= 0 && (index < menuStart || index > menuEnd), `${name} must sit outside MobileMenu`);
  }
});

// This guards the source wiring only; mounting the listener would need a DOM test dependency.
test("the CTA listener still reads the one data-track attribute", () => {
  const listener = readFileSync(join(process.cwd(), "src/components/analytics/CtaTracking.tsx"), "utf8");
  assert.match(listener, /closest\("\[data-track\]"\)/);
  assert.match(listener, /getAttribute\("data-track"\)/);
  assert.match(listener, /if \(name && isCtaTap\(name\)\) trackEvent\(name\);/, "an accepted tap must reach trackEvent");
  assert.match(listener, /document\.addEventListener\("click", onClick, true\)/, "the tap listener still captures before navigation");
  assert.equal((listener.match(/addEventListener\(/g) ?? []).length, 1, "the document has one CTA listener");
});

test("every data-track value is a fixed CTA name, and each is wired exactly once", () => {
  const root = join(process.cwd(), "src");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") || file.endsWith(".ts"))
    .map((file) => join(root, file));
  const names = new Set<string>(CTA_EVENTS.map((event) => event.name));
  const counts = new Map<string, number>();
  for (const file of files) {
    for (const match of readFileSync(file, "utf8").matchAll(/data-track="([^"]+)"/g)) {
      const name = match[1];
      assert.ok(name);
      assert.ok(names.has(name), `${file} marks an unknown CTA: ${name}`);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  for (const event of CTA_EVENTS) {
    assert.equal(counts.get(event.name) ?? 0, 1, `${event.name} must be wired exactly once`);
  }
});

test("tracking counts its page view and outcome from the same client side", () => {
  const page = readFileSync(join(process.cwd(), "src/app/(site)/track/page.tsx"), "utf8");
  assert.ok(page.includes("<TrackLookup outcome={result.outcome} />"));
  assert.equal(page.includes('recordAnalytics("tracking.lookup")'), false);
});

test("failure outcomes are tracked as fixed names at their call sites", () => {
  const booking = readFileSync(join(process.cwd(), "src/components/booking/BookingForm.tsx"), "utf8");
  for (const event of ["booking.no_slots", "booking.invalid"]) assert.ok(booking.includes(`trackEvent("${event}")`), event);

  const quote = readFileSync(join(process.cwd(), "src/components/shipping/QuoteCalculator.tsx"), "utf8");
  for (const event of ["quote.invalid_weight", "quote.invalid"]) assert.ok(quote.includes(`trackEvent("${event}")`), event);

  const refund = readFileSync(join(process.cwd(), "src/components/refund/RefundEstimator.tsx"), "utf8");
  assert.ok(refund.includes('trackEvent("refund.invalid")'));

  const tracking = readFileSync(join(process.cwd(), "src/components/shipping/TrackLookup.tsx"), "utf8");
  for (const event of ["tracking.not_found", "tracking.invalid"]) assert.ok(tracking.includes(`trackEvent("${event}")`), event);
});

test("the counter endpoint refuses another site before reading the body", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/analytics/route.ts"), "utf8");
  const originCheck = route.indexOf("isSameOriginRequest(request)");
  assert.ok(originCheck >= 0, "the route must check where the count came from");
  assert.ok(originCheck < route.indexOf("readJsonBody(request)"), "the origin is checked before the body is read");
  assert.match(route, /jsonError\(403/);
});

test("a count that was not written is reported instead of being swallowed", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/analytics/route.ts"), "utf8");
  const recordCall = route.indexOf("recordAnalytics(name)");
  assert.ok(recordCall >= 0, "the route must write the count");
  assert.ok(route.indexOf("jsonError(503") > recordCall, "a failed write must answer 503, not 204");

  const store = readFileSync(join(process.cwd(), "src/lib/analytics-store.ts"), "utf8");
  assert.match(store, /recordAnalytics\(name: string\): Promise<boolean>/, "the caller must learn whether it was written");
  assert.equal(store.includes(".catch(() => undefined)"), false, "the retry must not swallow its own failure");
  assert.equal((store.match(/reportFailure\(day, name, /g) ?? []).length, 2, "the write and the retry both report a failure");
  assert.equal((store.match(/return false;/g) ?? []).length, 2, "both failure paths tell the caller");
  assert.match(store, /console\.error\("Analytics: could not count"/);
});

test("the browser reports a count it could not send", () => {
  const client = readFileSync(join(process.cwd(), "src/lib/analytics-client.ts"), "utf8");
  assert.equal(client.includes(".catch(() => undefined)"), false, "a failed count must not vanish");
  assert.match(client, /if \(!navigator\.sendBeacon\(/, "a refused beacon is reported");
  assert.match(client, /if \(!response\.ok\) reportFailure/, "a refused or failed request is reported");
  assert.match(client, /console\.warn\("Analytics: could not count"/);
});

test("completed requests are counted after the server action, not before it", () => {
  const booking = readFileSync(join(process.cwd(), "src/components/booking/BookingForm.tsx"), "utf8");
  const bookingRun = booking.indexOf("run(new FormData(form)");
  assert.ok(bookingRun >= 0 && booking.indexOf('trackEvent("booking.submitted")') > bookingRun);

  const quote = readFileSync(join(process.cwd(), "src/components/shipping/QuoteCalculator.tsx"), "utf8");
  const quoteRun = quote.indexOf("run({ ...objectFromForm(form), direction, weightLb }");
  assert.ok(quoteRun >= 0 && quote.indexOf('trackEvent("quote.requested")') > quoteRun);
  // A completed quote starts a fresh session for the next request in the same mounted form.
  assert.match(quote, /setWeightLb\(""\)/);
  assert.match(quote, /priceShown\.current = false/);
  assert.match(quote, /resetStarted\(\)/);
});
