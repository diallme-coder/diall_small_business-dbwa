import { db } from "@/lib/db";
import { logInput, logOutput } from "@/lib/activity";
import { getStaffForApi } from "@/lib/auth";
import { getBusiness } from "@/lib/business-settings";
import { formatBusinessDate } from "@/lib/business-time";
import { siteUrl } from "@/lib/site-url";
import { jsonError } from "@/lib/http";
import { pickupOffice } from "@/lib/niger-shipping";
import { buildLabelPdf } from "./label-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getStaffForApi();
  if (!user) return jsonError(403, "Only staff with two-step sign-in can print labels.");

  const { id } = await params;
  const shipment = await db.shipment.findUnique({ where: { id } });
  if (!shipment) return jsonError(404, "Shipment not found.");

  const business = await getBusiness();
  await logOutput(user, "shipping", "label.printed", `Printed the label for shipment ${shipment.trackingNumber}`, { type: "shipment", id: shipment.id });
  const pdf = await buildLabelPdf({
    business: { name: business.name, phone: business.phone },
    routeText: shipment.direction === "US_TO_NIGER" ? "UNITED STATES  >>  NIGER" : "NIGER  >>  UNITED STATES",
    sender: { name: shipment.senderName, phone: shipment.senderPhone },
    recipient: { name: shipment.recipientName, phone: shipment.recipientPhone, city: shipment.destCity },
    pickupOffice: pickupOffice(shipment.direction, business),
    weightLb: shipment.weightLb.toString(),
    trackingNumber: shipment.trackingNumber,
    trackUrl: `${siteUrl().replace(/^https?:\/\//, "")}/track`,
    dateText: formatBusinessDate(shipment.createdAt),
  });

  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="label-${shipment.trackingNumber}.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}
