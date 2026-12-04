// The words of an appointment email. The builder takes the origin as an argument; the sender resolves
// the guarded public origin through appointmentMessageForSite. Times are shown on the New York wall
// clock, like the rest of the site. The email follows the language stored on the appointment; the rest
// of the site stays in English.
import type { AppointmentService } from "@prisma/client";
import { APPOINTMENT_CHECKLIST, BUSINESS } from "./business";
import type { Business } from "./business-profile";
import { escapeHtml } from "./escape-html";
import { siteUrl } from "./site-url";

export type AppointmentEmailKind = "confirmation" | "reminder";

export type AppointmentMessageInput = {
  kind: AppointmentEmailKind;
  service: AppointmentService;
  startsAt: Date;
  /** The name the customer booked with. Only the first word is used, for the greeting. */
  name: string;
  /** The language chosen on the booking, such as "Español" or "Français". */
  language?: string | null;
  /** A counter booking is already agreed with the customer, so its confirmation does not promise a call. */
  confirmed?: boolean;
};

export type AppointmentMessage = { subject: string; text: string; html: string };
export type AppointmentMessageResult =
  | { ok: true; message: AppointmentMessage }
  | { ok: false; error: string };

type EmailLanguage = "en" | "es" | "fr";

type EmailCopy = {
  locale: string;
  subject: (kind: AppointmentEmailKind, date: string, time: string) => string;
  greeting: (firstName: string) => string;
  confirmation: (confirmed: boolean) => string;
  reminder: string;
  service: string;
  when: string;
  where: string;
  htmlService: string;
  htmlWhen: string;
  htmlWhere: string;
  bring: string;
  bringHeading: string;
  fullChecklist: string;
  seeChecklist: string;
  change: (phone: string) => string;
  whenText: (date: string, time: string) => string;
  services: Record<AppointmentService, string>;
  checklist: readonly string[];
};

const COPY: Record<EmailLanguage, EmailCopy> = {
  en: {
    locale: "en-US",
    subject: (kind, date, time) =>
      kind === "confirmation"
        ? `Appointment booked: ${date} at ${time}`
        : `Reminder: your appointment on ${date} at ${time}`,
    greeting: (firstName) => (firstName ? `Hi ${firstName},` : "Hi there,"),
    confirmation: (confirmed) =>
      confirmed
        ? "Your appointment is booked and confirmed. Here is everything you need to bring."
        : "Your appointment is booked. We will call you to confirm the time; until then it is held for you.",
    reminder: "Your appointment is coming up. Here are the details again.",
    service: "Service:",
    when: "When:",
    where: "Where:",
    htmlService: "Service",
    htmlWhen: "When",
    htmlWhere: "Where",
    bring: "What to bring:",
    bringHeading: "What to bring",
    fullChecklist: "The full checklist is here:",
    seeChecklist: "See the full checklist",
    change: (phone) => `Need to change or cancel? Call ${phone}.`,
    whenText: (date, time) => `${date} at ${time} (New York time)`,
    services: {
      TAX_CONSULTATION: "Tax Consultation",
      TAX_FILING: "Tax Filing",
      BUSINESS_TAX: "Business Tax Services",
    },
    checklist: APPOINTMENT_CHECKLIST,
  },
  es: {
    locale: "es-US",
    subject: (kind, date, time) =>
      kind === "confirmation"
        ? `Cita reservada: ${date} a las ${time}`
        : `Recordatorio: su cita del ${date} a las ${time}`,
    greeting: (firstName) => (firstName ? `Hola ${firstName},` : "Hola,"),
    confirmation: (confirmed) =>
      confirmed
        ? "Su cita está reservada y confirmada. Esto es todo lo que debe traer."
        : "Su cita está reservada. Le llamaremos para confirmar la hora; mientras tanto, queda reservada.",
    reminder: "Su cita se acerca. Aquí están los detalles nuevamente.",
    service: "Servicio:",
    when: "Cuándo:",
    where: "Dónde:",
    htmlService: "Servicio",
    htmlWhen: "Cuándo",
    htmlWhere: "Dónde",
    bring: "Qué traer:",
    bringHeading: "Qué traer",
    fullChecklist: "La lista completa está aquí:",
    seeChecklist: "Ver la lista completa",
    change: (phone) => `¿Necesita cambiar o cancelar? Llame al ${phone}.`,
    whenText: (date, time) => `${date} a las ${time} (hora de Nueva York)`,
    services: {
      TAX_CONSULTATION: "Consulta fiscal",
      TAX_FILING: "Declaración de impuestos",
      BUSINESS_TAX: "Impuestos para empresas",
    },
    checklist: [
      "Identificación con foto de la persona que firma",
      "Tarjetas de Seguro Social o cartas de ITIN para todos en la declaración",
      "Todos los W-2 y 1099",
      "La declaración de impuestos del año pasado",
      "Cualquier carta del IRS o del estado que haya recibido",
      "Si trabaja por cuenta propia: registros de ingresos y recibos de gastos",
      "Para depósito directo: un cheque anulado",
    ],
  },
  fr: {
    locale: "fr-CA",
    subject: (kind, date, time) =>
      kind === "confirmation"
        ? `Rendez-vous réservé : ${date} à ${time}`
        : `Rappel : votre rendez-vous du ${date} à ${time}`,
    greeting: (firstName) => (firstName ? `Bonjour ${firstName},` : "Bonjour,"),
    confirmation: (confirmed) =>
      confirmed
        ? "Votre rendez-vous est réservé et confirmé. Voici tout ce qu'il faut apporter."
        : "Votre rendez-vous est réservé. Nous vous appellerons pour confirmer l'heure ; d'ici là, il reste réservé pour vous.",
    reminder: "Votre rendez-vous approche. Voici à nouveau les détails.",
    service: "Service :",
    when: "Date et heure :",
    where: "Adresse :",
    htmlService: "Service",
    htmlWhen: "Date et heure",
    htmlWhere: "Adresse",
    bring: "À apporter :",
    bringHeading: "À apporter",
    fullChecklist: "La liste complète se trouve ici :",
    seeChecklist: "Voir la liste complète",
    change: (phone) => `Besoin de modifier ou d'annuler ? Appelez le ${phone}.`,
    whenText: (date, time) => `${date} à ${time} (heure de New York)`,
    services: {
      TAX_CONSULTATION: "Consultation fiscale",
      TAX_FILING: "Déclaration de revenus",
      BUSINESS_TAX: "Services fiscaux pour entreprises",
    },
    checklist: [
      "Une pièce d'identité avec photo pour la personne qui signe",
      "Les cartes de numéro de sécurité sociale ou les lettres ITIN de chaque personne sur la déclaration",
      "Tous les W-2 et 1099",
      "La déclaration de revenus de l'année dernière",
      "Toute lettre de l'IRS ou de l'État que vous avez reçue",
      "Si vous êtes travailleur indépendant : les justificatifs de revenus et les reçus de dépenses",
      "Pour le dépôt direct : un chèque annulé",
    ],
  },
};

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  timeZone: BUSINESS.timeZone,
  month: "short",
  day: "numeric",
  year: "numeric",
};
const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  timeZone: BUSINESS.timeZone,
  hour: "numeric",
  minute: "2-digit",
};

const DATE_FORMATS: Record<EmailLanguage, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat(COPY.en.locale, DATE_OPTIONS),
  es: new Intl.DateTimeFormat(COPY.es.locale, DATE_OPTIONS),
  fr: new Intl.DateTimeFormat(COPY.fr.locale, DATE_OPTIONS),
};
const TIME_FORMATS: Record<EmailLanguage, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat(COPY.en.locale, TIME_OPTIONS),
  es: new Intl.DateTimeFormat(COPY.es.locale, TIME_OPTIONS),
  fr: new Intl.DateTimeFormat(COPY.fr.locale, TIME_OPTIONS),
};

const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] || "";

/** Maps a stored language label (accented or plain) to the email copy, defaulting to English. */
export function appointmentEmailLanguage(language?: string | null): EmailLanguage {
  const normalized = (language ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (normalized === "spanish" || normalized === "espanol" || normalized === "es") return "es";
  if (normalized === "french" || normalized === "francais" || normalized === "fr") return "fr";
  return "en";
}

/**
 * Build with the guarded public origin. A missing or invalid production origin comes back as an error,
 * so the sender can report a failed email without losing the booking or the phone/WhatsApp channel.
 */
export function appointmentMessageForSite(input: AppointmentMessageInput, business: Business): AppointmentMessageResult {
  try {
    return { ok: true, message: appointmentMessage(input, business, siteUrl()) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The confirmation sent as soon as a booking is made, and the reminder sent a day before. Both carry
 * the service, the time, the office address, what to bring and the phone number to call, in the
 * appointment's language. The business details and links stay as stored/published.
 */
export function appointmentMessage(input: AppointmentMessageInput, business: Business, site: string): AppointmentMessage {
  const language = appointmentEmailLanguage(input.language);
  const copy = COPY[language];
  const date = DATE_FORMATS[language].format(input.startsAt);
  const time = TIME_FORMATS[language].format(input.startsAt);
  const when = copy.whenText(date, time);
  const service = copy.services[input.service];
  const bringUrl = `${site}/faq#bring`;
  const greeting = copy.greeting(firstNameOf(input.name));
  const intro = input.kind === "confirmation" ? copy.confirmation(Boolean(input.confirmed)) : copy.reminder;
  const change = copy.change(business.phone);
  const footer = `${business.name} · ${business.phone} · ${business.email}`;
  const subject = copy.subject(input.kind, date, time);

  const text = [
    greeting,
    "",
    intro,
    "",
    `${copy.service} ${service}`,
    `${copy.when} ${when}`,
    `${copy.where} ${business.fullAddress}`,
    "",
    copy.bring,
    ...copy.checklist.map((item) => `- ${item}`),
    "",
    `${copy.fullChecklist} ${bringUrl}`,
    change,
    "",
    footer,
  ].join("\n");

  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#55606f;vertical-align:top">${escapeHtml(label)}</td><td style="padding:4px 0;font-weight:600">${escapeHtml(value)}</td></tr>`;
  const html = `<div lang="${language}" style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2e;line-height:1.5">
<p>${escapeHtml(greeting)}</p>
<p>${escapeHtml(intro)}</p>
<table style="border-collapse:collapse">${row(copy.htmlService, service)}${row(copy.htmlWhen, when)}${row(copy.htmlWhere, business.fullAddress)}</table>
<p style="margin-bottom:4px"><strong>${escapeHtml(copy.bringHeading)}</strong></p>
<ul style="margin-top:0">${copy.checklist.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
<p><a href="${escapeHtml(bringUrl)}" style="color:#1d3a6e;font-weight:600">${escapeHtml(copy.seeChecklist)}</a></p>
<p>${escapeHtml(change)}</p>
<p style="color:#55606f;font-size:13px">${escapeHtml(footer)}</p>
</div>`;

  return { subject, text, html };
}
