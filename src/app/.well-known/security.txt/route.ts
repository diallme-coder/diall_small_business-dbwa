import { getBusiness } from "@/lib/business-settings";
import { siteUrl } from "@/lib/site-url";

/**
 * /.well-known/security.txt (RFC 9116): how to report a vulnerability.
 * The contact and canonical URL come from the saved business details, so they stay correct after launch.
 */
export async function GET() {
  const business = await getBusiness();
  const base = siteUrl();
  // RFC 9116 asks for an expiry no more than a year out; a year from today keeps the file valid automatically.
  const expires = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const body = [
    `Contact: mailto:${business.email}`,
    `Expires: ${expires}`,
    "Preferred-Languages: en, es, fr",
    `Canonical: ${base}/.well-known/security.txt`,
    `Policy: ${base}/privacy`,
  ].join("\n");
  return new Response(`${body}\n`, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
