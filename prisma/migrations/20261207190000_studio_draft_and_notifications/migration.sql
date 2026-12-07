-- 1. Amélioration du modèle Notification (catégories claires + actionUrl & actionLabel systématiques)
ALTER TABLE "Notification"
  ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'SYSTEM',
  ADD COLUMN IF NOT EXISTS "actionUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "actionLabel" TEXT;

CREATE INDEX IF NOT EXISTS "Notification_userId_category_createdAt_idx"
  ON "Notification"("userId", "category", "createdAt");

-- Backfill non-destructif des notifications existantes
UPDATE "Notification"
SET
  "actionUrl" = COALESCE("actionUrl", "link"),
  "category" = CASE
    WHEN "type" LIKE 'STUDIO_%' THEN 'STUDIO'
    WHEN "type" LIKE 'TEAM_%' OR "type" LIKE 'INVITATION_%' THEN 'TEAM'
    WHEN "type" LIKE 'NEW_EPISODE%' OR "type" LIKE 'EPISODE_%' OR "type" LIKE 'MEDIA_%' THEN 'EPISODE'
    WHEN "type" LIKE 'PODCAST_%' THEN 'PODCAST'
    WHEN "type" LIKE 'SUPPORT_%' THEN 'SUPPORT'
    WHEN "type" = 'CAMPAIGN' THEN 'CAMPAIGN'
    WHEN "type" LIKE 'ACCOUNT_%' OR "type" LIKE 'SECURITY_%' OR "type" LIKE 'WELCOME%' THEN 'ACCOUNT'
    ELSE 'SYSTEM'
  END
WHERE "actionUrl" IS NULL OR "category" = 'SYSTEM';

-- 2. Modèle StudioBookingDraft (panier / brouillon de réservation sauvegardé + relance douce 24h)
CREATE TABLE IF NOT EXISTS "StudioBookingDraft" (
  "id"                TEXT NOT NULL,
  "userId"            TEXT NOT NULL,
  "needType"          "StudioBookingNeed",
  "offerId"           TEXT,
  "studioLocation"    TEXT,
  "preferredDate"     TEXT,
  "timeSlot"          TEXT,
  "durationHours"     DOUBLE PRECISION,
  "scheduledSessions" JSONB,
  "items"             JSONB,
  "options"           JSONB,
  "estimatedTotal"    INTEGER,
  "estimatedPrice"    TEXT,
  "currency"          TEXT NOT NULL DEFAULT 'XOF',
  "contactName"       TEXT,
  "podcastName"       TEXT,
  "company"           TEXT,
  "email"             TEXT,
  "phone"             TEXT,
  "countryCode"       TEXT DEFAULT '+223',
  "notes"             TEXT,
  "formData"          JSONB,
  "reminderSentAt"    TIMESTAMP(3),
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL,

  CONSTRAINT "StudioBookingDraft_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StudioBookingDraft_userId_key"
  ON "StudioBookingDraft"("userId");

CREATE INDEX IF NOT EXISTS "StudioBookingDraft_updatedAt_reminderSentAt_idx"
  ON "StudioBookingDraft"("updatedAt", "reminderSentAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'StudioBookingDraft_userId_fkey'
  ) THEN
    ALTER TABLE "StudioBookingDraft"
      ADD CONSTRAINT "StudioBookingDraft_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'StudioBookingDraft_offerId_fkey'
  ) THEN
    ALTER TABLE "StudioBookingDraft"
      ADD CONSTRAINT "StudioBookingDraft_offerId_fkey"
      FOREIGN KEY ("offerId") REFERENCES "StudioOffer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
