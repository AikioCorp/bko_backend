import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { PosthogAnalyticsService } from "../../services/posthog-analytics.service.js";
import { cleanDisplayTitle, decodeHtmlEntities, sanitizeEpisodeOutput, sanitizePodcastOutput } from "../../utils/text.js";

// Explicit card projection: never return storage keys, internal notes or premium media URLs.
const cardSelect = {
  id: true, title: true, slug: true, summary: true, cover: true, durationSeconds: true,
  publishedAt: true, episodeType: true, isPremium: true, podcastId: true,
  podcast: { select: { id: true, name: true, slug: true, cover: true, isPremium: true } },
  topics: { select: { topic: { select: { id: true, name: true, slug: true } } } },
} satisfies Prisma.EpisodeSelect;
export type RecommendationCard = Prisma.EpisodeGetPayload<{ select: typeof cardSelect }>;

const candidateSelect = {
  ...cardSelect,
  languageCode: true,
  episodeNumber: true,
  podcast: {
    select: {
      ...cardSelect.podcast.select,
      primaryLanguageCode: true,
      topics: { select: { topic: { select: { id: true, name: true, slug: true } } } },
      categories: { select: { categoryId: true } },
    },
  },
} satisfies Prisma.EpisodeSelect;
type CandidateCard = Prisma.EpisodeGetPayload<{ select: typeof candidateSelect }>;

export const AFFINITY_WEIGHTS = {
  COMPLETED_OR_70_PCT: 10,
  ENGAGEMENT: 8,
  PARTIAL_LISTEN: 3,
  QUICK_ABANDON: -3,
  NOT_INTERESTED_PODCAST: -6,
  NOT_INTERESTED_TOPIC: -4,
  NOT_INTERESTED_CATEGORY: -3,
  HIDE_PODCAST_TOPIC: -5,
  HIDE_PODCAST_CATEGORY: -4,
  TOPIC_PREFERENCE: 6,
  GUEST_PODCAST: 8,
} as const;

export interface UserSignals {
  podcastWeights: Map<string, number>;
  topicWeights: Map<string, number>;
  categoryWeights: Map<string, number>;
  languageWeights: Map<string, number>;
  followedPodcastIds: Set<string>;
  interactedPodcastIds: Set<string>;
}

export type BamakoTimeSlot = "MORNING" | "MIDDAY" | "EVENING";

export interface MomentProfile {
  slot: BamakoTimeSlot;
  hour: number;
  title: string;
  subtitle: string;
  minDurationSeconds: number | null;
  maxDurationSeconds: number | null;
}

export interface DynamicShelf {
  id: string;
  type:
    | "BECAUSE_YOU_LISTENED"
    | "LISTENERS_ALSO_LISTEN"
    | "BY_MOMENT"
    | "CATEGORY_MOOD"
    | "DAILY_DISCOVERIES";
  title: string;
  subtitle: string;
  seedPodcast?: { id: string; name: string; slug: string; cover: string };
  category?: { id: string; name: string; slug: string };
  moment?: MomentProfile;
  items: RecommendationCard[];
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

/**
 * Résout le seed de visite : utilise le seed fourni ou un créneau de 15 minutes par défaut.
 */
export const resolveVisitSeed = (seed?: string | number | null, now: Date = new Date()): string => {
  if (typeof seed === "number" && Number.isFinite(seed)) {
    return String(seed);
  }
  if (typeof seed === "string") {
    const trimmed = seed.trim();
    if (trimmed.length > 0) return trimmed.slice(0, 128);
  }
  const bucket = Math.floor(now.getTime() / FIFTEEN_MINUTES_MS);
  return `slot_${bucket}`;
};

/**
 * PRNG déterministe léger (FNV-1a 32-bit -> Mulberry32) retournant des nombres dans [0, 1).
 */
export const createSeededRng = (seed: string): (() => number) => {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  let state = (hash || 0x9e3779b9) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * Mélange de Fisher-Yates déterministe (ne modifie pas le tableau d'origine).
 */
export const seededShuffle = <T>(items: readonly T[], rng: () => number): T[] => {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

/**
 * Applique une variété contrôlée dans le haut du classement (top K, par défaut 20)
 * via un léger bruit déterministe borné afin de préserver les écarts de score importants
 * (ex: contenus pénalisés qui restent en bas) tout en faisant respirer les meilleurs résultats.
 */
export const applyControlledTopShuffle = <T extends { score: number }>(
  ranked: readonly T[],
  rng: () => number,
  options: { topK?: number; maxJitter?: number } = {},
): T[] => {
  const { topK = 20, maxJitter = 4.0 } = options;
  if (ranked.length <= 1 || topK <= 1 || maxJitter <= 0) return [...ranked];

  const splitIndex = Math.min(topK, ranked.length);
  const top = ranked
    .slice(0, splitIndex)
    .map((entry, idx) => ({
      entry,
      idx,
      perturbedScore: entry.score + rng() * maxJitter,
    }))
    .sort((a, b) => b.perturbedScore - a.perturbedScore || a.idx - b.idx)
    .map(item => item.entry);

  return [...top, ...ranked.slice(splitIndex)];
};

export const addWeight = (map: Map<string, number>, key: string | null | undefined, amount: number) => {
  if (!key || !Number.isFinite(amount) || amount === 0) return;
  map.set(key, (map.get(key) ?? 0) + amount);
};

export const recencyDecay = (date: Date | string | null | undefined, halfLifeDays = 21, nowMs = Date.now()) => {
  if (!date) return 0.5;
  const ageMs = Math.max(0, nowMs - new Date(date).getTime());
  return Math.exp(-(ageMs / 86_400_000) / halfLifeDays);
};

export const computeListeningSignalWeight = (input: {
  completed: boolean;
  listenedSeconds: number;
  durationSeconds?: number | null;
}): number => {
  const { completed, listenedSeconds, durationSeconds } = input;
  const duration = typeof durationSeconds === "number" && durationSeconds > 0 ? durationSeconds : 0;
  const ratio = duration > 0 ? listenedSeconds / duration : 0;

  if (completed || ratio >= 0.7) {
    return AFFINITY_WEIGHTS.COMPLETED_OR_70_PCT;
  }
  if (listenedSeconds < 30) {
    return AFFINITY_WEIGHTS.QUICK_ABANDON;
  }
  if (listenedSeconds >= 60) {
    return AFFINITY_WEIGHTS.PARTIAL_LISTEN;
  }
  return 0;
};

export const applyEightyTwentyMix = <T extends { id: string }>(
  affinityItems: T[],
  discoveryItems: T[],
  limit: number,
): { items: T[]; affinityCount: number; discoveryCount: number } => {
  if (limit <= 0) return { items: [], affinityCount: 0, discoveryCount: 0 };

  // La règle 80/20 s'applique dès qu'on a au moins 5 éléments (20 % de 5 = 1 découverte).
  const discoveryQuota = limit >= 5 ? Math.max(1, Math.round(limit * 0.2)) : 0;
  const affinityTarget = limit - discoveryQuota;

  const pickedAffinity: T[] = [];
  const pickedDiscovery: T[] = [];
  const used = new Set<string>();

  for (const item of affinityItems) {
    if (pickedAffinity.length >= affinityTarget) break;
    if (!used.has(item.id)) {
      used.add(item.id);
      pickedAffinity.push(item);
    }
  }

  for (const item of discoveryItems) {
    if (pickedDiscovery.length >= discoveryQuota) break;
    if (!used.has(item.id)) {
      used.add(item.id);
      pickedDiscovery.push(item);
    }
  }

  // Compléter si un des deux réservoirs est insuffisant
  if (pickedAffinity.length + pickedDiscovery.length < limit) {
    for (const item of affinityItems) {
      if (pickedAffinity.length + pickedDiscovery.length >= limit) break;
      if (!used.has(item.id)) {
        used.add(item.id);
        pickedAffinity.push(item);
      }
    }
  }
  if (pickedAffinity.length + pickedDiscovery.length < limit) {
    for (const item of discoveryItems) {
      if (pickedAffinity.length + pickedDiscovery.length >= limit) break;
      if (!used.has(item.id)) {
        used.add(item.id);
        pickedDiscovery.push(item);
      }
    }
  }

  // Entrelacement régulier (1 découverte tous les ~4 éléments d'affinité)
  const items: T[] = [];
  let ai = 0;
  let di = 0;
  const step = pickedDiscovery.length > 0 ? Math.max(1, Math.floor(pickedAffinity.length / pickedDiscovery.length)) : 0;

  while (ai < pickedAffinity.length || di < pickedDiscovery.length) {
    for (let k = 0; k < (step || pickedAffinity.length) && ai < pickedAffinity.length; k++) {
      items.push(pickedAffinity[ai++]);
    }
    if (di < pickedDiscovery.length) {
      items.push(pickedDiscovery[di++]);
    }
  }

  return {
    items: items.slice(0, limit),
    affinityCount: pickedAffinity.length,
    discoveryCount: pickedDiscovery.length,
  };
};

export const getBamakoTimeSlot = (now: Date = new Date()): MomentProfile => {
  const rawHour = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Bamako",
    hour: "numeric",
    hour12: false,
  }).format(now);
  const parsed = Number.parseInt(rawHour, 10);
  const hour = Number.isFinite(parsed) ? parsed % 24 : 12;

  if (hour >= 5 && hour < 12) {
    return {
      slot: "MORNING",
      hour,
      title: "Selon le moment · Pour bien démarrer la matinée",
      subtitle: "Formats courts (< 20 min) pour le matin",
      minDurationSeconds: 1,
      maxDurationSeconds: 1200,
    };
  }
  if (hour >= 12 && hour < 17) {
    return {
      slot: "MIDDAY",
      hour,
      title: "Selon le moment · Pause de midi",
      subtitle: "Formats courts (< 20 min) à écouter sur le pouce",
      minDurationSeconds: 1,
      maxDurationSeconds: 1200,
    };
  }
  return {
    slot: "EVENING",
    hour,
    title: "Selon le moment · Pour ta soirée",
    subtitle: "Formats longs (20 min+) pour prendre le temps ce soir",
    minDurationSeconds: 1200,
    maxDurationSeconds: null,
  };
};

const topPositiveKeys = (map: Map<string, number>, max: number) =>
  [...map.entries()]
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([key]) => key);

const toCard = (candidate: CandidateCard): RecommendationCard => {
  const podcast = candidate.podcast
    ? sanitizePodcastOutput({
        id: candidate.podcast.id,
        name: candidate.podcast.name,
        slug: candidate.podcast.slug,
        cover: candidate.podcast.cover,
        isPremium: candidate.podcast.isPremium,
      })
    : candidate.podcast;
  return {
    id: candidate.id,
    title: cleanDisplayTitle(candidate.title),
    slug: candidate.slug,
    summary: typeof candidate.summary === "string" ? decodeHtmlEntities(candidate.summary) : candidate.summary,
    cover: candidate.cover,
    durationSeconds: candidate.durationSeconds,
    publishedAt: candidate.publishedAt,
    episodeType: candidate.episodeType,
    isPremium: candidate.isPremium,
    podcastId: candidate.podcastId,
    podcast,
    topics: candidate.topics ?? [],
  };
};

const diversifyCandidates = (
  candidates: CandidateCard[],
  limit: number,
  maxPerPodcast = 2,
  strictCap = false,
): RecommendationCard[] => {
  const items: RecommendationCard[] = [];
  const seen = new Set<string>();
  const perPodcast = new Map<string, number>();
  const overflow: CandidateCard[] = [];

  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    const count = perPodcast.get(candidate.podcastId) ?? 0;
    if (count < maxPerPodcast) {
      seen.add(candidate.id);
      perPodcast.set(candidate.podcastId, count + 1);
      items.push(toCard(candidate));
      if (items.length >= limit) break;
    } else if (!strictCap) {
      overflow.push(candidate);
    }
  }
  if (!strictCap) {
    for (const candidate of overflow) {
      if (items.length >= limit) break;
      if (!seen.has(candidate.id)) {
        seen.add(candidate.id);
        items.push(toCard(candidate));
      }
    }
  }
  return items;
};

const getEffectiveLanguage = (candidate: {
  languageCode?: string | null;
  podcast?: { primaryLanguageCode?: string | null } | null;
}): string | null => {
  const code = candidate.languageCode || candidate.podcast?.primaryLanguageCode;
  return typeof code === "string" && code.trim() ? code.trim().toLowerCase() : null;
};

const isLanguageCompatible = (
  seedLanguageCode: string | null | undefined,
  candidate: { languageCode?: string | null; podcast?: { primaryLanguageCode?: string | null } | null },
): boolean => {
  if (!seedLanguageCode || !seedLanguageCode.trim()) return true;
  const candLang = getEffectiveLanguage(candidate);
  if (!candLang) return false;
  return candLang === seedLanguageCode.trim().toLowerCase();
};

const createEmptySignals = (): UserSignals => ({
  podcastWeights: new Map<string, number>(),
  topicWeights: new Map<string, number>(),
  categoryWeights: new Map<string, number>(),
  languageWeights: new Map<string, number>(),
  followedPodcastIds: new Set<string>(),
  interactedPodcastIds: new Set<string>(),
});

export class PosthogRecommendationService {
  static normalizeLimit(value: unknown, fallback = 12, max = 50) {
    return typeof value === "string" && /^\d+$/.test(value) ? Math.max(1, Math.min(max, Number(value))) : fallback;
  }

  static parseList(value: unknown, max = 100) {
    return typeof value === "string"
      ? [...new Set(value.split(",").map(item => item.trim()).filter(item => item.length > 0 && item.length <= 128))].slice(0, max)
      : [];
  }

  static parseSeed(value: unknown): string | undefined {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed.slice(0, 128);
    }
    return undefined;
  }

  private static visible(extra: Prisma.EpisodeWhereInput = {}): Prisma.EpisodeWhereInput {
    return {
      AND: [
        {
          status: "PUBLISHED",
          podcast: { status: "PUBLISHED" },
          OR: [{ publishedAt: null }, { publishedAt: { lte: new Date() } }],
        },
        extra,
      ],
    };
  }

  private static buildExclusions(userId?: string, excludeEpisodeIds: string[] = []): Prisma.EpisodeWhereInput {
    return {
      id: { notIn: excludeEpisodeIds },
      ...(userId
        ? {
            histories: { none: { userId } },
            listeningSessions: { none: { userId } },
            contentFeedback: { none: { userId, action: { in: ["NOT_INTERESTED", "EXCLUDE_FROM_PROFILE"] } } },
            podcast: { contentFeedback: { none: { userId, action: "HIDE_PODCAST" } } },
          }
        : {}),
    };
  }

  static async trending(limit = 12, exclusions: Prisma.EpisodeWhereInput = {}, now: Date = new Date()) {
    const trends = await PosthogAnalyticsService.trending();
    const items: RecommendationCard[] = [];
    const seen = new Set<string>();
    const seenPodcasts = new Set<string>();

    const recent60Ms = now.getTime() - 60 * 86_400_000;
    const recent180Ms = now.getTime() - 180 * 86_400_000;
    const isWithin = (card: RecommendationCard, cutoffMs: number) =>
      card.publishedAt ? new Date(card.publishedAt).getTime() >= cutoffMs : false;

    const add = (cards: RecommendationCard[]) => {
      for (const rawCard of cards) {
        if (items.length >= limit) break;
        if (seen.has(rawCard.id)) continue;
        if (rawCard.podcastId && seenPodcasts.has(rawCard.podcastId)) continue;
        seen.add(rawCard.id);
        if (rawCard.podcastId) seenPodcasts.add(rawCard.podcastId);
        items.push(sanitizeEpisodeOutput(rawCard));
      }
    };

    const deferredPosthog180: RecommendationCard[] = [];
    const deferredPosthogOld: RecommendationCard[] = [];
    if (limit > 0 && trends.episodes.length) {
      const cards = await prisma.episode.findMany({
        where: this.visible({ AND: [exclusions, { id: { in: trends.episodes.map(row => row.episodeId) } }] }),
        select: cardSelect,
      });
      const byId = new Map(cards.map(card => [card.id, card]));
      const ordered = trends.episodes.flatMap(row => (byId.has(row.episodeId) ? [byId.get(row.episodeId)!] : []));
      add(ordered.filter(c => isWithin(c, recent60Ms)));
      deferredPosthog180.push(...ordered.filter(c => !isWithin(c, recent60Ms) && isWithin(c, recent180Ms)));
      deferredPosthogOld.push(...ordered.filter(c => !isWithin(c, recent180Ms)));
    }
    const posthogCount = items.length;

    const deferredStats180: RecommendationCard[] = [];
    const deferredStatsOld: RecommendationCard[] = [];
    if (items.length < limit) {
      const statsPoolTake = Math.min(100, Math.max(limit * 4, 32));
      const popular = await prisma.episodeDailyStats.groupBy({
        by: ["episodeId"],
        where: {
          date: { gte: new Date(now.getTime() - 7 * 86_400_000) },
          plays: { gt: 0 },
          episode: this.visible({ AND: [exclusions, { id: { notIn: [...seen] } }] }),
        },
        _sum: { plays: true },
        orderBy: [{ _sum: { plays: "desc" } }, { episodeId: "asc" }],
        take: statsPoolTake,
      });
      if (popular.length) {
        const cards = await prisma.episode.findMany({
          where: this.visible({ AND: [exclusions, { id: { in: popular.map(row => row.episodeId) } }] }),
          select: cardSelect,
        });
        const byId = new Map(cards.map(card => [card.id, card]));
        const ordered = popular.flatMap(row => (byId.has(row.episodeId) ? [byId.get(row.episodeId)!] : []));
        add(ordered.filter(c => isWithin(c, recent60Ms)));
        deferredStats180.push(...ordered.filter(c => !isWithin(c, recent60Ms) && isWithin(c, recent180Ms)));
        deferredStatsOld.push(...ordered.filter(c => !isWithin(c, recent180Ms)));
      }
    }

    // Repli progressif : épisodes récents (60j), puis 180j, puis catalogue complet (toujours 1 épisode max / émission)
    if (items.length < limit) {
      const recentFallback = await prisma.episode.findMany({
        where: this.visible({
          AND: [
            exclusions,
            { id: { notIn: [...seen] } },
            ...(seenPodcasts.size ? [{ podcastId: { notIn: [...seenPodcasts] } }] : []),
            { publishedAt: { gte: new Date(recent60Ms) } },
          ],
        }),
        select: cardSelect,
        orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
        take: Math.min(80, Math.max((limit - items.length) * 4, 24)),
      });
      add(recentFallback);
    }

    if (items.length < limit) {
      add(deferredPosthog180);
      add(deferredStats180);
    }

    if (items.length < limit) {
      const mediumFallback = await prisma.episode.findMany({
        where: this.visible({
          AND: [
            exclusions,
            { id: { notIn: [...seen] } },
            ...(seenPodcasts.size ? [{ podcastId: { notIn: [...seenPodcasts] } }] : []),
            { publishedAt: { gte: new Date(recent180Ms) } },
          ],
        }),
        select: cardSelect,
        orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
        take: Math.min(80, Math.max((limit - items.length) * 4, 24)),
      });
      add(mediumFallback);
    }

    if (items.length < limit) {
      add(deferredPosthogOld);
      add(deferredStatsOld);
    }

    if (items.length < limit) {
      const anyFallback = await prisma.episode.findMany({
        where: this.visible({
          AND: [
            exclusions,
            { id: { notIn: [...seen] } },
            ...(seenPodcasts.size ? [{ podcastId: { notIn: [...seenPodcasts] } }] : []),
          ],
        }),
        select: cardSelect,
        orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
        take: Math.min(80, Math.max((limit - items.length) * 4, 24)),
      });
      add(anyFallback);
    }

    return {
      configured: trends.configured,
      source: posthogCount === 0 ? "database" : posthogCount === items.length ? "posthog" : "mixed",
      periodDays: 7,
      limit,
      items,
    };
  }

  private static ingestEpisodeSignal(
    signals: UserSignals,
    episode: {
      podcastId?: string | null;
      languageCode?: string | null;
      topics?: { topicId: string }[];
      podcast?: {
        primaryLanguageCode?: string | null;
        topics?: { topicId: string }[];
        categories?: { categoryId: string }[];
      } | null;
    } | null | undefined,
    podcastWeight: number,
    topicWeight: number,
    categoryWeight: number,
    languageWeight = 0,
  ) {
    if (!episode) return;
    if (episode.podcastId) {
      addWeight(signals.podcastWeights, episode.podcastId, podcastWeight);
      if (podcastWeight > 0) signals.interactedPodcastIds.add(episode.podcastId);
    }
    const seenTopics = new Set<string>();
    for (const t of episode.topics ?? []) {
      if (!seenTopics.has(t.topicId)) {
        seenTopics.add(t.topicId);
        addWeight(signals.topicWeights, t.topicId, topicWeight);
      }
    }
    for (const t of episode.podcast?.topics ?? []) {
      if (!seenTopics.has(t.topicId)) {
        seenTopics.add(t.topicId);
        addWeight(signals.topicWeights, t.topicId, topicWeight * 0.8);
      }
    }
    for (const c of episode.podcast?.categories ?? []) {
      addWeight(signals.categoryWeights, c.categoryId, categoryWeight);
    }
    const lang = episode.languageCode || episode.podcast?.primaryLanguageCode;
    if (lang && languageWeight !== 0) {
      addWeight(signals.languageWeights, lang, languageWeight);
    }
  }

  private static async loadUserSignals(
    userId: string,
    profile: { topicScores?: unknown; categoryScores?: unknown; languageScores?: unknown; recentSignals?: unknown } | null,
  ): Promise<UserSignals> {
    const signals = createEmptySignals();

    const resetAtRaw = (profile?.recentSignals as { resetAt?: string } | null | undefined)?.resetAt;
    const resetAt = resetAtRaw ? new Date(resetAtRaw) : null;
    const validResetAt = resetAt && !Number.isNaN(resetAt.getTime()) ? resetAt : null;

    if (profile?.topicScores && typeof profile.topicScores === "object") {
      for (const [topicId, score] of Object.entries(profile.topicScores as Record<string, unknown>)) {
        addWeight(signals.topicWeights, topicId, Number(score) * 2.0);
      }
    }
    if (profile?.categoryScores && typeof profile.categoryScores === "object") {
      for (const [categoryId, score] of Object.entries(profile.categoryScores as Record<string, unknown>)) {
        addWeight(signals.categoryWeights, categoryId, Number(score) * 1.5);
      }
    }
    if (profile?.languageScores && typeof profile.languageScores === "object") {
      for (const [langCode, score] of Object.entries(profile.languageScores as Record<string, unknown>)) {
        addWeight(signals.languageWeights, langCode, Number(score));
      }
    }

    const episodeSignalSelect = {
      podcastId: true,
      durationSeconds: true,
      languageCode: true,
      topics: { select: { topicId: true } },
      podcast: {
        select: {
          primaryLanguageCode: true,
          topics: { select: { topicId: true } },
          categories: { select: { categoryId: true } },
        },
      },
    } as const;

    const [topicPrefs, follows, histories, sessions, likes, saves, feedbacks] = await Promise.all([
      prisma.userTopicPreference.findMany({ where: { userId }, select: { topicId: true } }),
      prisma.podcastFollow.findMany({
        where: { userId },
        select: {
          podcastId: true,
          podcast: {
            select: {
              primaryLanguageCode: true,
              topics: { select: { topicId: true } },
              categories: { select: { categoryId: true } },
            },
          },
        },
      }),
      prisma.playbackHistory.findMany({
        where: { userId, ...(validResetAt ? { lastPlayedAt: { gte: validResetAt } } : {}) },
        orderBy: { lastPlayedAt: "desc" },
        take: 50,
        select: {
          completed: true,
          positionSeconds: true,
          lastPlayedAt: true,
          episode: { select: episodeSignalSelect },
        },
      }),
      prisma.listeningSession.findMany({
        where: { userId, ...(validResetAt ? { lastActiveAt: { gte: validResetAt } } : {}) },
        orderBy: { lastActiveAt: "desc" },
        take: 50,
        select: {
          completed: true,
          listenedSeconds: true,
          positionSeconds: true,
          lastActiveAt: true,
          episode: { select: episodeSignalSelect },
        },
      }),
      prisma.episodeLike.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { createdAt: true, episode: { select: episodeSignalSelect } },
      }),
      prisma.savedEpisode.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { createdAt: true, episode: { select: episodeSignalSelect } },
      }),
      Promise.resolve()
        .then(() =>
          prisma.userContentFeedback.findMany({
            where: { userId, action: { in: ["NOT_INTERESTED", "HIDE_PODCAST"] } },
            orderBy: { createdAt: "desc" },
            take: 50,
            select: {
              action: true,
              createdAt: true,
              podcastId: true,
              episode: { select: episodeSignalSelect },
              podcast: {
                select: {
                  primaryLanguageCode: true,
                  topics: { select: { topicId: true } },
                  categories: { select: { categoryId: true } },
                },
              },
            },
          }),
        )
        .catch(() => []),
    ]);

    for (const pref of topicPrefs) {
      addWeight(signals.topicWeights, pref.topicId, AFFINITY_WEIGHTS.TOPIC_PREFERENCE);
    }

    // Abonnements : +8
    for (const follow of follows) {
      signals.followedPodcastIds.add(follow.podcastId);
      signals.interactedPodcastIds.add(follow.podcastId);
      addWeight(signals.podcastWeights, follow.podcastId, AFFINITY_WEIGHTS.ENGAGEMENT);
      for (const t of follow.podcast?.topics ?? []) {
        addWeight(signals.topicWeights, t.topicId, AFFINITY_WEIGHTS.ENGAGEMENT * 0.6);
      }
      for (const c of follow.podcast?.categories ?? []) {
        addWeight(signals.categoryWeights, c.categoryId, AFFINITY_WEIGHTS.ENGAGEMENT * 0.4);
      }
      addWeight(signals.languageWeights, follow.podcast?.primaryLanguageCode, 2.0);
    }

    // Historique de lecture : fini ou >= 70% (+10), partiel (+3), abandon rapide < 30s (-3) + décroissance temporelle
    for (const row of histories) {
      const base = computeListeningSignalWeight({
        completed: row.completed,
        listenedSeconds: row.positionSeconds,
        durationSeconds: row.episode?.durationSeconds,
      });
      if (base === 0) continue;
      const decay = recencyDecay(row.lastPlayedAt, base < 0 ? 14 : 21);
      this.ingestEpisodeSignal(
        signals,
        row.episode,
        base * decay,
        base * 0.8 * decay,
        base * 0.5 * decay,
        base > 0 ? 1.5 * decay : 0,
      );
    }

    // Sessions d'écoute : mêmes règles positives/négatives
    for (const session of sessions) {
      const effectiveSeconds = Math.max(session.listenedSeconds ?? 0, session.positionSeconds ?? 0);
      const base = computeListeningSignalWeight({
        completed: session.completed,
        listenedSeconds: effectiveSeconds,
        durationSeconds: session.episode?.durationSeconds,
      });
      if (base === 0) continue;
      const decay = recencyDecay(session.lastActiveAt, base < 0 ? 14 : 21);
      this.ingestEpisodeSignal(
        signals,
        session.episode,
        base * decay,
        base * 0.8 * decay,
        base * 0.5 * decay,
        base > 0 ? 1.5 * decay : 0,
      );
    }

    // Likes : +8 avec décroissance
    for (const like of likes) {
      const decay = recencyDecay(like.createdAt, 45);
      this.ingestEpisodeSignal(
        signals,
        like.episode,
        AFFINITY_WEIGHTS.ENGAGEMENT * decay,
        AFFINITY_WEIGHTS.ENGAGEMENT * 0.75 * decay,
        AFFINITY_WEIGHTS.ENGAGEMENT * 0.45 * decay,
        1.5 * decay,
      );
    }

    // Sauvegardes : +8 avec décroissance
    for (const save of saves) {
      const decay = recencyDecay(save.createdAt, 45);
      this.ingestEpisodeSignal(
        signals,
        save.episode,
        AFFINITY_WEIGHTS.ENGAGEMENT * decay,
        AFFINITY_WEIGHTS.ENGAGEMENT * 0.75 * decay,
        AFFINITY_WEIGHTS.ENGAGEMENT * 0.45 * decay,
        1.5 * decay,
      );
    }

    // Retours négatifs explicites ("Pas intéressé" / "Masquer l'émission")
    for (const fb of feedbacks) {
      const decay = recencyDecay(fb.createdAt, 60);
      if (fb.episode) {
        this.ingestEpisodeSignal(
          signals,
          fb.episode,
          AFFINITY_WEIGHTS.NOT_INTERESTED_PODCAST * decay,
          AFFINITY_WEIGHTS.NOT_INTERESTED_TOPIC * decay,
          AFFINITY_WEIGHTS.NOT_INTERESTED_CATEGORY * decay,
        );
      } else if (fb.podcastId) {
        addWeight(signals.podcastWeights, fb.podcastId, AFFINITY_WEIGHTS.NOT_INTERESTED_PODCAST * 1.5 * decay);
        for (const t of fb.podcast?.topics ?? []) {
          addWeight(signals.topicWeights, t.topicId, AFFINITY_WEIGHTS.HIDE_PODCAST_TOPIC * decay);
        }
        for (const c of fb.podcast?.categories ?? []) {
          addWeight(signals.categoryWeights, c.categoryId, AFFINITY_WEIGHTS.HIDE_PODCAST_CATEGORY * decay);
        }
      }
    }

    return signals;
  }

  private static async loadGuestSignals(recentPodcastIds: string[], recentEpisodeIds: string[]): Promise<UserSignals | null> {
    if (!recentPodcastIds.length && !recentEpisodeIds.length) return null;
    const signals = createEmptySignals();

    if (recentPodcastIds.length) {
      const podcasts = await Promise.resolve()
        .then(() =>
          prisma.podcast.findMany({
            where: { id: { in: recentPodcastIds }, status: "PUBLISHED" },
            select: {
              id: true,
              primaryLanguageCode: true,
              topics: { select: { topicId: true } },
              categories: { select: { categoryId: true } },
            },
          }),
        )
        .catch(() => []);

      for (const pod of podcasts) {
        signals.interactedPodcastIds.add(pod.id);
        addWeight(signals.podcastWeights, pod.id, AFFINITY_WEIGHTS.GUEST_PODCAST);
        for (const t of pod.topics ?? []) addWeight(signals.topicWeights, t.topicId, 6.0);
        for (const c of pod.categories ?? []) addWeight(signals.categoryWeights, c.categoryId, 4.0);
        addWeight(signals.languageWeights, pod.primaryLanguageCode, 2.0);
      }
    }

    if (recentEpisodeIds.length) {
      const episodes = await Promise.resolve()
        .then(() =>
          prisma.episode.findMany({
            where: { id: { in: recentEpisodeIds } },
            select: {
              podcastId: true,
              languageCode: true,
              topics: { select: { topicId: true } },
              podcast: {
                select: {
                  primaryLanguageCode: true,
                  topics: { select: { topicId: true } },
                  categories: { select: { categoryId: true } },
                },
              },
            },
          }),
        )
        .catch(() => []);

      for (const ep of episodes) {
        this.ingestEpisodeSignal(signals, ep, 6.0, 5.0, 3.0, 1.5);
      }
    }

    const hasAny =
      signals.podcastWeights.size > 0 ||
      signals.topicWeights.size > 0 ||
      signals.categoryWeights.size > 0;
    return hasAny ? signals : null;
  }

  static scoreCandidate(
    candidate: CandidateCard,
    signals: UserSignals | null,
    queryTopicsLower: Set<string>,
    nowMs = Date.now(),
  ): number {
    let score = 0;
    if (signals) {
      const rawPodWeight = signals.podcastWeights.get(candidate.podcastId) ?? 0;
      const podWeight = Math.max(-15, Math.min(25, rawPodWeight));
      score += podWeight * 1.5;

      const seenTopics = new Set<string>();
      let topicSum = 0;
      for (const item of candidate.topics ?? []) {
        const id = item.topic?.id;
        if (id && !seenTopics.has(id)) {
          seenTopics.add(id);
          topicSum += signals.topicWeights.get(id) ?? 0;
        }
      }
      for (const item of candidate.podcast?.topics ?? []) {
        const id = item.topic?.id;
        if (id && !seenTopics.has(id)) {
          seenTopics.add(id);
          topicSum += (signals.topicWeights.get(id) ?? 0) * 0.85;
        }
      }
      score += Math.max(-12, Math.min(20, topicSum)) * 1.2;

      let catSum = 0;
      for (const cat of candidate.podcast?.categories ?? []) {
        catSum += signals.categoryWeights.get(cat.categoryId) ?? 0;
      }
      score += Math.max(-8, Math.min(12, catSum)) * 0.8;

      const lang = candidate.languageCode || candidate.podcast?.primaryLanguageCode;
      if (lang) {
        const langWeight = Math.max(0, Math.min(5, signals.languageWeights.get(lang) ?? 0));
        score += langWeight * 0.4;
      }
    }

    if (queryTopicsLower.size > 0) {
      const allTopics = [
        ...(candidate.topics ?? []).map(t => t.topic),
        ...(candidate.podcast?.topics ?? []).map(t => t.topic),
      ];
      const matchesQueryTopic = allTopics.some(
        topic =>
          topic &&
          (queryTopicsLower.has(topic.id.toLowerCase()) ||
            queryTopicsLower.has(topic.slug.toLowerCase()) ||
            queryTopicsLower.has(topic.name.toLowerCase())),
      );
      if (matchesQueryTopic) score += 6.0;
    }

    // Gentle recency tie-breaker (0..2.5)
    score += 2.5 * recencyDecay(candidate.publishedAt, 30, nowMs);
    return score;
  }

  static async forYou(options: {
    topics: string[];
    recentEpisodeIds: string[];
    recentPodcastIds?: string[];
    limit: number;
    userId?: string;
    seed?: string | number;
    now?: Date;
  }) {
    const { userId, topics, recentEpisodeIds, recentPodcastIds = [], limit, seed, now = new Date() } = options;
    const hasExplicitSeed = this.parseSeed(seed) !== undefined;
    const resolvedSeed = resolveVisitSeed(seed, now);
    const rng = createSeededRng(`for-you:${resolvedSeed}`);

    const profile = userId
      ? await prisma.userRecommendationProfile.findUnique({
          where: { userId },
          select: {
            personalizationActive: true,
            topicScores: true,
            categoryScores: true,
            languageScores: true,
            recentSignals: true,
          },
        })
      : null;
    const personalize = !!userId && profile?.personalizationActive !== false;
    const exclusions = this.buildExclusions(userId, recentEpisodeIds);

    let signals: UserSignals | null = null;
    if (personalize && userId) {
      signals = await this.loadUserSignals(userId, profile);
    } else if (!userId && (recentPodcastIds.length > 0 || recentEpisodeIds.length > 0)) {
      signals = await this.loadGuestSignals(recentPodcastIds, recentEpisodeIds);
    }

    const signalClauses: Prisma.EpisodeWhereInput[] = [];

    if (topics.length) {
      const topicFilter: Prisma.TopicWhereInput = {
        OR: [
          { id: { in: topics } },
          { slug: { in: topics } },
          ...topics.map(topic => ({ name: { equals: topic, mode: "insensitive" as const } })),
        ],
      };
      signalClauses.push({
        OR: [{ topics: { some: { topic: topicFilter } } }, { podcast: { topics: { some: { topic: topicFilter } } } }],
      });
    }

    if (signals) {
      const topPodcastIds = topPositiveKeys(signals.podcastWeights, 25);
      const topTopicIds = topPositiveKeys(signals.topicWeights, 25);
      const topCategoryIds = topPositiveKeys(signals.categoryWeights, 15);

      if (topPodcastIds.length) signalClauses.push({ podcastId: { in: topPodcastIds } });
      if (topTopicIds.length) {
        signalClauses.push({ topics: { some: { topicId: { in: topTopicIds } } } });
        signalClauses.push({ podcast: { topics: { some: { topicId: { in: topTopicIds } } } } });
      }
      if (topCategoryIds.length) {
        signalClauses.push({ podcast: { categories: { some: { categoryId: { in: topCategoryIds } } } } });
      }
    }

    if (personalize && userId) {
      signalClauses.push({ podcast: { followers: { some: { userId } } } });
    }

    let affinityItems: RecommendationCard[] = [];

    if (signalClauses.length > 0 && limit > 0) {
      const candidates = await prisma.episode.findMany({
        where: this.visible({ AND: [exclusions, { OR: signalClauses }] }),
        select: candidateSelect,
        orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
        take: Math.min(120, Math.max(limit * 4, 40)),
      });

      const queryTopicsLower = new Set(topics.map(t => t.toLowerCase()));
      const scored = candidates
        .map(candidate => ({
          candidate,
          score: this.scoreCandidate(candidate, signals, queryTopicsLower, now.getTime()),
          publishedAtMs: candidate.publishedAt ? new Date(candidate.publishedAt).getTime() : 0,
        }))
        .sort((a, b) => b.score - a.score || b.publishedAtMs - a.publishedAtMs || a.candidate.id.localeCompare(b.candidate.id));

      const variedScored =
        hasExplicitSeed || scored.length > 3
          ? applyControlledTopShuffle(scored, rng, { topK: 20, maxJitter: 4.0 })
          : scored;

      affinityItems = diversifyCandidates(
        variedScored.map(s => s.candidate),
        limit,
        2,
      );
    }

    const personalizedCount = affinityItems.length;
    const discoveryQuota = limit >= 5 && personalizedCount > 0 ? Math.max(1, Math.round(limit * 0.2)) : 0;

    // Si on a besoin de découvertes (règle 80/20) ou de compléter la liste jusqu'à `limit`
    const knownPodcastIds = signals
      ? [...new Set([...signals.followedPodcastIds, ...signals.interactedPodcastIds, ...recentPodcastIds])]
      : [...recentPodcastIds];

    let discoveryItems: RecommendationCard[] = [];
    let trendsMeta: { configured: boolean; source: string } = { configured: false, source: "database" };

    if (discoveryQuota > 0) {
      const discoveryExclusions: Prisma.EpisodeWhereInput = {
        AND: [
          exclusions,
          ...(knownPodcastIds.length ? [{ podcastId: { notIn: knownPodcastIds } }] : []),
        ],
      };
      const discoveryTrends = await this.trending(Math.max(discoveryQuota * 2, limit - personalizedCount), discoveryExclusions);
      trendsMeta = { configured: discoveryTrends.configured, source: discoveryTrends.source };
      discoveryItems =
        hasExplicitSeed || discoveryTrends.items.length > 3
          ? applyControlledTopShuffle(
              discoveryTrends.items.map((item, idx) => ({ item, score: discoveryTrends.items.length - idx })),
              rng,
              { topK: 20, maxJitter: 3.5 },
            ).map(entry => entry.item)
          : discoveryTrends.items;
    }

    const mixed = applyEightyTwentyMix(affinityItems, discoveryItems, limit);
    let items = [...mixed.items];
    const seen = new Set(items.map(i => i.id));

    // Complément final si le catalogue de découverte ne suffit pas à atteindre `limit`
    if (items.length < limit || (discoveryQuota === 0 && personalizedCount < limit)) {
      const fillTrends = await this.trending(limit - items.length, {
        AND: [exclusions, { id: { notIn: [...seen] } }],
      });
      trendsMeta = { configured: fillTrends.configured, source: fillTrends.source };
      const fillPool =
        hasExplicitSeed || fillTrends.items.length > 3
          ? applyControlledTopShuffle(
              fillTrends.items.map((item, idx) => ({ item, score: fillTrends.items.length - idx })),
              rng,
              { topK: 20, maxJitter: 4.0 },
            ).map(entry => entry.item)
          : fillTrends.items;
      for (const card of fillPool) {
        if (!seen.has(card.id) && items.length < limit) {
          seen.add(card.id);
          items.push(card);
        }
      }
    } else if (discoveryQuota === 0) {
      // Préserver le champ `configured` même quand la liste est pleine d'affinités
      const meta = await PosthogAnalyticsService.trending();
      trendsMeta = { configured: meta.configured, source: "personalized" };
    }

    return {
      configured: trendsMeta.configured,
      source: personalizedCount > 0 ? "personalized" : trendsMeta.source,
      limit,
      topics,
      seed: resolvedSeed,
      mix: {
        affinityCount: mixed.affinityCount,
        discoveryCount: mixed.discoveryCount,
        ratio: "80/20",
      },
      items,
    };
  }

  private static async resolveSeedPodcasts(options: {
    userId?: string;
    recentPodcastIds?: string[];
    recentEpisodeIds?: string[];
    now?: Date;
    maxAnchors?: number;
  }) {
    const { userId, recentPodcastIds = [], recentEpisodeIds = [], now = new Date(), maxAnchors = 5 } = options;

    const podcastSelect = {
      id: true,
      name: true,
      slug: true,
      cover: true,
      primaryLanguageCode: true,
      topics: { select: { topicId: true } },
      categories: { select: { categoryId: true } },
    } as const;

    type SeedPodcast = {
      id: string;
      name: string;
      slug: string;
      cover: string;
      primaryLanguageCode: string | null;
      topics: Array<{ topicId: string }>;
      categories: Array<{ categoryId: string }>;
    };

    const byId = new Map<string, { podcast: SeedPodcast; weight: number; order: number }>();
    let seq = 0;
    const register = (podcast: SeedPodcast | null | undefined, weight: number) => {
      if (!podcast) return;
      const existing = byId.get(podcast.id);
      if (existing) {
        existing.weight += weight;
      } else {
        byId.set(podcast.id, { podcast, weight, order: seq++ });
      }
    };

    if (userId) {
      const [histories, follows] = await Promise.all([
        Promise.resolve()
          .then(() =>
            prisma.playbackHistory.findMany({
              where: {
                userId,
                episode: {
                  podcast: {
                    status: "PUBLISHED",
                    contentFeedback: { none: { userId, action: "HIDE_PODCAST" } },
                  },
                },
              },
              orderBy: { lastPlayedAt: "desc" },
              take: 30,
              select: {
                completed: true,
                positionSeconds: true,
                lastPlayedAt: true,
                episode: {
                  select: {
                    durationSeconds: true,
                    podcast: { select: podcastSelect },
                  },
                },
              },
            }),
          )
          .catch(() => []),
        Promise.resolve()
          .then(() =>
            prisma.podcastFollow.findMany({
              where: {
                userId,
                podcast: {
                  status: "PUBLISHED",
                  contentFeedback: { none: { userId, action: "HIDE_PODCAST" } },
                },
              },
              orderBy: { createdAt: "desc" },
              take: 15,
              select: { podcast: { select: podcastSelect } },
            }),
          )
          .catch(() => []),
      ]);

      for (const row of histories) {
        const base = computeListeningSignalWeight({
          completed: row.completed,
          listenedSeconds: row.positionSeconds,
          durationSeconds: row.episode?.durationSeconds,
        });
        if (base < 0) continue;
        const decay = recencyDecay(row.lastPlayedAt, 21, now.getTime());
        register(row.episode?.podcast, Math.max(1, base || 2) * decay);
      }

      for (const follow of follows) {
        register(follow.podcast, 6.0);
      }
    }

    if (byId.size < maxAnchors && recentPodcastIds.length > 0) {
      const pods = await Promise.resolve()
        .then(() =>
          prisma.podcast.findMany({
            where: { id: { in: recentPodcastIds }, status: "PUBLISHED" },
            select: podcastSelect,
            take: maxAnchors,
          }),
        )
        .catch(() => []);
      const podById = new Map(pods.map(p => [p.id, p]));
      recentPodcastIds.forEach((id, idx) => {
        const pod = podById.get(id);
        if (pod) register(pod, Math.max(1, 5 - idx * 0.5));
      });
    }

    if (byId.size < maxAnchors && recentEpisodeIds.length > 0) {
      const eps = await Promise.resolve()
        .then(() =>
          prisma.episode.findMany({
            where: { id: { in: recentEpisodeIds }, podcast: { status: "PUBLISHED" } },
            select: { podcast: { select: podcastSelect } },
            take: maxAnchors * 2,
          }),
        )
        .catch(() => []);
      for (const ep of eps) {
        register(ep.podcast, 3.0);
      }
    }

    return [...byId.values()]
      .sort((a, b) => b.weight - a.weight || a.order - b.order)
      .slice(0, maxAnchors)
      .map(entry => entry.podcast);
  }

  /**
   * GET /api/recommendations/shelves & /api/v1/recommendations/shelves
   * Rangées dynamiques vivantes (rotation par seed ou créneau de 15 min) :
   * 1. "Parce que tu as écouté [Émission]" (ancre tournante parmi les 3-5 émissions préférées)
   * 2. "Les auditeurs de [Émission] écoutent aussi" (co-écoute SQL, ancre tournante)
   * 3. "Selon le moment" (matin/midi < 20 min, soir >= 20 min, fuseau Africa/Bamako)
   * 4. Rangée thématique occasionnelle ("Ambiance [Catégorie]" ou "Découvertes du jour")
   * + rotation de l'ordre des rangées et variété contrôlée dans le top 20.
   */
  static async shelves(options: {
    userId?: string;
    recentPodcastIds?: string[];
    recentEpisodeIds?: string[];
    topics?: string[];
    limit?: number;
    seed?: string | number;
    now?: Date;
  }) {
    const {
      userId,
      recentPodcastIds = [],
      recentEpisodeIds = [],
      topics = [],
      limit = 8,
      seed,
      now = new Date(),
    } = options;

    const resolvedSeed = resolveVisitSeed(seed, now);
    const rng = createSeededRng(`shelves:${resolvedSeed}`);
    const exclusions = this.buildExclusions(userId, recentEpisodeIds);
    const moment = getBamakoTimeSlot(now);
    const shelves: DynamicShelf[] = [];

    const anchorPool = await this.resolveSeedPodcasts({
      userId,
      recentPodcastIds,
      recentEpisodeIds,
      now,
      maxAnchors: 5,
    });

    const becauseAnchor = anchorPool.length > 0
      ? anchorPool[Math.floor(rng() * anchorPool.length)]
      : null;

    const coListenCandidates = anchorPool.length > 1 && becauseAnchor
      ? anchorPool.filter(p => p.id !== becauseAnchor.id)
      : anchorPool;
    const coListenAnchor = coListenCandidates.length > 0
      ? coListenCandidates[Math.floor(rng() * coListenCandidates.length)]
      : null;

    // 1. "Parce que tu as écouté [Émission]" — cohérence stricte thème/catégorie ET langue
    if (becauseAnchor) {
      const seedTopicIds = becauseAnchor.topics.map(t => t.topicId);
      const seedCategoryIds = becauseAnchor.categories.map(c => c.categoryId);
      const themeClauses: Prisma.EpisodeWhereInput[] = [];

      if (seedTopicIds.length) {
        themeClauses.push({ topics: { some: { topicId: { in: seedTopicIds } } } });
        themeClauses.push({ podcast: { topics: { some: { topicId: { in: seedTopicIds } } } } });
      }
      if (seedCategoryIds.length) {
        themeClauses.push({ podcast: { categories: { some: { categoryId: { in: seedCategoryIds } } } } });
      }

      if (themeClauses.length > 0) {
        const languageFilter: Prisma.EpisodeWhereInput[] = becauseAnchor.primaryLanguageCode
          ? [
              {
                OR: [
                  { languageCode: becauseAnchor.primaryLanguageCode },
                  {
                    AND: [
                      { languageCode: null },
                      { podcast: { primaryLanguageCode: becauseAnchor.primaryLanguageCode } },
                    ],
                  },
                ],
              },
            ]
          : [];

        const similarCandidates = await prisma.episode.findMany({
          where: this.visible({
            AND: [
              exclusions,
              { podcastId: { not: becauseAnchor.id } },
              { OR: themeClauses },
              ...languageFilter,
            ],
          }),
          select: candidateSelect,
          orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
          take: Math.min(60, limit * 4),
        });

        const seedTopicSet = new Set(seedTopicIds);
        const seedCatSet = new Set(seedCategoryIds);

        const rankedSimilar = similarCandidates
          .filter(candidate => {
            if (!isLanguageCompatible(becauseAnchor.primaryLanguageCode, candidate)) return false;
            const epTopicIds = new Set([
              ...(candidate.topics ?? []).map(t => t.topic.id),
              ...(candidate.podcast?.topics ?? []).map(t => t.topic.id),
            ]);
            const hasTopicMatch = [...epTopicIds].some(tid => seedTopicSet.has(tid));
            const hasCatMatch = (candidate.podcast?.categories ?? []).some(c => seedCatSet.has(c.categoryId));
            return hasTopicMatch || hasCatMatch;
          })
          .map(candidate => {
            let score = 0;
            const epTopicIds = new Set([
              ...(candidate.topics ?? []).map(t => t.topic.id),
              ...(candidate.podcast?.topics ?? []).map(t => t.topic.id),
            ]);
            for (const tid of epTopicIds) {
              if (seedTopicSet.has(tid)) score += 4.0;
            }
            for (const c of candidate.podcast?.categories ?? []) {
              if (seedCatSet.has(c.categoryId)) score += 2.5;
            }
            if (isLanguageCompatible(becauseAnchor.primaryLanguageCode, candidate)) {
              score += 2.0;
            }
            score += 2.0 * recencyDecay(candidate.publishedAt, 30, now.getTime());
            return { candidate, score };
          })
          .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));

        const variedSimilar = applyControlledTopShuffle(rankedSimilar, rng, { topK: 20, maxJitter: 3.5 });
        const items = diversifyCandidates(variedSimilar.map(r => r.candidate), limit, 1, true);
        if (items.length > 0) {
          const cleanSeedName = cleanDisplayTitle(becauseAnchor.name);
          shelves.push({
            id: `because-you-listened-${becauseAnchor.id}`,
            type: "BECAUSE_YOU_LISTENED",
            title: `Parce que tu as écouté ${cleanSeedName}`,
            subtitle: "Émissions et épisodes proches par thème et langue",
            seedPodcast: {
              id: becauseAnchor.id,
              name: cleanSeedName,
              slug: becauseAnchor.slug,
              cover: becauseAnchor.cover,
            },
            items,
          });
        }
      }
    }

    // 2. "Les auditeurs de [Émission] écoutent aussi" (co-écoute SQL avec cohérence langue + thème/communauté)
    if (coListenAnchor) {
      const coRows = await Promise.resolve()
        .then(async () => {
          const rows = await prisma.$queryRaw<Array<{ podcastId: string; coListeners: number }>>(Prisma.sql`
            SELECT e2."podcastId" AS "podcastId", COUNT(DISTINCT ph2."userId")::int AS "coListeners"
            FROM "PlaybackHistory" ph1
            JOIN "Episode" e1 ON e1.id = ph1."episodeId"
            JOIN "PlaybackHistory" ph2 ON ph2."userId" = ph1."userId"
            JOIN "Episode" e2 ON e2.id = ph2."episodeId"
            JOIN "Podcast" p2 ON p2.id = e2."podcastId"
            WHERE e1."podcastId" = ${coListenAnchor.id}
              AND e2."podcastId" <> ${coListenAnchor.id}
              AND e2.status = 'PUBLISHED'
              AND p2.status = 'PUBLISHED'
              ${userId ? Prisma.sql`AND ph1."userId" <> ${userId}` : Prisma.empty}
            GROUP BY e2."podcastId"
            ORDER BY "coListeners" DESC
            LIMIT 12
          `);
          if (rows.length > 0) return rows;

          // Fallback sur co-abonnement si l'historique de co-écoute est encore vide
          return prisma.$queryRaw<Array<{ podcastId: string; coListeners: number }>>(Prisma.sql`
            SELECT pf2."podcastId" AS "podcastId", COUNT(DISTINCT pf2."userId")::int AS "coListeners"
            FROM "PodcastFollow" pf1
            JOIN "PodcastFollow" pf2 ON pf2."userId" = pf1."userId"
            JOIN "Podcast" p2 ON p2.id = pf2."podcastId"
            WHERE pf1."podcastId" = ${coListenAnchor.id}
              AND pf2."podcastId" <> ${coListenAnchor.id}
              AND p2.status = 'PUBLISHED'
              ${userId ? Prisma.sql`AND pf1."userId" <> ${userId}` : Prisma.empty}
            GROUP BY pf2."podcastId"
            ORDER BY "coListeners" DESC
            LIMIT 12
          `);
        })
        .catch(() => [] as Array<{ podcastId: string; coListeners: number }>);

      if (coRows.length > 0) {
        const coRank = new Map(coRows.map((row, idx) => [row.podcastId, coRows.length - idx]));
        const coCountMap = new Map(coRows.map(row => [row.podcastId, row.coListeners]));
        const coPodcastIds = coRows.map(r => r.podcastId);
        const coEpisodes = await prisma.episode.findMany({
          where: this.visible({ AND: [exclusions, { podcastId: { in: coPodcastIds } }] }),
          select: candidateSelect,
          orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
          take: Math.min(48, limit * 4),
        });

        const anchorTopicSet = new Set(coListenAnchor.topics.map(t => t.topicId));
        const anchorCatSet = new Set(coListenAnchor.categories.map(c => c.categoryId));
        const anchorHasTaxonomy = anchorTopicSet.size > 0 || anchorCatSet.size > 0;

        const coherentCoEpisodes = coEpisodes.filter(candidate => {
          // Toujours exiger la compatibilité de langue quand connue
          if (!isLanguageCompatible(coListenAnchor.primaryLanguageCode, candidate)) return false;

          const coListeners = coCountMap.get(candidate.podcastId) ?? 0;
          const candTopicIds = new Set([
            ...(candidate.topics ?? []).map(t => t.topic.id),
            ...(candidate.podcast?.topics ?? []).map(t => t.topic.id),
          ]);
          const hasTopicMatch = [...candTopicIds].some(tid => anchorTopicSet.has(tid));
          const hasCatMatch = (candidate.podcast?.categories ?? []).some(c => anchorCatSet.has(c.categoryId));

          if (anchorHasTaxonomy) {
            return hasTopicMatch || hasCatMatch || coListeners >= 5;
          }
          return coListeners >= 2;
        });

        const rankedCo = coherentCoEpisodes
          .map(candidate => {
            const candTopicIds = new Set([
              ...(candidate.topics ?? []).map(t => t.topic.id),
              ...(candidate.podcast?.topics ?? []).map(t => t.topic.id),
            ]);
            const topicBoost = [...candTopicIds].some(tid => anchorTopicSet.has(tid)) ? 3.0 : 0;
            const catBoost = (candidate.podcast?.categories ?? []).some(c => anchorCatSet.has(c.categoryId)) ? 2.0 : 0;
            return {
              candidate,
              score:
                (coRank.get(candidate.podcastId) ?? 0) +
                topicBoost +
                catBoost +
                recencyDecay(candidate.publishedAt, 30, now.getTime()),
            };
          })
          .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));

        const variedCo = applyControlledTopShuffle(rankedCo, rng, { topK: 20, maxJitter: 2.5 });
        const coItems = diversifyCandidates(variedCo.map(r => r.candidate), limit, 1, true);
        if (coItems.length > 0) {
          const cleanSeedName = cleanDisplayTitle(coListenAnchor.name);
          shelves.push({
            id: `listeners-also-listen-${coListenAnchor.id}`,
            type: "LISTENERS_ALSO_LISTEN",
            title: `Les auditeurs de ${cleanSeedName} écoutent aussi`,
            subtitle: "Plébiscité par la même communauté d'auditeurs",
            seedPodcast: {
              id: coListenAnchor.id,
              name: cleanSeedName,
              slug: coListenAnchor.slug,
              cover: coListenAnchor.cover,
            },
            items: coItems,
          });
        }
      }
    }

    // 3. "Selon le moment" (formats courts < 20 min matin/midi, formats longs >= 20 min soir, Africa/Bamako)
    const durationFilter: Prisma.IntFilter = {};
    if (moment.minDurationSeconds !== null) durationFilter.gte = moment.minDurationSeconds;
    if (moment.maxDurationSeconds !== null) durationFilter.lt = moment.maxDurationSeconds;

    const momentCandidates = await prisma.episode.findMany({
      where: this.visible({ AND: [exclusions, { durationSeconds: durationFilter }] }),
      select: candidateSelect,
      orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
      take: Math.min(60, limit * 4),
    });

    const queryTopicsLower = new Set(topics.map(t => t.toLowerCase()));
    const rankedMoment = momentCandidates
      .map(candidate => ({
        candidate,
        score: this.scoreCandidate(candidate, null, queryTopicsLower, now.getTime()),
      }))
      .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));

    const variedMoment = applyControlledTopShuffle(rankedMoment, rng, { topK: 20, maxJitter: 3.0 });
    const momentItems = diversifyCandidates(variedMoment.map(r => r.candidate), limit, 2);
    if (momentItems.length > 0) {
      shelves.push({
        id: `by-moment-${moment.slot.toLowerCase()}`,
        type: "BY_MOMENT",
        title: moment.title,
        subtitle: moment.subtitle,
        moment,
        items: momentItems,
      });
    }

    // 4. Rangée thématique occasionnelle ("Ambiance [Catégorie]" ou "Découvertes du jour")
    const thematicRoll = rng();
    if (thematicRoll < 0.75) {
      let addedThematic = false;
      if (thematicRoll < 0.4) {
        const categories = await Promise.resolve()
          .then(() =>
            prisma.category.findMany({
              where: {
                isActive: true,
                podcasts: { some: { podcast: { status: "PUBLISHED" } } },
              },
              select: { id: true, name: true, slug: true },
              orderBy: { name: "asc" },
              take: 20,
            }),
          )
          .catch(() => [] as Array<{ id: string; name: string; slug: string }>);

        if (categories.length > 0) {
          const pickedCategory = categories[Math.floor(rng() * categories.length)];
          const catCandidates = await prisma.episode.findMany({
            where: this.visible({
              AND: [exclusions, { podcast: { categories: { some: { categoryId: pickedCategory.id } } } }],
            }),
            select: candidateSelect,
            orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
            take: Math.min(48, limit * 4),
          });
          const rankedCat = catCandidates
            .map(candidate => ({
              candidate,
              score: this.scoreCandidate(candidate, null, queryTopicsLower, now.getTime()),
            }))
            .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));
          const variedCat = applyControlledTopShuffle(rankedCat, rng, { topK: 20, maxJitter: 3.0 });
          const catItems = diversifyCandidates(variedCat.map(r => r.candidate), limit, 2);
          if (catItems.length > 0) {
            shelves.push({
              id: `category-mood-${pickedCategory.slug}`,
              type: "CATEGORY_MOOD",
              title: `Ambiance ${pickedCategory.name}`,
              subtitle: `Une sélection d'épisodes autour de ${pickedCategory.name}`,
              category: pickedCategory,
              items: catItems,
            });
            addedThematic = true;
          }
        }
      }

      if (!addedThematic) {
        const anchorIds = anchorPool.map(p => p.id);
        const discoveryCandidates = await prisma.episode.findMany({
          where: this.visible({
            AND: [exclusions, ...(anchorIds.length ? [{ podcastId: { notIn: anchorIds } }] : [])],
          }),
          select: candidateSelect,
          orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
          take: Math.min(48, limit * 4),
        });
        const rankedDisc = discoveryCandidates
          .map(candidate => ({
            candidate,
            score: 2.0 * recencyDecay(candidate.publishedAt, 30, now.getTime()),
          }))
          .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));
        const variedDisc = applyControlledTopShuffle(rankedDisc, rng, { topK: 20, maxJitter: 3.5 });
        const discItems = diversifyCandidates(variedDisc.map(r => r.candidate), limit, 1);
        if (discItems.length > 0) {
          shelves.push({
            id: "daily-discoveries",
            type: "DAILY_DISCOVERIES",
            title: "Découvertes du jour",
            subtitle: "De nouvelles voix et pépites à explorer aujourd'hui",
            items: discItems,
          });
        }
      }
    }

    // Rotation déterministe de l'ordre des rangées selon le seed de visite
    const rotatedShelves = shelves.length > 1 ? seededShuffle(shelves, rng) : shelves;

    return {
      timezone: "Africa/Bamako",
      timeSlot: moment.slot,
      hour: moment.hour,
      seed: resolvedSeed,
      shelves: rotatedShelves,
    };
  }

  /**
   * GET /api/recommendations/up-next/:episodeId & /api/v1/recommendations/up-next/:episodeId
   * Enchaînement automatique « À suivre » :
   * 1. Suite de la même émission non écoutée
   * 2. Épisode le plus proche par thème/catégorie/langue non écouté
   * 3. Fallback tendances non écoutées
   */
  static async upNext(
    episodeId: string,
    options: { userId?: string; recentEpisodeIds?: string[]; limit?: number } = {},
  ) {
    const { userId, recentEpisodeIds = [], limit = 5 } = options;

    const current = await prisma.episode.findUnique({
      where: { id: episodeId },
      select: {
        id: true,
        podcastId: true,
        seasonId: true,
        episodeNumber: true,
        publishedAt: true,
        languageCode: true,
        topics: { select: { topicId: true } },
        podcast: {
          select: {
            id: true,
            name: true,
            primaryLanguageCode: true,
            topics: { select: { topicId: true } },
            categories: { select: { categoryId: true } },
          },
        },
      },
    });

    if (!current) {
      const err: any = new Error("Épisode introuvable");
      err.status = 404;
      err.code = "NOT_FOUND";
      throw err;
    }

    const excludeIds = [...new Set([episodeId, ...recentEpisodeIds])];
    const exclusions = this.buildExclusions(userId, excludeIds);

    const queue: Array<RecommendationCard & { reason: string }> = [];
    const seen = new Set<string>([episodeId]);
    let strategy: "same_podcast" | "similar_content" | "trending" | "none" = "none";

    // 1. Suite de la même émission
    const sameShowCandidates = await prisma.episode.findMany({
      where: this.visible({ AND: [exclusions, { podcastId: current.podcastId }] }),
      select: candidateSelect,
      orderBy: [{ episodeNumber: "asc" }, { publishedAt: "asc" }, { id: "asc" }],
      take: 30,
    });

    if (sameShowCandidates.length > 0) {
      const currentNum = current.episodeNumber;
      const currentPubMs = current.publishedAt ? new Date(current.publishedAt).getTime() : 0;

      // Prioriser l'épisode suivant chronologiquement / par numéro, sinon le plus récent non écouté
      const nextInOrder = sameShowCandidates
        .filter(ep => {
          if (currentNum !== null && ep.episodeNumber !== null) {
            return ep.episodeNumber > currentNum;
          }
          const pubMs = ep.publishedAt ? new Date(ep.publishedAt).getTime() : 0;
          return currentPubMs > 0 && pubMs > currentPubMs;
        })
        .sort((a, b) => {
          if (a.episodeNumber !== null && b.episodeNumber !== null && a.episodeNumber !== b.episodeNumber) {
            return a.episodeNumber - b.episodeNumber;
          }
          const aMs = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
          const bMs = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
          return aMs - bMs;
        });

      const restOfShow = sameShowCandidates
        .filter(ep => !nextInOrder.some(n => n.id === ep.id))
        .sort((a, b) => {
          const aMs = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
          const bMs = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
          return bMs - aMs;
        });

      for (const ep of [...nextInOrder, ...restOfShow]) {
        if (queue.length >= limit) break;
        if (!seen.has(ep.id)) {
          seen.add(ep.id);
          queue.push({ ...toCard(ep), reason: "Suite de l'émission" });
          if (strategy === "none") strategy = "same_podcast";
        }
      }
    }

    // 2. Épisodes les plus proches (autres émissions, mêmes thèmes/catégories/langue)
    if (queue.length < limit) {
      const topicIds = [
        ...new Set([
          ...current.topics.map(t => t.topicId),
          ...(current.podcast?.topics ?? []).map(t => t.topicId),
        ]),
      ];
      const categoryIds = (current.podcast?.categories ?? []).map(c => c.categoryId);
      const langCode = current.languageCode || current.podcast?.primaryLanguageCode;

      const similarClauses: Prisma.EpisodeWhereInput[] = [];
      if (topicIds.length) {
        similarClauses.push({ topics: { some: { topicId: { in: topicIds } } } });
        similarClauses.push({ podcast: { topics: { some: { topicId: { in: topicIds } } } } });
      }
      if (categoryIds.length) {
        similarClauses.push({ podcast: { categories: { some: { categoryId: { in: categoryIds } } } } });
      }
      if (langCode) {
        similarClauses.push({ OR: [{ languageCode: langCode }, { podcast: { primaryLanguageCode: langCode } }] });
      }

      if (similarClauses.length > 0) {
        const similarCandidates = await prisma.episode.findMany({
          where: this.visible({
            AND: [
              exclusions,
              { id: { notIn: [...seen] } },
              { podcastId: { not: current.podcastId } },
              { OR: similarClauses },
            ],
          }),
          select: candidateSelect,
          orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
          take: 40,
        });

        const topicSet = new Set(topicIds);
        const catSet = new Set(categoryIds);

        const scoredSimilar = similarCandidates
          .map(candidate => {
            let score = 0;
            const candTopics = new Set([
              ...(candidate.topics ?? []).map(t => t.topic.id),
              ...(candidate.podcast?.topics ?? []).map(t => t.topic.id),
            ]);
            for (const tid of candTopics) {
              if (topicSet.has(tid)) score += 5.0;
            }
            for (const c of candidate.podcast?.categories ?? []) {
              if (catSet.has(c.categoryId)) score += 3.0;
            }
            const candLang = candidate.languageCode || candidate.podcast?.primaryLanguageCode;
            if (langCode && candLang === langCode) score += 2.0;
            score += 2.0 * recencyDecay(candidate.publishedAt, 30);
            return { candidate, score };
          })
          .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));

        for (const { candidate } of scoredSimilar) {
          if (queue.length >= limit) break;
          if (!seen.has(candidate.id)) {
            seen.add(candidate.id);
            queue.push({ ...toCard(candidate), reason: "Dans le même esprit" });
            if (strategy === "none") strategy = "similar_content";
          }
        }
      }
    }

    // 3. Fallback tendances
    if (queue.length < limit) {
      const fallback = await this.trending(limit - queue.length, {
        AND: [exclusions, { id: { notIn: [...seen] } }],
      });
      for (const card of fallback.items) {
        if (queue.length >= limit) break;
        if (!seen.has(card.id)) {
          seen.add(card.id);
          queue.push({ ...card, reason: "À découvrir" });
          if (strategy === "none") strategy = "trending";
        }
      }
    }

    return {
      episodeId,
      nextEpisode: queue[0] ?? null,
      strategy,
      queue,
    };
  }
}
