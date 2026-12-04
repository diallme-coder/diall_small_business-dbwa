import "server-only";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { db } from "./db";
import { DEFAULT_PROFILE, deriveBusiness, parseStoredProfile, type Business } from "./business-profile";

export const BUSINESS_SETTINGS_TAG = "business-settings";
export const BUSINESS_SETTINGS_ID = "default";

type StoredBusinessSettings = { data: unknown; updatedAtMs: number };

// Cached across requests until a save calls revalidateTag(BUSINESS_SETTINGS_TAG). The timestamp is kept
// as milliseconds so the cached value stays a plain serialisable object.
const loadStored = unstable_cache(
  async (): Promise<StoredBusinessSettings | null> => {
    const row = await db.businessSettings.findUnique({
      where: { id: BUSINESS_SETTINGS_ID },
      select: { data: true, updatedAt: true },
    });
    return row ? { data: row.data, updatedAtMs: row.updatedAt.getTime() } : null;
  },
  ["business-settings"],
  { tags: [BUSINESS_SETTINGS_TAG] },
);

/**
 * The business details every page shows. Falls back to the defaults if nothing is saved yet, the
 * saved data is invalid, or the database can't be reached, so the public site never goes blank.
 */
export const getBusiness = cache(async (): Promise<Business> => {
  let stored: StoredBusinessSettings | null = null;
  try {
    stored = await loadStored();
  } catch (error) {
    console.error("Business settings: database unavailable, showing defaults.", error instanceof Error ? error.message : error);
  }
  const profile = stored === null ? DEFAULT_PROFILE : parseStoredProfile(stored.data);
  if (stored !== null && profile === null) console.error("Business settings: saved data is invalid, showing defaults.");
  return deriveBusiness(profile ?? DEFAULT_PROFILE);
});

/**
 * When staff last saved the details the public pages show. The sitemap uses it as lastModified, so a
 * price or service change gives crawlers a new date. Null before the first save or when the database
 * cannot be read; the sitemap then uses the site's release date.
 */
export async function getBusinessSettingsUpdatedAt(): Promise<Date | null> {
  try {
    const stored = await loadStored();
    return stored ? new Date(stored.updatedAtMs) : null;
  } catch (error) {
    console.error("Business settings: could not read the last-saved time for the sitemap.", error instanceof Error ? error.message : error);
    return null;
  }
}
