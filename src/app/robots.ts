import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";

// Keep search engines out of signed-in areas, APIs and noindex token pages; point them at the sitemap.
// /track itself stays crawlable because it is a public page in the sitemap; /track?number=… lookups
// contain a customer's tracking number, so query URLs stay out.
export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/dashboard", "/api/", "/staff-mfa", "/sign-in", "/sign-up", "/unsubscribe", "/track?"],
    },
    sitemap: `${base}/sitemap.xml`,
  };
}
