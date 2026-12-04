import Link from "next/link";
import { getBusiness } from "@/lib/business-settings";
import { bookableServices } from "@/lib/business-profile";
import { contactLinks } from "./contact-links";
import { Icon } from "./Icon";

// One cell of the bar: an icon over a short label, 56px tall so the target is comfortable on a phone.
const cell =
  "flex min-h-14 flex-col items-center justify-center gap-0.5 px-2 py-1.5 text-[13px] font-semibold focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-signal";

/**
 * The three things a visitor on a phone most often wants: call, message, book.
 * Hidden from lg up, where the header already shows the phone number and the booking button.
 * Purely server-rendered: no state, so it adds no JavaScript.
 */
export async function StickyActionBar() {
  const business = await getBusiness();
  const { phoneHref, whatsappHref } = contactLinks(business);
  const canBook = bookableServices(business.services).length > 0;
  // The saved number is digits only; a partial number would produce a dead WhatsApp link.
  const canWhatsApp = business.whatsapp.replace(/\D/g, "").length >= 10;
  const columns = 1 + (canWhatsApp ? 1 : 0) + (canBook ? 1 : 0);
  if (columns === 1) return null;
  return (
    <nav
      aria-label="Quick actions"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-2px_12px_rgba(15,23,42,0.12)] backdrop-blur lg:hidden print:hidden"
    >
      <div className={`grid divide-x divide-line ${columns === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
        <a href={phoneHref} data-track="cta.phone.call" className={`${cell} text-navy hover:bg-navy-50`}>
          <Icon name="phone" className="size-5" />
          Call
          <span className="sr-only"> {business.phone}</span>
        </a>
        {canWhatsApp && (
          <a
            href={whatsappHref}
            data-track="cta.phone.whatsapp"
            target="_blank"
            rel="noopener noreferrer"
            className={`${cell} text-navy hover:bg-navy-50`}
          >
            <Icon name="chat" className="size-5" />
            WhatsApp
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        {canBook && (
          <Link href="/book" data-track="cta.phone.book" className={`${cell} bg-signal-dark text-white hover:bg-signal-deep`}>
            <Icon name="calendar" className="size-5" />
            Book
          </Link>
        )}
      </div>
    </nav>
  );
}
