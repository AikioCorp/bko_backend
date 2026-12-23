import { requireCountryId } from "../../utils/country.js";
import { prisma } from "../../config/prisma.js";
import { slugify } from "../creator/creator-profile.service.js";
import { MediaResolverService } from "../creator/media-resolver.service.js";
import { AuditService } from "../../services/audit.service.js";
import { PodcastOwnershipStatus, CreationSource, PodcastStatus, MediaSourceType } from "@prisma/client";
import { AdminEpisodeService } from "./admin-episode.service.js";
import { attachSourceInfo, sourceWhere } from "../catalog/podcast-source-info.js";
import {
  buildEpisodeLanguageWhere,
  buildPodcastLanguageWhere,
  formatEpisodeLanguages,
  formatPodcastLanguages,
  resolveLanguageMutation,
} from "../../utils/language.js";

export class AdminCatalogService {
  static async getCatalog(filters: {
    countryId?: string;
    languageCode?: string;
    categoryId?: string;
    status?: PodcastStatus;
    ownershipStatus?: PodcastOwnershipStatus;
    creationSource?: CreationSource;
    source?: string;
    sort?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filters.page || 1);
    const limit = Math.min(200, Math.max(1, filters.limit || 20));
    const skip = (page - 1) * limit;

    const buildWhere = (omit: { status?: boolean; source?: boolean } = {}) => {
      const where: any = {};
      const andConditions: any[] = [];
      if (filters.countryId) where.countryId = filters.countryId;
      const langWhere = buildPodcastLanguageWhere(filters.languageCode);
      if (langWhere) andConditions.push(langWhere);
      if (filters.status && !omit.status) where.status = filters.status;
      if (filters.ownershipStatus) where.ownershipStatus = filters.ownershipStatus;
      if (filters.creationSource) where.creationSource = filters.creationSource;
      if (filters.categoryId) {
        where.categories = { some: { categoryId: filters.categoryId } };
      }
      if (!omit.source) {
        const sw = sourceWhere(filters.source);
        if (sw) andConditions.push(sw);
      }
      if (filters.search) {
        const cleanSearch = filters.search.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const slugSearch = cleanSearch.toLowerCase().replace(/['’\s]+/g, "-");
        andConditions.push({
          OR: [
            { name: { contains: filters.search, mode: "insensitive" } },
            { name: { contains: cleanSearch, mode: "insensitive" } },
            { slug: { contains: slugSearch, mode: "insensitive" } },
            { slug: { contains: cleanSearch.replace(/[^a-zA-Z0-9]/g, ""), mode: "insensitive" } },
            { description: { contains: filters.search, mode: "insensitive" } },
            { youtubeChannel: { channelTitle: { contains: filters.search, mode: "insensitive" } } },
          ],
        });
      }
      if (andConditions.length > 0) where.AND = andConditions;
      return where;
    };

    const where = buildWhere();
    let orderBy: any = { createdAt: "desc" };
    switch (filters.sort) {
      case "oldest": orderBy = { createdAt: "asc" }; break;
      case "name": orderBy = { name: "asc" }; break;
      case "episodes": orderBy = { episodes: { _count: "desc" } }; break;
      case "clips": orderBy = { clips: { _count: "desc" } }; break;
      case "followers": orderBy = { followers: { _count: "desc" } }; break;
      case "updated": orderBy = { updatedAt: "desc" }; break;
    }

    const whereNoStatus = buildWhere({ status: true });
    const whereNoSource = buildWhere({ source: true });

    const [items, total, byStatusRows, rssOnly, ytOnly, both, manual, all] = await Promise.all([
      prisma.podcast.findMany({
        where,
        skip,
        take: limit,
        orderBy: [orderBy, { id: "asc" }],
        include: {
          country: true,
          primaryLanguage: true,
          secondaryLanguages: { include: { language: true } },
          categories: { include: { category: true } },
          rssFeed: true,
          youtubeChannel: { select: { channelId: true, channelTitle: true, channelHandle: true, syncStatus: true, lastSyncAt: true, errorMessage: true } },
          _count: { select: { episodes: true, clips: true, followers: true } },
        },
      }),
      prisma.podcast.count({ where }),
      // Compteurs par statut sur TOUTE la base (filtres hors statut), jamais sur la page courante.
      prisma.podcast.groupBy({ by: ["status"], where: whereNoStatus, _count: { _all: true } }),
      prisma.podcast.count({ where: { AND: [whereNoSource, sourceWhere("rss")!] } }),
      prisma.podcast.count({ where: { AND: [whereNoSource, sourceWhere("youtube")!] } }),
      prisma.podcast.count({ where: { AND: [whereNoSource, sourceWhere("both")!] } }),
      prisma.podcast.count({ where: { AND: [whereNoSource, sourceWhere("manual")!] } }),
      prisma.podcast.count(),
    ]);

    const byStatus: Record<string, number> = {};
    for (const st of ["DRAFT", "PENDING_REVIEW", "PUBLISHED", "UNLISTED", "ARCHIVED", "SUSPENDED"]) byStatus[st] = 0;
    for (const row of byStatusRows) byStatus[row.status] = row._count._all;

    const decorated = await attachSourceInfo(items.map((item) => formatPodcastLanguages(item)));

    return {
      items: decorated,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      counts: {
        all,
        total,
        byStatus,
        published: byStatus.PUBLISHED,
        bySource: { rss: rssOnly, youtube: ytOnly, both, manual },
        ALL: all,
        PUBLISHED: byStatus.PUBLISHED ?? 0,
        DRAFT: byStatus.DRAFT ?? 0,
        PENDING: byStatus.PENDING_REVIEW ?? 0,
        SUSPENDED: byStatus.SUSPENDED ?? 0,
        ARCHIVED: byStatus.ARCHIVED ?? 0,
      },
      sourceCounts: { RSS: rssOnly, YOUTUBE: ytOnly, BOTH: both, MANUAL: manual },
    };
  }

  static async getPodcastById(idOrSlug: string) {
    const podcast = await prisma.podcast.findFirst({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      include: {
        country: true,
        organization: true,
        primaryLanguage: true,
        secondaryLanguages: { include: { language: true } },
        categories: { include: { category: true } },
        rssFeed: true,
        permanentPersons: { include: { person: true } },
        _count: { select: { episodes: true, followers: true, claims: true } },
      },
    });
    return podcast ? formatPodcastLanguages(podcast) : null;
  }

  static async getEpisodeById(idOrSlug: string) {
    const episode = await prisma.episode.findFirst({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      include: {
        podcast: {
          select: {
            id: true,
            name: true,
            slug: true,
            cover: true,
            primaryLanguageCode: true,
            primaryLanguage: true,
            secondaryLanguages: { include: { language: true } },
          },
        },
        language: true,
        secondaryLanguages: { include: { language: true } },
        mediaSources: true,
        transcripts: true,
        chapters: { orderBy: { startTimeMs: "asc" } },
      },
    });
    return episode ? formatEpisodeLanguages(episode) : null;
  }

  static async createAdminEpisode(adminId: string, idOrSlug: string, data: any) {
    const podcast = await prisma.podcast.findFirst({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      include: { secondaryLanguages: true },
    });
    if (!podcast) throw new Error("Podcast introuvable");
    const slug = (data.title || "episode").toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Math.random().toString(36).substr(2, 5);

    const langMutation = await resolveLanguageMutation(data, {
      allowNullPrimary: true,
    });
    const resolvedPrimaryLang = langMutation ? langMutation.primaryCode : podcast.primaryLanguageCode;
    const resolvedSecondaryLangs = langMutation
      ? (langMutation.secondaryCodes ?? [])
      : podcast.secondaryLanguages.map((l) => l.languageCode).filter((c) => c !== resolvedPrimaryLang);

    let mediaSourceData = undefined;
    if (data.url) {
      try {
        const resolved = MediaResolverService.resolveUrl(data.url);
        mediaSourceData = {
          create: [{
            type: resolved.type,
            sourceType: MediaSourceType.EXTERNAL,
            provider: resolved.provider,
            playbackMode: resolved.playbackMode,
            externalUrl: resolved.externalUrl,
            embedUrl: resolved.embedUrl,
            externalId: resolved.externalId,
            isPrimaryVideo: resolved.type === "VIDEO",
            isPrimaryAudio: resolved.type === "AUDIO",
          }],
        };
      } catch (e) {
        // Ignorer si URL invalide
      }
    }

    const created = await prisma.episode.create({
      data: {
        podcastId: podcast.id,
        title: data.title,
        slug,
        description: data.description || "",
        status: data.status || "DRAFT",
        creationSource: "ADMIN",
        languageCode: resolvedPrimaryLang,
        ...(resolvedSecondaryLangs.length > 0
          ? { secondaryLanguages: { create: resolvedSecondaryLangs.map((languageCode) => ({ languageCode })) } }
          : {}),
        ...(mediaSourceData ? { mediaSources: mediaSourceData } : {}),
      },
      include: {
        language: true,
        secondaryLanguages: { include: { language: true } },
      },
    });
    return formatEpisodeLanguages(created);
  }

  static async listAllEpisodes(
    skip = 0,
    take = 50,
    search = "",
    status = "",
    sortBy = "newest",
    podcastId = "",
    languageCode = ""
  ) {
    const cleanSearch = search ? search.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : "";
    const slugSearch = cleanSearch.toLowerCase().replace(/['’\s]+/g, "-");

    const where: any = {};
    const andConditions: any[] = [];

    if (search && search.trim()) {
      andConditions.push({
        OR: [
          { title: { contains: search.trim(), mode: "insensitive" as const } },
          { slug: { contains: slugSearch, mode: "insensitive" as const } },
          { podcast: { name: { contains: search.trim(), mode: "insensitive" as const } } },
          { podcast: { slug: { contains: slugSearch, mode: "insensitive" as const } } },
        ],
      });
    }

    const langWhere = buildEpisodeLanguageWhere(languageCode);
    if (langWhere) andConditions.push(langWhere);
    if (andConditions.length > 0) where.AND = andConditions;

    if (status && status.trim()) {
      where.status = status.trim();
    }

    if (podcastId && podcastId.trim()) {
      where.podcastId = podcastId.trim();
    }

    let orderBy: any = { createdAt: "desc" };
    switch (sortBy) {
      case "oldest":
        orderBy = { createdAt: "asc" };
        break;
      case "most_listened":
        orderBy = { histories: { _count: "desc" } };
        break;
      case "most_saved":
        orderBy = { savedBy: { _count: "desc" } };
        break;
      case "duration_desc":
        orderBy = { durationSeconds: "desc" };
        break;
      case "duration_asc":
        orderBy = { durationSeconds: "asc" };
        break;
      case "newest":
      default:
        orderBy = { createdAt: "desc" };
        break;
    }

    const [data, total, statusCounts, podcasts] = await Promise.all([
      prisma.episode.findMany({
        where,
        orderBy,
        skip,
        take,
        include: {
          podcast: { select: { id: true, name: true, slug: true, cover: true, primaryLanguageCode: true } },
          language: true,
          secondaryLanguages: { include: { language: true } },
          _count: { select: { histories: true, savedBy: true } },
        },
      }),
      prisma.episode.count({ where }),
      prisma.episode.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
      prisma.podcast.findMany({
        select: { id: true, name: true, slug: true },
        orderBy: { name: "asc" },
      }),
    ]);

    const counts: Record<string, number> = {
      ALL: 0,
      PUBLISHED: 0,
      DRAFT: 0,
      SCHEDULED: 0,
      PENDING_REVIEW: 0,
      ARCHIVED: 0,
    };

    let grandTotal = 0;
    for (const sc of statusCounts) {
      counts[sc.status] = sc._count.id;
      grandTotal += sc._count.id;
    }
    counts.ALL = grandTotal;

    const episodeIds = data.map((ep) => ep.id);
    const [dailyStatsAgg, sessionAgg] = await Promise.all([
      episodeIds.length > 0
        ? prisma.episodeDailyStats.groupBy({
            by: ["episodeId"],
            where: { episodeId: { in: episodeIds } },
            _sum: { plays: true },
          })
        : [],
      episodeIds.length > 0
        ? prisma.listeningSession.groupBy({
            by: ["episodeId"],
            where: { episodeId: { in: episodeIds } },
            _count: { id: true },
          })
        : [],
    ]);

    const dailyMap = new Map(dailyStatsAgg.map((s) => [s.episodeId, s._sum.plays ?? 0]));
    const sessionMap = new Map(sessionAgg.map((s) => [s.episodeId, s._count.id ?? 0]));

    const enrichedData = data.map((ep) => {
      const dailyPlays = dailyMap.get(ep.id) || 0;
      const sessionPlays = sessionMap.get(ep.id) || 0;
      const historyPlays = ep._count?.histories || 0;
      const totalPlays = Math.max(dailyPlays, sessionPlays, historyPlays);
      return formatEpisodeLanguages({
        ...ep,
        plays: totalPlays,
        _count: {
          ...ep._count,
          plays: totalPlays,
          histories: totalPlays,
        },
      });
    });

    return { data: enrichedData, total, counts, podcasts };
  }

  static async listEpisodes(idOrSlug: string) {
    const podcast = await prisma.podcast.findFirst({ where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] } });
    if (!podcast) return [];
    const episodes = await prisma.episode.findMany({
      where: { podcastId: podcast.id },
      orderBy: { createdAt: "desc" },
      include: {
        language: true,
        secondaryLanguages: { include: { language: true } },
        mediaSources: true,
      },
    });
    return episodes.map((ep) => formatEpisodeLanguages(ep));
  }

  static async updateAdminEpisode(adminId: string, idOrSlug: string, data: any) {
    const episode = await prisma.episode.findFirst({ where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] } });
    if (!episode) throw new Error("Épisode introuvable");

    const updateData: any = {};
    if (data.title !== undefined) updateData.title = data.title;
    if (data.slug !== undefined) updateData.slug = data.slug;
    if (data.summary !== undefined) updateData.summary = data.summary || null;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.cover !== undefined) updateData.cover = data.cover;
    if (data.episodeNumber !== undefined) updateData.episodeNumber = data.episodeNumber ? Number(data.episodeNumber) : null;
    if (data.explicit !== undefined) updateData.explicit = Boolean(data.explicit);

    const langMutation = await resolveLanguageMutation(data, {
      currentPrimary: episode.languageCode,
      allowNullPrimary: true,
    });
    if (langMutation) {
      updateData.languageCode = langMutation.primaryCode;
    }

    // Transition vers PUBLISHED : délègue au service unifié avec validation de la checklist
    if (data.status === "PUBLISHED" && episode.status !== "PUBLISHED") {
      await AdminEpisodeService.publish(adminId, episode.id, { mode: "now" });
    } else if (data.status === "DRAFT" && episode.status !== "DRAFT") {
      updateData.status = "DRAFT";
      await prisma.jobQueueItem.updateMany({
        where: { queueName: "episodes-publisher", status: "PENDING", payload: { path: ["episodeId"], equals: episode.id } },
        data: { status: "CANCELLED" },
      }).catch(() => {});
    }

    if (Object.keys(updateData).length > 0 || langMutation) {
      await prisma.$transaction(async (tx) => {
        if (Object.keys(updateData).length > 0) {
          await tx.episode.update({
            where: { id: episode.id },
            data: updateData,
          });
        }
        if (langMutation) {
          if (langMutation.secondaryCodes !== undefined) {
            await tx.episodeLanguage.deleteMany({ where: { episodeId: episode.id } });
            if (langMutation.secondaryCodes.length > 0) {
              await tx.episodeLanguage.createMany({
                data: langMutation.secondaryCodes.map((languageCode) => ({ episodeId: episode.id, languageCode })),
                skipDuplicates: true,
              });
            }
          } else if (langMutation.removePrimaryFromSecondary && langMutation.primaryCode) {
            await tx.episodeLanguage.deleteMany({
              where: { episodeId: episode.id, languageCode: langMutation.primaryCode },
            });
          }
        }
      });
    }

    return AdminEpisodeService.get(episode.id);
  }

  static async createAdminPodcast(
    adminUserId: string,
    data: {
      name: string;
      description: string;
      shortDescription?: string;
      cover: string;
      banner?: string;
      countryId?: string;
      primaryLanguageCode?: string;
      languageCode?: string;
      language?: any;
      languageId?: string;
      languageCodes?: string[];
      languages?: any[];
      secondaryLanguageCodes?: string[];
      secondaryLanguages?: any[];
      city?: string;
      website?: string;
      organizationId?: string;
      categoryIds?: string[];
      topicIds?: string[];
      ownershipStatus?: PodcastOwnershipStatus;
      status?: PodcastStatus;
    }
  ) {
    let slugBase = slugify(data.name);
    let slug = slugBase;
    let count = 1;
    while (await prisma.podcast.findUnique({ where: { slug } })) {
      count++;
      slug = `${slugBase}-${count}`;
    }

    const langMutation = await resolveLanguageMutation(data, {
      allowNullPrimary: false,
      fallbackPrimary: "fr",
    });
    const primaryLanguageCode = langMutation?.primaryCode || "fr";
    const secondaryLanguageCodes = langMutation?.secondaryCodes ?? [];
    const countryId = await requireCountryId(data.countryId);

    const podcast = await prisma.podcast.create({
      data: {
        name: data.name,
        slug,
        description: data.description,
        shortDescription: data.shortDescription,
        cover: data.cover,
        banner: data.banner,
        countryId,
        primaryLanguageCode,
        city: data.city,
        website: data.website,
        organizationId: data.organizationId,
        status: data.status || PodcastStatus.DRAFT,
        ownershipStatus: data.ownershipStatus || PodcastOwnershipStatus.UNCLAIMED,
        creationSource: CreationSource.ADMIN,
        managedByBamakoPodcast: true,
        qualityScore: 85,
        ...(secondaryLanguageCodes.length > 0
          ? { secondaryLanguages: { create: secondaryLanguageCodes.map((languageCode) => ({ languageCode })) } }
          : {}),
        ...(data.categoryIds
          ? { categories: { create: data.categoryIds.map((categoryId) => ({ categoryId })) } }
          : {}),
        ...(data.topicIds
          ? { topics: { create: data.topicIds.map((topicId) => ({ topicId })) } }
          : {}),
      },
      include: {
        country: true,
        primaryLanguage: true,
        secondaryLanguages: { include: { language: true } },
      },
    });

    await AuditService.logAction({
      actorId: adminUserId,
      action: "PODCAST_CREATED_ADMIN",
      entityType: "PODCAST",
      entityId: podcast.id,
      newState: podcast,
    });

    return formatPodcastLanguages(podcast);
  }

  static async updateAdminPodcast(adminUserId: string, idOrSlug: string, data: any) {
    const podcast = await prisma.podcast.findFirst({ where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] } });
    if (!podcast) throw new Error("Podcast introuvable");

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.shortDescription !== undefined) updateData.shortDescription = data.shortDescription;
    if (data.cover !== undefined) updateData.cover = data.cover;
    if (data.banner !== undefined) updateData.banner = data.banner;
    if (data.countryId !== undefined) updateData.countryId = data.countryId;
    if (data.city !== undefined) updateData.city = data.city;
    if (data.website !== undefined) updateData.website = data.website;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.organizationId !== undefined) updateData.organizationId = data.organizationId || null;
    if (data.ownershipStatus !== undefined) updateData.ownershipStatus = data.ownershipStatus;
    if (data.managedByBamakoPodcast !== undefined) updateData.managedByBamakoPodcast = data.managedByBamakoPodcast;
    if (data.isOfficial !== undefined) updateData.isOfficial = data.isOfficial;
    if (data.redirectUrl !== undefined) updateData.redirectUrl = data.redirectUrl || null;

    const langMutation = await resolveLanguageMutation(data, {
      currentPrimary: podcast.primaryLanguageCode,
      allowNullPrimary: false,
    });
    if (langMutation?.primaryCode) {
      updateData.primaryLanguageCode = langMutation.primaryCode;
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (langMutation) {
        if (langMutation.secondaryCodes !== undefined) {
          await tx.podcastLanguage.deleteMany({ where: { podcastId: podcast.id } });
          if (langMutation.secondaryCodes.length > 0) {
            await tx.podcastLanguage.createMany({
              data: langMutation.secondaryCodes.map((languageCode) => ({ podcastId: podcast.id, languageCode })),
              skipDuplicates: true,
            });
          }
        } else if (langMutation.removePrimaryFromSecondary && langMutation.primaryCode) {
          await tx.podcastLanguage.deleteMany({
            where: { podcastId: podcast.id, languageCode: langMutation.primaryCode },
          });
        }
      }

      if (data.categoryIds !== undefined && Array.isArray(data.categoryIds)) {
        await tx.podcastCategory.deleteMany({ where: { podcastId: podcast.id } });
        if (data.categoryIds.length > 0) {
          await tx.podcastCategory.createMany({
            data: data.categoryIds.map((catId: string) => ({ podcastId: podcast.id, categoryId: catId })),
            skipDuplicates: true,
          });
        }
      }

      return tx.podcast.update({
        where: { id: podcast.id },
        data: updateData,
        include: {
          country: true,
          primaryLanguage: true,
          secondaryLanguages: { include: { language: true } },
          categories: { include: { category: true } },
        },
      });
    });

    await AuditService.logAction({
      actorId: adminUserId,
      action: "PODCAST_UPDATED_ADMIN",
      entityType: "PODCAST",
      entityId: podcast.id,
      previousState: podcast,
      newState: updated,
    });

    return formatPodcastLanguages(updated);
  }

  static async deleteAdminPodcast(adminUserId: string, idOrSlug: string) {
    const podcast = await prisma.podcast.findFirst({ where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] } });
    if (!podcast) throw new Error("Podcast introuvable");

    await prisma.podcast.delete({ where: { id: podcast.id } });

    await AuditService.logAction({
      actorId: adminUserId,
      action: "PODCAST_DELETED_ADMIN",
      entityType: "PODCAST",
      entityId: podcast.id,
      previousState: podcast,
    });

    return { success: true };
  }

  static async addFromUrlPreview(url: string) {
    const resolved = MediaResolverService.resolveUrl(url);

    let suggestedName = `Podcast ${resolved.provider}`;
    let suggestedCover = "https://bamakopodcast.studio/images/image1.jpg";
    let suggestedDescription = `Contenu pré-rempli depuis ${resolved.provider}.`;

    if (resolved.provider === "YOUTUBE" && resolved.externalId) {
      try {
        const oembedRes = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${resolved.externalId}&format=json`);
        if (oembedRes.ok) {
          const data = await oembedRes.json();
          if (data.title) suggestedName = data.title;
          if (data.thumbnail_url) suggestedCover = data.thumbnail_url;
          suggestedDescription = data.author_name ? `Vidéo YouTube de la chaîne ${data.author_name}.` : "Vidéo YouTube.";
        }
      } catch (e) {
        // Ignorer
      }
    }

    return {
      url,
      provider: resolved.provider,
      type: resolved.type,
      playbackMode: resolved.playbackMode,
      externalId: resolved.externalId,
      embedUrl: resolved.embedUrl,
      suggestedName,
      suggestedDescription,
      suggestedCover,
    };
  }

  static async detectDuplicates(name: string, rssUrl?: string) {
    const suggestions = [];

    if (rssUrl) {
      const byRss = await prisma.rssFeed.findFirst({
        where: { url: rssUrl },
        include: { podcast: true },
      });
      if (byRss) suggestions.push({ reason: "MÊME_FLUX_RSS", podcast: byRss.podcast });
    }

    const byName = await prisma.podcast.findMany({
      where: { name: { contains: name.trim(), mode: "insensitive" } },
      take: 5,
    });

    for (const p of byName) {
      if (!suggestions.some((s) => s.podcast.id === p.id)) {
        suggestions.push({ reason: "NOM_SIMILAIRE", podcast: p });
      }
    }

    return suggestions;
  }

  static async mergePodcasts(adminUserId: string, primaryId: string, duplicateId: string) {
    if (primaryId === duplicateId) throw new Error("MERGE_SAME_PODCAST");

    const [primary, duplicate] = await Promise.all([
      prisma.podcast.findUnique({ where: { id: primaryId } }),
      prisma.podcast.findUnique({ where: { id: duplicateId } }),
    ]);

    if (!primary || !duplicate) throw new Error("PODCAST_NOT_FOUND");

    await prisma.$transaction(async (tx) => {
      // 1. Déplacer les épisodes
      await tx.episode.updateMany({
        where: { podcastId: duplicateId },
        data: { podcastId: primaryId },
      });

      // 2. Déplacer les followers
      const duplicateFollows = await tx.podcastFollow.findMany({ where: { podcastId: duplicateId } });
      for (const f of duplicateFollows) {
        await tx.podcastFollow.upsert({
          where: { userId_podcastId: { userId: f.userId, podcastId: primaryId } },
          update: {},
          create: { userId: f.userId, podcastId: primaryId },
        });
      }
      await tx.podcastFollow.deleteMany({ where: { podcastId: duplicateId } });

      // 3. Déplacer les membres & invitations
      const duplicateMembers = await tx.podcastMember.findMany({ where: { podcastId: duplicateId } });
      for (const m of duplicateMembers) {
        await tx.podcastMember.upsert({
          where: { podcastId_userId: { podcastId: primaryId, userId: m.userId } },
          update: {},
          create: { podcastId: primaryId, userId: m.userId, role: m.role },
        });
      }
      await tx.podcastMember.deleteMany({ where: { podcastId: duplicateId } });

      // 4. Redirection du slug
      await tx.slugRedirect.create({
        data: {
          entityType: "PODCAST",
          oldSlug: duplicate.slug,
          newSlug: primary.slug,
          targetId: primaryId,
        },
      });

      // 5. Supprimer le doublon
      await tx.podcast.delete({ where: { id: duplicateId } });
    });

    await AuditService.logAction({
      actorId: adminUserId,
      action: "PODCAST_MERGED",
      entityType: "PODCAST",
      entityId: primaryId,
      previousState: { duplicateId },
      newState: { primaryId },
    });

    return { success: true, message: `Podcast ${duplicate.name} fusionné avec succès dans ${primary.name}.` };
  }

  static async getContentHealth() {
    const [
      podcastsWithoutCover,
      podcastsWithoutCategory,
      episodesWithoutMedia,
      rssErrors,
      failedMediaAssets,
    ] = await Promise.all([
      prisma.podcast.count({ where: { cover: "" } }),
      prisma.podcast.count({ where: { categories: { none: {} } } }),
      prisma.episode.count({ where: { mediaSources: { none: {} } } }),
      prisma.rssFeed.count({ where: { syncStatus: "ERROR" } }),
      prisma.mediaAsset.count({ where: { status: "FAILED" } }),
    ]);

    return {
      podcastsWithoutCover,
      podcastsWithoutCategory,
      episodesWithoutMedia,
      rssErrors,
      failedMediaAssets,
    };
  }
}
