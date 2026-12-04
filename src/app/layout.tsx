import type { Metadata, Viewport } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { getBusiness } from "@/lib/business-settings";
import { getAppearance } from "@/lib/appearance-store";
import { themeCss } from "@/lib/appearance";
import { fontClassesFor } from "@/lib/fonts";
import { siteUrl } from "@/lib/site-url";
import "./globals.css";

// Every font an admin can choose is loaded in src/lib/fonts.ts, with preload: false so none is preloaded.
// Only the published look's two classes go on <html>, so those are the only families a visitor fetches. The
// appearance admin puts its draft pair's classes on the preview box itself, so staff can try another font
// without that family being pulled into any public page.

export async function generateMetadata(): Promise<Metadata> {
  const { name } = await getBusiness();
  return {
    metadataBase: new URL(siteUrl()),
    title: { default: `${name} | Tax Preparation & Shipping in the Bronx`, template: `%s | ${name}` },
    description: "Tax preparation, ITIN help, bookkeeping, notary, money transfer and United States–Niger shipping in the Bronx, NY.",
    openGraph: {
      type: "website",
      locale: "en_US",
      siteName: name,
      title: `${name} | Tax Preparation & Shipping in the Bronx`,
      description: "Tax preparation, ITIN help, bookkeeping, notary, money transfer and United States–Niger shipping in the Bronx, NY.",
    },
    twitter: { card: "summary", title: name },
  };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const look = await getAppearance();
  return (
    <html lang="en" className={fontClassesFor(look.bodyFont, look.displayFont)}>
      <body className="min-h-dvh bg-paper text-ink antialiased font-sans">
        {/* The published colors and fonts. Values come from the validated look only (see themeCss). */}
        <style dangerouslySetInnerHTML={{ __html: themeCss(look) }} />
        <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up">
          {children}
        </ClerkProvider>
      </body>
    </html>
  );
}
