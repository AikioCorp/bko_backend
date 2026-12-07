-- Add scheduledSessions JSONB column to StudioBooking for multi-date pack scheduling
ALTER TABLE "StudioBooking"
  ADD COLUMN IF NOT EXISTS "scheduledSessions" JSONB;
