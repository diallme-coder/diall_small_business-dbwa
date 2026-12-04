-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN "smsOptInPhone" VARCHAR(20);

-- A number that replied STOP is suppressed for every future appointment.
CREATE TABLE "PhoneOptOut" (
    "phone" VARCHAR(20) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhoneOptOut_pkey" PRIMARY KEY ("phone")
);

-- As with the other public tables, RLS with no policies blocks Supabase's Data API. The app's
-- server connection (table owner) is unaffected.
ALTER TABLE "PhoneOptOut" ENABLE ROW LEVEL SECURITY;
