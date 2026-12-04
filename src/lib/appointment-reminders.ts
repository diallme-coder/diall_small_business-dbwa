// The day-before reminder loop, kept pure so the hourly cron's scheduling rules can be tested without
// a database, Resend or Twilio. The route loads the due rows and supplies the two effects: an atomic
// claim (with a release handle for retries) and the channel send.
import type { AppointmentService, Prisma } from "@prisma/client";
import { consentedPhoneRecipient } from "./phone";

export type ReminderChannel = "email" | "phone";

/** One due appointment, already filtered for the reminder window by the route's query. */
export type ReminderAppointment = {
  id: string;
  service: AppointmentService;
  startsAt: Date;
  name: string;
  /** The language chosen on the booking; the email follows it. */
  language: string;
  email: string | null;
  phone: string | null;
  whatsapp: boolean;
  reminderSentAt: Date | null;
  phoneReminderSentAt: Date | null;
};

export type ReminderSendOutcome =
  | { sent: true; channel?: "sms" | "whatsapp" }
  | { sent: false; terminal?: boolean; reason?: string };

/** A successful claim owns the marker until it is released. */
export type ReminderClaim = { release: () => Promise<void> };

export type ReminderDeps = {
  /** Atomically claim one channel; null means another run already owns it. */
  claim: (appointment: ReminderAppointment, channel: ReminderChannel) => Promise<ReminderClaim | null>;
  /** Send after the claim. A thrown error is treated like a non-terminal failure. */
  send: (appointment: ReminderAppointment, channel: ReminderChannel) => Promise<ReminderSendOutcome>;
};

export type ReminderClaimStore = {
  /** Atomically mark a channel; false when another run already owns it. */
  claim: (id: string, channel: ReminderChannel) => Promise<boolean>;
  /** Clear the marker after a failed send so a later run retries it. */
  release: (id: string, channel: ReminderChannel) => Promise<void>;
};

/** Adapts the persistent markers to the runner's claim/release contract. */
export function reminderClaim(store: ReminderClaimStore): ReminderDeps["claim"] {
  return async (appointment, channel) => {
    if (!(await store.claim(appointment.id, channel))) return null;
    return { release: () => store.release(appointment.id, channel) };
  };
}

export type ReminderChannelResult = {
  channel: ReminderChannel;
  /** Which phone service carried it; absent for email. */
  via?: "sms" | "whatsapp";
};

export type ReminderDelivery = {
  appointmentId: string;
  startsAt: Date;
  received: ReminderChannelResult[];
};

export type ReminderSummary = {
  due: number;
  sent: number;
  failed: number;
  suppressed: number;
  deliveries: ReminderDelivery[];
};

/** A row as the cron query returns it, before configured channels and consent are applied. */
export type ReminderDueRow = {
  id: string;
  service: AppointmentService;
  startsAt: Date;
  contactName: string | null;
  language: string;
  smsOptInPhone: string | null;
  reminderSentAt: Date | null;
  phoneReminderSentAt: Date | null;
  customer: { email: string | null; firstName: string; phone: string | null; whatsapp: boolean };
};

export type ReminderMappingOptions = {
  canEmail: boolean;
  canPhone: boolean;
  /** SMS is configured; when false, only a consented line that may use WhatsApp is eligible. */
  canSms: boolean;
};

/**
 * Applies the configured channels and consent to one query row. Email is ignored when email is not
 * configured; a phone is kept only when messaging is configured and the consented number can use
 * SMS or WhatsApp. Markers are preserved so the runner can skip a channel already reminded.
 */
export function toReminderAppointment(row: ReminderDueRow, options: ReminderMappingOptions): ReminderAppointment {
  const recipient = options.canPhone && row.smsOptInPhone
    ? consentedPhoneRecipient({
        smsOptInPhone: row.smsOptInPhone,
        customerPhone: row.customer.phone,
        customerWhatsApp: row.customer.whatsapp,
      })
    : null;
  const phone = recipient && (options.canSms || recipient.whatsapp) ? recipient.phone : null;
  return {
    id: row.id,
    service: row.service,
    startsAt: row.startsAt,
    name: row.contactName || row.customer.firstName || "",
    language: row.language,
    email: options.canEmail ? row.customer.email : null,
    phone,
    whatsapp: Boolean(phone && recipient?.whatsapp),
    reminderSentAt: row.reminderSentAt,
    phoneReminderSentAt: row.phoneReminderSentAt,
  };
}

/** The Prisma filter for the appointments and configured channels this run may remind. */
export function dueAppointmentWhere(
  now: Date,
  options: ReminderMappingOptions & { leadMs: number },
): Prisma.AppointmentWhereInput {
  const channels: Prisma.AppointmentWhereInput[] = [];
  if (options.canEmail) channels.push({ reminderSentAt: null, customer: { is: { email: { not: null } } } });
  if (options.canPhone) {
    channels.push({
      phoneReminderSentAt: null,
      smsOptIn: true,
      smsOptInPhone: { not: null },
      ...(options.canSms ? {} : { customer: { is: { whatsapp: true } } }),
    });
  }
  return {
    status: { in: ["REQUESTED", "CONFIRMED"] },
    startsAt: { gt: now, lte: new Date(now.getTime() + options.leadMs) },
    OR: channels,
  };
}

/**
 * Runs each due appointment channel once. A failed email or text releases its marker so the next
 * hourly run retries it; a terminal phone failure (STOP or an unusable number) keeps its claim so it
 * is not retried forever. An appointment counts as sent when at least one channel went out.
 */
export async function runAppointmentReminders(
  due: readonly ReminderAppointment[],
  deps: ReminderDeps,
): Promise<ReminderSummary> {
  let sent = 0;
  let failed = 0;
  let suppressed = 0;
  const deliveries: ReminderDelivery[] = [];

  for (const appointment of due) {
    const channels: ReminderChannel[] = [];
    if (appointment.email && !appointment.reminderSentAt) channels.push("email");
    if (appointment.phone && !appointment.phoneReminderSentAt) channels.push("phone");
    if (channels.length === 0) continue;

    const received: ReminderChannelResult[] = [];
    for (const channel of channels) {
      const claim = await deps.claim(appointment, channel);
      if (!claim) continue;

      let outcome: ReminderSendOutcome;
      try {
        outcome = await deps.send(appointment, channel);
      } catch {
        outcome = { sent: false };
      }

      if (outcome.sent) {
        received.push(channel === "email" ? { channel } : { channel, via: outcome.channel });
      } else if (outcome.terminal) {
        // Keep the claim: the number cannot be reached again, and retrying every hour would not help.
        suppressed++;
      } else {
        failed++;
        await claim.release().catch(() => undefined);
      }
    }

    if (received.length === 0) continue;
    sent++;
    deliveries.push({ appointmentId: appointment.id, startsAt: appointment.startsAt, received });
  }

  return { due: due.length, sent, failed, suppressed, deliveries };
}
