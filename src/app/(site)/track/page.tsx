import type { Metadata } from "next";
import { ShipmentProgress, ShipmentTimeline } from "@/components/shipping/ShipmentTimeline";
import { TrackLookup, type TrackLookupOutcome } from "@/components/shipping/TrackLookup";
import { TrackingForm } from "@/components/shipping/TrackingForm";
import { Badge, Card, Notice } from "@/components/ui";
import { getBusiness } from "@/lib/business-settings";
import { db } from "@/lib/db";
import { DISCLAIMERS } from "@/lib/disclaimers";
import { DIRECTION_LABEL, isTrackingNumber, normalizeTrackingNumber, pickupOffice } from "@/lib/niger-shipping";
import { RATE_LIMIT_MESSAGE } from "@/lib/public-forms";
import { recordHitAndCheckLimit } from "@/lib/rate-limit";
import { SHIPMENT_STATUS } from "@/lib/status-display";

export const metadata: Metadata = {
  title: "Track a Package",
  description: "Track a package shipped between the United States and Niger with your DN tracking number.",
  alternates: { canonical: "/track" },
  robots: { index: true, follow: true },
};

type Lookup =
  | { kind: "none"; outcome: "none" }
  | { kind: "error"; outcome: Exclude<TrackLookupOutcome, "none" | "found">; message: string }
  | { kind: "found"; outcome: "found"; shipment: NonNullable<Awaited<ReturnType<typeof findShipment>>> };

// Only what the customer needs to follow the package: no names, phone numbers or contents.
function findShipment(trackingNumber: string) {
  return db.shipment.findUnique({
    where: { trackingNumber },
    select: {
      trackingNumber: true,
      direction: true,
      destCity: true,
      status: true,
      events: { select: { id: true, status: true, location: true, note: true, createdAt: true }, orderBy: { createdAt: "desc" } },
    },
  });
}

async function lookUp(raw: string | undefined): Promise<Lookup> {
  if (!raw?.trim()) return { kind: "none", outcome: "none" };
  if (!isTrackingNumber(raw)) return { kind: "error", outcome: "invalid", message: "Tracking numbers start with DN followed by 8 letters and numbers, for example DN7K4M9QX2." };
  if (await recordHitAndCheckLimit("track", 30)) return { kind: "error", outcome: "rate_limited", message: RATE_LIMIT_MESSAGE };
  const shipment = await findShipment(normalizeTrackingNumber(raw));
  return shipment
    ? { kind: "found", shipment, outcome: "found" }
    : { kind: "error", outcome: "not_found", message: "We could not find a package with that number. Check the number on your receipt, or call us." };
}

export default async function TrackPage({ searchParams }: { searchParams: Promise<{ number?: string | string[] }> }) {
  const params = await searchParams;
  const raw = Array.isArray(params.number) ? params.number[0] : params.number;
  const result = await lookUp(raw);
  const business = await getBusiness();

  return (
    <div className="mx-auto max-w-3xl space-y-8 px-4 py-10">
      <TrackLookup outcome={result.outcome} />
      <header className="space-y-2">
        <h1 className="text-3xl font-bold tracking-tight text-ink">Track a Package</h1>
        <p className="text-ink-muted">Enter the tracking number from your receipt to see where your package is between the United States and Niger.</p>
      </header>

      <Card>
        <TrackingForm defaultNumber={raw ?? ""} error={result.kind === "error" ? result.message : undefined} />
      </Card>

      {result.kind === "found" && (
        <Card className="space-y-6" aria-live="polite">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold uppercase tracking-wide text-ink-muted">Tracking number</p>
              <p className="font-mono text-2xl font-bold text-ink">{result.shipment.trackingNumber}</p>
              <p className="mt-1 text-ink-muted">
                {DIRECTION_LABEL[result.shipment.direction]} · to {result.shipment.destCity}
              </p>
            </div>
            <Badge tone={SHIPMENT_STATUS[result.shipment.status].tone}>{SHIPMENT_STATUS[result.shipment.status].label}</Badge>
          </div>
          {result.shipment.status !== "CANCELLED" && result.shipment.status !== "EXCEPTION" && <ShipmentProgress status={result.shipment.status} />}
          {result.shipment.status === "READY_FOR_PICKUP" && (
            <Notice tone="success">
              The recipient can pick up the package at <strong>{pickupOffice(result.shipment.direction, business)}</strong>. Please bring a photo ID.
            </Notice>
          )}
          <section aria-labelledby="history-heading" className="space-y-4">
            <h2 id="history-heading" className="text-lg font-bold text-ink">
              History
            </h2>
            <ShipmentTimeline events={result.shipment.events} />
          </section>
        </Card>
      )}

      <Notice tone="neutral">{DISCLAIMERS.shipping}</Notice>
    </div>
  );
}
