import { prisma } from "../../config/prisma.js";
import { getEffectiveEpisodeLanguageCodes } from "../../utils/language.js";
import { cleanDisplayTitle, sanitizeHeroSlideOutput } from "../../utils/text.js";

export type HeroSlide = {
  kind: "resume" | "for_you" | "most_listened" | "top_rated" | "popular" | "new";
  label: string;
  reason?: string;
  episode: any;
};

const episodeInclude = {
  podcast: {
    select: {
      id: true,
      name: true,
      slug: true,
      cover: true,
      primaryLanguageCode: true,
      primaryLanguage: true,
      secondaryLanguages: { include: { language: true } },
      categories: { include: { category: true } },
    },
  },
  mediaSources: true,
  language: true,
  secondaryLanguages: { include: { language: true } },
} as const;

const published = { status: "PUBLISHED" as const, podcast: { status: "PUBLISHED" as const } };

/**
 * Construit les slides de la bannière d'accueil.
 * - Visiteur : le plus écouté, populaire, mieux noté, nouveauté.
 * - Connecté : on ajoute "reprendre" et "pour vous" (suivis, catégories
 *   écoutées, thématiques et langues préférées), en tête de rotation.
 * Un seul épisode par podcast.
 */
export class HeroService {
  private static async latestOfPodcasts(podcastIds: string[]) {
    const ids = Array.from(new Set(podcastIds)).slice(0, 8);
    if (ids.length === 0) return [];
    const results = await Promise.all(
      ids.map((podcastId) =>
        prisma.episode.findFirst({
          where: { ...published, podcastId },
          orderBy: { publishedAt: "desc" },
          include: episodeInclude,
        }).catch(() => null)
      )
    );
    return results.filter(Boolean) as any[];
  }

  private static async mostListened(): Promise<any[]> {
    try {
      const rows = (await prisma.$queryRaw`
        SELECT stats."episodeId" AS "episodeId", SUM(stats."plays") AS plays
        FROM "EpisodeDailyStats" stats
        JOIN "Episode" ep ON ep.id = stats."episodeId"
        JOIN "Podcast" p ON p.id = ep."podcastId"
        WHERE stats.date >= CURRENT_DATE - INTERVAL '30 days'
          AND ep.status = 'PUBLISHED' AND p.status = 'PUBLISHED'
        GROUP BY stats."episodeId"
        HAVING SUM(stats."plays") > 0
        ORDER BY plays DESC
        LIMIT 10`) as any[];

      if (rows && rows.length > 0) {
        const ids = rows.map((r) => r.episodeId);
        const eps = await prisma.episode.findMany({ where: { id: { in: ids }, ...published }, include: episodeInclude });
        const byId = new Map(eps.map((e) => [e.id, e]));
        return ids.map((id) => byId.get(id)).filter(Boolean);
      }
    } catch (_) {}

    return prisma.episode.findMany({
      where: published,
      orderBy: { publishedAt: "desc" },
      take: 10,
      include: episodeInclude,
    });
  }

  private static async topRated(): Promise<any[]> {
    try {
      const ratings = await prisma.podcastRating.findMany({
        take: 100,
        select: { podcastId: true, score: true },
      });
      const agg = new Map<string, { sum: number; n: number }>();
      for (const r of ratings) {
        const a = agg.get(r.podcastId) || { sum: 0, n: 0 };
        a.sum += r.score;
        a.n += 1;
        agg.set(r.podcastId, a);
      }
      const ranked = [...agg.entries()]
        .map(([id, a]) => ({ id, avg: a.sum / a.n, n: a.n }))
        .sort((x, y) => y.avg - x.avg || y.n - x.n)
        .slice(0, 6)
        .map((x) => x.id);
      return this.latestOfPodcasts(ranked);
    } catch (_) {
      return [];
    }
  }

  private static async personalized(userId: string) {
    const [follows, history, topicPrefs, langPrefs, feedback] = await Promise.all([
      prisma.podcastFollow.findMany({ where: { userId }, select: { podcastId: true } }),
      prisma.playbackHistory.findMany({
        where: { userId },
        orderBy: { lastPlayedAt: "desc" },
        take: 40,
        include: { episode: { include: { podcast: { include: { categories: true } } } } },
      }),
      prisma.userTopicPreference.findMany({ where: { userId }, select: { topicId: true } }),
      prisma.userLanguagePreference.findMany({ where: { userId }, select: { languageCode: true } }),
      prisma.userContentFeedback.findMany({ where: { userId } }),
    ]);

    const excludedEpisodeIds = new Set<string>();
    const excludedPodcastIds = new Set<string>();
    for (const fb of feedback) {
      if ((fb.action === "NOT_INTERESTED" || fb.action === "EXCLUDE_FROM_PROFILE") && fb.episodeId) {
        excludedEpisodeIds.add(fb.episodeId);
      }
      if (fb.action === "HIDE_PODCAST" && fb.podcastId) {
        excludedPodcastIds.add(fb.podcastId);
      }
    }

    const completedEpisodeIds = new Set(
      history.filter((h) => h.completed).map((h) => h.episodeId)
    );

    const followed = new Set(
      follows.map((f) => f.podcastId).filter((id) => !excludedPodcastIds.has(id))
    );
    const languages = new Set(langPrefs.map((l) => l.languageCode));
    const playedIds = new Set(history.map((h) => h.episodeId));
    const heardPodcasts = new Set(
      history.map((h) => h.episode?.podcastId).filter(Boolean) as string[]
    );

    // Catégories pondérées par la récence d'écoute
    const catWeight = new Map<string, number>();
    history.forEach((h, i) => {
      const w = 1 - i / (history.length + 1);
      h.episode?.podcast?.categories?.forEach((c) =>
        catWeight.set(c.categoryId, (catWeight.get(c.categoryId) || 0) + w)
      );
    });

    // Épisodes à reprendre (en cours, non complétés, non exclus)
    const resumeIds = history
      .filter((h) => !h.completed && h.positionSeconds > 20 && !excludedEpisodeIds.has(h.episodeId))
      .map((h) => h.episodeId)
      .slice(0, 3);
    const resume = resumeIds.length
      ? await prisma.episode.findMany({
          where: {
            id: { in: resumeIds },
            podcastId: { notIn: Array.from(excludedPodcastIds) },
            ...published,
          },
          include: episodeInclude,
        })
      : [];
    resume.sort((a, b) => resumeIds.indexOf(a.id) - resumeIds.indexOf(b.id));

    // Candidats "pour vous"
    let topicPodcasts = new Set<string>();
    if (topicPrefs.length) {
      const pt = await prisma.podcastTopic.findMany({
        where: { topicId: { in: topicPrefs.map((t) => t.topicId) } },
        select: { podcastId: true },
      });
      topicPodcasts = new Set(pt.map((p) => p.podcastId));
    }

    const pool = await prisma.episode.findMany({
      where: {
        ...published,
        id: { notIn: [...Array.from(excludedEpisodeIds), ...Array.from(completedEpisodeIds)] },
        podcastId: { notIn: Array.from(excludedPodcastIds) },
      },
      orderBy: { publishedAt: "desc" },
      take: 60,
      include: episodeInclude,
    });

    const scored = pool
      .filter((e) => !playedIds.has(e.id))
      .map((e) => {
        let score = 0;
        let reason = "";
        if (followed.has(e.podcastId)) {
          score += 8;
          reason = `Nouvel épisode de ${cleanDisplayTitle(e.podcast?.name || "votre émission")}`;
        }
        if (topicPodcasts.has(e.podcastId)) {
          score += 4;
          reason = reason || "Dans vos thématiques préférées";
        }
        let best = 0;
        let bestName = "";
        e.podcast?.categories?.forEach((c: any) => {
          const w = catWeight.get(c.categoryId) || 0;
          if (w > best) {
            best = w;
            bestName = c.category?.name;
          }
        });
        if (best > 0) {
          score += 3 + best;
          reason = reason || `Parce que vous écoutez ${bestName}`;
        }
        if (heardPodcasts.has(e.podcastId)) score += 1.5;
        const epLangs = getEffectiveEpisodeLanguageCodes(e);
        if (languages.size && epLangs.some((code) => languages.has(code))) {
          score += 2;
          reason = reason || "Dans votre langue";
        }
        return { e, score, reason };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);

    return {
      resume,
      forYou: scored,
      excludedEpisodeIds,
      excludedPodcastIds,
      completedEpisodeIds,
    };
  }

  /**
   * Détecte un épisode de série/cours numéroté peu représentatif pour un bandeau Hero
   * (ex: "Lesson 42 | Sheikh...", "Cours 18", "Leçon #25", "Dars 42", "Tafsir 30").
   */
  static isSerialLessonEpisode(ep: any): boolean {
    const rawTitle = typeof ep?.title === "string" ? cleanDisplayTitle(ep.title) : "";
    if (!rawTitle) return false;
    // Cours / leçon numéroté (>= 2) : ex "Lesson 42", "Leçon 12", "Cours #8", "Dars 15", "Tafsir 22"
    if (/\b(?:lesson|le[çc]on|cours|dars|tafsir|s[ée]ance|chapitre|module)\s*#?\s*(?:[2-9]|\d{2,})\b/i.test(rawTitle)) {
      return true;
    }
    // Partie / épisode avancé dans une série numérotée (ex: "Part 14", "#42", "EP 42 |")
    if (/\b(?:part(?:ie)?|pt\.?)\s*#?\s*(?:[5-9]|\d{2,})\b/i.test(rawTitle)) {
      return true;
    }
    if (typeof ep?.episodeNumber === "number" && ep.episodeNumber >= 15 && /\b(?:lesson|le[çc]on|cours|dars|tafsir|sheikh|imam|ustaz)\b/i.test(rawTitle)) {
      return true;
    }
    return false;
  }

  private static hasArtwork(ep: any): boolean {
    return Boolean(ep?.cover || ep?.effectiveCover || ep?.podcast?.cover);
  }

  private static heroTier(ep: any): number {
    // 0 = idéal (pas un cours numéroté + pochette présente)
    // 1 = pas un cours numéroté, sans pochette
    // 2 = cours/leçon numéroté avec pochette (repli uniquement)
    // 3 = cours/leçon numéroté sans pochette (dernier recours)
    const isLesson = this.isSerialLessonEpisode(ep);
    const artwork = this.hasArtwork(ep);
    if (!isLesson && artwork) return 0;
    if (!isLesson && !artwork) return 1;
    if (isLesson && artwork) return 2;
    return 3;
  }

  static async build(
    userId: string | undefined,
    latestEpisodes: any[],
    trending: any[],
    options: { previousIds?: string[]; seed?: string } = {}
  ): Promise<HeroSlide[]> {
    const [most, rated, popular, personal] = await Promise.all([
      this.mostListened().catch(() => []),
      this.topRated().catch(() => []),
      this.latestOfPodcasts((trending || []).slice(0, 6).map((p) => p.id)).catch(() => []),
      userId ? this.personalized(userId).catch(() => null) : Promise.resolve(null),
    ]);

    const isExcluded = (ep: any) => {
      if (!ep) return true;
      if (!personal) return false;
      if (personal.excludedEpisodeIds.has(ep.id)) return true;
      if (personal.excludedPodcastIds.has(ep.podcastId || ep.podcast?.id)) return true;
      if (personal.completedEpisodeIds.has(ep.id)) return true;
      return false;
    };

    const cleanFilter = (list: any[]) => (list || []).filter((ep) => !isExcluded(ep));

    const queues: Record<string, HeroSlide[]> = {
      resume: (personal?.resume || []).map((episode: any) => ({
        kind: "resume" as const,
        label: "Reprendre l'écoute",
        reason: "Vous l'avez commencé",
        episode,
      })),
      for_you: (personal?.forYou || []).map((x: any) => ({
        kind: "for_you" as const,
        label: "Pour vous",
        reason: x.reason,
        episode: x.e,
      })),
      most_listened: cleanFilter(most).map((episode: any) => ({
        kind: "most_listened" as const,
        label: "Le plus écouté",
        episode,
      })),
      top_rated: cleanFilter(rated).map((episode: any) => ({
        kind: "top_rated" as const,
        label: "Les mieux notés",
        episode,
      })),
      popular: cleanFilter(popular).map((episode: any) => ({
        kind: "popular" as const,
        label: "Populaire en ce moment",
        episode,
      })),
      new: cleanFilter(latestEpisodes).map((episode: any) => ({
        kind: "new" as const,
        label: "Nouveauté",
        episode,
      })),
    };

    const order = userId
      ? ["resume", "for_you", "most_listened", "for_you", "top_rated", "popular", "new"]
      : ["most_listened", "popular", "top_rated", "new", "most_listened", "popular"];

    // Rotate within relevant candidate pools, not across unrelated content.
    // The seed is server-generated and stays stable for a normal cache window.
    const seed = options.seed || String(Math.floor(Date.now() / (15 * 60_000)));
    const hash = (id: string) => {
      let value = 2166136261;
      for (const char of `${seed}:${id}`) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
      return value >>> 0;
    };
    for (const [kind, queue] of Object.entries(queues)) {
      if (kind === "resume") continue;
      // Keep personalization focused on the highest scoring candidates.
      if (kind === "for_you") queues[kind] = queue.slice(0, 12);
      // Privilégier les émissions/épisodes représentatifs avec pochette propre avant les cours numérotés,
      // tout en préservant la rotation déterministe par seed à l'intérieur de chaque niveau.
      queues[kind].sort((a, b) => {
        const tierDiff = this.heroTier(a.episode) - this.heroTier(b.episode);
        if (tierDiff !== 0) return tierDiff;
        return hash(a.episode.id) - hash(b.episode.id);
      });
    }
    const previous = new Set(options.previousIds || []);

    const usedPodcasts = new Set<string>();
    const slides: HeroSlide[] = [];
    const take = (kind: string, allowPrevious = false) => {
      const q = queues[kind];
      const deferred: HeroSlide[] = [];
      while (q && q.length) {
        const s = q.shift()!;
        const key = s.episode?.podcastId || s.episode?.podcast?.id || s.episode?.id;
        if (!key || usedPodcasts.has(key)) continue;
        if (!allowPrevious && previous.has(s.episode.id) && kind !== "resume") {
          deferred.push(s);
          continue;
        }
        q.push(...deferred);
        usedPodcasts.add(key);
        slides.push(s);
        return true;
      }
      q?.push(...deferred);
      return false;
    };

    for (const kind of order) {
      if (slides.length >= 6) break;
      take(kind);
    }

    // Compléter si nécessaire jusqu'à au moins 5 slides sans jamais répéter le même podcast
    for (const kind of ["for_you", "most_listened", "popular", "top_rated", "new"]) {
      while (slides.length < 5 && take(kind)) {
        /* remplir */
      }
    }

    // Small catalogues still get useful banners instead of an empty result.
    for (const kind of order) {
      if (slides.length >= 6) break;
      take(kind, true);
    }
    for (const kind of ["for_you", "most_listened", "popular", "top_rated", "new"]) {
      while (slides.length < 5 && take(kind, true)) {
        /* complete a small catalogue after the renewal pass */
      }
    }

    return slides.map((s) => sanitizeHeroSlideOutput(s));
  }
}
