// Appointment SMS/WhatsApp: confirmations and reminders go to the phone on file, using WhatsApp only
// when the customer opted in, and guests are reached on the number they typed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appointmentPhoneMessage, appointmentWhatsAppContentVariables } from "../src/lib/appointment-phone-message";
import { DEFAULT_PROFILE, deriveBusiness } from "../src/lib/business-profile";
import { zonedTimeToUtc } from "../src/lib/business-time";
import {
  bookingPhoneConsent,
  choosePhoneChannel,
  consentedPhoneRecipient,
  normalizePhone,
  samePhone,
  twilioErrorCode,
  twilioErrorIsOptOut,
  twilioErrorIsTerminal,
  twilioMessageParams,
} from "../src/lib/phone";

const BUSINESS = deriveBusiness(DEFAULT_PROFILE);
const STARTS_AT = zonedTimeToUtc("2026-12-07", "09:00"); // Monday 9 AM in New York
const INPUT = { kind: "confirmation" as const, service: "TAX_FILING" as const, startsAt: STARTS_AT, name: "Ana Diall" };

test("phone numbers are normalized to E.164, with bare US numbers getting +1", () => {
  assert.equal(normalizePhone("(718) 555-0101"), "+17185550101");
  assert.equal(normalizePhone("1 718 555 0101"), "+17185550101");
  assert.equal(normalizePhone("+1 (718) 555-0101"), "+17185550101");
  assert.equal(normalizePhone("+227 90 12 34 56"), "+22790123456");
  assert.equal(normalizePhone("00227 90 12 34 56"), "+22790123456");
  assert.equal(normalizePhone("+45 32 12 34 56"), "+4532123456", "an explicit country code is not replaced with +1");
  assert.equal(normalizePhone("+33 1 42 68 53 00"), "+33142685300");
  assert.equal(normalizePhone("0045 32 12 34 56"), "+4532123456", "00 makes the country code explicit too");
  assert.equal(normalizePhone("(+45) 32 12 34 56"), "+4532123456", "a + inside parentheses still states the country");
});

test("a number that cannot be dialled safely is refused instead of guessed at", () => {
  assert.equal(normalizePhone("07123 456789"), null, "a local trunk zero does not reveal the country");
  assert.equal(normalizePhone("1-800-FLOWERS"), null, "letters cannot be turned into a dialable number");
  assert.equal(normalizePhone("(718) 555-0101 x12"), null, "an extension is not part of the number");
  assert.equal(normalizePhone("12345"), null);
  assert.equal(normalizePhone("0000"), null);
  assert.equal(normalizePhone("   "), null);
  assert.equal(normalizePhone(null), null);
});

test("the same line is recognized whatever punctuation or country prefix it uses", () => {
  assert.equal(samePhone("(718) 555-0101", "+1 718 555 0101"), true);
  assert.equal(samePhone("718 555 0101", "+227 90 12 34 56"), false);
  assert.equal(samePhone(null, "718 555 0101"), false);
});

test("WhatsApp is used only for opted-in customers, and SMS is the fallback", () => {
  assert.equal(choosePhoneChannel(true, { sms: true, whatsapp: true }), "whatsapp");
  assert.equal(choosePhoneChannel(true, { sms: true, whatsapp: false }), "sms");
  assert.equal(choosePhoneChannel(false, { sms: true, whatsapp: true }), "sms");
  assert.equal(choosePhoneChannel(false, { sms: false, whatsapp: true }), null, "no opt-in, no WhatsApp");
  assert.equal(choosePhoneChannel(true, { sms: false, whatsapp: false }), null);
});

test("consent is bound to the exact phone, and WhatsApp only follows the customer's opted-in line", () => {
  assert.deepEqual(
    consentedPhoneRecipient({ smsOptInPhone: "(718) 555-0101", customerPhone: "(718) 555-0101", customerWhatsApp: true }),
    { phone: "+17185550101", whatsapp: true },
  );
  assert.deepEqual(
    consentedPhoneRecipient({ smsOptInPhone: "(718) 555-0199", customerPhone: "(718) 555-0101", customerWhatsApp: true }),
    { phone: "+17185550199", whatsapp: false },
    "consent for one number never makes a different number WhatsApp",
  );
  assert.deepEqual(
    consentedPhoneRecipient({ smsOptInPhone: "(718) 555-0199", customerPhone: null, customerWhatsApp: true }),
    { phone: "+17185550199", whatsapp: false },
    "a guest number with no customer line gets SMS",
  );
  assert.equal(consentedPhoneRecipient({ smsOptInPhone: null, customerPhone: "(718) 555-0101", customerWhatsApp: true }), null);
  assert.equal(consentedPhoneRecipient({ smsOptInPhone: "12345", customerPhone: null, customerWhatsApp: false }), null);
});

test("the confirmation text carries the service, New York time, address and how to change it", () => {
  const text = appointmentPhoneMessage(INPUT, BUSINESS);
  for (const part of [
    "Hi Ana,",
    "Tax Filing",
    "Dec 7, 2026 at 9:00 AM (New York time)",
    BUSINESS.fullAddress,
    BUSINESS.phone,
    "Reply STOP to opt out",
    "We will call you to confirm the time",
  ]) {
    assert.ok(text.includes(part), `text is missing: ${part}`);
  }
  assert.ok(!text.includes("booked and confirmed"));
  assert.ok(!text.includes("—"), "fixed SMS copy stays in GSM-7");
});

test("a counter booking is already confirmed, and the reminder repeats the details", () => {
  const counter = appointmentPhoneMessage({ ...INPUT, confirmed: true }, BUSINESS);
  assert.ok(counter.includes("booked and confirmed"));
  assert.ok(!counter.includes("We will call you to confirm the time"));

  const reminder = appointmentPhoneMessage({ ...INPUT, kind: "reminder" }, BUSINESS);
  assert.ok(reminder.startsWith("Hi Ana, Reminder:"));
  for (const part of ["Tax Filing", "Dec 7, 2026 at 9:00 AM (New York time)", BUSINESS.fullAddress, BUSINESS.phone]) {
    assert.ok(reminder.includes(part), `reminder is missing: ${part}`);
  }
  assert.ok(!reminder.includes("booked and confirmed"));
});

test("an empty name still gets a greeting", () => {
  assert.ok(appointmentPhoneMessage({ ...INPUT, name: "   " }, BUSINESS).startsWith("Hi there,"));
  assert.equal(JSON.parse(appointmentWhatsAppContentVariables({ ...INPUT, name: "   " }, BUSINESS))["1"], "there");
});

test("WhatsApp template variables follow the documented eight-value order", () => {
  const values = JSON.parse(appointmentWhatsAppContentVariables(INPUT, BUSINESS)) as Record<string, string>;
  assert.deepEqual(Object.keys(values), ["1", "2", "3", "4", "5", "6", "7", "8"]);
  assert.equal(values["1"], "Ana");
  assert.equal(values["2"], "your appointment is booked, and we will call you to confirm the time");
  assert.equal(values["3"], "Tax Filing");
  assert.equal(values["4"], "Dec 7, 2026");
  assert.equal(values["5"], "9:00 AM");
  assert.equal(values["6"], BUSINESS.fullAddress);
  assert.equal(values["7"], BUSINESS.phone);
  assert.equal(values["8"], BUSINESS.name);

  assert.equal(JSON.parse(appointmentWhatsAppContentVariables({ ...INPUT, confirmed: true }, BUSINESS))["2"], "your appointment is booked and confirmed");
  assert.equal(JSON.parse(appointmentWhatsAppContentVariables({ ...INPUT, kind: "reminder" }, BUSINESS))["2"], "this is a reminder of your appointment");
});

test("Twilio gets a body for SMS and a ContentSid for an approved WhatsApp template", () => {
  assert.deepEqual(twilioMessageParams({ to: "+17185550101", from: "+17185550142", body: "Hello" }), {
    To: "+17185550101",
    From: "+17185550142",
    Body: "Hello",
  });

  const template = twilioMessageParams({
    to: "whatsapp:+17185550101",
    from: "whatsapp:+17185550142",
    body: "not used with a template",
    contentSid: "HX123",
    contentVariables: '{"1":"Ana"}',
  });
  assert.equal(template.ContentSid, "HX123");
  assert.equal(template.ContentVariables, '{"1":"Ana"}');
  assert.equal("Body" in template, false);

  const noTemplate = twilioMessageParams({
    to: "whatsapp:+17185550101",
    from: "whatsapp:+17185550142",
    body: "Free-form",
    contentVariables: '{"1":"Ana"}',
  });
  assert.equal(noTemplate.Body, "Free-form");
  assert.equal("ContentSid" in noTemplate, false);
  assert.equal("ContentVariables" in noTemplate, false);

  const service = twilioMessageParams({ to: "+17185550101", messagingServiceSid: "MG123", body: "Hello" });
  assert.equal(service.MessagingServiceSid, "MG123");
  assert.equal("From" in service, false, "Twilio takes a service or a From number, not both");
});

test("permanent Twilio failures are terminal, so they are not retried every hour", () => {
  assert.equal(twilioErrorCode('{"code":21610,"message":"Unsubscribed recipient"}'), "21610");
  assert.equal(twilioErrorCode('{"code": 21211 }'), "21211");
  assert.equal(twilioErrorCode("not json"), null);
  assert.equal(twilioErrorIsOptOut("21610"), true);
  assert.equal(twilioErrorIsOptOut("21211"), false);
  assert.equal(twilioErrorIsTerminal("21610"), true, "recipient replied STOP");
  assert.equal(twilioErrorIsTerminal("21211"), true, "invalid number");
  assert.equal(twilioErrorIsTerminal("21614"), true, "not a mobile number");
  assert.equal(twilioErrorIsTerminal("21612"), true, "number cannot receive messages");
  assert.equal(twilioErrorIsTerminal("30003"), false, "a queue/delivery error may succeed on retry");
  assert.equal(twilioErrorIsTerminal(null), false);
});

test("both booking forms require an explicit, unchecked SMS consent box", () => {
  const publicForm = readFileSync(join(process.cwd(), "src", "components", "booking", "BookingForm.tsx"), "utf8");
  const staffForm = readFileSync(join(process.cwd(), "src", "app", "admin", "appointments", "_components", "NewAppointmentForm.tsx"), "utf8");
  for (const form of [publicForm, staffForm]) {
    assert.match(form, /name="smsOptIn"/);
    assert.doesNotMatch(form, /name="smsOptIn"[^>]*defaultChecked/);
  }
});

test("clearing a local STOP does not claim Twilio consent was restored", () => {
  const action = readFileSync(join(process.cwd(), "src", "app", "actions", "appointments.ts"), "utf8");
  const button = readFileSync(join(process.cwd(), "src", "app", "admin", "appointments", "_components", "PhoneOptOutClearButton.tsx"), "utf8");
  const page = readFileSync(join(process.cwd(), "src", "app", "admin", "appointments", "page.tsx"), "utf8");
  for (const source of [action, button, page]) {
    assert.doesNotMatch(source, /Texts allowed again|Allow texts again/);
  }
  assert.match(action, /customer must reply START/);
  assert.match(button, /customer must reply START/);
  assert.match(page, /Twilio keeps blocking until the customer replies START/);
});

test("booking consent binds the exact typed line and only inherits WhatsApp for the same customer line", () => {
  assert.deepEqual(
    bookingPhoneConsent({ phone: "(718) 555-0101", optIn: true, customerPhone: "+1 (718) 555-0101", customerWhatsApp: true }),
    { phone: "+17185550101", whatsapp: true },
  );
  assert.deepEqual(
    bookingPhoneConsent({ phone: "(718) 555-0199", optIn: true, customerPhone: "+17185550101", customerWhatsApp: true }),
    { phone: "+17185550199", whatsapp: false },
  );
  assert.equal(bookingPhoneConsent({ phone: "(718) 555-0101", optIn: false, customerPhone: null, customerWhatsApp: true }), null);
  assert.equal(bookingPhoneConsent({ phone: "12345", optIn: true, customerPhone: null, customerWhatsApp: false }), null);
  assert.deepEqual(
    bookingPhoneConsent({ phone: "+227 90 12 34 56", optIn: true, customerPhone: "+22790123456", customerWhatsApp: false }),
    { phone: "+22790123456", whatsapp: false },
  );
});
