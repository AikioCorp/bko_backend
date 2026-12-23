-- Rubrique Clips (vidéos courtes verticales permanentes) : Clip + ClipLike

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ClipSourceType') THEN
    CREATE TYPE "ClipSourceType" AS ENUM ('YOUTUBE_SHORT', 'UPLOADED_VIDEO');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ClipStatus') THEN
    CREATE TYPE "ClipStatus" AS ENUM ('PUBLISHED', 'DRAFT', 'ARCHIVED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "Clip" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "sourceType" "ClipSourceType" NOT NULL,
  "youtubeVideoId" TEXT,
  "videoUrl" TEXT,
  "thumbnailUrl" TEXT,
  "durationSeconds" INTEGER NOT NULL DEFAULT 0,
  "viewsCount" INTEGER NOT NULL DEFAULT 0,
  "likesCount" INTEGER NOT NULL DEFAULT 0,
  "isFeatured" BOOLEAN NOT NULL DEFAULT false,
  "status" "ClipStatus" NOT NULL DEFAULT 'PUBLISHED',
  "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "podcastId" TEXT,
  "episodeId" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Clip_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ClipLike" (
  "id" TEXT NOT NULL,
  "clipId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClipLike_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Clip_youtubeVideoId_key"
  ON "Clip"("youtubeVideoId");

CREATE INDEX IF NOT EXISTS "Clip_status_publishedAt_idx"
  ON "Clip"("status", "publishedAt");

CREATE INDEX IF NOT EXISTS "Clip_podcastId_status_idx"
  ON "Clip"("podcastId", "status");

CREATE INDEX IF NOT EXISTS "Clip_isFeatured_status_idx"
  ON "Clip"("isFeatured", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "ClipLike_clipId_userId_key"
  ON "ClipLike"("clipId", "userId");

CREATE INDEX IF NOT EXISTS "ClipLike_userId_idx"
  ON "ClipLike"("userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Clip_podcastId_fkey'
  ) THEN
    ALTER TABLE "Clip"
      ADD CONSTRAINT "Clip_podcastId_fkey"
      FOREIGN KEY ("podcastId") REFERENCES "Podcast"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Clip_episodeId_fkey'
  ) THEN
    ALTER TABLE "Clip"
      ADD CONSTRAINT "Clip_episodeId_fkey"
      FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Clip_createdById_fkey'
  ) THEN
    ALTER TABLE "Clip"
      ADD CONSTRAINT "Clip_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipLike_clipId_fkey'
  ) THEN
    ALTER TABLE "ClipLike"
      ADD CONSTRAINT "ClipLike_clipId_fkey"
      FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipLike_userId_fkey'
  ) THEN
    ALTER TABLE "ClipLike"
      ADD CONSTRAINT "ClipLike_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
