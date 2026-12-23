import { prisma } from "../../config/prisma.js";
import { AuditService } from "../../services/audit.service.js";
import { YouTubeEpisodeMatcherService } from "../youtube/youtube-episode-matcher.service.js";
import { tokenize } from "./text-match.js";

export type ClipMatchSource = "DESCRIPTION_LINK" | "EPISODE_NUMBER" | "KEYWORDS_DATE" | "MANUAL";

export interface ClipMatch {
  episodeId: string;
  matchSource: ClipMatchSource;
  matchConfidence: number;
}

/** Confiance minimale pour enregistrer un rattachement automatique. */
export const MIN_CLIP_CONFIDENCE = 0.72;
const DAY = 86400000;

const YT_ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s"']*&)?v=|live\/|embed\/|shorts\/))([A-Za-z0-9_-]{11})/gi;

interface EpisodeLite {
  id: string;
  title: string;
  description: string;
  publishedAt: Date | null;
  episodeNumber: number | null;
  seasonNumber: number | null;
  ytIds: string[];
  tokens: Set<string>;
}

const CLIP_NOISE = new Set(["short", "shorts", "clip", "extrait", "podcast", "episode", "video", "ytshorts", "viral", "bamako", "mali", "afrique"]);

export function extractYoutubeIds(text: string | null | undefined): string[] {
  if (!text) return [];
  const ids = new Set<string>();
  for (const m of String(text).matchAll(YT_ID_RE)) ids.add(m[1]);
  return [...ids];
}

export class ClipMatchService {
  /** Charge les épisodes d'une émission sous une forme légère pour le calcul de rattachement. */
  private static async loadEpisodes(podcastId: string): Promise<EpisodeLite[]> {
    const eps = await prisma.episode.findMany({
      where: { podcastId, status: { notIn: ["ARCHIVED", "FAILED"] } },
      select: {
        id: true, title: true, description: true, publishedAt: true, episodeNumber: true, youtubeVideoId: true,
        episodeType: true,
        season: { select: { number: true } },
        mediaSources: { where: { provider: "YOUTUBE" }, select: { externalId: true } },
        youtubeImportedVideos: { select: { videoId: true } },
      },
    });
    return eps
      // Un clip se rattache à un épisode complet, pas à un autre extrait ou à une bande-annonce.
      .filter((e) => e.episodeType === "FULL")
      .map((e) => {
        const marker = YouTubeEpisodeMatcherService.extractEpisodeMarker(e.title, {
          episodeNumber: e.episodeNumber, seasonNumber: e.season?.number ?? null,
        });
        const ytIds = new Set<string>();
        if (e.youtubeVideoId) ytIds.add(e.youtubeVideoId);
        for (const s of e.mediaSources) if (s.externalId) ytIds.add(s.externalId);
        for (const v of e.youtubeImportedVideos) ytIds.add(v.videoId);
        return {
          id: e.id, title: e.title, description: (e.description || "").slice(0, 1500), publishedAt: e.publishedAt,
          episodeNumber: marker.episode, seasonNumber: marker.season ?? e.season?.number ?? null,
          ytIds: [...ytIds],
          tokens: new Set([...tokenize(e.title)]),
        };
      });
  }

  /** Applique les trois règles dans l'ordre de fiabilité. */
  static matchOne(
    clip: { title: string; description: string | null; youtubeVideoId: string | null; publishedAt: Date },
    episodes: EpisodeLite[]
  ): ClipMatch | null {
    // 1. Lien vers la vidéo longue dans la description (ou le titre).
    const linked = extractYoutubeIds(`${clip.description || ""} ${clip.title}`).filter((id) => id !== clip.youtubeVideoId);
    if (linked.length) {
      const hits = episodes.filter((e) => e.ytIds.some((id) => linked.includes(id)));
      if (hits.length === 1) return { episodeId: hits[0].id, matchSource: "DESCRIPTION_LINK", matchConfidence: 0.98 };
    }

    const text = `${clip.title} ${(clip.description || "").slice(0, 400)}`;

    // 2. Numéro d'épisode : #177, EP 8, Épisode 12, S2E4…
    const marker = YouTubeEpisodeMatcherService.extractEpisodeMarker(clip.title);
    const markerDesc = marker.episode === null ? YouTubeEpisodeMatcherService.extractEpisodeMarker(text) : marker;
    if (markerDesc.episode !== null) {
      let hits = episodes.filter((e) => e.episodeNumber === markerDesc.episode);
      if (markerDesc.season !== null) {
        const bySeason = hits.filter((e) => e.seasonNumber === markerDesc.season);
        if (bySeason.length) hits = bySeason;
      }
      if (hits.length === 1) return { episodeId: hits[0].id, matchSource: "EPISODE_NUMBER", matchConfidence: 0.9 };
      if (hits.length > 1) {
        // Plusieurs numéros identiques (saisons) : départage par la date la plus proche.
        const t = clip.publishedAt.getTime();
        const sorted = hits
          .filter((e) => e.publishedAt)
          .sort((a, b) => Math.abs(a.publishedAt!.getTime() - t) - Math.abs(b.publishedAt!.getTime() - t));
        if (sorted.length >= 2) {
          const d0 = Math.abs(sorted[0].publishedAt!.getTime() - t);
          const d1 = Math.abs(sorted[1].publishedAt!.getTime() - t);
          if (d1 - d0 > 14 * DAY) return { episodeId: sorted[0].id, matchSource: "EPISODE_NUMBER", matchConfidence: 0.8 };
        }
      }
    }

    // 3. Mots-clés / invité + date proche (l'épisode complet sort avant ou peu après l'extrait).
    const clipTokens = [...new Set(tokenize(clip.title))].filter((t) => t.length >= 4 && !CLIP_NOISE.has(t) && !/^\d+$/.test(t));
    if (clipTokens.length >= 2) {
      const t = clip.publishedAt.getTime();
      const scored = episodes
        .map((e) => {
          const descTokens = new Set(tokenize(e.description.slice(0, 600)));
          const inTitle = clipTokens.filter((tok) => e.tokens.has(tok)).length;
          const inDesc = clipTokens.filter((tok) => !e.tokens.has(tok) && descTokens.has(tok)).length;
          const coverage = (inTitle + 0.5 * inDesc) / clipTokens.length;
          let dateScore = 0;
          if (e.publishedAt) {
            const diffDays = (t - e.publishedAt.getTime()) / DAY; // > 0 : épisode plus ancien que le clip
            if (diffDays >= -7 && diffDays <= 60) dateScore = diffDays <= 14 ? 1 : 1 - (diffDays - 14) / 60;
          }
          return { e, score: 0.7 * coverage + 0.3 * dateScore, coverage, dateScore };
        })
        .filter((x) => x.coverage >= 0.5 && x.dateScore > 0)
        .sort((a, b) => b.score - a.score);
      const best = scored[0];
      if (best && best.score >= MIN_CLIP_CONFIDENCE && (!scored[1] || best.score - scored[1].score >= 0.1)) {
        return { episodeId: best.e.id, matchSource: "KEYWORDS_DATE", matchConfidence: Math.round(Math.min(0.89, best.score) * 100) / 100 };
      }
    }
    return null;
  }

  /**
   * Rattache les clips d'une ou de toutes les émissions. Ne touche jamais aux rattachements MANUAL.
   * `onlyUnmatched` (défaut) ne traite que les clips sans épisode ; sinon recalcule les rattachements automatiques.
   */
  static async rematch(opts: { podcastId?: string; clipId?: string; onlyUnmatched?: boolean; dryRun?: boolean } = {}) {
    const onlyUnmatched = opts.onlyUnmatched !== false;
    const clips = await prisma.clip.findMany({
      where: {
        podcastId: opts.podcastId ?? { not: null },
        ...(opts.clipId ? { id: opts.clipId } : {}),
        ...(onlyUnmatched ? { episodeId: null } : {}),
        OR: [{ matchSource: null }, { matchSource: { not: "MANUAL" } }],
      },
      select: { id: true, title: true, description: true, youtubeVideoId: true, publishedAt: true, podcastId: true, episodeId: true },
    });
    const byPodcast = new Map<string, typeof clips>();
    for (const c of clips) {
      if (!c.podcastId) continue;
      (byPodcast.get(c.podcastId) ?? byPodcast.set(c.podcastId, []).get(c.podcastId)!).push(c);
    }
    const stats = { examined: clips.length, matched: 0, bySource: {} as Record<string, number>, unmatched: 0 };
    const samples: any[] = [];
    for (const [podcastId, list] of byPodcast) {
      const episodes = await this.loadEpisodes(podcastId);
      for (const clip of list) {
        const m = this.matchOne(clip, episodes);
        if (!m || m.matchConfidence < MIN_CLIP_CONFIDENCE) {
          stats.unmatched++;
          continue;
        }
        stats.matched++;
        stats.bySource[m.matchSource] = (stats.bySource[m.matchSource] || 0) + 1;
        if (samples.length < 15) samples.push({ clip: clip.title, ...m });
        if (!opts.dryRun) {
          await prisma.clip.update({
            where: { id: clip.id },
            data: { episodeId: m.episodeId, matchSource: m.matchSource, matchConfidence: m.matchConfidence, matchedAt: new Date() },
          });
        }
      }
    }
    return { ...stats, dryRun: Boolean(opts.dryRun), samples };
  }

  /** Correction manuelle : episodeId = null détache le clip. */
  static async setManual(clipId: string, episodeId: string | null, adminId?: string) {
    const clip = await prisma.clip.findUnique({ where: { id: clipId }, select: { id: true, podcastId: true, episodeId: true } });
    if (!clip) throw new Error("CLIP_NOT_FOUND");
    if (episodeId) {
      const ep = await prisma.episode.findUnique({ where: { id: episodeId }, select: { id: true, podcastId: true } });
      if (!ep) throw new Error("EPISODE_NOT_FOUND");
    }
    const updated = await prisma.clip.update({
      where: { id: clipId },
      data: episodeId
        ? { episodeId, matchSource: "MANUAL", matchConfidence: 1, matchedAt: new Date() }
        // Détaché à la main : MANUAL empêche le rematch automatique de le remettre.
        : { episodeId: null, matchSource: "MANUAL", matchConfidence: null, matchedAt: new Date() },
    });
    await AuditService.logAction({
      actorId: adminId, action: "CLIP_EPISODE_SET", entityType: "CLIP", entityId: clipId,
      previousState: { episodeId: clip.episodeId }, newState: { episodeId },
    });
    return updated;
  }

  /** Rattache automatiquement un clip tout juste importé. */
  static async matchNewClip(clipId: string) {
    return this.rematch({ clipId, onlyUnmatched: true });
  }
}
