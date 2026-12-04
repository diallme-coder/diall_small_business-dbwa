// Two boundaries from the hardening pass: which routes the middleware signs people in for (and which
// guard themselves), and the headers every response carries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import nextConfig, { buildContentSecurityPolicy, clerkFrontendApiFromKey, resolveClerkFrontendApi } from "../next.config";
import { PROTECTED_PATHS, SELF_GUARDED_ROUTES, isProtectedPath } from "../src/lib/route-access";
import { config as middlewareConfig } from "../src/middleware";

const under = (path: string, prefixes: ReadonlyArray<string>) => prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

/** Built once; every header test below reads the same entries. */
const headerEntries = nextConfig.headers!();
const globalHeaders = async () => (await headerEntries).find((entry) => entry.source === "/:path*")!.headers;

/** The CSP split into directives, so tests can name the source that must be present. */
function parseCsp(csp: string): Record<string, string[]> {
  return Object.fromEntries(
    csp
      .split(";")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, ...sources] = line.split(/\s+/);
        return [name!, sources];
      }),
  ) as Record<string, string[]>;
}

async function cspDirectives(): Promise<Record<string, string[]>> {
  return parseCsp((await globalHeaders()).find((header) => header.key === "Content-Security-Policy")!.value);
}

/**
 * Every file accepted by `isRouteFile` under `dir`, as the URL path the browser asks for ("[id]" kept
 * as a segment). Private folders are not routes; route groups do not add a URL segment.
 */
function routeFilePaths(dir: string, urlPath: string, isRouteFile: (entry: string) => boolean): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (entry.startsWith("_") || entry.startsWith(".")) return [];
    if (statSync(full).isDirectory()) {
      const segment = /^\(.+\)$/.test(entry) ? "" : `/${entry}`;
      return routeFilePaths(full, `${urlPath}${segment}`, isRouteFile);
    }
    return isRouteFile(entry) ? [urlPath] : [];
  });
}

const isPageFile = (entry: string) => /^page\.(?:js|jsx|ts|tsx|mdx)$/.test(entry);

/** Every route.ts under src/app/api, as the URL path the browser asks for. */
const apiRoutePaths = () =>
  routeFilePaths(join(process.cwd(), "src", "app", "api"), "/api", (entry) => entry === "route.ts");

/** Every page under one of the signed-in roots, as the URL path the browser asks for. */
const signedInPagePaths = (root: string) => routeFilePaths(join(process.cwd(), "src", "app", root), `/${root}`, isPageFile);

const SIGNED_IN_PAGE_ROOTS = ["admin", "dashboard", "staff-mfa"] as const;

test("the middleware protects the signed-in areas and their APIs", () => {
  for (const path of ["/dashboard", "/dashboard/appointments", "/admin", "/admin/analytics", "/staff-mfa", "/api/documents/abc/download"]) {
    assert.equal(isProtectedPath(path), true, path);
  }
});

test("every page in the signed-in areas is protected by middleware", () => {
  const pages = SIGNED_IN_PAGE_ROOTS.flatMap(signedInPagePaths);

  // A broken walker must not turn this into a test of nothing, and a page cannot be protected twice.
  assert.ok(pages.length > SIGNED_IN_PAGE_ROOTS.length, `expected nested signed-in pages, found ${pages.length}`);
  assert.equal(new Set(pages).size, pages.length, "the page walk returned a duplicate URL");
  for (const page of pages) {
    assert.equal(isProtectedPath(page), true, `${page} is reachable without sign-in`);
    assert.ok(unstable_doesMiddlewareMatch({ config: middlewareConfig, url: page }), `${page} is not covered by the middleware matcher`);
  }

  // The root of each area is a page too, so losing a root from PROTECTED_PATHS cannot hide behind a
  // nested page that happens to share the prefix.
  for (const root of SIGNED_IN_PAGE_ROOTS) assert.ok(pages.includes(`/${root}`), `the ${root} root page was not walked`);

  // Prove recursion into the deepest dynamic branches, not just a healthy-looking count.
  for (const page of ["/admin/workplace/templates/[id]", "/admin/billing/[id]", "/dashboard/invoices/[id]"]) {
    assert.ok(pages.includes(page), `${page} was not walked`);
  }
});

/** The name of a direct call, e.g. `isProtectedPath` in `isProtectedPath(path)`. */
function calledName(node: ts.Node): string | null {
  if (!ts.isCallExpression(node)) return null;
  return ts.isIdentifier(node.expression) ? node.expression.text : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : null;
}

/** True for a direct `await auth.protect()` that runs before any return/throw in its block. */
function isDirectAwaitedProtect(statement: ts.Statement): boolean {
  if (ts.isBlock(statement)) {
    for (const child of statement.statements) {
      if (isDirectAwaitedProtect(child)) return true;
      if (ts.isReturnStatement(child) || ts.isThrowStatement(child)) return false;
    }
    return false;
  }
  if (!ts.isExpressionStatement(statement) || !ts.isAwaitExpression(statement.expression)) return false;
  return calledName(statement.expression.expression) === "protect";
}

/** The body of the callback passed to the default `clerkMiddleware(...)` export. */
function defaultMiddlewareCallback(source: ts.SourceFile): ts.Node | null {
  for (const statement of source.statements) {
    if (!ts.isExportAssignment(statement) || statement.isExportEquals) continue;
    const expression = statement.expression;
    if (!ts.isCallExpression(expression) || calledName(expression) !== "clerkMiddleware") continue;
    const [callback] = expression.arguments;
    if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return callback.body;
  }
  return null;
}

function appliesProtectedPolicy(text: string): boolean {
  const source = ts.createSourceFile("middleware.ts", text, ts.ScriptTarget.Latest, true);
  const callback = defaultMiddlewareCallback(source);
  if (!callback) return false;

  let applies = false;
  const visit = (node: ts.Node) => {
    if (ts.isIfStatement(node) && calledName(node.expression) === "isProtectedPath" && isDirectAwaitedProtect(node.thenStatement)) applies = true;
    ts.forEachChild(node, visit);
  };
  visit(callback);
  return applies;
}

test("the middleware applies the protected-path decision before auth.protect", () => {
  assert.ok(
    appliesProtectedPolicy(readFileSync(join(process.cwd(), "src", "middleware.ts"), "utf8")),
    "middleware no longer awaits auth.protect() directly after isProtectedPath()",
  );
});

test("the middleware policy check rejects a missing, unused, non-awaited or dead protect call", () => {
  const callback = (body: string) => `export default clerkMiddleware(async (auth, req) => { ${body} });`;
  assert.equal(appliesProtectedPolicy(callback("if (isProtectedPath(req.nextUrl.pathname)) await auth.protect();")), true);

  for (const fixture of [
    callback("if (isProtectedPath(req.nextUrl.pathname)) { auth.protect(); }"),
    callback("if (isProtectedPath(req.nextUrl.pathname)) { void auth.protect(); }"),
    callback("if (isProtectedPath(req.nextUrl.pathname)) { if (false) await auth.protect(); }"),
    callback("if (isProtectedPath(req.nextUrl.pathname)) { return; await auth.protect(); }"),
    callback("if (false && isProtectedPath(req.nextUrl.pathname)) await auth.protect();"),
    "function unused(auth, path) { if (isProtectedPath(path)) await auth.protect(); }\nexport default clerkMiddleware(async () => {});",
  ]) {
    assert.equal(appliesProtectedPolicy(fixture), false, fixture);
  }
});

test("the public site and the self-guarded APIs are not stopped by middleware", () => {
  // The full API split is proved route by route below; these two are the decisive ones: counting must
  // reach an anonymous visitor, and the cron must reach a caller with only CRON_SECRET.
  for (const path of ["/", "/pricing", "/book", "/track", "/faq", "/services", "/sign-in", "/api/analytics", "/api/cron/appointments"]) {
    assert.equal(isProtectedPath(path), false, path);
  }
  // A prefix is a path segment, not a string prefix.
  assert.equal(isProtectedPath("/administrator"), false);
  assert.equal(isProtectedPath("/api/documents-export"), false);
});

test("every API route is either protected by middleware or listed as self-guarded", () => {
  const routes = apiRoutePaths();
  assert.ok(routes.length > 20, `expected to find the API routes, found ${routes.length}`);
  // Route by route, not by prefix: a new file under /api/chat or /api/workplace must be listed with its
  // own guard before this passes. tests/self-guarded-routes.test.ts then proves the guard is really there.
  const selfGuarded = new Set(SELF_GUARDED_ROUTES.map((entry) => entry.path));

  for (const route of routes) {
    const protectedByMiddleware = under(route, PROTECTED_PATHS);
    assert.ok(protectedByMiddleware || selfGuarded.has(route), `${route} is neither protected nor listed as self-guarded`);
    assert.ok(!(protectedByMiddleware && selfGuarded.has(route)), `${route} is in both lists`);
  }

  for (const path of selfGuarded) {
    assert.ok(routes.includes(path), `${path} is listed as self-guarded but no route file exports it`);
  }
});

test("every response carries the hardening headers", async () => {
  const headers = Object.fromEntries((await globalHeaders()).map((header) => [header.key, header.value]));

  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(headers["Strict-Transport-Security"]!, /max-age=63072000/);
  assert.match(headers["Strict-Transport-Security"]!, /includeSubDomains/);
  assert.equal(headers["Cross-Origin-Opener-Policy"], "same-origin");
  assert.equal(headers["Cross-Origin-Resource-Policy"], "same-origin");
  assert.equal(headers["X-Permitted-Cross-Domain-Policies"], "none");
  assert.equal(headers["X-DNS-Prefetch-Control"], "off");
  for (const denied of ["camera=()", "microphone=()", "geolocation=()", "payment=()", "usb=()"]) {
    assert.ok(headers["Permissions-Policy"]!.includes(denied), denied);
  }
  assert.equal(nextConfig.poweredByHeader, false);
});

test("the content security policy allows the third-party hosts the app loads", async () => {
  const directives = await cspDirectives();
  const required: Record<string, readonly string[]> = {
    // Google Maps is embedded on the home and contact pages; Turnstile renders its widget in a frame.
    "frame-src": ["https://www.google.com", "https://challenges.cloudflare.com", "https://*.clerk.accounts.dev", "https://*.protect.clerk.com"],
    // Clerk's scripts, Turnstile, and Clerk Protect all have to load for sign-in to work.
    "script-src": ["https://*.clerk.accounts.dev", "https://*.protect.clerk.com", "https://challenges.cloudflare.com"],
    // Sign-in requests, including Clerk Protect's port probes, go here.
    "connect-src": ["https://*.clerk.accounts.dev", "https://*.protect.clerk.com", "https://*.protect.clerk.com:*"],
    // Clerk serves profile images from here.
    "img-src": ["https://img.clerk.com"],
  };

  for (const [directive, hosts] of Object.entries(required)) {
    const sources = directives[directive];
    assert.ok(sources, `${directive} is missing from the Content-Security-Policy`);
    for (const host of hosts) {
      assert.ok(sources.includes(host), `${host} must be allowed by ${directive}; removing it breaks sign-in or the map in production`);
    }
  }

  // Production can use Clerk's custom Frontend API domain instead of *.clerk.accounts.dev. An empty
  // NEXT_PUBLIC_CLERK_FAPI_URL falls back to the host encoded in the publishable key, as next.config does.
  const clerkFrontendApi = resolveClerkFrontendApi();
  if (clerkFrontendApi) {
    for (const directive of ["script-src", "connect-src", "frame-src"]) {
      assert.ok(directives[directive]!.includes(clerkFrontendApi), `${clerkFrontendApi} must be allowed by ${directive}`);
    }
  }
});

test("the Clerk Frontend API host is derived from a publishable key", () => {
  const key = `pk_test_${Buffer.from("clerk.example.com$").toString("base64")}`;
  assert.equal(clerkFrontendApiFromKey(key), "https://clerk.example.com");
  assert.equal(clerkFrontendApiFromKey(undefined), "");
  assert.equal(clerkFrontendApiFromKey("not-a-publishable-key"), "");
});

test("an empty FAPI URL falls back to the publishable key host", () => {
  const key = `pk_test_${Buffer.from("clerk.example.com$").toString("base64")}`;
  assert.equal(resolveClerkFrontendApi("", key), "https://clerk.example.com");
  assert.equal(resolveClerkFrontendApi("  ", key), "https://clerk.example.com");
  assert.equal(resolveClerkFrontendApi("https://clerk.custom.example", key), "https://clerk.custom.example");
});

test("a custom Clerk Frontend API host is allowed by every directive that needs it", () => {
  const host = resolveClerkFrontendApi("", `pk_test_${Buffer.from("clerk.example.com$").toString("base64")}`);
  const directives = parseCsp(buildContentSecurityPolicy({ clerkFrontendApi: host, isProduction: true }));
  for (const directive of ["script-src", "connect-src", "frame-src"]) {
    assert.ok(directives[directive]!.includes(host), `${directive} must allow the custom Clerk Frontend API host`);
  }
});

test("the content security policy closes the usual holes", async () => {
  const directives = await cspDirectives();

  assert.deepEqual(directives["default-src"], ["'self'"]);
  assert.deepEqual(directives["object-src"], ["'none'"]);
  assert.deepEqual(directives["frame-ancestors"], ["'none'"]);
  assert.deepEqual(directives["base-uri"], ["'self'"]);
  assert.deepEqual(directives["form-action"], ["'self'"]);
  assert.ok(directives["script-src"]!.includes("'self'"));
  assert.ok(directives["connect-src"]!.includes("'self'"));
  assert.ok(!directives["script-src"]!.includes("*"), "no bare wildcard script source");
});

test("staff and customer areas are kept out of search results, the storefront is not", async () => {
  const entries = await headerEntries;
  const noIndex = entries.filter((entry) => entry.headers.some((header) => header.key === "X-Robots-Tag"));

  assert.deepEqual(noIndex.map((entry) => entry.source).sort(), ["/admin/:path*", "/api/:path*", "/dashboard/:path*", "/staff-mfa"]);
  for (const entry of noIndex) {
    assert.match(entry.headers.find((header) => header.key === "X-Robots-Tag")!.value, /noindex/);
  }
  assert.ok(!entries.find((entry) => entry.source === "/:path*")!.headers.some((header) => header.key === "X-Robots-Tag"), "public pages stay indexable");
});
