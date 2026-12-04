import { logActivity } from "@/lib/activity";
import { sendAppointmentEmail } from "@/lib/appointment-email";
import { phoneMessagingConfigured, phoneSendAvailable, sendAppointmentPhone } from "@/lib/appointment-phone";
import {
  dueAppointmentWhere,
  reminderClaim,
  runAppointmentReminders,
  toReminderAppointment,
  type ReminderAppointment,
  type ReminderChannel,
  type ReminderSendOutcome,
} from "@/lib/appointment-reminders";
import { APPOINTMENTS } from "@/lib/business";
import { getBusiness } from "@/lib/business-settings";
import { sendQueuedReceiptEmails } from "@/lib/billing-receipt-email";
import { cronRefusal } from "@/lib/cron-auth";
import { db } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { retryPendingStripeEvents } from "@/lib/stripe-reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LEAD_MS = APPOINTMENTS.reminderLeadHours * 60 * 60 * 1000;

/** Stripe pending replay and receipt retries are independent of the reminder channels. */
async function recoverBilling(canEmail: boolean) {
  try {
    const pending = await retryPendingStripeEvents();
    const receipts = canEmail ? await sendQueuedReceiptEmails() : { due: 0, sent: 0, failed: 0 };
    return { pending, receipts };
  } catch (error) {
    console.error("Billing cron recovery failed.", error instanceof Error ? error.message : error);
    return { error: "billing recovery failed" as const };
  }
}

/**
 * Run hourly (see vercel.json). Sends the 24-hour reminder for every booked appointment that starts
 * inside the reminder window: email when there is an address, and SMS or WhatsApp when there is a
 * number, the appointment opted in to texts, and WhatsApp (when chosen) has a template. Each channel is claimed and marked separately,
 * so a failed email can be retried without texting twice, and a phone failure does not reset the email.
 * A channel that fails is unmarked and tried again on the next run. Protected by CRON_SECRET, which
 * Vercel sends with each run.
 */
export async function GET(request: Request) {
  const refusal = cronRefusal(request);
  if (refusal) return refusal;

  const canEmail = emailConfigured();
  const canPhone = phoneMessagingConfigured();
  // Billing recovery is independent of the reminder channels, so run it before the no-service return.
  const billing = await recoverBilling(canEmail);
  // Without either service no reminder can go out; leave every marker unmarked for when one is set up.
  if (!canEmail && !canPhone) {
    return Response.json({ due: 0, sent: 0, failed: 0, skipped: "email and text-message services not configured", billing });
  }

  const now = new Date();
  const canSms = phoneSendAvailable(false);

  const rows = await db.appointment.findMany({
    where: dueAppointmentWhere(now, { canEmail, canPhone, canSms, leadMs: LEAD_MS }),
    select: {
      id: true,
      service: true,
      startsAt: true,
      contactName: true,
      language: true,
      smsOptInPhone: true,
      reminderSentAt: true,
      phoneReminderSentAt: true,
      customer: { select: { email: true, firstName: true, phone: true, whatsapp: true } },
    },
    orderBy: { startsAt: "asc" },
    take: 200,
  });

  const business = await getBusiness();
  const due: ReminderAppointment[] = rows.map((appointment) =>
    toReminderAppointment(appointment, { canEmail, canPhone, canSms }),
  );

  // Claim each channel before sending, so two overlapping runs cannot both send it. Independent
  // claims mean one channel failing or already being handled does not stop the other. A failed send
  // releases its marker; a terminal phone failure keeps it so the hourly cron stops retrying.
  const claimReminder = reminderClaim({
    claim: async (id, channel) => {
      const claimed = channel === "email"
        ? await db.appointment.updateMany({
            where: { id, reminderSentAt: null },
            data: { reminderSentAt: new Date() },
          })
        : await db.appointment.updateMany({
            where: { id, phoneReminderSentAt: null },
            data: { phoneReminderSentAt: new Date() },
          });
      return claimed.count > 0;
    },
    release: async (id, channel) => {
      if (channel === "email") {
        await db.appointment.update({ where: { id }, data: { reminderSentAt: null } });
      } else {
        await db.appointment.update({ where: { id }, data: { phoneReminderSentAt: null } });
      }
    },
  });

  const sendReminder = async (appointment: ReminderAppointment, channel: ReminderChannel): Promise<ReminderSendOutcome> => {
    try {
      if (channel === "email") {
        if (!appointment.email) return { sent: false };
        const outcome = await sendAppointmentEmail(
          "reminder",
          appointment.email,
          { service: appointment.service, startsAt: appointment.startsAt, name: appointment.name, language: appointment.language },
          business,
        );
        if (!outcome.sent) console.warn("Appointment email reminder not sent.", appointment.id, outcome.reason);
        return outcome;
      }
      if (!appointment.phone) return { sent: false };
      const outcome = await sendAppointmentPhone(
        "reminder",
        appointment.phone,
        appointment.whatsapp,
        { service: appointment.service, startsAt: appointment.startsAt, name: appointment.name },
        business,
      );
      if (!outcome.sent) {
        console.warn(
          outcome.terminal ? "Appointment text reminder suppressed." : "Appointment text reminder not sent.",
          appointment.id,
          outcome.reason,
        );
      }
      return outcome;
    } catch (error) {
      console.warn(
        "Appointment reminder send failed.",
        appointment.id,
        error instanceof Error ? error.message : error,
      );
      return { sent: false };
    }
  };

  const summary = await runAppointmentReminders(due, { claim: claimReminder, send: sendReminder });

  for (const delivery of summary.deliveries) {
    const labels = delivery.received.map(({ channel, via }) =>
      channel === "email" ? "email" : via === "whatsapp" ? "WhatsApp" : "text message",
    );
    await logActivity({
      actor: "system",
      kind: "output",
      area: "appointments",
      action: "appointment.reminder_sent",
      summary: `Sent the day-before reminder by ${labels.join(" and ")} for an appointment on ${delivery.startsAt.toISOString()}`,
      target: { type: "appointment", id: delivery.appointmentId },
    });
  }

  return Response.json({ due: summary.due, sent: summary.sent, failed: summary.failed, suppressed: summary.suppressed, billing });
}
