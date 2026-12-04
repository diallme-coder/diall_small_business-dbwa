import "server-only";
import { after } from "next/server";
import { logActivity } from "./activity";
import { billingEmailInclude, sendBillingDocumentEmail } from "./billing-document-email";
import { db } from "./db";
import { emailConfigured } from "./email";

/** A send that died mid-flight is retried after this long, so a killed request does not strand a receipt. */
const CLAIM_TTL_MS = 15 * 60 * 1000;
const QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const CRON_BATCH = 50;

/**
 * Schedules the first attempt after the request answers. The receipt is created with its queue marker in the
 * same transaction as the payment or reversal, so even a request that dies before this function runs is
 * still picked up by the cron fallback. For a receipt that was already emailed, this does nothing.
 */
export async function queueAutomaticReceiptEmail(receiptId: string): Promise<void> {
  try {
    await db.receipt.updateMany({
      where: { id: receiptId, emailedAt: null },
      data: { emailQueuedAt: new Date(), emailFailedAt: null, emailAttempts: 0 },
    });
  } catch (error) {
    // The durable marker from receipt creation still lets the cron retry it; the after() attempt below can
    // send it sooner.
    console.error("Receipt email: could not mark the receipt as queued", error instanceof Error ? error.message : error);
  }

  try {
    after(async () => {
      await emailReceiptNow(receiptId);
    });
  } catch (error) {
    // Scheduling must never turn a saved payment into an error response. This normally only happens outside
    // a request scope, for example a script; the queued marker lets the cron retry it.
    console.error("Receipt email: could not schedule after the response", error instanceof Error ? error.message : error);
  }
}

/**
 * Sends one queued receipt at most once at a time. The lease (emailClaimedAt) is separate from the sent marker
 * (emailedAt), so a crash leaves a stale lease the cron can reclaim instead of a permanent "sent" flag. A
 * failed attempt clears its lease for the next run; attempts are counted so a permanently bad address or
 * provider failure cannot retry forever.
 */
export async function emailReceiptNow(receiptId: string): Promise<boolean> {
  let claimedAt: Date | null = null;
  try {
    const receipt = await db.receipt.findUnique({
      where: { id: receiptId },
      include: { invoice: { include: billingEmailInclude } },
    });
    if (!receipt || receipt.emailedAt) return false;
    if (!receipt.invoice.customer.email || !emailConfigured()) return false;

    claimedAt = new Date();
    const claimed = await db.receipt.updateMany({
      where: {
        id: receiptId,
        emailedAt: null,
        OR: [{ emailClaimedAt: null }, { emailClaimedAt: { lt: new Date(Date.now() - CLAIM_TTL_MS) } }],
      },
      data: { emailClaimedAt: claimedAt, emailAttempts: { increment: 1 } },
    });
    if (claimed.count === 0) return false;

    const outcome = await sendBillingDocumentEmail(receipt.invoice, { document: "receipt", receiptKind: receipt.kind });
    if (!outcome.sent) {
      await db.receipt.updateMany({ where: { id: receiptId, emailClaimedAt: claimedAt }, data: { emailClaimedAt: null } });
      console.warn(`Receipt email for ${receiptId} was not sent: ${outcome.reason}`);
      return false;
    }

    await db.receipt.updateMany({
      where: { id: receiptId, emailClaimedAt: claimedAt },
      data: { emailedAt: new Date(), emailClaimedAt: null },
    });
    await logActivity({
      actor: "system",
      kind: "output",
      area: "billing",
      action: "receipt.emailed_automatically",
      summary: `Emailed ${outcome.data.title.toLowerCase()} ${outcome.data.number} to ${outcome.email}`,
      target: { type: "invoice", id: receipt.invoiceId },
    });
    return true;
  } catch (error) {
    if (claimedAt) {
      await db.receipt
        .updateMany({ where: { id: receiptId, emailClaimedAt: claimedAt }, data: { emailClaimedAt: null } })
        .catch(() => undefined);
    }
    console.error("Receipt email: could not send", error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Cron fallback for receipts whose after() callback never ran, or whose provider failed. Only receipts that
 * were deliberately queued are eligible, so deploying this cannot email historical receipts in bulk.
 */
export async function sendQueuedReceiptEmails(): Promise<{ due: number; sent: number; failed: number }> {
  const now = new Date();
  const expired = await db.receipt.findMany({
    where: {
      emailedAt: null,
      emailFailedAt: null,
      emailQueuedAt: { lt: new Date(now.getTime() - QUEUE_TTL_MS), not: null },
    },
    select: { id: true, invoice: { select: { id: true, number: true } } },
    take: 25,
  });
  for (const receipt of expired) {
    await logActivity({
      actor: "system",
      kind: "output",
      area: "billing",
      action: "receipt.email_expired",
      summary: `Automatic receipt email for invoice ${receipt.invoice.number} expired before it could be sent`,
      target: { type: "invoice", id: receipt.invoice.id },
    });
    await db.receipt.updateMany({ where: { id: receipt.id, emailFailedAt: null }, data: { emailFailedAt: new Date() } });
  }

  const exhausted = await db.receipt.findMany({
    where: { emailedAt: null, emailFailedAt: null, emailQueuedAt: { not: null }, emailAttempts: { gte: MAX_ATTEMPTS } },
    select: { id: true, invoice: { select: { id: true, number: true } } },
    take: 25,
  });
  for (const receipt of exhausted) {
    await logActivity({
      actor: "system",
      kind: "output",
      area: "billing",
      action: "receipt.email_failed",
      summary: `Automatic receipt email for invoice ${receipt.invoice.number} stopped after ${MAX_ATTEMPTS} attempts`,
      target: { type: "invoice", id: receipt.invoice.id },
    });
    await db.receipt.updateMany({ where: { id: receipt.id, emailFailedAt: null }, data: { emailFailedAt: new Date() } });
  }

  const due = await db.receipt.findMany({
    where: {
      emailedAt: null,
      emailFailedAt: null,
      emailQueuedAt: { gte: new Date(now.getTime() - QUEUE_TTL_MS), not: null },
      emailAttempts: { lt: MAX_ATTEMPTS },
      OR: [{ emailClaimedAt: null }, { emailClaimedAt: { lt: new Date(now.getTime() - CLAIM_TTL_MS) } }],
      invoice: { customer: { email: { not: null } } },
    },
    select: { id: true },
    orderBy: { emailQueuedAt: "asc" },
    take: CRON_BATCH,
  });

  let sent = 0;
  let failed = 0;
  for (const row of due) {
    if (await emailReceiptNow(row.id)) sent++;
    else failed++;
  }
  return { due: due.length, sent, failed };
}
