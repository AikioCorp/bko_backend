-- Add PACK value to OfferType enum
ALTER TYPE "OfferType" ADD VALUE IF NOT EXISTS 'PACK';

-- Add pack display & eligibility metadata to StudioOffer
ALTER TABLE "StudioOffer"
  ADD COLUMN IF NOT EXISTS "originalPrice" TEXT,
  ADD COLUMN IF NOT EXISTS "badge" TEXT,
  ADD COLUMN IF NOT EXISTS "studioOnly" BOOLEAN NOT NULL DEFAULT false;
