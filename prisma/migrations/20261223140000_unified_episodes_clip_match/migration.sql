-- Migration additive : épisode unifié (RSS + YouTube), rattachement Clip -> Épisode, décisions de fusion.
ALTER TABLE "Episode" ADD COLUMN IF NOT EXISTS "youtubeVideoId" TEXT;
ALTER TABLE "Episode" ADD COLUMN IF NOT EXISTS "videoUrl" TEXT;
ALTER TABLE "Episode" ADD COLUMN IF NOT EXISTS "linkedBy" TEXT;
CREATE INDEX IF NOT EXISTS "Episode_youtubeVideoId_idx" ON "Episode"("youtubeVideoId");
CREATE INDEX IF NOT EXISTS "Episode_podcastId_status_publishedAt_idx" ON "Episode"("podcastId", "status", "publishedAt");

ALTER TABLE "Clip" ADD COLUMN IF NOT EXISTS "matchSource" TEXT;
ALTER TABLE "Clip" ADD COLUMN IF NOT EXISTS "matchConfidence" DOUBLE PRECISION;
ALTER TABLE "Clip" ADD COLUMN IF NOT EXISTS "matchedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Clip_episodeId_idx" ON "Clip"("episodeId");

CREATE TABLE IF NOT EXISTS "PodcastMergeDecision" (
  "id" TEXT NOT NULL,
  "podcastAId" TEXT NOT NULL,
  "podcastBId" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "score" DOUBLE PRECISION,
  "decidedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PodcastMergeDecision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PodcastMergeDecision_podcastAId_podcastBId_key" ON "PodcastMergeDecision"("podcastAId", "podcastBId");
