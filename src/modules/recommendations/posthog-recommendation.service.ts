import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { PosthogAnalyticsService } from "../../services/posthog-analytics.service.js";

// Explicit card projection: never return storage keys, internal notes or premium media URLs.
const cardSelect = {
  id: true, title: true, slug: true, summary: true, cover: true, durationSeconds: true,
  publishedAt: true, episodeType: true, isPremium: true, podcastId: true,
  podcast: { select: { id: true, name: true, slug: true, cover: true, isPremium: true } },
  topics: { select: { topic: { select: { id: true, name: true, slug: true } } } },
} satisfies Prisma.EpisodeSelect;
type Card = Prisma.EpisodeGetPayload<{ select: typeof cardSelect }>;

export class PosthogRecommendationService {
  static normalizeLimit(value: unknown) {
    return typeof value === "string" && /^\d+$/.test(value) ? Math.max(1, Math.min(50, Number(value))) : 12;
  }

  static parseList(value: unknown, max = 100) {
    return typeof value === "string" ? [...new Set(value.split(",").map(item => item.trim()).filter(item => item.length > 0 && item.length <= 128))].slice(0, max) : [];
  }

  private static visible(extra: Prisma.EpisodeWhereInput = {}): Prisma.EpisodeWhereInput {
    return { AND: [
      { status: "PUBLISHED", podcast: { status: "PUBLISHED" },
        OR: [{ publishedAt: null }, { publishedAt: { lte: new Date() } }] },
      extra,
    ] };
  }

  static async trending(limit = 12, exclusions: Prisma.EpisodeWhereInput = {}) {
    const trends = await PosthogAnalyticsService.trending();
    const items: Card[] = [];
    const seen = new Set<string>();
    const add = (cards: Card[]) => {
      for (const card of cards) if (!seen.has(card.id) && items.length < limit) {
        seen.add(card.id); items.push(card);
      }
    };
    if (limit > 0 && trends.episodes.length) {
      const cards = await prisma.episode.findMany({
        where: this.visible({ AND: [exclusions, { id: { in: trends.episodes.map(row => row.episodeId) } }] }), select: cardSelect,
      });
      const byId = new Map(cards.map(card => [card.id, card]));
      add(trends.episodes.flatMap(row => byId.has(row.episodeId) ? [byId.get(row.episodeId)!] : []));
    }
    const posthogCount = items.length;
    if (items.length < limit) {
      const popular = await prisma.episodeDailyStats.groupBy({
        by: ["episodeId"],
        where: { date: { gte: new Date(Date.now() - 7 * 86_400_000) }, plays: { gt: 0 },
          episode: this.visible({ AND: [exclusions, { id: { notIn: [...seen] } }] }) },
        _sum: { plays: true }, orderBy: [{ _sum: { plays: "desc" } }, { episodeId: "asc" }], take: limit - items.length,
      });
      if (popular.length) {
        const cards = await prisma.episode.findMany({ where: this.visible({ AND: [exclusions, { id: { in: popular.map(row => row.episodeId) } }] }), select: cardSelect });
        const byId = new Map(cards.map(card => [card.id, card]));
        add(popular.flatMap(row => byId.has(row.episodeId) ? [byId.get(row.episodeId)!] : []));
      }
    }
    if (items.length < limit) add(await prisma.episode.findMany({
      where: this.visible({ AND: [exclusions, { id: { notIn: [...seen] } }] }),
      select: cardSelect, orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }], take: limit - items.length,
    }));
    return { configured: trends.configured, source: posthogCount === 0 ? "database" : posthogCount === items.length ? "posthog" : "mixed", periodDays: 7, limit, items };
  }

  static async forYou(options: { topics: string[]; recentEpisodeIds: string[]; limit: number; userId?: string }) {
    const { userId, topics, recentEpisodeIds, limit } = options;
    const profile = userId ? await prisma.userRecommendationProfile.findUnique({ where: { userId }, select: { personalizationActive: true } }) : null;
    const personalize = !!userId && profile?.personalizationActive !== false;
    const exclusions: Prisma.EpisodeWhereInput = {
      id: { notIn: recentEpisodeIds },
      ...(userId ? {
        histories: { none: { userId } }, listeningSessions: { none: { userId } },
        contentFeedback: { none: { userId, action: { in: ["NOT_INTERESTED", "EXCLUDE_FROM_PROFILE"] } } },
        podcast: { contentFeedback: { none: { userId, action: "HIDE_PODCAST" } } },
      } : {}),
    };
    const topicFilter: Prisma.TopicWhereInput = {
      OR: [{ id: { in: topics } }, { slug: { in: topics } },
        ...topics.map(topic => ({ name: { equals: topic, mode: "insensitive" as const } }))],
    };
    const topicMatch: Prisma.EpisodeWhereInput = {
      OR: [{ topics: { some: { topic: topicFilter } } }, { podcast: { topics: { some: { topic: topicFilter } } } }],
    };
    const followedMatch: Prisma.EpisodeWhereInput = { podcast: { followers: { some: { userId } } } };
    const branches: Prisma.EpisodeWhereInput[] = [];
    if (topics.length && personalize) branches.push({ AND: [topicMatch, followedMatch] });
    if (topics.length) branches.push(topicMatch);
    if (personalize) branches.push(followedMatch);
    const items: Card[] = [];
    const seen = new Set<string>();
    // Small quotas keep both explicit interests and followed podcasts represented.
    for (let index = 0; index < branches.length && items.length < limit; index++) {
      const take = Math.min(limit - items.length, Math.max(1, Math.ceil(limit / branches.length)));
      const cards = await prisma.episode.findMany({
        where: this.visible({ AND: [exclusions, branches[index], { id: { notIn: [...seen] } }] }),
        select: cardSelect, orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }], take,
      });
      for (const card of cards) if (!seen.has(card.id)) { seen.add(card.id); items.push(card); }
    }
    const personalizedCount = items.length;
    const trends = await this.trending(limit - items.length, { AND: [exclusions, { id: { notIn: [...seen] } }] });
    items.push(...trends.items);
    return { configured: trends.configured, source: personalizedCount ? "personalized" : trends.source,
      limit, topics, items };
  }
}
