import Link from "next/link";
import { Show, UserButton } from "@clerk/nextjs";
import { ButtonLink } from "@/components/ui";
import { getBusiness } from "@/lib/business-settings";
import { AuthLinks } from "./AuthLinks";
import { BrandLogo } from "./BrandLogo";
import { Container } from "./Container";
import { Icon } from "./Icon";
import { MobileMenu } from "./MobileMenu";
import { NavLinks } from "./NavLinks";
import { NAV_ITEMS, visibleNav } from "./nav-items";

const focusRing = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-signal";

export async function SiteHeader() {
  const business = await getBusiness();
  const navItems = visibleNav(NAV_ITEMS, business.services);
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-white/95 backdrop-blur">
      <Container className="flex h-16 items-center gap-2">
        {/* The saved business name is free text (up to 80 characters), so it is the only part of the row
            allowed to give: it clamps to two lines and ellipsises rather than pushing the menu or wrapping
            the 64px header taller. The full name stays in the DOM and in the title for the whole text. */}
        <Link href="/" title={business.name} className={`-ml-1 flex min-h-11 min-w-0 items-center gap-2.5 rounded-lg px-1 ${focusRing}`}>
          <BrandLogo className="size-9 flex-none" />
          <span className="line-clamp-2 min-w-0 font-display text-[15px] font-extrabold leading-tight tracking-tight text-navy sm:text-lg">{business.name}</span>
        </Link>

        <nav aria-label="Primary" className="ml-4 hidden shrink-0 lg:block">
          <NavLinks orientation="row" items={navItems} />
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          {/* One call control at every width: the number from 1280px, a 44px icon between 1024 and 1279,
              where the digits do not fit beside the menu. The visible number is hidden from screen readers
              so the spoken name stays the single "Call …" label at every width. */}
          <a
            href={`tel:${business.phoneE164}`}
            data-track="cta.header.call"
            className={`hidden size-11 flex-none items-center justify-center gap-2 rounded-lg px-2 font-semibold text-navy hover:bg-navy-50 lg:inline-flex xl:w-auto xl:justify-start xl:border-l xl:border-line xl:pl-4 ${focusRing}`}
          >
            <Icon name="phone" />
            <span aria-hidden="true" className="hidden xl:inline">
              {business.phone}
            </span>
            <span className="sr-only">Call {business.phone}</span>
          </a>
          <div className="hidden items-center gap-1 lg:flex">
            <AuthLinks />
          </div>
          <ButtonLink href="/book" size="md" className="max-sm:hidden" data-track="cta.header.book">
            Book now
          </ButtonLink>
          <MobileMenu>
            {/* On a phone there is no hover, so the header's two-line clamp cannot reveal a long saved
                name. The top of the sheet shows it whole, wrapping (and breaking a single very long word)
                instead of truncating; the sheet scrolls if the name plus the links run past its height. */}
            <p className="mb-1 break-words border-b border-line px-1 pb-3 pt-1 font-display text-base font-extrabold leading-snug text-navy">
              {business.name}
            </p>
            <nav aria-label="Mobile">
              <NavLinks orientation="column" items={navItems} />
            </nav>
            <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
              <ButtonLink href="/book" size="lg" className="flex-1" data-track="cta.menu.book">
                Book now
              </ButtonLink>
              <Show when="signed-out">
                <ButtonLink href="/sign-in" variant="secondary" size="lg" className="flex-1">
                  Sign in
                </ButtonLink>
              </Show>
              <Show when="signed-in">
                <ButtonLink href="/dashboard" variant="secondary" size="lg" className="flex-1">
                  Dashboard
                </ButtonLink>
                <UserButton />
              </Show>
            </div>
          </MobileMenu>
        </div>
      </Container>
    </header>
  );
}
