-- Suivi des clips déjà vus par utilisateur : ClipView

CREATE TABLE IF NOT EXISTS "ClipView" (
  "id" TEXT NOT NULL,
  "clipId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "viewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClipView_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ClipView_clipId_userId_key"
  ON "ClipView"("clipId", "userId");

CREATE INDEX IF NOT EXISTS "ClipView_userId_viewedAt_idx"
  ON "ClipView"("userId", "viewedAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipView_clipId_fkey'
  ) THEN
    ALTER TABLE "ClipView"
      ADD CONSTRAINT "ClipView_clipId_fkey"
      FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipView_userId_fkey'
  ) THEN
    ALTER TABLE "ClipView"
      ADD CONSTRAINT "ClipView_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
