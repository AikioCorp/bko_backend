import { prisma } from "../../config/prisma.js";
import { formatEpisodeWithMediaFlags } from "../../utils/episode.js";
import { attachSourceInfo } from "../catalog/podcast-source-info.js";
import { buildPodcastLanguageWhere, formatEpisodeLanguages, formatPodcastLanguages } from "../../utils/language.js";

export class PodcastService {
  static async getPodcasts(params: {
    countryId?: string;
    languageCode?: string;
    categorySlug?: string;
    topicSlug?: string;
    search?: string;
    limit?: number;
    cursor?: string;
    offset?: number;
    sort?: "recent" | "oldest" | "popular";
    hasEpisodes?: boolean;
    hasContent?: boolean;
  }) {
    const { countryId, languageCode, categorySlug, topicSlug, search, limit = 20, cursor, offset, sort = "recent", hasEpisodes, hasContent } = params;

    // Filtre strict : Uniquement podcasts PUBLIÉS pour la vue publique
    const where: any = {
      status: "PUBLISHED",
    };

    if (hasEpisodes || hasContent) {
      where.episodes = {
        some: {
          status: "PUBLISHED",
        },
      };
    }

    if (countryId) {
      where.countryId = countryId;
    }

    const langWhere = buildPodcastLanguageWhere(languageCode);
    if (langWhere) {
      where.OR = langWhere.OR;
    }

    if (categorySlug) {
      where.categories = {
        some: {
          category: {
            slug: categorySlug,
          },
        },
      };
    }

    if (topicSlug) {
      where.topics = {
        some: {
          topic: {
            slug: topicSlug,
          },
        },
      };
    }

    if (search && search.trim()) {
      const q = search.trim();
      const searchConditions = [
        { name: { contains: q, mode: "insensitive" } },
        { description: { contains: q, mode: "insensitive" } },
        { alternateTitles: { some: { title: { contains: q, mode: "insensitive" } } } },
      ];
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: searchConditions }];
        delete where.OR;
      } else {
        where.OR = searchConditions;
      }
    }

    let orderBy: any = { createdAt: "desc" };
    if (sort === "oldest") {
      orderBy = { createdAt: "asc" };
    } else if (sort === "popular") {
      orderBy = { followers: { _count: "desc" } };
    }

    const [total, podcasts] = await Promise.all([
      prisma.podcast.count({ where }),
      prisma.podcast.findMany({
        where,
        take: limit + 1, // Prendre +1 pour savoir s'il reste d'autres éléments (hasMore)
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : offset ? { skip: offset } : {}),
        orderBy,
        include: {
          country: true,
          primaryLanguage: true,
          secondaryLanguages: {
            include: {
              language: true,
            },
          },
          categories: {
            include: {
              category: true,
            },
          },
          topics: {
            include: {
              topic: true,
            },
          },
          permanentPersons: {
            include: {
              person: true,
            },
          },
          episodes: {
            where: { status: "PUBLISHED" },
            orderBy: { publishedAt: "desc" },
            take: 1,
            include: {
              language: true,
              secondaryLanguages: { include: { language: true } },
              mediaSources: true,
            },
          },
          _count: {
            select: { episodes: true, followers: true },
          },
        },
      }),
    ]);

    let hasMore = false;
    let nextCursor: string | null = null;

    if (podcasts.length > limit) {
      hasMore = true;
      podcasts.pop();
      nextCursor = podcasts[podcasts.length - 1]?.id || null;
    }

    const formattedPodcasts = podcasts.map((p) =>
      formatPodcastLanguages({
        ...p,
        episodes: (p.episodes || []).map((ep) => formatEpisodeLanguages(formatEpisodeWithMediaFlags(ep))),
      })
    );

    const decorated = await attachSourceInfo(formattedPodcasts);

    return {
      data: decorated,
      pagination: {
        total,
        nextCursor,
        hasMore,
        limit,
        offset: offset || 0,
      },
    };
  }

  static async getPodcastBySlug(slug: string, episodeLimit?: number, episodeOffset = 0,
    episodeSort: "recent" | "oldest" = "recent", episodeType?: "AUDIO" | "VIDEO") {
    const episodeWhere = {
      status: "PUBLISHED" as const,
      ...(episodeType ? { mediaSources: { some: { type: episodeType } } } : {}),
    };
    const direction = episodeSort === "oldest" ? "asc" as const : "desc" as const;
    const podcast = await prisma.podcast.findUnique({
      where: { slug },
      include: {
        country: true,
        primaryLanguage: true,
        secondaryLanguages: {
          include: {
            language: true,
          },
        },
        alternateTitles: true,
        organization: true,
        categories: {
          include: {
            category: true,
          },
        },
        topics: {
          include: {
            topic: true,
          },
        },
        seasons: {
          orderBy: { number: "asc" },
        },
        externalSources: true,
        permanentPersons: {
          include: {
            person: true,
          },
        },
        episodes: {
          where: episodeWhere,
          orderBy: [{ publishedAt: direction }, { id: direction }],
          ...(episodeLimit ? { take: episodeLimit + 1, skip: episodeOffset } : {}),
          include: {
            language: true,
            secondaryLanguages: { include: { language: true } },
            mediaSources: true,
            people: {
              include: {
                person: true,
              },
            },
          },
        },
        _count: {
          select: { episodes: { where: episodeWhere }, followers: true },
        },
      },
    });

    // Visible publiquement seulement s'il est publié ou non répertorié (accessible par son lien).
    if (!podcast || (podcast.status !== "PUBLISHED" && podcast.status !== "UNLISTED")) return null;

    const similarPodcasts = await this.getSimilarPodcasts(podcast.id);

    const [withInfo] = await attachSourceInfo([podcast]);

    return formatPodcastLanguages({
      ...withInfo,
      episodes: (episodeLimit ? podcast.episodes.slice(0, episodeLimit) : podcast.episodes).map((ep) =>
        formatEpisodeLanguages(formatEpisodeWithMediaFlags(ep))
      ),
      ...(episodeLimit ? { episodesPage: { hasMore: podcast.episodes.length > episodeLimit, nextOffset: episodeOffset + Math.min(episodeLimit, podcast.episodes.length) } } : {}),
      similarPodcasts,
    });
  }

  /**
   * Propose des émissions similaires basées sur les catégories communes, la langue ou la popularité.
   */
  static async getSimilarPodcasts(podcastId: string, limit = 8) {
    const target = await prisma.podcast.findUnique({
      where: { id: podcastId },
      select: {
        id: true,
        primaryLanguageCode: true,
        countryId: true,
        categories: { select: { categoryId: true } },
      },
    });

    if (!target) return [];

    const categoryIds = target.categories.map((c) => c.categoryId);

    // 1. Chercher des podcasts de la même catégorie
    let similar = await prisma.podcast.findMany({
      where: {
        id: { not: target.id },
        status: "PUBLISHED",
        ...(categoryIds.length > 0 ? { categories: { some: { categoryId: { in: categoryIds } } } } : {}),
      },
      take: limit,
      orderBy: [{ followers: { _count: "desc" } }, { qualityScore: "desc" }, { createdAt: "desc" }],
      include: {
        country: true,
        primaryLanguage: true,
        secondaryLanguages: { include: { language: true } },
        categories: { include: { category: true } },
        _count: { select: { episodes: { where: { status: "PUBLISHED" } }, followers: true } },
      },
    });

    // 2. Fallback si pas assez de podcasts dans la même catégorie : compléter avec des podcasts populaires
    if (similar.length < limit) {
      const existingIds = new Set([target.id, ...similar.map((s) => s.id)]);
      const fallback = await prisma.podcast.findMany({
        where: {
          id: { notIn: Array.from(existingIds) },
          status: "PUBLISHED",
          ...(target.countryId ? { countryId: target.countryId } : {}),
        },
        take: limit - similar.length,
        orderBy: [{ followers: { _count: "desc" } }, { qualityScore: "desc" }],
        include: {
          country: true,
          primaryLanguage: true,
          secondaryLanguages: { include: { language: true } },
          categories: { include: { category: true } },
          _count: { select: { episodes: { where: { status: "PUBLISHED" } }, followers: true } },
        },
      });
      similar = [...similar, ...fallback];
    }

    return similar.map((p) => formatPodcastLanguages(p));
  }
}
