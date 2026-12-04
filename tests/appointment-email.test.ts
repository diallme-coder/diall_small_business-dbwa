// Appointment emails: the confirmation is sent when a booking is made, the reminder a day before.
// Both must carry the service, the New York time, the office address and the checklist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appointmentEmailLanguage, appointmentMessage, type AppointmentEmailKind } from "../src/lib/appointment-message";
import { APPOINTMENT_CHECKLIST } from "../src/lib/business";
import { DEFAULT_PROFILE, deriveBusiness } from "../src/lib/business-profile";
import { zonedTimeToUtc } from "../src/lib/business-time";

const BUSINESS = deriveBusiness(DEFAULT_PROFILE);
const SITE = "https://www.diall.dev";
const STARTS_AT = zonedTimeToUtc("2026-12-07", "09:00"); // Monday 9 AM in New York

const message = (kind: AppointmentEmailKind, name = "Ana Diall", language?: string) =>
  appointmentMessage({ kind, service: "TAX_FILING", startsAt: STARTS_AT, name, language }, BUSINESS, SITE);

test("the confirmation carries the time, the address and what to bring", () => {
  const email = message("confirmation");
  assert.equal(email.subject, "Appointment booked: Dec 7, 2026 at 9:00 AM");
  for (const part of [
    "Hi Ana,",
    "We will call you to confirm the time",
    "Tax Filing",
    "Dec 7, 2026 at 9:00 AM (New York time)",
    BUSINESS.fullAddress,
    `${SITE}/faq#bring`,
    BUSINESS.phone,
    ...APPOINTMENT_CHECKLIST,
  ]) {
    assert.ok(email.text.includes(part), `text is missing: ${part}`);
  }
  assert.ok(email.html.includes(BUSINESS.fullAddress));
  assert.ok(email.html.includes(APPOINTMENT_CHECKLIST[0]!));
  // The English email's table labels stay exactly as they were before localization.
  assert.ok(email.html.includes(">Service</td>"));
  assert.ok(email.html.includes(">When</td>"));
  assert.ok(email.html.includes(">Where</td>"));
  assert.ok(!email.html.includes(">Service:</td>"));
});

test("the reminder says the appointment is coming up and repeats the same details", () => {
  const email = message("reminder", "Ana Diall");
  assert.equal(email.subject, "Reminder: your appointment on Dec 7, 2026 at 9:00 AM");
  assert.ok(email.text.includes("Your appointment is coming up"));
  assert.ok(email.text.includes(BUSINESS.fullAddress));
  assert.ok(email.text.includes(APPOINTMENT_CHECKLIST.at(-1)!));
  assert.ok(!email.text.includes("We will call you to confirm the time"));
});

test("a missing name still gets a greeting, and names are escaped in the HTML", () => {
  assert.ok(message("confirmation", "   ").text.startsWith("Hi there,"));
  // The greeting uses the first word of the name, escaped.
  const html = appointmentMessage({ kind: "confirmation", service: "BUSINESS_TAX", startsAt: STARTS_AT, name: "<b>Zoë</b> Osei" }, BUSINESS, SITE).html;
  assert.ok(html.includes("Hi &lt;b&gt;Zoë&lt;/b&gt;,"));
  assert.ok(!html.includes("<b>Zoë</b>"));
});

test("saved details are escaped in the HTML body and left readable in the text body", () => {
  // A storefront address really can contain an ampersand, and nothing saved may become markup.
  const business = deriveBusiness({
    ...DEFAULT_PROFILE,
    address: { ...DEFAULT_PROFILE.address, line1: "123 E 149th St & <Grand Concourse>" },
  });
  const email = appointmentMessage({ kind: "confirmation", service: "TAX_FILING", startsAt: STARTS_AT, name: "Ana Diall" }, business, SITE);

  assert.ok(email.html.includes("&amp; &lt;Grand Concourse&gt;"), "the address is escaped where it is rendered");
  assert.ok(!email.html.includes("<Grand Concourse>"), "no markup survives from a saved address");
  assert.ok(email.text.includes("& <Grand Concourse>"), "the plain-text part is untouched");
});

test("each bookable service is named the way the site names it", () => {
  for (const [service, label] of [
    ["TAX_CONSULTATION", "Tax Consultation"],
    ["TAX_FILING", "Tax Filing"],
    ["BUSINESS_TAX", "Business Tax Services"],
  ] as const) {
    const email = appointmentMessage({ kind: "confirmation", service, startsAt: STARTS_AT, name: "Ana Diall" }, BUSINESS, SITE);
    assert.ok(email.text.includes(`Service: ${label}`), service);
    assert.ok(email.html.includes(label), service);
  }
});

test("a counter booking is confirmed in writing without promising a call first", () => {
  const email = appointmentMessage({ kind: "confirmation", service: "TAX_FILING", startsAt: STARTS_AT, name: "Ana Diall", confirmed: true }, BUSINESS, SITE);

  assert.ok(email.text.includes("Your appointment is booked and confirmed"), "a counter booking needs no confirmation call");
  assert.ok(!email.text.includes("We will call you to confirm"), "it is already agreed with the customer");
  assert.equal(email.subject, "Appointment booked: Dec 7, 2026 at 9:00 AM");
  // The same written details the website confirmation carries.
  for (const part of ["Dec 7, 2026 at 9:00 AM (New York time)", BUSINESS.fullAddress, BUSINESS.phone, ...APPOINTMENT_CHECKLIST]) {
    assert.ok(email.text.includes(part), `text is missing: ${part}`);
  }
});

test("the stored language selects the email copy, with English as the fallback", () => {
  assert.equal(appointmentEmailLanguage("English"), "en");
  assert.equal(appointmentEmailLanguage("Español"), "es");
  assert.equal(appointmentEmailLanguage("Espanol"), "es");
  assert.equal(appointmentEmailLanguage("Spanish"), "es");
  assert.equal(appointmentEmailLanguage("Français"), "fr");
  assert.equal(appointmentEmailLanguage("Francais"), "fr");
  assert.equal(appointmentEmailLanguage("French"), "fr");
  assert.equal(appointmentEmailLanguage("Klingon"), "en");
  assert.equal(appointmentEmailLanguage(null), "en");
});

test("a Spanish booking gets a Spanish confirmation and reminder", () => {
  const confirmation = message("confirmation", "Ana Diall", "Español");
  assert.equal(confirmation.subject, "Cita reservada: 7 dic 2026 a las 9:00 a.m.");
  for (const part of [
    "Hola Ana,",
    "Su cita está reservada. Le llamaremos para confirmar la hora",
    "Servicio: Declaración de impuestos",
    "Cuándo: 7 dic 2026 a las 9:00 a.m. (hora de Nueva York)",
    `Dónde: ${BUSINESS.fullAddress}`,
    "Qué traer:",
    "Identificación con foto de la persona que firma",
    "Para depósito directo: un cheque anulado",
    "La lista completa está aquí:",
    `¿Necesita cambiar o cancelar? Llame al ${BUSINESS.phone}.`,
  ]) {
    assert.ok(confirmation.text.includes(part), `Spanish text is missing: ${part}`);
  }
  assert.ok(confirmation.html.includes('lang="es"'));
  assert.ok(confirmation.html.includes("Ver la lista completa"));
  assert.ok(confirmation.html.includes("Declaración de impuestos"));
  assert.ok(!confirmation.text.includes("What to bring"));

  const reminder = message("reminder", "Ana Diall", "Español");
  assert.equal(reminder.subject, "Recordatorio: su cita del 7 dic 2026 a las 9:00 a.m.");
  assert.ok(reminder.text.includes("Su cita se acerca. Aquí están los detalles nuevamente."));
  assert.ok(reminder.text.includes("Identificación con foto"));
});

test("a French booking gets a French confirmation and reminder", () => {
  const confirmation = message("confirmation", "Ana Diall", "Français");
  assert.equal(confirmation.subject, "Rendez-vous réservé : 7 déc. 2026 à 9 h 00");
  for (const part of [
    "Bonjour Ana,",
    "Votre rendez-vous est réservé. Nous vous appellerons pour confirmer l'heure",
    "Service : Déclaration de revenus",
    "Date et heure : 7 déc. 2026 à 9 h 00 (heure de New York)",
    `Adresse : ${BUSINESS.fullAddress}`,
    "À apporter :",
    "Une pièce d'identité avec photo pour la personne qui signe",
    "Pour le dépôt direct : un chèque annulé",
    "La liste complète se trouve ici :",
    `Besoin de modifier ou d'annuler ? Appelez le ${BUSINESS.phone}.`,
  ]) {
    assert.ok(confirmation.text.includes(part), `French text is missing: ${part}`);
  }
  assert.ok(confirmation.html.includes('lang="fr"'));
  assert.ok(confirmation.html.includes("Voir la liste complète"));
  assert.ok(confirmation.html.includes("Déclaration de revenus"));
  assert.ok(!confirmation.text.includes("What to bring"));

  const reminder = message("reminder", "Ana Diall", "Français");
  assert.equal(reminder.subject, "Rappel : votre rendez-vous du 7 déc. 2026 à 9 h 00");
  assert.ok(reminder.text.includes("Votre rendez-vous approche. Voici à nouveau les détails."));
  assert.ok(reminder.text.includes("Une pièce d'identité avec photo"));
});

test("a confirmed counter booking is localized and a missing name gets a local greeting", () => {
  const spanish = appointmentMessage(
    { kind: "confirmation", service: "TAX_FILING", startsAt: STARTS_AT, name: "   ", language: "Español", confirmed: true },
    BUSINESS,
    SITE,
  );
  assert.ok(spanish.text.startsWith("Hola,"));
  assert.ok(spanish.text.includes("Su cita está reservada y confirmada."));
  assert.ok(!spanish.text.includes("Le llamaremos"));

  const french = message("confirmation", "   ", "Français");
  assert.ok(french.text.startsWith("Bonjour,"));
});

test("the service name is translated for every bookable service", () => {
  const labels = {
    Español: {
      TAX_CONSULTATION: "Consulta fiscal",
      TAX_FILING: "Declaración de impuestos",
      BUSINESS_TAX: "Impuestos para empresas",
    },
    Français: {
      TAX_CONSULTATION: "Consultation fiscale",
      TAX_FILING: "Déclaration de revenus",
      BUSINESS_TAX: "Services fiscaux pour entreprises",
    },
  } as const;
  for (const [language, services] of Object.entries(labels)) {
    for (const [service, label] of Object.entries(services)) {
      const email = appointmentMessage(
        { kind: "confirmation", service: service as keyof typeof services, startsAt: STARTS_AT, name: "Ana Diall", language },
        BUSINESS,
        SITE,
      );
      assert.ok(email.text.includes(label), `${language} ${service} is not translated`);
      assert.ok(email.html.includes(label), `${language} ${service} is not translated in HTML`);
    }
  }
});

test("every email path passes the stored language to the sender", () => {
  const action = readFileSync(join(process.cwd(), "src", "app", "actions", "appointments.ts"), "utf8");
  assert.ok(action.includes("language: input.language"), "the public booking does not pass its language");
  assert.ok(action.includes("language: data.language"), "the staff booking does not pass its language");

  const cron = readFileSync(join(process.cwd(), "src", "app", "api", "cron", "appointments", "route.ts"), "utf8");
  assert.ok(cron.includes("language: true"), "the reminder query does not load the language");
  assert.ok(cron.includes("language: appointment.language"), "the reminder does not pass its language");
});

test("the time shown is the New York wall clock in summer and in winter", () => {
  const at = (instant: string) =>
    appointmentMessage({ kind: "confirmation", service: "TAX_FILING", startsAt: new Date(instant), name: "Ana Diall" }, BUSINESS, SITE);

  // 13:00 UTC is 9 AM in July (EDT); 14:00 UTC is 9 AM in December (EST). A UTC-formatted email
  // would say 1 PM and 2 PM, and staff would read the wrong hour back to the customer.
  assert.equal(at("2026-07-06T13:00:00Z").subject, "Appointment booked: Jul 6, 2026 at 9:00 AM");
  assert.equal(at("2026-12-07T14:00:00Z").subject, "Appointment booked: Dec 7, 2026 at 9:00 AM");
  assert.ok(at("2026-07-06T13:00:00Z").text.includes("Jul 6, 2026 at 9:00 AM (New York time)"));
});
