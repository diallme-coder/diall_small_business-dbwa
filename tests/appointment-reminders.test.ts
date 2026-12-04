// The appointment reminder cron loop: due appointments are claimed and sent, already-reminded
// appointments are left alone, a failed send releases its claim, and the next run retries it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import {
  dueAppointmentWhere,
  reminderClaim,
  runAppointmentReminders,
  toReminderAppointment,
  type ReminderAppointment,
  type ReminderChannel,
  type ReminderClaimStore,
  type ReminderDueRow,
  type ReminderSendOutcome,
} from "../src/lib/appointment-reminders";

const STARTS_AT = new Date("2026-12-07T14:00:00Z"); // Monday 9 AM in New York
const CLAIMED_AT = new Date("2026-12-06T15:00:00Z");

function appointment(overrides: Partial<ReminderAppointment> = {}): ReminderAppointment {
  return {
    id: "appointment-1",
    service: "TAX_FILING" as ReminderAppointment["service"],
    startsAt: STARTS_AT,
    name: "Ana Diall",
    language: "English",
    email: "ana@example.com",
    phone: null,
    whatsapp: false,
    reminderSentAt: null,
    phoneReminderSentAt: null,
    ...overrides,
  };
}

function marker(channel: ReminderChannel): "reminderSentAt" | "phoneReminderSentAt" {
  return channel === "email" ? "reminderSentAt" : "phoneReminderSentAt";
}

/**
 * A tiny in-memory reminder store. The claim is atomic like the Prisma updateMany; a release is the
 * route's reset after a failed send, and send outcomes are consumed in order.
 */
function harness(
  initial: ReminderAppointment,
  outcomes: ReminderSendOutcome[] = [],
  options: { blocked?: ReminderChannel[]; throwOn?: ReminderChannel[] } = {},
) {
  const rows = new Map([[initial.id, initial]]);
  const claims: string[] = [];
  const sends: string[] = [];
  const released: string[] = [];

  const store: ReminderClaimStore = {
    claim: async (id, channel) => {
      const row = rows.get(id)!;
      const field = marker(channel);
      if (row[field] || options.blocked?.includes(channel)) return false;
      row[field] = CLAIMED_AT;
      claims.push(`${id}:${channel}`);
      return true;
    },
    release: async (id, channel) => {
      const row = rows.get(id)!;
      row[marker(channel)] = null;
      released.push(`${id}:${channel}`);
    },
  };

  const send = async (appointment: ReminderAppointment, channel: ReminderChannel): Promise<ReminderSendOutcome> => {
    sends.push(`${appointment.id}:${channel}`);
    if (options.throwOn?.includes(channel)) throw new Error("provider socket closed");
    return outcomes.shift() ?? { sent: true };
  };

  /** Re-read the rows for a later cron run, as the route's Prisma query would. */
  const load = (): ReminderAppointment[] => [...rows.values()].map((row) => ({ ...row }));

  return { rows, claims, sends, released, load, store, deps: { claim: reminderClaim(store), send } };
}

test("a due appointment is claimed, sent once, and marked reminded", async () => {
  const h = harness(appointment());

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.due, 1);
  assert.equal(summary.sent, 1);
  assert.equal(summary.failed, 0);
  assert.equal(summary.suppressed, 0);
  assert.deepEqual(summary.deliveries, [
    { appointmentId: "appointment-1", startsAt: STARTS_AT, received: [{ channel: "email" }] },
  ]);
  assert.deepEqual(h.claims, ["appointment-1:email"]);
  assert.deepEqual(h.sends, ["appointment-1:email"]);
  assert.deepEqual(h.released, []);
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, CLAIMED_AT);
});

test("an already-reminded appointment is not claimed or sent again", async () => {
  const h = harness(appointment({ reminderSentAt: CLAIMED_AT }));

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.due, 1);
  assert.equal(summary.sent, 0);
  assert.equal(summary.failed, 0);
  assert.deepEqual(summary.deliveries, []);
  assert.deepEqual(h.claims, []);
  assert.deepEqual(h.sends, []);
});

test("a failed send releases its claim and is counted as failed", async () => {
  const h = harness(appointment(), [{ sent: false, reason: "provider unavailable" }]);

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.sent, 0);
  assert.equal(summary.failed, 1);
  assert.equal(summary.suppressed, 0);
  assert.deepEqual(summary.deliveries, []);
  assert.deepEqual(h.sends, ["appointment-1:email"]);
  assert.deepEqual(h.released, ["appointment-1:email"]);
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, null, "the next run must see the appointment again");
});

test("the next run retries a released appointment and can then mark it reminded", async () => {
  const h = harness(appointment(), [{ sent: false }, { sent: true }]);

  const first = await runAppointmentReminders(h.load(), h.deps);
  const second = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(first.failed, 1);
  assert.equal(first.sent, 0);
  assert.equal(second.failed, 0);
  assert.equal(second.sent, 1);
  assert.equal(second.deliveries.length, 1);
  assert.deepEqual(h.sends, ["appointment-1:email", "appointment-1:email"]);
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, CLAIMED_AT);
});

test("a terminal phone failure keeps the claim instead of retrying every run", async () => {
  const h = harness(appointment({ email: null, phone: "+17185550101" }), [
    { sent: false, terminal: true, reason: "the number opted out" },
  ]);

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.sent, 0);
  assert.equal(summary.failed, 0);
  assert.equal(summary.suppressed, 1);
  assert.deepEqual(h.released, []);
  assert.equal(h.rows.get("appointment-1")!.phoneReminderSentAt, CLAIMED_AT);
});

test("both due channels are delivered independently and counted once for the appointment", async () => {
  const h = harness(appointment({ phone: "+17185550101", whatsapp: true }), [
    { sent: true },
    { sent: true, channel: "whatsapp" },
  ]);

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.sent, 1);
  assert.deepEqual(summary.deliveries[0]?.received, [
    { channel: "email" },
    { channel: "phone", via: "whatsapp" },
  ]);
  assert.deepEqual(h.claims, ["appointment-1:email", "appointment-1:phone"]);
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, CLAIMED_AT);
  assert.equal(h.rows.get("appointment-1")!.phoneReminderSentAt, CLAIMED_AT);
});

test("an email marker does not suppress a phone reminder that is still due", async () => {
  const h = harness(
    appointment({ reminderSentAt: CLAIMED_AT, phone: "+17185550101" }),
    [{ sent: true, channel: "sms" }],
  );

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.sent, 1);
  assert.deepEqual(summary.deliveries[0]?.received, [{ channel: "phone", via: "sms" }]);
  assert.deepEqual(h.claims, ["appointment-1:phone"]);
  assert.equal(h.rows.get("appointment-1")!.phoneReminderSentAt, CLAIMED_AT);
});

test("the claim factory marks and releases the email and phone fields independently", async () => {
  const h = harness(appointment({ phone: "+17185550101" }));
  const claim = h.deps.claim;
  const current = h.load()[0]!;

  const email = await claim(current, "email");
  const emailAgain = await claim(current, "email");
  const phone = await claim(current, "phone");
  assert.ok(email);
  assert.equal(emailAgain, null, "a second run must not claim the same channel");
  assert.ok(phone);
  assert.deepEqual(h.claims, ["appointment-1:email", "appointment-1:phone"]);
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, CLAIMED_AT);
  assert.equal(h.rows.get("appointment-1")!.phoneReminderSentAt, CLAIMED_AT);

  await email.release();
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, null);
  assert.equal(h.rows.get("appointment-1")!.phoneReminderSentAt, CLAIMED_AT, "releasing email must not clear phone");
});

test("a channel claimed by another run is skipped while the other channel still sends", async () => {
  const h = harness(
    appointment({ phone: "+17185550101" }),
    [{ sent: true, channel: "sms" }],
    { blocked: ["email"] },
  );

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.sent, 1);
  assert.deepEqual(summary.deliveries[0]?.received, [{ channel: "phone", via: "sms" }]);
  assert.deepEqual(h.sends, ["appointment-1:phone"], "the email claim belonged to another run");
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, null);
});

test("a thrown send is released for the next run without escaping the cron", async () => {
  const h = harness(appointment(), [], { throwOn: ["email"] });

  const summary = await runAppointmentReminders(h.load(), h.deps);

  assert.equal(summary.failed, 1);
  assert.deepEqual(h.released, ["appointment-1:email"]);
  assert.equal(h.rows.get("appointment-1")!.reminderSentAt, null);
});

test("the due query limits the window and asks only for configured, consented channels", () => {
  const now = new Date("2026-12-06T15:00:00Z");
  const leadMs = 24 * 60 * 60 * 1000;
  const where = dueAppointmentWhere(now, { canEmail: true, canPhone: true, canSms: true, leadMs });

  assert.deepEqual(where.status, { in: ["REQUESTED", "CONFIRMED"] });
  assert.deepEqual(where.startsAt, { gt: now, lte: new Date(now.getTime() + leadMs) });
  const channels = where.OR as Array<Record<string, unknown>>;
  assert.equal(channels.length, 2);
  assert.deepEqual(channels[0], { reminderSentAt: null, customer: { is: { email: { not: null } } } });
  assert.deepEqual(channels[1], { phoneReminderSentAt: null, smsOptIn: true, smsOptInPhone: { not: null } });

  const whatsappOnly = dueAppointmentWhere(now, { canEmail: false, canPhone: true, canSms: false, leadMs });
  const whatsappChannels = whatsappOnly.OR as Array<Record<string, unknown>>;
  assert.equal(whatsappChannels.length, 1);
  assert.deepEqual(whatsappChannels[0], {
    phoneReminderSentAt: null,
    smsOptIn: true,
    smsOptInPhone: { not: null },
    customer: { is: { whatsapp: true } },
  });
});

test("the cron route delegates due selection and the loop to the tested helpers", () => {
  const file = join(process.cwd(), "src", "app", "api", "cron", "appointments", "route.ts");
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const get = source.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === "GET" && Boolean(statement.body),
  );
  assert.ok(get?.body, "the cron route has no GET handler");

  const called = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const name = ts.isIdentifier(expression) ? expression.text : ts.isPropertyAccessExpression(expression) ? expression.name.text : null;
      if (name) called.add(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(get.body);

  for (const name of ["dueAppointmentWhere", "toReminderAppointment", "runAppointmentReminders"]) {
    assert.ok(called.has(name), `the cron route no longer calls ${name}()`);
  }
});

test("a query row becomes a reminder appointment only for configured, consented channels", () => {
  const row: ReminderDueRow = {
    id: "appointment-1",
    service: "TAX_FILING" as ReminderAppointment["service"],
    startsAt: STARTS_AT,
    contactName: null,
    language: "Español",
    smsOptInPhone: "(718) 555-0101",
    reminderSentAt: null,
    phoneReminderSentAt: CLAIMED_AT,
    customer: { email: "ana@example.com", firstName: "Ana", phone: "(718) 555-0101", whatsapp: true },
  };

  const both = toReminderAppointment(row, { canEmail: true, canPhone: true, canSms: true });
  assert.equal(both.name, "Ana");
  assert.equal(both.language, "Español", "the reminder email keeps the booked language");
  assert.equal(both.email, "ana@example.com");
  assert.equal(both.phone, "+17185550101");
  assert.equal(both.whatsapp, true);
  assert.equal(both.phoneReminderSentAt, CLAIMED_AT, "the marker is preserved for the runner to skip");

  const emailOff = toReminderAppointment(row, { canEmail: false, canPhone: true, canSms: true });
  assert.equal(emailOff.email, null);
  assert.equal(emailOff.phone, "+17185550101");

  const whatsappOnlyDifferentLine = toReminderAppointment(
    { ...row, customer: { ...row.customer, whatsapp: false, phone: "(718) 555-0199" } },
    { canEmail: true, canPhone: true, canSms: false },
  );
  assert.equal(whatsappOnlyDifferentLine.phone, null, "WhatsApp does not follow a different consented number");
});
