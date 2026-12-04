import type { MetadataRoute } from "next";
import { getBusinessSettingsUpdatedAt } from "@/lib/business-settings";
import { SITE_RELEASE_DATE_ISO, sitemapEntries } from "@/lib/sitemap";
import { siteUrl } from "@/lib/site-url";

// The timestamp should follow a settings save, not stay at the build time, so the sitemap is rendered
// per request. Static pages use a fixed release date instead. If the settings row is unavailable or has
// never been saved, the release date is the stable fallback.
export const dynamic = "force-dynamic";

const RELEASE_DATE = new Date(SITE_RELEASE_DATE_ISO);

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const settingsLastModified = (await getBusinessSettingsUpdatedAt()) ?? RELEASE_DATE;
  return sitemapEntries(base, settingsLastModified, RELEASE_DATE);
}
