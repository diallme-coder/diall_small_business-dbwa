-- A card dispute is a state of its own: money is held, but no refund receipt exists until the dispute is lost.
ALTER TYPE "InvoiceStatus" ADD VALUE 'DISPUTED';

-- The latest dispute from Stripe, so staff can see why an invoice is flagged and reconcile the outcome.
ALTER TABLE "Invoice" ADD COLUMN "stripeDisputeId" TEXT,
ADD COLUMN "disputeStatus" VARCHAR(40),
ADD COLUMN "disputeAmountCents" INTEGER,
ADD COLUMN "disputedAt" TIMESTAMP(3),
ADD COLUMN "refundedCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "disputeLossCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "currentDisputeLossCents" INTEGER NOT NULL DEFAULT 0;

-- The automatic receipt email goes out once. A manual staff email also sets this, so the two never duplicate.
ALTER TABLE "Receipt" ADD COLUMN "emailedAt" TIMESTAMP(3),
ADD COLUMN "emailQueuedAt" TIMESTAMP(3),
ADD COLUMN "emailClaimedAt" TIMESTAMP(3),
ADD COLUMN "emailAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "emailFailedAt" TIMESTAMP(3);

CREATE INDEX "Receipt_emailedAt_emailQueuedAt_idx" ON "Receipt"("emailedAt", "emailQueuedAt");

-- A refund or dispute delivered before its checkout settlement cannot match an invoice yet. Keep the event
-- payload and replay it once the payment intent is recorded, instead of acknowledging and losing it.
CREATE TABLE "StripePendingEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "invoiceId" TEXT,
    "paymentIntentId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripePendingEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "StripePendingEvent_invoiceId_idx" ON "StripePendingEvent"("invoiceId");
CREATE INDEX "StripePendingEvent_paymentIntentId_idx" ON "StripePendingEvent"("paymentIntentId");
CREATE INDEX "StripePendingEvent_createdAt_idx" ON "StripePendingEvent"("createdAt");

-- The public schema is exposed through Supabase's Data API; no policy means the server connection only.
ALTER TABLE "StripePendingEvent" ENABLE ROW LEVEL SECURITY;
