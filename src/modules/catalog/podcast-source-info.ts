import { prisma } from "../../config/prisma.js";

export type SourceKind = "rss" | "youtube" | "manual";

export interface SyncInfo {
  status: string;
  syncEnabled: boolean;
  lastSyncAt: Date | null;
  lastSuccessfulSyncAt: Date | null;
  nextSyncAt: Date | null;
  error: string | null;
}

export interface PodcastSourceInfo {
  sources: SourceKind[];
  hasRss: boolean;
  hasYoutube: boolean;
  clipsCount: number;
  episodesCount: number;
  sync: { rss: SyncInfo | null; youtube: SyncInfo | null };
}

/**
 * Ajoute à chaque émission : sources (rss/youtube/manual), hasRss, hasYoutube, clipsCount, episodesCount
 * (épisodes publiés) et l'état de synchro. 4 requêtes groupées quelle que soit la taille de la liste.
 */
export async function attachSourceInfo<T extends { id: string }>(
  podcasts: T[]
): Promise<Array<T & PodcastSourceInfo>> {
  if (podcasts.length === 0) return [];
  const ids = podcasts.map((p) => p.id);

  const [rss, yt, eps, clips] = await Promise.all([
    prisma.rssFeed.findMany({
      where: { podcastId: { in: ids } },
      select: { podcastId: true, syncStatus: true, syncEnabled: true, lastSyncAt: true, lastSuccessfulSyncAt: true, nextSyncAt: true, errorMessage: true },
    }),
    prisma.youtubeChannelSync.findMany({
      where: { podcastId: { in: ids } },
      select: { podcastId: true, syncStatus: true, syncEnabled: true, lastSyncAt: true, lastSuccessfulSyncAt: true, nextSyncAt: true, errorMessage: true },
    }),
    prisma.episode.groupBy({ by: ["podcastId"], where: { podcastId: { in: ids }, status: "PUBLISHED" }, _count: { _all: true } }),
    prisma.clip.groupBy({ by: ["podcastId"], where: { podcastId: { in: ids }, status: "PUBLISHED" }, _count: { _all: true } }),
  ]);

  const toSync = (r: (typeof rss)[number] | undefined): SyncInfo | null =>
    r
      ? {
          status: r.syncStatus,
          syncEnabled: r.syncEnabled,
          lastSyncAt: r.lastSyncAt,
          lastSuccessfulSyncAt: r.lastSuccessfulSyncAt,
          nextSyncAt: r.nextSyncAt,
          error: r.errorMessage,
        }
      : null;

  const rssBy = new Map(rss.map((r) => [r.podcastId, r]));
  const ytBy = new Map(yt.map((r) => [r.podcastId, r]));
  const epBy = new Map(eps.map((r) => [r.podcastId, r._count._all]));
  const clipBy = new Map(clips.map((r) => [r.podcastId as string, r._count._all]));

  return podcasts.map((p) => {
    const r = rssBy.get(p.id);
    const y = ytBy.get(p.id);
    const sources: SourceKind[] = [];
    if (r) sources.push("rss");
    if (y) sources.push("youtube");
    if (sources.length === 0) sources.push("manual");
    return {
      ...p,
      sources,
      hasRss: Boolean(r),
      hasYoutube: Boolean(y),
      clipsCount: clipBy.get(p.id) ?? 0,
      episodesCount: epBy.get(p.id) ?? 0,
      sync: { rss: toSync(r), youtube: toSync(y) },
    };
  });
}

/** Condition Prisma pour le filtre source exclusif : rss | youtube | both | manual. */
export function sourceWhere(source?: string): Record<string, any> | undefined {
  switch (String(source ?? "").toLowerCase()) {
    case "rss":
      return { rssFeed: { isNot: null }, youtubeChannel: { is: null } };
    case "youtube":
      return { rssFeed: { is: null }, youtubeChannel: { isNot: null } };
    case "both":
      return { rssFeed: { isNot: null }, youtubeChannel: { isNot: null } };
    case "manual":
      return { rssFeed: { is: null }, youtubeChannel: { is: null } };
    default:
      return undefined;
  }
}
