import "server-only";
import type { ShipmentDirection, ShipmentStatus } from "@prisma/client";
import type { Business } from "./business-profile";
import { formatBusinessDateTime } from "./business-time";
import { escapeHtml, sendEmail, type EmailOutcome } from "./email";
import { siteUrl } from "./site-url";
import { DIRECTION_LABEL, pickupOffice } from "./niger-shipping";
import { SHIPMENT_STATUS } from "./status-display";

type ShipmentForEmail = {
  trackingNumber: string;
  direction: ShipmentDirection;
  recipientName: string;
  destCity: string;
};

type UpdateForEmail = { status: ShipmentStatus; location: string; note: string | null; createdAt: Date };

/** Tells the sender about a status change. Contains no address or phone, only what the tracking page shows. */
export async function sendShipmentUpdateEmail(to: string, shipment: ShipmentForEmail, update: UpdateForEmail, business: Business): Promise<EmailOutcome> {
  const status = SHIPMENT_STATUS[update.status].label;
  let base: string;
  try {
    base = siteUrl();
  } catch (error) {
    console.error("Shipment email: could not build the tracking link", error instanceof Error ? error.message : error);
    return { sent: false, reason: "The tracking link could not be built." };
  }
  const trackUrl = `${base}/track?number=${encodeURIComponent(shipment.trackingNumber)}`;
  const pickup = update.status === "READY_FOR_PICKUP" ? `Pickup address: ${pickupOffice(shipment.direction, business)}` : null;

  const lines = [
    `Your package ${shipment.trackingNumber} (${DIRECTION_LABEL[shipment.direction]}) has a new status.`,
    "",
    `Status: ${status}`,
    `Where: ${update.location}`,
    `When: ${formatBusinessDateTime(update.createdAt)} (New York time)`,
    ...(update.note ? [`Note: ${update.note}`] : []),
    ...(pickup ? [pickup] : []),
    "",
    `Track it any time: ${trackUrl}`,
    "",
    `${business.name} · ${business.phone} · ${business.email}`,
  ];

  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#55606f">${escapeHtml(label)}</td><td style="padding:4px 0;font-weight:600">${escapeHtml(value)}</td></tr>`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2e;line-height:1.5">
<p>Your package <strong>${escapeHtml(shipment.trackingNumber)}</strong> (${escapeHtml(DIRECTION_LABEL[shipment.direction])}) has a new status.</p>
<table style="border-collapse:collapse">${row("Status", status)}${row("Where", update.location)}${row("When", `${formatBusinessDateTime(update.createdAt)} (New York time)`)}${update.note ? row("Note", update.note) : ""}${pickup ? row("Pickup address", pickupOffice(shipment.direction, business)) : ""}</table>
<p><a href="${escapeHtml(trackUrl)}" style="color:#1d3a6e;font-weight:600">Track your package</a></p>
<p style="color:#55606f;font-size:13px">${escapeHtml(business.name)} · ${escapeHtml(business.phone)} · ${escapeHtml(business.email)}</p>
</div>`;

  return sendEmail({ to, subject: `${status}: package ${shipment.trackingNumber}`, text: lines.join("\n"), html, replyTo: business.email });
}
