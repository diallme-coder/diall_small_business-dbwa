// One customer-facing label (and badge tone) per enum value. Client-safe: Prisma enums are imported as types only.
import type {
  AppointmentService,
  AppointmentStatus,
  DocumentCategory,
  DocumentStatus,
  ImageStatus,
  InvoiceStatus,
  LineKind,
  MessageStatus,
  PaymentMethod,
  QuoteStatus,
  ReturnStatus,
  ReturnType,
  ShipmentStatus,
} from "@prisma/client";
import type { Tone } from "@/components/ui";

export type StatusDisplay = { label: string; tone: Tone };
export type LabelDisplay = { label: string };

export const APPOINTMENT_STATUS: Record<AppointmentStatus, StatusDisplay> = {
  REQUESTED: { label: "Requested", tone: "warning" },
  CONFIRMED: { label: "Confirmed", tone: "success" },
  COMPLETED: { label: "Completed", tone: "info" },
  CANCELLED: { label: "Cancelled", tone: "neutral" },
  NO_SHOW: { label: "No-show", tone: "danger" },
};

export const APPOINTMENT_SERVICE: Record<AppointmentService, LabelDisplay> = {
  TAX_CONSULTATION: { label: "Tax Consultation" },
  TAX_FILING: { label: "Tax Filing" },
  BUSINESS_TAX: { label: "Business Tax Services" },
};

export const DOCUMENT_STATUS: Record<DocumentStatus, StatusDisplay> = {
  PENDING_UPLOAD: { label: "Upload not finished", tone: "warning" },
  RECEIVED: { label: "Received", tone: "info" },
  REVIEWED: { label: "Reviewed", tone: "success" },
  REJECTED: { label: "Needs a new copy", tone: "danger" },
  DELETED: { label: "Deleted", tone: "neutral" },
};

export const DOCUMENT_CATEGORY: Record<DocumentCategory, LabelDisplay> = {
  W2: { label: "W-2" },
  FORM_1099: { label: "1099" },
  DRIVER_LICENSE: { label: "Driver License" },
  PASSPORT: { label: "Passport" },
  TAX_DOCUMENT: { label: "Tax Documents" },
  BUSINESS_DOCUMENT: { label: "Business Documents" },
};

export const RETURN_STATUS: Record<ReturnStatus, StatusDisplay> = {
  DOCUMENTS_NEEDED: { label: "Documents needed", tone: "warning" },
  IN_PREPARATION: { label: "In preparation", tone: "info" },
  READY_FOR_REVIEW: { label: "Ready for your review", tone: "info" },
  FILED: { label: "Filed", tone: "info" },
  ACCEPTED: { label: "Accepted by the IRS", tone: "success" },
  REJECTED: { label: "Rejected, we will contact you", tone: "danger" },
};

/** `label` is the short staff form; `title` is the customer card's wording, where a W-7 is an application. */
export const RETURN_TYPE: Record<ReturnType, LabelDisplay & { title: string }> = {
  INDIVIDUAL: { label: "Individual", title: "Individual return" },
  BUSINESS: { label: "Business", title: "Business return" },
  ITIN_W7: { label: "ITIN (W-7)", title: "ITIN (W-7) application" },
};

export const SHIPMENT_STATUS: Record<ShipmentStatus, StatusDisplay> = {
  RECEIVED: { label: "Received at our office", tone: "neutral" },
  IN_TRANSIT: { label: "In transit", tone: "info" },
  ARRIVED: { label: "Arrived in destination city", tone: "info" },
  READY_FOR_PICKUP: { label: "Ready for pickup", tone: "warning" },
  DELIVERED: { label: "Picked up", tone: "success" },
  EXCEPTION: { label: "Delayed", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "neutral" },
};

export const QUOTE_STATUS: Record<QuoteStatus, StatusDisplay> = {
  NEW: { label: "New", tone: "warning" },
  QUOTED: { label: "Quoted", tone: "info" },
  CLOSED: { label: "Closed", tone: "neutral" },
};

export const MESSAGE_STATUS: Record<MessageStatus, StatusDisplay> = {
  NEW: { label: "New", tone: "warning" },
  READ: { label: "Read", tone: "neutral" },
  ARCHIVED: { label: "Archived", tone: "neutral" },
};

export const INVOICE_STATUS: Record<InvoiceStatus, StatusDisplay> = {
  OPEN: { label: "Open", tone: "warning" },
  PAID: { label: "Paid", tone: "success" },
  DISPUTED: { label: "Disputed", tone: "danger" },
  VOID: { label: "Void", tone: "neutral" },
  REFUNDED: { label: "Refunded", tone: "neutral" },
};

export const PAYMENT_METHOD: Record<PaymentMethod, LabelDisplay> = {
  STRIPE: { label: "Online card" },
  CASH: { label: "Cash (in store)" },
  CARD_IN_STORE: { label: "Card (in store)" },
};

export const LINE_KIND: Record<LineKind, LabelDisplay> = {
  TAX_SERVICE: { label: "Tax service" },
  SHIPPING: { label: "Shipping" },
  NOTARY: { label: "Notary" },
  PRINTING: { label: "Printing" },
  OTHER: { label: "Other" },
};

export const IMAGE_STATUS: Record<ImageStatus, StatusDisplay> = {
  UPLOADING: { label: "Uploading", tone: "neutral" },
  PENDING: { label: "Waiting for review", tone: "warning" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Rejected", tone: "danger" },
};
