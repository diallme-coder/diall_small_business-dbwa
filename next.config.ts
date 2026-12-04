import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";
// The Clerk Frontend API host (custom domain in production), e.g. https://clerk.yourdomain.com.
// The Clerk publishable key is pk_test_/pk_live_ + base64("<frontend-api-host>$"), so the CSP can
// allow the right host without another variable. NEXT_PUBLIC_CLERK_FAPI_URL still overrides it.
export function clerkFrontendApiFromKey(key: string | undefined): string {
  const encoded = key?.replace(/^pk_(test|live)_/, "");
  if (!encoded) return "";
  try {
    const host = Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/, "");
    return /^[a-z0-9.-]+$/i.test(host) ? `https://${host}` : "";
  } catch {
    return "";
  }
}

/** The explicit FAPI URL wins; an empty/blank one falls back to the host encoded in the publishable key. */
export function resolveClerkFrontendApi(
  explicit = process.env.NEXT_PUBLIC_CLERK_FAPI_URL,
  publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
): string {
  return explicit?.trim() || clerkFrontendApiFromKey(publishableKey);
}

const clerkFrontendApi = resolveClerkFrontendApi();

const clerkBase = "https://*.clerk.accounts.dev";
const turnstile = "https://challenges.cloudflare.com";
// Clerk Protect (sign-up bot protection) loads its scripts from here and probes on several ports.
const clerkProtect = "https://*.protect.clerk.com";
const clerkProtectProbes = "https://*.protect.clerk.com:*";

export type ContentSecurityPolicyOptions = {
  isProduction?: boolean;
  /** The Clerk Frontend API host; tests pass one to prove a custom production domain stays allowed. */
  clerkFrontendApi?: string;
};

export function buildContentSecurityPolicy(options: ContentSecurityPolicyOptions = {}): string {
  const production = options.isProduction ?? isProduction;
  const frontendApi = options.clerkFrontendApi ?? clerkFrontendApi;
  const clerk = [clerkBase, frontendApi];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Next.js inlines bootstrap scripts; 'unsafe-eval' is only needed by the dev server.
    "script-src": ["'self'", "'unsafe-inline'", ...(production ? [] : ["'unsafe-eval'"]), ...clerk, turnstile, clerkProtect],
    "connect-src": ["'self'", ...clerk, clerkProtect, clerkProtectProbes, "https://vercel.com", "https://*.blob.vercel-storage.com", "https://clerk-telemetry.com"],
    "img-src": ["'self'", "data:", "blob:", "https://img.clerk.com"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "font-src": ["'self'", "data:"],
    "frame-src": ["https://www.google.com", turnstile, ...clerk, clerkProtect],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const lines = Object.entries(directives).map(([name, sources]) => `${name} ${sources.filter(Boolean).join(" ")}`);
  if (production) lines.push("upgrade-insecure-requests");
  return lines.join("; ");
}

const securityHeaders = [
  { key: "Content-Security-Policy", value: buildContentSecurityPolicy() },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The storefront needs none of these device APIs; withholding them limits what an injected script could ask for.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  // Clerk's sign-in popups and our own images are same-origin only; nothing here is meant to be embedded elsewhere.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
];

// Belt and braces for the signed-in areas: the pages also set robots metadata, but JSON, PDF and
// image responses from these paths have no <head> for a crawler to read.
const noIndexHeaders = [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/admin/:path*", headers: noIndexHeaders },
      { source: "/dashboard/:path*", headers: noIndexHeaders },
      { source: "/staff-mfa", headers: noIndexHeaders },
      { source: "/api/:path*", headers: noIndexHeaders },
    ];
  },
};

export default nextConfig;
