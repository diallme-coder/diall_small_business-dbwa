"use server";

import { revalidatePath } from "next/cache";
import { AppointmentService, AppointmentStatus, Prisma, type AppointmentSource } from "@prisma/client";
import { z } from "zod";
import { fail, fromZodError, ok, type ActionResult } from "@/lib/action-result";
import { concurrentAppointments, findBookableSlot, openSlots, type BookedRange, type ScheduleContext, type Slot } from "@/lib/appointments";
import { sendBookingConfirmation } from "@/lib/appointment-email";
import { phoneSendAvailable } from "@/lib/appointment-phone";
import { sendReviewRequest } from "@/lib/review-email";
import { getCurrentUser, requireStaff, requireUser } from "@/lib/auth";
import { APPOINTMENTS, BUSINESS, type Business } from "@/lib/business";
import { getBusiness } from "@/lib/business-settings";
import { bookableServices } from "@/lib/business-profile";
import { dayBoundsUtc, formatBusinessDateTime, formatBusinessTime, isValidDateISO, todayISO } from "@/lib/business-time";
import { db } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { isSerializationFailure, isUniqueViolation } from "@/lib/prisma-errors";
import { bookingPhoneConsent, normalizePhone } from "@/lib/phone";
import { isHoneypotFilled, RATE_LIMIT_MESSAGE, sensitiveSafeText } from "@/lib/public-forms";
import { recordHitAndCheckLimit } from "@/lib/rate-limit";
import { email } from "@/lib/validation";
import { logActivity, logInput } from "@/lib/activity";
import { APPOINTMENT_SERVICE, APPOINTMENT_STATUS } from "@/lib/status-display";

const dateField = z.string().refine(isValidDateISO, "Choose a valid date.");
const timeField = z.string().regex(/^\d{2}:\d{2}$/, "Choose a time.");
const serviceField = z.nativeEnum(AppointmentService, { message: "Choose a service." });
const languageField = z.enum(BUSINESS.languages, { message: "Choose a language." });
const notesField = sensitiveSafeText(500).optional();

const bookingSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, "Enter your first and last name.")
    .max(120)
    .refine((v) => v.includes(" "), "Enter your first and last name."),
  phone: z
    .string()
    .trim()
    .max(30)
    .refine((v) => /^[\d\s()+.-]+$/.test(v) && v.replace(/\D/g, "").length >= 10, "Enter a phone number with area code.")
    .refine((v) => normalizePhone(v) !== null, "Enter a phone number with area code and country code if outside the US."),
  email,
  service: serviceField,
  date: dateField,
  time: timeField,
  language: languageField,
  notes: notesField,
  // The checkbox starts unchecked; only a checked box is affirmative consent.
  smsOptIn: z.string().optional().transform((v) => v === "on"),
});

const staffBookingSchema = z.object({
  customerId: z.string().min(1, "Choose a customer."),
  // The public form collects a destination; the counter form starts with the customer's address on file.
  email: email.optional().or(z.literal("")).transform((value) => value || undefined),
  service: serviceField,
  date: dateField,
  time: timeField,
  language: languageField,
  notes: notesField,
  // A counter booking records the customer's agreement explicitly; it never inherits an old flag.
  smsOptIn: z.boolean().optional(),
});

const staffUpdateSchema = z.object({
  id: z.string().min(1),
  status: z.nativeEnum(AppointmentStatus),
  staffNote: z.string().trim().max(1000, "Notes can be up to 1000 characters.").optional(),
});

type BookingInput = z.infer<typeof bookingSchema>;

export type BookingConfirmation = { service: AppointmentService; startsAtISO: string };
export type SlotChoice = { time: string; label: string };

function splitName(fullName: string): { firstName: string; lastName: string } {
  const [firstName = "", ...rest] = fullName.split(/\s+/);
  return { firstName: firstName.slice(0, 60), lastName: rest.join(" ").slice(0, 60) };
}

function toSlotChoice(slot: Slot): SlotChoice {
  return { time: slot.time, label: formatBusinessTime(slot.startsAt) };
}

function revalidateAppointmentPages() {
  revalidatePath("/dashboard/appointments");
  revalidatePath("/admin/appointments");
}

/** Opening times and closed days, in the shape the slot rules expect. */
function scheduleOf(business: Business): ScheduleContext {
  return { hours: business.hours, closedDates: business.closedDates };
}

/** Every appointment that touches that business day: what room and the daily limit are counted from. */
async function bookingsOn(dateISO: string): Promise<BookedRange[]> {
  const { start, end } = dayBoundsUtc(dateISO);
  return db.appointment.findMany({
    where: { status: { not: "CANCELLED" }, startsAt: { lt: end }, endsAt: { gt: start } },
    select: { startsAt: true, endsAt: true },
  });
}

export async function getAvailableSlots(dateISO: string, service: string): Promise<ActionResult<SlotChoice[]>> {
  const parsedDate = dateField.safeParse(dateISO);
  if (!parsedDate.success) return fail("Choose a valid date.");
  const parsedService = serviceField.safeParse(service);
  if (!parsedService.success) return fail("Choose a service.");
  if (await recordHitAndCheckLimit("appointment-slots", 60)) return fail(RATE_LIMIT_MESSAGE);

  const now = new Date();
  const business = await getBusiness();
  // A service switched off on the site has no times to offer; its option is not shown either.
  if (!bookableServices(business.services).includes(parsedService.data)) return ok([]);
  const booked = await bookingsOn(parsedDate.data);
  return ok(openSlots(parsedDate.data, now, scheduleOf(business), parsedService.data, booked).map(toSlotChoice));
}

type CreateOutcome = { kind: "created"; id: string } | { kind: "full" } | { kind: "duplicate" } | { kind: "busy" };

const MAX_BOOKING_ATTEMPTS = 2;

/**
 * Creates the appointment only if the slot still has room. The count and the insert run in one
 * SERIALIZABLE transaction so two simultaneous bookings cannot both take the last place.
 * A serialization failure means another booking won the race; the transaction is tried once more.
 * Guest bookings skip the duplicate check: its answer would reveal another customer's bookings.
 */
async function createWithinCapacity(data: Prisma.AppointmentUncheckedCreateInput): Promise<CreateOutcome> {
  const startsAt = data.startsAt as Date;
  const endsAt = data.endsAt as Date;
  const checkDuplicate = data.source !== "GUEST";
  const capacity = concurrentAppointments(data.service);
  const day = dayBoundsUtc(todayISO(startsAt));
  const attempt = () =>
    db.$transaction(
      async (tx): Promise<CreateOutcome> => {
        const active = { status: { not: "CANCELLED" as const } };
        // Overlap, not an identical start: a 90-minute appointment occupies the slot that starts inside it.
        const during = { ...active, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } };
        if (checkDuplicate && (await tx.appointment.count({ where: { ...during, customerId: data.customerId } }))) {
          return { kind: "duplicate" };
        }
        if ((await tx.appointment.count({ where: during })) >= capacity) return { kind: "full" };
        const onDay = await tx.appointment.count({ where: { ...active, startsAt: { gte: day.start, lt: day.end } } });
        if (onDay >= APPOINTMENTS.perDay) return { kind: "full" };
        const created = await tx.appointment.create({ data });
        return { kind: "created", id: created.id };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      if (!isSerializationFailure(error)) throw error;
      if (tries >= MAX_BOOKING_ATTEMPTS) return { kind: "busy" };
    }
  }
}

const OUTCOME_MESSAGES: Record<Exclude<CreateOutcome["kind"], "created">, string> = {
  full: "That time was just taken. Please choose another time.",
  duplicate: "There is already an appointment at that time for this customer.",
  busy: "We could not save your appointment. Please try again or call us.",
};

async function findOrCreateCustomerByEmail(input: BookingInput) {
  const existing = await db.customer.findUnique({ where: { email: input.email } });
  if (existing) return existing;
  try {
    return await db.customer.create({
      data: { ...splitName(input.name), email: input.email, phone: input.phone, preferredLanguage: input.language },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return db.customer.findUnique({ where: { email: input.email } }); // created a moment ago by another request
  }
}

type BookingOwner = {
  customerId: string;
  source: AppointmentSource;
  contactName: string | null;
  contactPhone: string | null;
  customerPhone: string | null;
  customerWhatsApp: boolean;
};

/**
 * Whose appointment this is. A signed-in visitor books for their own customer. Anyone else books as a
 * guest: the customer with that email is found (never changed) or created, and the name and phone are
 * kept on the appointment as typed. Null when no usable customer exists.
 */
async function resolveBookingCustomer(input: BookingInput): Promise<BookingOwner | null> {
  const signedIn = await getCurrentUser();
  if (signedIn?.customerId) {
    const own = await db.customer.findUnique({ where: { id: signedIn.customerId } });
    const customerPhone = own?.phone?.trim() || null;
    // The form number is the consented destination for every visitor, signed in or not. The customer's
    // stored number only decides whether that same line may use their WhatsApp opt-in.
    return own && !own.deletedAt
      ? {
          customerId: own.id,
          source: "CUSTOMER",
          contactName: null,
          contactPhone: null,
          customerPhone,
          customerWhatsApp: own.whatsapp,
        }
      : null;
  }
  const customer = await findOrCreateCustomerByEmail(input);
  if (!customer || customer.deletedAt) return null;
  return {
    customerId: customer.id,
    source: "GUEST",
    contactName: input.name,
    contactPhone: input.phone,
    customerPhone: customer.phone,
    customerWhatsApp: customer.whatsapp,
  };
}

export async function bookAppointment(formData: FormData): Promise<ActionResult<BookingConfirmation>> {
  const fields = Object.fromEntries(formData);
  if (await recordHitAndCheckLimit("appointment-booking")) return fail(RATE_LIMIT_MESSAGE);

  const parsed = bookingSchema.safeParse(fields);
  if (!parsed.success) return fromZodError(parsed.error);
  const input = parsed.data;

  const business = await getBusiness();
  if (!bookableServices(business.services).includes(input.service)) {
    return fail("Please check the highlighted fields.", { service: "We are not taking bookings for this service right now. Please call us." });
  }
  const slot = findBookableSlot(input.date, input.time, new Date(), scheduleOf(business), input.service, await bookingsOn(input.date));
  if (!slot) return fail("Please check the highlighted fields.", { time: "That time is not available. Please choose another." }, "no_slots");

  const confirmation = ok({ service: input.service, startsAtISO: slot.startsAt.toISOString() }, "Appointment requested.");
  if (isHoneypotFilled(fields)) return confirmation; // a bot sees the same success and nothing is saved

  const owner = await resolveBookingCustomer(input);
  if (!owner) return fail(OUTCOME_MESSAGES.busy);

  // The checkbox consents to the number typed on the form, normalized once and stored so every later
  // message goes to that exact line. WhatsApp follows only when that line is the customer's opted-in one.
  // phone/whatsapp are for the notification only; Prisma's create must not receive them as columns.
  const { customerPhone, customerWhatsApp, ...appointmentOwner } = owner;
  const consent = bookingPhoneConsent({
    phone: input.phone,
    optIn: input.smsOptIn,
    customerPhone,
    customerWhatsApp,
  });
  const consentPhone = consent?.phone ?? null;
  const whatsapp = consent?.whatsapp ?? false;
  const outcome = await createWithinCapacity({
    ...appointmentOwner,
    service: input.service,
    startsAt: slot.startsAt,
    endsAt: slot.endsAt,
    language: input.language,
    notes: input.notes || null,
    smsOptIn: Boolean(consentPhone),
    smsOptInPhone: consentPhone,
  });
  if (outcome.kind !== "created") {
    return fail(
      OUTCOME_MESSAGES[outcome.kind],
      outcome.kind === "full" ? { time: OUTCOME_MESSAGES.full } : undefined,
      outcome.kind === "full" ? "no_slots" : undefined,
    );
  }

  const signedIn = await getCurrentUser();
  await logActivity({
    actor: signedIn ?? { guestEmail: input.email },
    kind: "input",
    area: "appointments",
    action: "appointment.requested",
    summary: `Requested ${APPOINTMENT_SERVICE[input.service].label} for ${formatBusinessDateTime(slot.startsAt)}`,
    target: { type: "customer", id: owner.customerId },
  });
  revalidateAppointmentPages();

  sendBookingConfirmation(
    {
      id: outcome.id,
      service: input.service,
      startsAt: slot.startsAt,
      email: input.email,
      phone: consentPhone,
      whatsapp: Boolean(consentPhone) && whatsapp,
      name: input.name,
      language: input.language,
    },
    business,
  );

  return confirmation;
}

const CANCELLABLE = ["REQUESTED", "CONFIRMED"] as const;

export async function cancelOwnAppointment(appointmentId: string): Promise<ActionResult> {
  const user = await requireUser();
  const id = z.string().min(1).safeParse(appointmentId);
  if (!id.success) return fail("Appointment not found.");

  const cancelled = await db.appointment.updateMany({
    where: { id: id.data, customerId: user.customerId, status: { in: [...CANCELLABLE] }, startsAt: { gt: new Date() } },
    data: { status: "CANCELLED" },
  });
  if (cancelled.count === 0) return fail("This appointment can no longer be cancelled online. Please call us.");
  await logInput(user, "appointments", "appointment.cancelled_by_customer", "Cancelled their own appointment", { type: "appointment", id: id.data });

  revalidateAppointmentPages();
  return ok(undefined, "Appointment cancelled.");
}

export async function updateAppointmentStatus(input: {
  id: string;
  status: string;
  staffNote?: string;
}): Promise<ActionResult> {
  const staff = await requireStaff();
  const parsed = staffUpdateSchema.safeParse(input);
  if (!parsed.success) return fromZodError(parsed.error);

  const updated = await db.appointment.updateMany({
    where: { id: parsed.data.id },
    data: { status: parsed.data.status, staffNote: parsed.data.staffNote || null },
  });
  if (updated.count === 0) return fail("Appointment not found.");
  await logInput(staff, "appointments", "appointment.status_changed", `Set an appointment to ${APPOINTMENT_STATUS[parsed.data.status].label}${parsed.data.staffNote ? " and added a note" : ""}`, { type: "appointment", id: parsed.data.id });

  revalidateAppointmentPages();
  // The service happened: ask for a review once, after this answer. The marker on the appointment makes a
  // second completion, or a retry, a no-op.
  if (parsed.data.status === "COMPLETED") sendReviewRequest({ kind: "appointment", id: parsed.data.id });
  return ok(undefined, "Saved.");
}

/**
 * Removes a number from this site's local STOP mirror. Twilio keeps blocking the number until the
 * customer themselves texts START, so this does not restore delivery; the UI must say so.
 */
export async function clearPhoneOptOut(phone: string): Promise<ActionResult> {
  const staff = await requireStaff();
  const normalized = normalizePhone(phone);
  if (!normalized) return fail("That phone number is not in a usable format.");

  const removed = await db.phoneOptOut.deleteMany({ where: { phone: normalized } });
  if (removed.count === 0) return fail("That number is not on the appointment-text opt-out list.");

  await logInput(
    staff,
    "appointments",
    "appointment.text_opt_out_cleared",
    `Removed a number ending ${normalized.slice(-4)} from the local appointment-text opt-out list`,
  );
  revalidatePath("/admin/appointments");
  return ok(undefined, "Removed from the local opt-out list. The customer must reply START before texts will deliver.");
}

/** Staff checked that a website guest is the customer on file; the appointment keeps its customer. */
export async function confirmGuestMatch(appointmentId: string): Promise<ActionResult> {
  const staff = await requireStaff();
  const id = z.string().min(1).safeParse(appointmentId);
  if (!id.success) return fail("Appointment not found.");

  const updated = await db.appointment.updateMany({ where: { id: id.data, source: "GUEST" }, data: { source: "CUSTOMER" } });
  if (updated.count === 0) return fail("This appointment is not an unconfirmed website booking.");
  await logInput(staff, "appointments", "appointment.guest_confirmed", "Confirmed a website booking belongs to the customer on file", { type: "appointment", id: id.data });

  revalidateAppointmentPages();
  return ok(undefined, "Match confirmed.");
}

export async function createAppointmentForCustomer(input: {
  customerId: string;
  email?: string;
  service: string;
  date: string;
  time: string;
  language: string;
  notes?: string;
  smsOptIn?: boolean;
}): Promise<ActionResult> {
  const staff = await requireStaff();
  const parsed = staffBookingSchema.safeParse(input);
  if (!parsed.success) return fromZodError(parsed.error);
  const data = parsed.data;

  const business = await getBusiness();
  const slot = findBookableSlot(data.date, data.time, new Date(), scheduleOf(business), data.service, await bookingsOn(data.date));
  if (!slot) return fail("Please check the highlighted fields.", { time: "That time is not available." });

  const customer = await db.customer.findFirst({
    where: { id: data.customerId, deletedAt: null },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      whatsapp: true,
    },
  });
  if (!customer) return fail("Please check the highlighted fields.", { customerId: "Customer not found." });

  const confirmationEmail = data.email ?? customer.email;
  if (!confirmationEmail) return fail("Please check the highlighted fields.", { email: "Add an email address so the customer gets a confirmation." });
  const consent = bookingPhoneConsent({
    phone: customer.phone ?? "",
    optIn: Boolean(data.smsOptIn),
    customerPhone: customer.phone,
    customerWhatsApp: customer.whatsapp,
  });
  const consentPhone = consent?.phone ?? null;
  const whatsapp = consent?.whatsapp ?? false;

  const outcome = await createWithinCapacity({
    customerId: customer.id,
    source: "STAFF",
    service: data.service,
    startsAt: slot.startsAt,
    endsAt: slot.endsAt,
    status: "CONFIRMED",
    language: data.language,
    notes: data.notes || null,
    smsOptIn: Boolean(consentPhone),
    smsOptInPhone: consentPhone,
  });
  if (outcome.kind !== "created") return fail(OUTCOME_MESSAGES[outcome.kind]);
  await logInput(staff, "appointments", "appointment.created_by_staff", `Booked ${APPOINTMENT_SERVICE[data.service].label} for ${formatBusinessDateTime(slot.startsAt)}`, { type: "customer", id: customer.id });

  revalidateAppointmentPages();
  // The same confirmation the website sends: email when there is an address, and SMS/WhatsApp when
  // staff recorded the customer's agreement and the phone on file is usable. It is a confirmed
  // booking, so its wording does not promise a call first.
  sendBookingConfirmation(
    {
      id: outcome.id,
      service: data.service,
      startsAt: slot.startsAt,
      email: confirmationEmail,
      phone: consentPhone,
      whatsapp: Boolean(consentPhone) && whatsapp,
      name: `${customer.firstName} ${customer.lastName}`.trim(),
      language: data.language,
      confirmed: true,
    },
    business,
  );
  // Say which way it went: an unconfigured service means that channel sends nothing, and the counter
  // should not tell the customer to watch for a message that cannot arrive.
  const textServiceReady = phoneSendAvailable(customer.whatsapp);
  const optedOut = consentPhone
    ? await db.phoneOptOut.findUnique({ where: { phone: consentPhone }, select: { phone: true } }).catch(() => null)
    : null;
  const sentBy: string[] = [];
  const emailReady = emailConfigured();
  if (emailReady) sentBy.push(`email to ${confirmationEmail}`);
  if (consentPhone && !optedOut && textServiceReady) sentBy.push(`text/WhatsApp message to ${consentPhone}`);

  const textProblem = consentPhone
    ? optedOut
      ? "this number is on the local opt-out list; the customer must reply START, then remove the local block"
      : !textServiceReady
        ? "the text-message service is not set up yet"
        : null
          : data.smsOptIn
        ? customer.phone
          ? "this customer's phone number is not usable for texts"
          : "this customer has no phone number on file for texts"
        : null;
  const notice = sentBy.length > 0
    ? `The confirmation is being sent by ${sentBy.join(" and ")}.`
    : textProblem
      ? `No text confirmation was sent: ${textProblem}. No email confirmation was sent: the email service is not set up yet.`
      : "No confirmation was sent: the email service is not set up yet.";
  const emailNote = sentBy.length > 0 && !emailReady ? " No email confirmation was sent: the email service is not set up yet." : "";
  const textNote = sentBy.length > 0 && textProblem ? ` No text confirmation was sent: ${textProblem}.` : "";
  return ok(undefined, `Appointment created. ${notice}${emailNote}${textNote}`);
}
