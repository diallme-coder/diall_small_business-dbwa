import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import robots from "../src/app/robots";
import { SITE_RELEASE_DATE_ISO, SITEMAP_PATHS, sitemapEntries } from "../src/lib/sitemap";

const SITE_ROOT = join(process.cwd(), "src", "app", "(site)");
const SETTINGS_MODIFIED = new Date("2026-12-03T12:00:00.000Z");
const RELEASE_MODIFIED = new Date(SITE_RELEASE_DATE_ISO);
const PRIVATE_PATHS = ["/admin", "/dashboard", "/sign-in", "/sign-up", "/staff-mfa", "/unsubscribe"];

/** Every page under the public route group, as a URL path. */
function publicPagePaths(dir = SITE_ROOT): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return publicPagePaths(full);
    if (entry !== "page.tsx") return [];
    const route = relative(SITE_ROOT, full).replace(/\\/g, "/").slice(0, -"page.tsx".length).replace(/\/$/, "");
    return [route ? `/${route}` : "/"];
  });
}

const listedPaths = SITEMAP_PATHS.map((page) => page.path);

test("the sitemap lists every indexable public page, including package tracking", () => {
  // /unsubscribe is public but deliberately noindex, so it is the one page left out.
  const expected = publicPagePaths().filter((path) => path !== "/unsubscribe");
  assert.deepEqual([...listedPaths].sort(), expected.sort());
  assert.ok(listedPaths.includes("/track"), "the header's Track a Package page is missing");
});

test("admin, dashboard, sign-in, staff and noindex pages stay out", () => {
  for (const privatePath of [...PRIVATE_PATHS, "/api"]) {
    assert.ok(
      !listedPaths.some((path) => path === privatePath || path.startsWith(`${privatePath}/`)),
      `${privatePath} must not be in the sitemap`,
    );
  }
});

test("every sitemap entry has an absolute URL and a page-appropriate lastModified", () => {
  const entries = sitemapEntries("https://www.diall.dev/", SETTINGS_MODIFIED, RELEASE_MODIFIED);
  assert.equal(entries.length, SITEMAP_PATHS.length);
  const dates = new Map(entries.map((entry) => [new URL(entry.url).pathname, entry]));

  for (const page of SITEMAP_PATHS) {
    const entry = dates.get(page.path)!;
    assert.ok(entry.url.startsWith("https://www.diall.dev/"), entry.url);
    assert.ok(entry.lastModified instanceof Date);
    const expected = page.source === "settings" ? SETTINGS_MODIFIED : RELEASE_MODIFIED;
    assert.equal(entry.lastModified.toISOString(), expected.toISOString(), page.path);
    assert.ok(!entry.url.includes("//", "https://".length), "double slash after the origin");
  }
});

test("robots allows tracking and still blocks the private areas", () => {
  const rules = robots().rules;
  const rule = Array.isArray(rules) ? rules[0]! : rules;
  const disallow = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow ?? ""];

  assert.ok(!disallow.includes("/track"), "/track is in the sitemap and must stay crawlable");
  assert.ok(disallow.includes("/track?"), "tracking-number query URLs must stay out of the index");
  for (const privatePath of ["/admin", "/dashboard", "/sign-in", "/sign-up", "/staff-mfa"]) {
    assert.ok(disallow.includes(privatePath), `${privatePath} should stay disallowed`);
  }
});
