import { prisma } from "../../config/prisma.js";
import { formatPodcastLanguages } from "../../utils/language.js";

export class ReferentialService {
  static async getCategories(hasContentOnly = false) {
    return prisma.category.findMany({
      where: hasContentOnly
        ? {
            podcasts: {
              some: {
                podcast: {
                  status: "PUBLISHED",
                  episodes: { some: { status: "PUBLISHED" } },
                },
              },
            },
          }
        : undefined,
      include: { _count: { select: { podcasts: true } } },
    });
  }

  static async getCategoryBySlug(slug: string) {
    return prisma.category.findUnique({
      where: { slug },
      include: {
        podcasts: {
          where: { podcast: { status: "PUBLISHED" } },
          include: {
            podcast: {
              include: {
                country: true,
                primaryLanguage: true,
                _count: { select: { episodes: true, followers: true } },
              },
            },
          },
        },
      },
    });
  }

  static async getTopics(hasContentOnly = false) {
    return prisma.topic.findMany({
      where: hasContentOnly
        ? {
            OR: [
              {
                podcasts: {
                  some: {
                    podcast: {
                      status: "PUBLISHED",
                      episodes: { some: { status: "PUBLISHED" } },
                    },
                  },
                },
              },
              {
                episodes: {
                  some: {
                    episode: {
                      status: "PUBLISHED",
                    },
                  },
                },
              },
            ],
          }
        : undefined,
      include: {
        aliases: true,
        _count: { select: { podcasts: true, episodes: true } },
      },
    });
  }

  static async getTopicBySlug(slug: string) {
    return prisma.topic.findUnique({
      where: { slug },
      include: {
        aliases: true,
        podcasts: {
          where: { podcast: { status: "PUBLISHED" } },
          include: {
            podcast: {
              include: {
                country: true,
                primaryLanguage: true,
              },
            },
          },
        },
        episodes: {
          where: { episode: { status: "PUBLISHED", podcast: { status: "PUBLISHED" } } },
          include: {
            episode: {
              include: {
                podcast: { include: { country: true } },
                mediaSources: true,
              },
            },
          },
        },
      },
    });
  }

  static async getCountries() {
    return prisma.country.findMany({
      orderBy: { id: "asc" },
      include: { _count: { select: { podcasts: true } } },
    });
  }

  static async getCountryByCode(code: string) {
    return prisma.country.findUnique({
      where: { code: code.toUpperCase() },
      include: {
        podcasts: {
          where: { status: "PUBLISHED" },
          include: {
            primaryLanguage: true,
            categories: { include: { category: true } },
          },
        },
        persons: true,
      },
    });
  }

  static async getLanguages(hasContentOnly = false) {
    return prisma.language.findMany({
      where: hasContentOnly
        ? {
            OR: [
              {
                primaryPodcasts: {
                  some: {
                    status: "PUBLISHED",
                    episodes: { some: { status: "PUBLISHED" } },
                  },
                },
              },
              {
                secondaryPodcasts: {
                  some: {
                    podcast: {
                      status: "PUBLISHED",
                      episodes: { some: { status: "PUBLISHED" } },
                    },
                  },
                },
              },
              {
                episodes: {
                  some: {
                    status: "PUBLISHED",
                    podcast: { status: "PUBLISHED" },
                  },
                },
              },
              {
                secondaryEpisodes: {
                  some: {
                    episode: {
                      status: "PUBLISHED",
                      podcast: { status: "PUBLISHED" },
                    },
                  },
                },
              },
            ],
          }
        : undefined,
      include: {
        _count: {
          select: {
            primaryPodcasts: true,
            secondaryPodcasts: true,
            episodes: true,
            secondaryEpisodes: true,
          },
        },
      },
    });
  }

  static async getLanguageByCode(code: string) {
    const lang = await prisma.language.findUnique({
      where: { code },
      include: {
        primaryPodcasts: {
          where: { status: "PUBLISHED" },
          include: {
            country: true,
            primaryLanguage: true,
            secondaryLanguages: { include: { language: true } },
            categories: { include: { category: true } },
          },
        },
        secondaryPodcasts: {
          where: { podcast: { status: "PUBLISHED" } },
          include: {
            podcast: {
              include: {
                country: true,
                primaryLanguage: true,
                secondaryLanguages: { include: { language: true } },
                categories: { include: { category: true } },
              },
            },
          },
        },
      },
    });
    if (!lang) return null;

    const seen = new Set<string>();
    const allPodcasts: any[] = [];
    for (const p of lang.primaryPodcasts) {
      seen.add(p.id);
      allPodcasts.push(formatPodcastLanguages(p));
    }
    for (const sp of lang.secondaryPodcasts) {
      if (sp.podcast && !seen.has(sp.podcast.id)) {
        seen.add(sp.podcast.id);
        allPodcasts.push(formatPodcastLanguages(sp.podcast));
      }
    }

    return {
      ...lang,
      primaryPodcasts: lang.primaryPodcasts.map((p) => formatPodcastLanguages(p)),
      podcasts: allPodcasts,
    };
  }
}
