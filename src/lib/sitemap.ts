import type { MetadataRoute } from "next";

/** The date the release's static copy was last reviewed; update it when that copy changes. */
export const SITE_RELEASE_DATE_ISO = "2026-12-03T00:00:00.000Z";

type SitemapPage = {
  path: string;
  changeFrequency: "weekly" | "monthly";
  priority: number;
  /** Pages built from saved prices/services/hours follow the settings timestamp; static copy uses the release date. */
  source: "settings" | "release";
};

/**
 * Public, indexable pages only. `/unsubscribe` is deliberately absent: it is a tokenised, noindex page.
 * Admin, dashboard, sign-in and staff paths never belong here.
 */
export const SITEMAP_PATHS: ReadonlyArray<SitemapPage> = [
  { path: "/", changeFrequency: "weekly", priority: 1, source: "settings" },
  { path: "/services", changeFrequency: "monthly", priority: 0.7, source: "settings" },
  { path: "/pricing", changeFrequency: "monthly", priority: 0.7, source: "settings" },
  { path: "/book", changeFrequency: "monthly", priority: 0.7, source: "settings" },
  { path: "/quote", changeFrequency: "monthly", priority: 0.7, source: "settings" },
  { path: "/track", changeFrequency: "monthly", priority: 0.7, source: "settings" },
  { path: "/refund-estimator", changeFrequency: "monthly", priority: 0.7, source: "settings" },
  { path: "/faq", changeFrequency: "monthly", priority: 0.7, source: "release" },
  { path: "/contact", changeFrequency: "monthly", priority: 0.7, source: "settings" },
  { path: "/privacy", changeFrequency: "monthly", priority: 0.7, source: "release" },
  { path: "/terms", changeFrequency: "monthly", priority: 0.7, source: "release" },
];

/** Builds one sitemap entry per public page with the timestamp that actually drives that page. */
export function sitemapEntries(baseUrl: string, settingsLastModified: Date, releaseLastModified: Date): MetadataRoute.Sitemap {
  const base = baseUrl.replace(/\/+$/, "");
  return SITEMAP_PATHS.map(({ path, changeFrequency, priority, source }) => ({
    url: `${base}${path}`,
    lastModified: source === "settings" ? settingsLastModified : releaseLastModified,
    changeFrequency,
    priority,
  }));
}
