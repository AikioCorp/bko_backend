-- Synchronisation téléchargement à distance (Web -> Téléphone) & préférences Smart Téléchargement

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'RemoteDownloadStatus') THEN
    CREATE TYPE "RemoteDownloadStatus" AS ENUM ('PENDING', 'COMPLETED', 'CANCELLED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "RemoteDownloadRequest" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "episodeId" TEXT NOT NULL,
  "status" "RemoteDownloadStatus" NOT NULL DEFAULT 'PENDING',
  "requestedFrom" TEXT NOT NULL DEFAULT 'WEB',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3),

  CONSTRAINT "RemoteDownloadRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "UserDownloadSettings" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "smartDownloadsEnabled" BOOLEAN NOT NULL DEFAULT false,
  "wifiOnly" BOOLEAN NOT NULL DEFAULT true,
  "autoDeletePlayed" BOOLEAN NOT NULL DEFAULT true,
  "maxEpisodesPerShow" INTEGER NOT NULL DEFAULT 2,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "UserDownloadSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RemoteDownloadRequest_userId_episodeId_key"
  ON "RemoteDownloadRequest"("userId", "episodeId");

CREATE INDEX IF NOT EXISTS "RemoteDownloadRequest_userId_status_createdAt_idx"
  ON "RemoteDownloadRequest"("userId", "status", "createdAt");

CREATE INDEX IF NOT EXISTS "RemoteDownloadRequest_episodeId_idx"
  ON "RemoteDownloadRequest"("episodeId");

CREATE UNIQUE INDEX IF NOT EXISTS "UserDownloadSettings_userId_key"
  ON "UserDownloadSettings"("userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'RemoteDownloadRequest_userId_fkey'
  ) THEN
    ALTER TABLE "RemoteDownloadRequest"
      ADD CONSTRAINT "RemoteDownloadRequest_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'RemoteDownloadRequest_episodeId_fkey'
  ) THEN
    ALTER TABLE "RemoteDownloadRequest"
      ADD CONSTRAINT "RemoteDownloadRequest_episodeId_fkey"
      FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'UserDownloadSettings_userId_fkey'
  ) THEN
    ALTER TABLE "UserDownloadSettings"
      ADD CONSTRAINT "UserDownloadSettings_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
