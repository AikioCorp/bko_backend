import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AuditService } from "../../services/audit.service.js";
import { slugify } from "../creator/creator-profile.service.js";
import { YouTubeEpisodeMatcherService } from "../youtube/youtube-episode-matcher.service.js";

/** Rapprochement automatique strict (le matcher de synchro utilise 70 ; ici 88 = confiance HIGH). */
export const AUTO_LINK_SCORE = 88;
export const CANDIDATE_MIN_SCORE = 60;
const AMBIGUITY = 8;
const DAY = 86400000;

type Tx = Prisma.TransactionClient;

const epSelect = {
  id: true, title: true, slug: true, cover: true, publishedAt: true, durationSeconds: true, episodeNumber: true,
  episodeType: true, status: true, youtubeVideoId: true,
  season: { select: { number: true } },
  mediaSources: { select: { id: true, type: true, provider: true, externalId: true, externalUrl: true } },
} as const;

function isVideoOnly(ep: any) {
  const ms = ep.mediaSources as any[];
  return ms.some((s) => s.type === "VIDEO" && s.provider === "YOUTUBE") && !ms.some((s) => s.type === "AUDIO");
}
function isAudioWithoutYoutube(ep: any) {
  const ms = ep.mediaSources as any[];
  return ms.some((s) => s.type === "AUDIO") && !ms.some((s) => s.provider === "YOUTUBE");
}
function ytOf(ep: any) {
  return (ep.mediaSources as any[]).find((s) => s.provider === "YOUTUBE" && s.externalId) || null;
}

/** Déplace toutes les lignes qui référencent Episode.id de `fromId` vers `toId` (dédoublonne les conflits d'unicité). */
export async function moveEpisodeReferences(tx: Tx, fromId: string, toId: string, skipTables: string[] = []) {
  const fks = (await tx.$queryRawUnsafe(`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.conrelid AS oid
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = '"Episode"'::regclass AND array_length(c.conkey,1) = 1`)) as Array<{ tbl: string; col: string; oid: number }>;
  const moved: Record<string, number> = {};
  for (const fk of fks) {
    const name = fk.tbl.replace(/"/g, "");
    if (skipTables.includes(name)) continue;
    const uniques = (await tx.$queryRawUnsafe(
      `SELECT array_agg(a.attname ORDER BY a.attnum) AS cols
       FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
       WHERE i.indrelid = $1::oid AND i.indisunique GROUP BY i.indexrelid`, fk.oid)) as Array<{ cols: string[] }>;
    for (const u of uniques) {
      if (!u.cols.includes(fk.col) || u.cols.length === 1) continue;
      const others = u.cols.filter((c) => c !== fk.col);
      const cond = others.map((c) => `d."${c}" IS NOT DISTINCT FROM p."${c}"`).join(" AND ");
      await tx.$executeRawUnsafe(
        `DELETE FROM ${fk.tbl} d WHERE d."${fk.col}" = $2 AND EXISTS (SELECT 1 FROM ${fk.tbl} p WHERE p."${fk.col}" = $1 AND ${cond})`,
        toId, fromId);
    }
    const n = await tx.$executeRawUnsafe(`UPDATE ${fk.tbl} SET "${fk.col}" = $1 WHERE "${fk.col}" = $2`, toId, fromId);
    if (n > 0) moved[name] = n;
  }
  return moved;
}

export class EpisodeLinkService {
  /** Calcule les paires (audio RSS, vidéo YouTube) d'une émission avec leur score. */
  static async findCandidates(podcastId: string, opts: { minScore?: number } = {}) {
    const minScore = opts.minScore ?? CANDIDATE_MIN_SCORE;
    const podcast = await prisma.podcast.findUnique({ where: { id: podcastId }, select: { name: true } });
    const eps = await prisma.episode.findMany({
      where: { podcastId, status: { not: "ARCHIVED" } },
      select: epSelect,
    });
    const videos = eps.filter(isVideoOnly);
    const audios = eps.filter(isAudioWithoutYoutube);
    const pairs: Array<{ score: number; reason: string; auto: boolean; audioEpisode: any; videoEpisode: any }> = [];
    const usedAudio = new Set<string>();

    for (const v of videos) {
      const vt = v.publishedAt ? v.publishedAt.getTime() : null;
      const pool = audios.filter((a) => {
        if (vt === null || !a.publishedAt) return true;
        return Math.abs(a.publishedAt.getTime() - vt) <= 21 * DAY;
      });
      const scored = pool
        .map((a) => ({
          a,
          r: YouTubeEpisodeMatcherService.scoreVideoAgainstEpisode(
            { videoId: ytOf(v)?.externalId, title: v.title, publishedAt: v.publishedAt, durationSeconds: v.durationSeconds },
            { id: a.id, title: a.title, publishedAt: a.publishedAt, durationSeconds: a.durationSeconds, episodeNumber: a.episodeNumber, seasonNumber: a.season?.number ?? null, episodeType: a.episodeType, cover: a.cover },
            podcast?.name
          ),
        }))
        .sort((x, y) => y.r.score - x.r.score);
      const best = scored[0];
      if (!best || best.r.score < minScore) continue;
      const second = scored[1];
      const ambiguous = Boolean(second && best.r.score - second.r.score < AMBIGUITY && second.r.score >= minScore);
      pairs.push({
        score: best.r.score,
        reason: best.r.reason,
        auto: best.r.score >= AUTO_LINK_SCORE && !ambiguous,
        audioEpisode: this.brief(best.a),
        videoEpisode: this.brief(v),
      });
    }
    // Un épisode audio ne peut être pris que par la meilleure vidéo.
    pairs.sort((x, y) => y.score - x.score);
    const out: typeof pairs = [];
    for (const p of pairs) {
      if (usedAudio.has(p.audioEpisode.id)) continue;
      usedAudio.add(p.audioEpisode.id);
      out.push(p);
    }
    return out;
  }

  private static brief(ep: any) {
    return {
      id: ep.id, title: ep.title, slug: ep.slug, cover: ep.cover, publishedAt: ep.publishedAt,
      durationSeconds: ep.durationSeconds, status: ep.status, youtubeVideoId: ytOf(ep)?.externalId ?? null,
    };
  }

  /** Lie automatiquement les paires au-dessus du seuil strict ; retourne aussi les candidats restants à valider. */
  static async reconcilePodcast(podcastId: string, opts: { apply: boolean }) {
    const pairs = await this.findCandidates(podcastId);
    const linked: any[] = [];
    if (opts.apply) {
      for (const p of pairs.filter((x) => x.auto)) {
        try {
          await this.link(p.audioEpisode.id, p.videoEpisode.id, "AUTO");
          linked.push({ audioEpisodeId: p.audioEpisode.id, videoEpisodeId: p.videoEpisode.id, score: p.score });
        } catch (e: any) {
          console.error("[EpisodeLink] échec auto", p.audioEpisode.id, e?.message);
        }
      }
    }
    return {
      threshold: AUTO_LINK_SCORE,
      linked: linked.length,
      linkedItems: linked,
      candidates: pairs.filter((x) => !linked.some((l) => l.audioEpisodeId === x.audioEpisode.id)),
    };
  }

  /** Lie une vidéo YouTube à un épisode audio : un seul Episode, deux médias, rien n'est perdu. */
  static async link(audioEpisodeId: string, videoEpisodeId: string, by: "AUTO" | "MANUAL", adminId?: string) {
    if (audioEpisodeId === videoEpisodeId) throw new Error("LINK_SAME_EPISODE");
    const [audio, video] = await Promise.all([
      prisma.episode.findUnique({ where: { id: audioEpisodeId }, select: { ...epSelect, podcastId: true, cover: true } }),
      prisma.episode.findUnique({ where: { id: videoEpisodeId }, select: { ...epSelect, podcastId: true } }),
    ]);
    if (!audio || !video) throw new Error("EPISODE_NOT_FOUND");
    if (audio.podcastId !== video.podcastId) throw new Error("LINK_DIFFERENT_PODCAST");
    const yt = ytOf(video);
    if (!yt) throw new Error("LINK_NO_YOUTUBE_SOURCE");
    if (ytOf(audio)) throw new Error("LINK_ALREADY_HAS_YOUTUBE");

    const moved = await prisma.$transaction(
      async (tx) => {
        // Les médias YouTube passent d'abord sur l'épisode audio, vidéo principale.
        await tx.mediaSource.updateMany({ where: { episodeId: audioEpisodeId, type: "VIDEO", isPrimaryVideo: true }, data: { isPrimaryVideo: false } });
        await tx.mediaSource.updateMany({ where: { episodeId: videoEpisodeId }, data: { episodeId: audioEpisodeId } });
        const m = await moveEpisodeReferences(tx, videoEpisodeId, audioEpisodeId, ["MediaSource", "EpisodeEmbedding"]);
        await tx.episode.update({
          where: { id: audioEpisodeId },
          data: {
            youtubeVideoId: yt.externalId,
            videoUrl: yt.externalUrl,
            linkedBy: by,
            ...(audio.cover ? {} : video.cover ? { cover: video.cover } : {}),
            ...((audio.durationSeconds || 0) <= 0 && (video.durationSeconds || 0) > 0 ? { durationSeconds: video.durationSeconds } : {}),
          },
        });
        await tx.episode.delete({ where: { id: videoEpisodeId } });
        return m;
      },
      { timeout: 60000 }
    );
    // Les clips de la vidéo longue (rattachés par description) restent valides : ils pointent désormais l'épisode audio.
    await AuditService.logAction({
      actorId: adminId, action: "EPISODE_LINKED", entityType: "EPISODE", entityId: audioEpisodeId,
      newState: { videoEpisodeId, youtubeVideoId: yt.externalId, by, moved },
    });
    return { episodeId: audioEpisodeId, youtubeVideoId: yt.externalId, linkedBy: by, moved };
  }

  /** Sépare à nouveau : la vidéo YouTube redevient un épisode à part (copie des métadonnées, médias déplacés). */
  static async unlink(episodeId: string, adminId?: string) {
    const ep = await prisma.episode.findUnique({
      where: { id: episodeId },
      include: { mediaSources: true },
    });
    if (!ep) throw new Error("EPISODE_NOT_FOUND");
    const ytSources = ep.mediaSources.filter((s) => s.provider === "YOUTUBE");
    const hasAudio = ep.mediaSources.some((s) => s.type === "AUDIO");
    if (ytSources.length === 0 || !hasAudio) throw new Error("UNLINK_NOT_LINKED");

    const videoId = ytSources[0].externalId;
    const imported = await prisma.youtubeImportedVideo.findFirst({ where: { localEpisodeId: episodeId, videoId: videoId ?? undefined } });
    const title = imported?.videoTitle || ep.title;
    let slug = slugify(title) || `video-${videoId}`;
    const base = slug;
    let i = 1;
    while (await prisma.episode.findUnique({ where: { podcastId_slug: { podcastId: ep.podcastId, slug } } })) slug = `${base}-${++i}`;

    const created = await prisma.$transaction(async (tx) => {
      const neo = await tx.episode.create({
        data: {
          podcastId: ep.podcastId, title, slug, description: ep.description,
          durationSeconds: ytSources[0].durationSeconds ?? ep.durationSeconds,
          publishedAt: imported?.publishedAt ?? ep.publishedAt,
          status: ep.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT",
          creationSource: "EXTERNAL_IMPORT", cover: ep.cover,
          youtubeVideoId: videoId, videoUrl: ytSources[0].externalUrl, linkedBy: "MANUAL",
        },
      });
      await tx.mediaSource.updateMany({ where: { id: { in: ytSources.map((s) => s.id) } }, data: { episodeId: neo.id } });
      await tx.youtubeImportedVideo.updateMany({ where: { localEpisodeId: episodeId, videoId: videoId ?? undefined }, data: { localEpisodeId: neo.id } });
      await tx.episode.update({ where: { id: episodeId }, data: { youtubeVideoId: null, videoUrl: null, linkedBy: "MANUAL" } });
      return neo;
    });
    await AuditService.logAction({
      actorId: adminId, action: "EPISODE_UNLINKED", entityType: "EPISODE", entityId: episodeId,
      newState: { videoEpisodeId: created.id, youtubeVideoId: videoId },
    });
    return { audioEpisodeId: episodeId, videoEpisodeId: created.id, youtubeVideoId: videoId };
  }

  /** Appelé après l'import d'un épisode RSS : lie tout de suite sa vidéo YouTube si elle existe déjà (seuil strict). */
  static async tryLinkNewAudioEpisode(episodeId: string) {
    const ep = await prisma.episode.findUnique({ where: { id: episodeId }, select: { podcastId: true, podcast: { select: { youtubeChannel: { select: { id: true } } } } } });
    if (!ep?.podcast.youtubeChannel) return null;
    const pairs = (await this.findCandidates(ep.podcastId)).filter((p) => p.auto && p.audioEpisode.id === episodeId);
    if (!pairs[0]) return null;
    return this.link(pairs[0].audioEpisode.id, pairs[0].videoEpisode.id, "AUTO");
  }

  /** Renseigne Episode.youtubeVideoId / videoUrl à partir des médias YouTube (rattrapage des données existantes). */
  static async backfillYoutubeFields() {
    const n = await prisma.$executeRawUnsafe(`
      UPDATE "Episode" e SET "youtubeVideoId" = ms."externalId", "videoUrl" = COALESCE(ms."externalUrl", e."videoUrl")
      FROM (SELECT DISTINCT ON ("episodeId") "episodeId", "externalId", "externalUrl" FROM "MediaSource"
            WHERE provider = 'YOUTUBE' AND "externalId" IS NOT NULL ORDER BY "episodeId", "isPrimaryVideo" DESC) ms
      WHERE ms."episodeId" = e.id AND e."youtubeVideoId" IS NULL`);
    return n;
  }
}
