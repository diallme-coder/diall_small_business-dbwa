import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { getAppearanceDraft } from "@/lib/appearance-store";
import { db } from "@/lib/db";
import { formatBusinessDateTime } from "@/lib/business-time";
import { getBusiness } from "@/lib/business-settings";
import { FONT_CLASS } from "@/lib/fonts";
import { AppearanceForm } from "./AppearanceForm";

export const metadata: Metadata = { title: "Website appearance" };
export const dynamic = "force-dynamic";

export default async function AppearancePage() {
  await requireAdmin();
  const [{ draft, hasDraft, updatedAt }, images, business] = await Promise.all([
    getAppearanceDraft(),
    db.libraryImage.findMany({
      where: { status: "APPROVED" },
      select: { id: true, title: true, altText: true, width: true, height: true },
      orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
      take: 200,
    }),
    getBusiness(),
  ]);
  // The chosen picture may sit past the 200 options above; add it so its preview uses its real size.
  if (draft.headerImageId && !images.some((image) => image.id === draft.headerImageId)) {
    const chosen = await db.libraryImage.findFirst({
      where: { id: draft.headerImageId, status: "APPROVED" },
      select: { id: true, title: true, altText: true, width: true, height: true },
    });
    if (chosen) images.push(chosen);
  }

  return (
    <>
      <PageHeader
        title="Website appearance"
        description="Choose a design, fine-tune your colors and fonts, then preview the homepage. Save a draft first; visitors see changes only after you publish."
      />
      <p className="mb-6 text-sm text-ink-muted">
        {hasDraft && updatedAt
          ? `Draft last saved ${formatBusinessDateTime(updatedAt)}.`
          : "No draft yet. The form starts from the look the website uses now."}
      </p>
      <AppearanceForm initial={draft} images={images} businessName={business.name} fontClasses={FONT_CLASS} />
    </>
  );
}
