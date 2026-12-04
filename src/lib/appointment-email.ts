import "server-only";
import { after } from "next/server";
import type { AppointmentService } from "@prisma/client";
import { confirmationCoversReminder } from "./appointments";
import { phoneSendAvailable, sendAppointmentPhone } from "./appointment-phone";
import { appointmentMessageForSite, type AppointmentEmailKind } from "./appointment-message";
import type { Business } from "./business-profile";
import { db } from "./db";
import { emailConfigured, sendEmail, type EmailOutcome } from "./email";
import { normalizePhone } from "./phone";

type AppointmentForEmail = { service: AppointmentService; startsAt: Date; name: string; language: string; confirmed?: boolean };

/**
 * Sends one appointment email through the same Resend account the shipping emails use. Never throws:
 * a booking is kept even when the email cannot go out, and the daily cron retries a failed reminder.
 */
export async function sendAppointmentEmail(kind: AppointmentEmailKind, to: string, appointment: AppointmentForEmail, business: Business): Promise<EmailOutcome> {
  const built = appointmentMessageForSite({ kind, ...appointment }, business);
  if (!built.ok) {
    console.error("Appointment email: could not build the message", built.error);
    return { sent: false, reason: "The appointment email could not be built." };
  }
  return sendEmail({ to, ...built.message, replyTo: business.email });
}

type ConfirmationBooking = {
  id: string;
  service: AppointmentService;
  startsAt: Date;
  email: string | null;
  phone: string | null;
  /** The customer's WhatsApp opt-in; only meaningful when phone is set. */
  whatsapp: boolean;
  name: string;
  /** The language chosen on the booking; the email follows it. */
  language: string;
  /** True when staff booked it at the counter, so the message does not promise a call to confirm the time. */
  confirmed?: boolean;
};

type ConfirmationChannel =
  | { kind: "email"; to: string }
  | { kind: "phone"; to: string };

/**
 * The written confirmation both booking paths send: the time, the address and what to bring by email,
 * and the same essentials by SMS or WhatsApp when a phone is on file and the visitor agreed to texts.
 * It goes out after the action has answered, so Resend and Twilio can take their seconds without
 * holding up a visitor or a counter.
 *
 * A confirmation that goes out inside the reminder lead marks each successful channel, so the cron
 * does not repeat the same details. The channels are marked independently as soon as each send
 * succeeds: a failed email does not suppress the reminder text, and a slow text does not leave a
 * successful email unmarked. A failed send stays unmarked, and the cron's reminder is then that
 * channel's only word. Because each marker is written after its send, a cron pass between the send and
 * the update can still send one extra reminder: a rare duplicate is preferred to a lost one.
 * Nothing is sent, or marked, for a channel without an address/number or a configured service.
 */
export function sendBookingConfirmation(booking: ConfirmationBooking, business: Business): void {
  const { id, service, startsAt, email, phone, whatsapp, name, language, confirmed = false } = booking;
  const channels: ConfirmationChannel[] = [];
  if (email && emailConfigured()) channels.push({ kind: "email", to: email });
  if (phone && normalizePhone(phone) && phoneSendAvailable(whatsapp)) channels.push({ kind: "phone", to: phone });
  if (channels.length === 0) return;

  try {
    after(async () => {
      await Promise.all(channels.map(async (channel) => {
        const outcome = channel.kind === "email"
          ? await sendAppointmentEmail("confirmation", channel.to, { service, startsAt, name, language, confirmed }, business).catch(() => ({ sent: false as const }))
          : await sendAppointmentPhone("confirmation", channel.to, whatsapp, { service, startsAt, name, confirmed }, business).catch(() => ({ sent: false as const }));
        if (!outcome.sent) return;

        // Judge coverage at the time the message actually left, not when the booking was saved. An
        // after() callback delayed across the reminder boundary must still count as that reminder.
        const sentAt = new Date();
        if (!confirmationCoversReminder(startsAt, sentAt)) return;
        await db.appointment.update({
          where: { id },
          data: channel.kind === "email" ? { reminderSentAt: sentAt } : { phoneReminderSentAt: sentAt },
        }).catch(() => undefined);
      }));
    });
  } catch (error) {
    // Scheduling must never turn a saved booking into an error response. This normally only happens
    // outside a request scope (for example, a script), but the booking itself is already committed.
    console.error("Appointment confirmation: could not schedule after the response", error instanceof Error ? error.message : error);
  }
}
