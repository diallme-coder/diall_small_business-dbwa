import { BUSINESS } from "./business";
import { anyTaxService, WEEKDAY_NAMES, type Business } from "./business-profile";
import { siteUrl } from "./site-url";

// schema.org structured data for search engines and local results. Everything here comes from the
// saved business details, so the markup never claims a rating, review, award or credential the store
// has not published on the site itself.

export type JsonLdObject = Record<string, unknown>;

const SCHEMA = "https://schema.org/";

/**
 * JSON for a <script type="application/ld+json"> block. "<" is escaped as \u003c so no saved value
 * can close the script element early.
 */
export function serializeJsonLd(data: JsonLdObject): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** What the store does, in the words the services are listed under on the site. */
function serviceSummary(business: Business): string {
  const { services } = business;
  const parts: Array<string | false> = [
    anyTaxService(services) && "tax preparation",
    services.itin && "ITIN application help",
    services.bookkeeping && "bookkeeping",
    services.notary && "notary public services",
    services.moneyTransfer && "money transfers",
    services.shipping && "shipping between the United States and Niger",
    services.printing && "printing, copies and scanning",
  ];
  const offered = parts.filter((part): part is string => Boolean(part));
  const where = `${business.address.city}, ${business.address.state}`;
  return offered.length > 0
    ? `${business.name} in ${where}: ${offered.join(", ")}.`
    : `${business.name} in ${where}, at ${business.fullAddress}.`;
}

/**
 * The store itself: who it is, where it is, when it is open and what languages it speaks.
 * Deliberately no offers, prices, ratings or reviews: "starting at" prices depend on the work and
 * must not be published as fixed offers, and sample data must never reach a search index.
 */
export function localBusinessJsonLd(business: Business): JsonLdObject {
  const base = siteUrl();
  const { services } = business;

  const openingHours = business.hours.flatMap((row) =>
    "closed" in row
      ? []
      : [
          {
            "@type": "OpeningHoursSpecification",
            dayOfWeek: row.days.map((day) => `${SCHEMA}${WEEKDAY_NAMES[day]}`),
            opens: row.open,
            closes: row.close,
          },
        ],
  );

  const areaServed: JsonLdObject[] = [
    { "@type": "City", name: business.address.city },
    { "@type": "State", name: "New York" },
    ...(services.shipping ? [{ "@type": "Country", name: "Niger" }] : []),
  ];

  return {
    "@context": SCHEMA,
    "@type": anyTaxService(services) ? ["LocalBusiness", "TaxPreparation"] : "LocalBusiness",
    "@id": `${base}/#business`,
    name: business.name,
    legalName: business.legalName,
    description: serviceSummary(business),
    url: base,
    telephone: business.phoneE164,
    email: business.email,
    currenciesAccepted: "USD",
    address: {
      "@type": "PostalAddress",
      streetAddress: business.address.line1,
      addressLocality: business.address.city,
      addressRegion: business.address.state,
      postalCode: business.address.zip,
      addressCountry: "US",
    },
    areaServed,
    availableLanguage: BUSINESS.languages,
    openingHoursSpecification: openingHours,
    // Only a link the store itself published in Admin → Business settings.
    ...(business.googleReviewsUrl ? { sameAs: [business.googleReviewsUrl] } : {}),
  };
}

/** A question and its answer, as the FAQ page renders them. */
type FaqEntry = { question: string; answer: ReadonlyArray<{ text: string }> };

/** Question/answer markup for the FAQ page. Null when there are no questions to publish. */
export function faqPageJsonLd(items: ReadonlyArray<FaqEntry>): JsonLdObject | null {
  if (items.length === 0) return null;
  return {
    "@context": SCHEMA,
    "@type": "FAQPage",
    "@id": `${siteUrl()}/faq#faq`,
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer.map((paragraph) => paragraph.text).join(" ") },
    })),
  };
}

/** Breadcrumb trail for inner pages: home first, the current page last. */
export function breadcrumbJsonLd(trail: ReadonlyArray<{ name: string; path: string }>): JsonLdObject {
  const base = siteUrl();
  return {
    "@context": SCHEMA,
    "@type": "BreadcrumbList",
    itemListElement: trail.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: `${base}${crumb.path}`,
    })),
  };
}
