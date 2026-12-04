// A missing NEXT_PUBLIC_SITE_URL must stop a production build/request, not publish localhost links in
// structured data or appointment email. Development keeps the localhost convenience fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appointmentMessageForSite } from "../src/lib/appointment-message";
import { DEFAULT_PROFILE, deriveBusiness } from "../src/lib/business-profile";
import { breadcrumbJsonLd, faqPageJsonLd, localBusinessJsonLd } from "../src/lib/site-seo";
import { DEVELOPMENT_SITE_URL, siteUrl } from "../src/lib/site-url";

const BUSINESS = deriveBusiness(DEFAULT_PROFILE);
const EMAIL = {
  kind: "confirmation" as const,
  service: "TAX_FILING" as const,
  startsAt: new Date("2026-12-07T14:00:00Z"),
  name: "Ana Diall",
};

const withEnv = (env: { site?: string; nodeEnv?: string }, run: () => void) => {
  const previousSite = process.env.NEXT_PUBLIC_SITE_URL;
  const previousNodeEnv = process.env.NODE_ENV;
  if (env.site === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = env.site;
  if (env.nodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
  else Object.assign(process.env, { NODE_ENV: env.nodeEnv });
  try {
    run();
  } finally {
    if (previousSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previousSite;
    if (previousNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Object.assign(process.env, { NODE_ENV: previousNodeEnv });
  }
};

test("development keeps the localhost fallback for structured data and email", () => {
  withEnv({ nodeEnv: "development" }, () => {
    assert.equal(siteUrl(), DEVELOPMENT_SITE_URL);
    assert.equal(localBusinessJsonLd(BUSINESS).url, DEVELOPMENT_SITE_URL);
    const built = appointmentMessageForSite(EMAIL, BUSINESS);
    assert.ok(built.ok);
    assert.ok(built.message.text.includes(`${DEVELOPMENT_SITE_URL}/faq#bring`));
    assert.ok(built.message.html.includes(`${DEVELOPMENT_SITE_URL}/faq#bring`));
  });
});

test("production refuses to build links without the variable", () => {
  withEnv({ nodeEnv: "production" }, () => {
    assert.throws(() => siteUrl(), /NEXT_PUBLIC_SITE_URL is required in production/);
    assert.throws(() => localBusinessJsonLd(BUSINESS), /NEXT_PUBLIC_SITE_URL is required in production/);
    assert.throws(() => faqPageJsonLd([{ question: "What should I bring?", answer: [{ text: "Photo ID." }] }]), /NEXT_PUBLIC_SITE_URL is required in production/);
    assert.throws(() => breadcrumbJsonLd([{ name: "Home", path: "/" }]), /NEXT_PUBLIC_SITE_URL is required in production/);
    const built = appointmentMessageForSite(EMAIL, BUSINESS);
    assert.equal(built.ok, false);
    assert.match(built.ok ? "" : built.error, /NEXT_PUBLIC_SITE_URL is required in production/);
  });
});

test("production uses the configured origin without a trailing slash", () => {
  withEnv({ site: "https://www.diall.dev/", nodeEnv: "production" }, () => {
    assert.equal(siteUrl(), "https://www.diall.dev");
    assert.equal(localBusinessJsonLd(BUSINESS).url, "https://www.diall.dev");
    const built = appointmentMessageForSite(EMAIL, BUSINESS);
    assert.ok(built.ok);
    assert.ok(built.message.text.includes("https://www.diall.dev/faq#bring"));
    assert.ok(built.message.html.includes("https://www.diall.dev/faq#bring"));
  });
});

test("production refuses every localhost spelling", () => {
  for (const site of [
    "http://localhost:3000",
    "http://localhost.:3000",
    "http://localhost..:3000",
    "http://localhost.localdomain:3000",
    "http://localhost.localdomain..:3000",
    "http://127.0.0.1:3000",
    "http://0.0.0.0:3000",
    "http://[::]:3000",
    "http://[0:0:0:0:0:0:0:0]:3000",
    "http://[::1]:3000",
    "http://[::ffff:127.0.0.1]:3000",
  ]) {
    withEnv({ site, nodeEnv: "production" }, () => {
      assert.throws(() => siteUrl(), /must not point at localhost in production/, site);
      assert.throws(() => localBusinessJsonLd(BUSINESS), /must not point at localhost in production/, site);
    });
  }
});

test("a malformed origin is never used", () => {
  withEnv({ site: "not-a-url", nodeEnv: "production" }, () => {
    assert.throws(() => siteUrl(), /absolute http\(s\) URL/);
  });
});

test("development may point at localhost explicitly", () => {
  withEnv({ site: "http://localhost:3000/", nodeEnv: "development" }, () => {
    assert.equal(siteUrl(), DEVELOPMENT_SITE_URL);
  });
});

test("a Vercel production URL does not stand in for the variable", () => {
  const previous = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  process.env.VERCEL_PROJECT_PRODUCTION_URL = "diall.vercel.app";
  try {
    withEnv({ nodeEnv: "production" }, () => {
      assert.throws(() => siteUrl(), /NEXT_PUBLIC_SITE_URL is required in production/);
    });
  } finally {
    if (previous === undefined) delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    else process.env.VERCEL_PROJECT_PRODUCTION_URL = previous;
  }
});

test("whitespace is missing, not a configured origin", () => {
  withEnv({ site: "   ", nodeEnv: "production" }, () => {
    assert.throws(() => siteUrl(), /NEXT_PUBLIC_SITE_URL is required in production/);
  });
});
