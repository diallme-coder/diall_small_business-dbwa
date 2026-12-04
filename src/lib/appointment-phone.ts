import "server-only";
import type { AppointmentService } from "@prisma/client";
import { appointmentPhoneMessage, appointmentWhatsAppContentVariables, type AppointmentPhoneKind } from "./appointment-phone-message";
import type { Business } from "./business-profile";
import { db } from "./db";
import { choosePhoneChannel, normalizePhone, twilioErrorCode, twilioErrorIsOptOut, twilioErrorIsTerminal, twilioMessageParams, type PhoneChannel } from "./phone";

// Appointment SMS and WhatsApp through Twilio's Messages API. One provider carries both channels:
// SMS uses a Twilio number or a Messaging Service (the production path for US A2P 10DLC), and WhatsApp
// uses a WhatsApp-enabled sender plus an approved template. Until TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
// and a usable sender are set, nothing is sent and callers are told why, so the site works without a
// messaging service.
//
// The REST call is a plain fetch, like the Resend email sender, so no SDK dependency is added.

export type PhoneOutcome =
  | { sent: true; channel: PhoneChannel }
  | { sent: false; reason: string; terminal?: boolean };

type TwilioConfig = {
  accountSid: string;
  authToken: string;
  smsFrom: string | null;
  messagingServiceSid: string | null;
  whatsappFrom: string | null;
  whatsappContentSid: string | null;
};

type Delivery = { sent: true } | { sent: false; reason: string; terminal?: boolean; optOut?: boolean };

type AppointmentForPhone = { service: AppointmentService; startsAt: Date; name: string; confirmed?: boolean };

function readConfig(): TwilioConfig | null {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!accountSid || !authToken) return null;
  const smsFrom = process.env.TWILIO_SMS_FROM?.trim() || null;
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID?.trim() || null;
  const whatsappFrom = process.env.TWILIO_WHATSAPP_FROM?.trim() || null;
  if (!smsFrom && !messagingServiceSid && !whatsappFrom) return null;
  return {
    accountSid,
    authToken,
    smsFrom,
    messagingServiceSid,
    whatsappFrom,
    whatsappContentSid: process.env.TWILIO_WHATSAPP_CONTENT_SID?.trim() || null,
  };
}

/** SMS is usable through either a From number or a Messaging Service. */
function smsReady(config: TwilioConfig): boolean {
  return Boolean(config.smsFrom || config.messagingServiceSid);
}

/** WhatsApp is usable only with an approved template; without one, business-initiated messages fail. */
function whatsAppReady(config: TwilioConfig): boolean {
  return Boolean(config.whatsappFrom && config.whatsappContentSid);
}

/** True when the Twilio credentials and at least one usable channel are set. */
export function phoneMessagingConfigured(): boolean {
  const config = readConfig();
  return Boolean(config && (smsReady(config) || whatsAppReady(config)));
}

/** Whether this particular customer can be messaged: SMS, or WhatsApp only when they opted in. */
export function phoneSendAvailable(preferWhatsApp: boolean): boolean {
  const config = readConfig();
  if (!config) return false;
  return choosePhoneChannel(preferWhatsApp, { sms: smsReady(config), whatsapp: whatsAppReady(config) }) !== null;
}

/** A Twilio WhatsApp address is the E.164 number with the whatsapp: scheme. */
function whatsAppAddress(value: string): string {
  return value.startsWith("whatsapp:") ? value : `whatsapp:${value}`;
}

async function deliver(
  config: TwilioConfig,
  channel: PhoneChannel,
  to: string,
  body: string,
  contentVariables: string,
): Promise<Delivery> {
  const whatsapp = channel === "whatsapp";
  const from = whatsapp ? config.whatsappFrom : config.smsFrom;
  const messagingServiceSid = whatsapp ? null : config.messagingServiceSid;
  if (whatsapp ? !from : !from && !messagingServiceSid) {
    return { sent: false, reason: whatsapp ? "No WhatsApp sender is configured." : "No SMS sender or Messaging Service is configured." };
  }

  const params = twilioMessageParams({
    to: whatsapp ? whatsAppAddress(to) : to,
    from: whatsapp ? whatsAppAddress(from!) : from ?? undefined,
    messagingServiceSid: messagingServiceSid ?? undefined,
    body,
    contentSid: channel === "whatsapp" ? config.whatsappContentSid ?? undefined : undefined,
    contentVariables: channel === "whatsapp" ? contentVariables : undefined,
  });

  try {
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (response.ok) return { sent: true };

    // Twilio's error body includes the recipient number; log only its status and error code so the
    // activity/deploy logs do not become a list of customers' phone numbers.
    const detail = await response.text().catch(() => "");
    const code = twilioErrorCode(detail);
    console.error(`Phone: Twilio answered ${response.status}${code ? ` (code ${code})` : ""}`);
    const label = channel === "whatsapp" ? "WhatsApp" : "SMS";
    return {
      sent: false,
      reason: `The ${label} service refused the message (${response.status}${code ? `, code ${code}` : ""}).`,
      terminal: twilioErrorIsTerminal(code),
      optOut: twilioErrorIsOptOut(code),
    };
  } catch (error) {
    console.error("Phone: could not reach Twilio", error instanceof Error ? error.message : error);
    return { sent: false, reason: "The text-message service could not be reached." };
  }
}

/**
 * Sends one appointment confirmation or reminder to a phone number. WhatsApp is tried when the
 * customer opted in; if that send fails and an SMS sender exists, the same text is retried by SMS so
 * a WhatsApp template or delivery problem does not leave the customer with no message. Never throws:
 * a booking is kept even when the message cannot go out, and the reminder cron retries a failure.
 */
export async function sendAppointmentPhone(
  kind: AppointmentPhoneKind,
  to: string,
  preferWhatsApp: boolean,
  appointment: AppointmentForPhone,
  business: Business,
): Promise<PhoneOutcome> {
  const normalized = normalizePhone(to);
  if (!normalized) return { sent: false, reason: "The phone number is not in a usable international format." };

  // A STOP is remembered for the number, not just this appointment. Checking before the provider call
  // keeps a later booking or confirmation from texting a line that already refused messages.
  try {
    const withheld = await db.phoneOptOut.findUnique({ where: { phone: normalized }, select: { phone: true } });
    if (withheld) return { sent: false, reason: "This number has opted out of text messages.", terminal: true };
  } catch {
    return { sent: false, reason: "Could not check the text opt-out list." };
  }

  const config = readConfig();
  if (!config) return { sent: false, reason: "The text-message service is not set up yet." };

  const channel = choosePhoneChannel(preferWhatsApp, { sms: smsReady(config), whatsapp: whatsAppReady(config) });
  if (!channel) return { sent: false, reason: "No SMS or WhatsApp sender is configured for this message." };

  const input = { kind, ...appointment };
  const body = appointmentPhoneMessage(input, business);
  const contentVariables = appointmentWhatsAppContentVariables(input, business);

  const first = await deliver(config, channel, normalized, body, contentVariables);
  if (first.sent) return { sent: true, channel };
  if (first.optOut) await rememberOptOut(normalized);
  // A STOP or an unusable number is about the number itself; do not try the other channel, and let
  // the caller stop retrying.
  if (first.terminal) return first;

  if (channel === "whatsapp" && smsReady(config)) {
    const fallback = await deliver(config, "sms", normalized, body, contentVariables);
    if (fallback.sent) return { sent: true, channel: "sms" };
    if (fallback.optOut) await rememberOptOut(normalized);
    return fallback;
  }
  return first;
}

/** Persist a STOP so later appointments and confirmations to the same number are skipped. */
async function rememberOptOut(phone: string): Promise<void> {
  await db.phoneOptOut.upsert({ where: { phone }, create: { phone }, update: { phone } }).catch(() => undefined);
}
