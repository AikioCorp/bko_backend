-- Commentaires façon TikTok sur les Clips : commentsCount sur Clip + ClipComment + ClipCommentLike

ALTER TABLE "Clip"
  ADD COLUMN IF NOT EXISTS "commentsCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "ClipComment" (
  "id" TEXT NOT NULL,
  "clipId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "parentId" TEXT,
  "content" TEXT NOT NULL,
  "likesCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ClipComment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ClipCommentLike" (
  "id" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ClipCommentLike_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ClipComment_clipId_parentId_createdAt_idx"
  ON "ClipComment"("clipId", "parentId", "createdAt");

CREATE INDEX IF NOT EXISTS "ClipComment_parentId_createdAt_idx"
  ON "ClipComment"("parentId", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "ClipCommentLike_commentId_userId_key"
  ON "ClipCommentLike"("commentId", "userId");

CREATE INDEX IF NOT EXISTS "ClipCommentLike_userId_idx"
  ON "ClipCommentLike"("userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipComment_clipId_fkey'
  ) THEN
    ALTER TABLE "ClipComment"
      ADD CONSTRAINT "ClipComment_clipId_fkey"
      FOREIGN KEY ("clipId") REFERENCES "Clip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipComment_userId_fkey'
  ) THEN
    ALTER TABLE "ClipComment"
      ADD CONSTRAINT "ClipComment_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipComment_parentId_fkey'
  ) THEN
    ALTER TABLE "ClipComment"
      ADD CONSTRAINT "ClipComment_parentId_fkey"
      FOREIGN KEY ("parentId") REFERENCES "ClipComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipCommentLike_commentId_fkey'
  ) THEN
    ALTER TABLE "ClipCommentLike"
      ADD CONSTRAINT "ClipCommentLike_commentId_fkey"
      FOREIGN KEY ("commentId") REFERENCES "ClipComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ClipCommentLike_userId_fkey'
  ) THEN
    ALTER TABLE "ClipCommentLike"
      ADD CONSTRAINT "ClipCommentLike_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
