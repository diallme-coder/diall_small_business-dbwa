// Phone numbers, channel choice and Twilio request fields for appointment messages.
// Pure and importable from tests; the network call lives in appointment-phone.ts.
export type PhoneChannel = "sms" | "whatsapp";

/**
 * E.164 form, or null when the number cannot be dialled safely. A bare 10-digit number is taken as US,
 * as the rest of the site does; a + anywhere or a leading 00 means the country code is explicit, even
 * when the digits happen to total ten. Numbers that start with a local trunk zero (for example 07123…) are
 * refused rather than guessed at, because the country cannot be recovered from them.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Extensions, vanity letters and other prose cannot be converted reliably; refuse them rather than
  // dropping characters and producing a different number.
  if (!/^[+\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  // Do not add a US prefix to a number that already states its country with a + or a leading 00; a
  // ten-digit Danish number such as +45 32 12 34 56 must stay Danish, not become +1 45 32 12 34 56.
  const explicitCountryCode = trimmed.includes("+") || trimmed.startsWith("00");
  // 00 is the international access prefix in much of the world; strip it before the country code.
  const local = trimmed.startsWith("00") ? digits.slice(2) : digits;
  if (!local || local.startsWith("0")) return null;
  if (local.length === 10 && !explicitCountryCode) return `+1${local}`;
  if (local.length < 8 || local.length > 15) return null;
  return `+${local}`;
}

/** True when both numbers are usable and represent the same line. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizePhone(a);
  const right = normalizePhone(b);
  return Boolean(left && right && left === right);
}

/**
 * Which service can carry this message. WhatsApp is used only when the customer ticked the WhatsApp
 * box and a WhatsApp sender plus approved template are configured; otherwise a configured SMS sender
 * is used. A customer who has not opted in is never sent a WhatsApp message just because that is the
 * only sender available.
 */
export function choosePhoneChannel(preferWhatsApp: boolean, available: { sms: boolean; whatsapp: boolean }): PhoneChannel | null {
  if (preferWhatsApp && available.whatsapp) return "whatsapp";
  return available.sms ? "sms" : null;
}

export type AppointmentPhoneRecipient = { phone: string; whatsapp: boolean };

/**
 * The exact number an appointment's consent is bound to, plus whether WhatsApp applies to it. The
 * WhatsApp flag belongs to the customer's opted-in line, so it follows only when the consented number
 * is that same line; a guest who typed a different phone gets SMS, not WhatsApp.
 */
export function consentedPhoneRecipient(input: {
  smsOptInPhone: string | null;
  customerPhone: string | null;
  customerWhatsApp: boolean;
}): AppointmentPhoneRecipient | null {
  const phone = normalizePhone(input.smsOptInPhone);
  if (!phone) return null;
  return { phone, whatsapp: input.customerWhatsApp && samePhone(phone, input.customerPhone) };
}

/**
 * The consent a booking records: the normalized number typed or on file, but only when the box was
 * ticked. WhatsApp follows only when that number is the customer's own opted-in line.
 */
export function bookingPhoneConsent(input: {
  phone: string;
  optIn: boolean;
  customerPhone: string | null;
  customerWhatsApp: boolean;
}): AppointmentPhoneRecipient | null {
  const phone = input.optIn ? normalizePhone(input.phone) : null;
  if (!phone) return null;
  return { phone, whatsapp: input.customerWhatsApp && samePhone(phone, input.customerPhone) };
}

/** Twilio's error code from a failed API response, without copying the body (which names the recipient). */
export function twilioErrorCode(body: string): string | null {
  return /"code"\s*:\s*(\d+)/.exec(body)?.[1] ?? null;
}

/** 21610 means the recipient replied STOP (or is otherwise unsubscribed). */
export function twilioErrorIsOptOut(code: string | null): boolean {
  return code === "21610";
}

/**
 * Errors that will not fix themselves by retrying: 21610 (recipient replied STOP), 21211 (invalid
 * number), 21614 (not a mobile number) and 21612 (number cannot receive messages). The reminder cron
 * leaves its marker set for these instead of trying the same number every hour.
 */
export function twilioErrorIsTerminal(code: string | null): boolean {
  return twilioErrorIsOptOut(code) || (code !== null && ["21211", "21614", "21612"].includes(code));
}

export type TwilioMessageFields = {
  to: string;
  from?: string;
  messagingServiceSid?: string;
  body?: string;
  contentSid?: string;
  contentVariables?: string;
};

/**
 * The form fields Twilio's Messages endpoint expects. A WhatsApp template sends ContentSid and
 * ContentVariables and no Body; everything else sends Body. SMS may go through a Messaging Service
 * or a From number; WhatsApp always uses From.
 */
export function twilioMessageParams(fields: TwilioMessageFields): Record<string, string> {
  const params: Record<string, string> = { To: fields.to };
  // Twilio takes either a Messaging Service or a From number for SMS, not both. A Messaging Service
  // is the production path for US A2P 10DLC campaigns.
  if (fields.messagingServiceSid) params.MessagingServiceSid = fields.messagingServiceSid;
  else if (fields.from) params.From = fields.from;
  if (fields.contentSid) {
    params.ContentSid = fields.contentSid;
    if (fields.contentVariables) params.ContentVariables = fields.contentVariables;
  } else if (fields.body) {
    params.Body = fields.body;
  }
  return params;
}
