-- Support multi-langues pour les épisodes (miroir de PodcastLanguage) + index par code langue
CREATE TABLE IF NOT EXISTS "EpisodeLanguage" (
  "episodeId"    TEXT NOT NULL,
  "languageCode" TEXT NOT NULL,

  CONSTRAINT "EpisodeLanguage_pkey" PRIMARY KEY ("episodeId", "languageCode")
);

CREATE INDEX IF NOT EXISTS "EpisodeLanguage_languageCode_idx"
  ON "EpisodeLanguage"("languageCode");

CREATE INDEX IF NOT EXISTS "PodcastLanguage_languageCode_idx"
  ON "PodcastLanguage"("languageCode");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'EpisodeLanguage_episodeId_fkey'
  ) THEN
    ALTER TABLE "EpisodeLanguage"
      ADD CONSTRAINT "EpisodeLanguage_episodeId_fkey"
      FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'EpisodeLanguage_languageCode_fkey'
  ) THEN
    ALTER TABLE "EpisodeLanguage"
      ADD CONSTRAINT "EpisodeLanguage_languageCode_fkey"
      FOREIGN KEY ("languageCode") REFERENCES "Language"("code") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
