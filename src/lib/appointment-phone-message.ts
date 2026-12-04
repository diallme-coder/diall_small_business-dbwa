// The words of an appointment SMS or WhatsApp message. Pure, so tests and the sender share one copy;
// the sending lives in appointment-phone.ts. Times are shown on the New York wall clock, like email.
import type { AppointmentService } from "@prisma/client";
import type { Business } from "./business-profile";
import { formatBusinessDate, formatBusinessTime } from "./business-time";
import { APPOINTMENT_SERVICE } from "./status-display";

export type AppointmentPhoneKind = "confirmation" | "reminder";

export type AppointmentPhoneInput = {
  kind: AppointmentPhoneKind;
  service: AppointmentService;
  startsAt: Date;
  /** The name the customer booked with. Only the first word is used, for the greeting. */
  name: string;
  /** A counter booking is already agreed with the customer, so its confirmation does not promise a call. */
  confirmed?: boolean;
};

const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] || "there";

/** The sentence that changes between a website booking, a counter booking and the reminder. */
function opener(input: AppointmentPhoneInput): string {
  if (input.kind === "reminder") return "this is a reminder of your appointment";
  return input.confirmed
    ? "your appointment is booked and confirmed"
    : "your appointment is booked, and we will call you to confirm the time";
}

/**
 * One short text carrying the service, New York time, office address and the number to call. SMS is
 * charged by the segment, so the checklist and links stay in the email. The opt-out line is required
 * for US application-to-person SMS; Twilio handles the STOP reply itself.
 */
export function appointmentPhoneMessage(input: AppointmentPhoneInput, business: Business): string {
  const service = APPOINTMENT_SERVICE[input.service].label;
  const when = `${formatBusinessDate(input.startsAt)} at ${formatBusinessTime(input.startsAt)} (New York time)`;
  const details = input.kind === "confirmation"
    ? input.confirmed
      ? `your ${service} appointment is booked and confirmed for ${when} at ${business.fullAddress}.`
      : `your ${service} appointment is booked for ${when} at ${business.fullAddress}. We will call you to confirm the time.`
    : `Reminder: your ${service} appointment is ${when} at ${business.fullAddress}.`;

  // Plain ASCII in the fixed copy keeps the message in GSM-7, which is two thirds cheaper per segment
  // than the UCS-2 encoding a typographic dash would force. A customer's accented name can still
  // switch an individual message to UCS-2, but the template itself should not.
  return `Hi ${firstNameOf(input.name)}, ${details} Need to change or cancel? Call ${business.phone}. Reply STOP to opt out. - ${business.name}`;
}

/**
 * Values for an approved WhatsApp template. The template body must be:
 *
 *   Hi {{1}}, {{2}}. Service: {{3}}. When: {{4}} at {{5}} (New York time).
 *   Where: {{6}}. Need to change or cancel? Call {{7}}. — {{8}}.
 *
 * Create that template in the WhatsApp Business account and put its Content SID in
 * TWILIO_WHATSAPP_CONTENT_SID. Twilio wants a JSON object keyed "1"…"8", not an array. Keep the final
 * period after {{8}}: WhatsApp rejects templates that end on a variable.
 */
export function appointmentWhatsAppContentVariables(input: AppointmentPhoneInput, business: Business): string {
  const values = [
    firstNameOf(input.name),
    opener(input),
    APPOINTMENT_SERVICE[input.service].label,
    formatBusinessDate(input.startsAt),
    formatBusinessTime(input.startsAt),
    business.fullAddress,
    business.phone,
    business.name,
  ];
  return JSON.stringify(Object.fromEntries(values.map((value, index) => [String(index + 1), value])));
}
