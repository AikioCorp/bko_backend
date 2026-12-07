-- Add STUDIO_VISIT to StudioBookingNeed enum
ALTER TYPE "StudioBookingNeed" ADD VALUE IF NOT EXISTS 'STUDIO_VISIT';

-- Add RESCHEDULED to StudioBookingStatus enum
ALTER TYPE "StudioBookingStatus" ADD VALUE IF NOT EXISTS 'RESCHEDULED';

-- Add client reply & team assignment columns to StudioBooking
ALTER TABLE "StudioBooking"
  ADD COLUMN IF NOT EXISTS "clientReply" TEXT,
  ADD COLUMN IF NOT EXISTS "clientRepliedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "assignedToId" TEXT,
  ADD COLUMN IF NOT EXISTS "assignedToName" TEXT;

-- Foreign key for assignedToId -> User(id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'StudioBooking_assignedToId_fkey'
  ) THEN
    ALTER TABLE "StudioBooking"
      ADD CONSTRAINT "StudioBooking_assignedToId_fkey"
      FOREIGN KEY ("assignedToId") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Indexes for fast availability & team queries
CREATE INDEX IF NOT EXISTS "StudioBooking_preferredDate_studioLocation_status_idx"
  ON "StudioBooking"("preferredDate", "studioLocation", "status");

CREATE INDEX IF NOT EXISTS "StudioBooking_assignedToId_idx"
  ON "StudioBooking"("assignedToId");
