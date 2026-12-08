import { prisma } from "../../config/prisma.js";
import { slugify } from "./creator-profile.service.js";
import { MediaResolverService } from "./media-resolver.service.js";
import { MarketService } from "../markets/market.service.js";
import { EpisodeStatus, MediaType } from "@prisma/client";
import { NotificationService } from "../../services/notification.service.js";
import { ContentReviewService } from "../../services/content-review.service.js";
import { EpisodePublishValidationService } from "../../services/episode-publish-validation.service.js";
import { formatEpisodeLanguages, resolveLanguageMutation } from "../../utils/language.js";

export class CreatorEpisodeService {
  static async listAllEpisodes(
    userId: string,
    filters?: { podcastId?: string; status?: EpisodeStatus; search?: string }
  ) {
    const memberships = await prisma.podcastMember.findMany({
      where: { userId },
      select: { podcastId: true },
    });
    const allowedPodcastIds = memberships.map((m) => m.podcastId);
    if (allowedPodcastIds.length === 0) return [];

    const targetPodcastIds = filters?.podcastId
      ? allowedPodcastIds.filter((id) => id === filters.podcastId)
      : allowedPodcastIds;

    if (targetPodcastIds.length === 0) return [];

    const where: any = {
      podcastId: { in: targetPodcastIds },
      ...(filters?.status ? { status: filters.status } : {}),
    };

    if (filters?.search) {
      where.OR = [
        { title: { contains: filters.search, mode: "insensitive" } },
        { description: { contains: filters.search, mode: "insensitive" } },
      ];
    }

    const episodes = await prisma.episode.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        podcast: {
          select: {
            id: true,
            name: true,
            slug: true,
            cover: true,
            status: true,
            primaryLanguageCode: true,
            primaryLanguage: true,
            secondaryLanguages: { include: { language: true } },
          },
        },
        language: true,
        secondaryLanguages: { include: { language: true } },
        mediaSources: {
          include: { mediaAsset: true },
        },
        season: true,
      },
    });

    const epIds = episodes.map((e) => e.id);
    const [dailyAgg, sessionAgg] = await Promise.all([
      epIds.length > 0
        ? prisma.episodeDailyStats.groupBy({
            by: ["episodeId"],
            where: { episodeId: { in: epIds } },
            _sum: { plays: true },
          })
        : [],
      epIds.length > 0
        ? prisma.listeningSession.groupBy({
            by: ["episodeId"],
            where: { episodeId: { in: epIds } },
            _count: { id: true },
          })
        : [],
    ]);

    const dailyMap = new Map(dailyAgg.map((s) => [s.episodeId, s._sum.plays ?? 0]));
    const sessionMap = new Map(sessionAgg.map((s) => [s.episodeId, s._count.id ?? 0]));

    return episodes.map((ep) => {
      const plays = Math.max(dailyMap.get(ep.id) || 0, sessionMap.get(ep.id) || 0);
      return formatEpisodeLanguages({
        ...ep,
        plays,
        _count: { plays },
      });
    });
  }

  static async listEpisodes(userId: string, podcastId: string, status?: EpisodeStatus) {
    const member = await prisma.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId, userId } },
    });
    if (!member) throw new Error("FORBIDDEN");

    const episodes = await prisma.episode.findMany({
      where: {
        podcastId,
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: "desc" },
      include: {
        podcast: {
          select: {
            id: true,
            name: true,
            slug: true,
            cover: true,
            status: true,
            primaryLanguageCode: true,
            primaryLanguage: true,
            secondaryLanguages: { include: { language: true } },
          },
        },
        language: true,
        secondaryLanguages: { include: { language: true } },
        mediaSources: {
          include: { mediaAsset: true },
        },
        season: true,
        people: { include: { person: true } },
      },
    });
    return episodes.map((ep) => formatEpisodeLanguages(ep));
  }

  static async createEpisode(
    userId: string,
    podcastId: string,
    data: {
      title: string;
      description: string;
      cover?: string;
      seasonId?: string;
      seasonNumber?: number;
      episodeNumber?: number;
      languageCode?: string;
      language?: any;
      languageId?: string;
      languageCodes?: string[];
      languages?: any[];
      secondaryLanguageCodes?: string[];
      secondaryLanguages?: any[];
      topicIds?: string[];
      peopleIds?: Array<{ personId: string; role?: any }>;
      status?: EpisodeStatus;
    }
  ) {
    const member = await prisma.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId, userId } },
    });
    if (!member || member.role === "ANALYST") throw new Error("FORBIDDEN");

    const title = String(data.title || "").trim();
    const description = String(data.description || "").trim();
    if (!title || !description) {
      throw new Error("VALIDATION_ERROR_MISSING_FIELDS");
    }

    let resolvedSeasonId = data.seasonId;
    const seasonNum =
      data.seasonNumber !== undefined && data.seasonNumber !== null
        ? Number(data.seasonNumber)
        : NaN;
    if (!resolvedSeasonId && Number.isInteger(seasonNum) && seasonNum > 0) {
      const season = await prisma.season.upsert({
        where: { podcastId_number: { podcastId, number: seasonNum } },
        update: {},
        create: { podcastId, number: seasonNum, title: `Saison ${seasonNum}` },
      });
      resolvedSeasonId = season.id;
    }

    const epNum =
      data.episodeNumber !== undefined && data.episodeNumber !== null
        ? Number(data.episodeNumber)
        : NaN;
    const resolvedEpisodeNumber = Number.isInteger(epNum) && epNum > 0 ? epNum : undefined;

    let slugBase = slugify(title) || "episode";
    let slug = slugBase;
    let count = 1;

    while (await prisma.episode.findUnique({ where: { podcastId_slug: { podcastId, slug } } })) {
      count++;
      slug = `${slugBase}-${count}`;
    }

    const podcast = await prisma.podcast.findUnique({
      where: { id: podcastId },
      select: { primaryLanguageCode: true, secondaryLanguages: { select: { languageCode: true } } },
    });

    const langMutation = await resolveLanguageMutation(data, { allowNullPrimary: true });
    const resolvedPrimaryLang = langMutation ? langMutation.primaryCode : (podcast?.primaryLanguageCode ?? "fr");
    const resolvedSecondaryLangs = langMutation
      ? (langMutation.secondaryCodes ?? [])
      : (podcast?.secondaryLanguages.map((l) => l.languageCode).filter((c) => c !== resolvedPrimaryLang) ?? []);

    const episode = await prisma.episode.create({
      data: {
        podcastId,
        title,
        slug,
        description,
        cover: data.cover || undefined,
        seasonId: resolvedSeasonId,
        episodeNumber: resolvedEpisodeNumber,
        languageCode: resolvedPrimaryLang,
        // Toujours brouillon : la publication passe par publish/schedule (média prêt, validation, marché).
        status: EpisodeStatus.DRAFT,
        ...(resolvedSecondaryLangs.length > 0
          ? {
              secondaryLanguages: {
                create: resolvedSecondaryLangs.map((languageCode) => ({ languageCode })),
              },
            }
          : {}),
        ...(data.topicIds
          ? {
              topics: {
                create: data.topicIds.map((topicId) => ({ topicId })),
              },
            }
          : {}),
        ...(data.peopleIds
          ? {
              people: {
                create: data.peopleIds.map((p) => ({ personId: p.personId, role: p.role || "GUEST" })),
              },
            }
          : {}),
      },
      include: {
        language: true,
        secondaryLanguages: { include: { language: true } },
        mediaSources: true,
        season: true,
        people: { include: { person: true } },
      },
    });

    return formatEpisodeLanguages(episode);
  }

  static async addMediaSource(
    userId: string,
    episodeId: string,
    data: {
      rawUrl: string;
      mediaTypePreference?: MediaType;
      isPrimaryAudio?: boolean;
      isPrimaryVideo?: boolean;
    }
  ) {
    const episode = await prisma.episode.findUnique({ where: { id: episodeId } });
    if (!episode) throw new Error("EPISODE_NOT_FOUND");

    const member = await prisma.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId: episode.podcastId, userId } },
    });
    if (!member || member.role === "ANALYST") throw new Error("FORBIDDEN");

    const resolved = MediaResolverService.resolveUrl(data.rawUrl, data.mediaTypePreference);
    const isPrimaryAudio = resolved.type === "AUDIO" ? (data.isPrimaryAudio ?? true) : false;
    const isPrimaryVideo = resolved.type === "VIDEO" ? (data.isPrimaryVideo ?? true) : false;

    return prisma.$transaction(async (tx) => {
      if (isPrimaryAudio) {
        await tx.mediaSource.updateMany({
          where: { episodeId, type: "AUDIO", isPrimaryAudio: true },
          data: { isPrimaryAudio: false },
        });
      }
      if (isPrimaryVideo) {
        await tx.mediaSource.updateMany({
          where: { episodeId, type: "VIDEO", isPrimaryVideo: true },
          data: { isPrimaryVideo: false },
        });
      }

      // Pour YouTube : remplacer proprement l'éventuelle source YouTube existante (même sur un épisode publié) sans toucher à l'audio.
      if (resolved.provider === "YOUTUBE" && resolved.type === "VIDEO") {
        const existingYoutube = await tx.mediaSource.findFirst({
          where: {
            episodeId,
            type: "VIDEO",
            provider: "YOUTUBE",
          },
        });

        if (!episode.cover && resolved.externalId) {
          await tx.episode.update({
            where: { id: episodeId },
            data: { cover: `https://i.ytimg.com/vi/${resolved.externalId}/hqdefault.jpg` },
          });
        }

        if (existingYoutube) {
          return tx.mediaSource.update({
            where: { id: existingYoutube.id },
            data: {
              type: "VIDEO",
              sourceType: "EXTERNAL",
              provider: "YOUTUBE",
              playbackMode: "EMBED",
              externalUrl: resolved.externalUrl,
              embedUrl: resolved.embedUrl,
              externalId: resolved.externalId,
              isPrimaryAudio: false,
              isPrimaryVideo: true,
              status: "ACTIVE",
              lastError: null,
              lastCheckedAt: new Date(),
            },
          });
        }
      }

      // Idempotence lors d'une nouvelle tentative : si une source externe du même type existe déjà sur un brouillon (ou avec la même URL), la mettre à jour sans dupliquer
      const existing = await tx.mediaSource.findFirst({
        where: {
          episodeId,
          sourceType: "EXTERNAL",
          type: resolved.type,
          ...(episode.status === EpisodeStatus.DRAFT ? {} : { externalUrl: resolved.externalUrl }),
        },
      });

      if (existing) {
        return tx.mediaSource.update({
          where: { id: existing.id },
          data: {
            type: resolved.type,
            sourceType: "EXTERNAL",
            provider: resolved.provider,
            playbackMode: resolved.playbackMode,
            externalUrl: resolved.externalUrl,
            embedUrl: resolved.embedUrl,
            externalId: resolved.externalId,
            isPrimaryAudio,
            isPrimaryVideo,
          },
        });
      }

      return tx.mediaSource.create({
        data: {
          episodeId,
          type: resolved.type,
          sourceType: "EXTERNAL",
          provider: resolved.provider,
          playbackMode: resolved.playbackMode,
          externalUrl: resolved.externalUrl,
          embedUrl: resolved.embedUrl,
          externalId: resolved.externalId,
          isPrimaryAudio,
          isPrimaryVideo,
        },
      });
    });
  }

  static async publishEpisode(userId: string, episodeId: string) {
    const episode = await prisma.episode.findUnique({
      where: { id: episodeId },
      include: { podcast: true },
    });
    if (!episode) throw new Error("EPISODE_NOT_FOUND");

    const member = await prisma.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId: episode.podcastId, userId } },
    });
    if (!member || member.role === "ANALYST") throw new Error("FORBIDDEN");

    // Validation unifiée de la checklist (titre, description, podcast actif, médias prêts, marché)
    await EpisodePublishValidationService.assertCanPublish(episodeId, {
      userId,
      checkMarket: true,
    });

    // Annule une éventuelle programmation précédente
    await prisma.jobQueueItem.updateMany({
      where: { queueName: "episodes-publisher", status: "PENDING", payload: { path: ["episodeId"], equals: episodeId } },
      data: { status: "CANCELLED" },
    }).catch(() => {});

    // Modération a priori (optionnelle) : l'épisode attend la validation de l'administration.
    if (await ContentReviewService.requiresReview(userId)) {
      return prisma.episode.update({
        where: { id: episodeId },
        data: { status: EpisodeStatus.PENDING_REVIEW, reviewNote: null },
      });
    }

    const published = await prisma.episode.update({
      where: { id: episodeId },
      data: {
        status: EpisodeStatus.PUBLISHED,
        publishedAt: episode.publishedAt && episode.status === EpisodeStatus.PUBLISHED ? episode.publishedAt : new Date(),
      },
    });
    await NotificationService.notifyFollowersOfEpisode(episodeId);
    return published;
  }

  static async scheduleEpisode(userId: string, episodeId: string, publishAt: string) {
    const episode = await prisma.episode.findUnique({
      where: { id: episodeId },
      include: { podcast: true },
    });
    if (!episode) throw new Error("EPISODE_NOT_FOUND");

    const member = await prisma.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId: episode.podcastId, userId } },
    });
    if (!member || member.role === "ANALYST") throw new Error("FORBIDDEN");

    const scheduledDate = new Date(publishAt);
    if (isNaN(scheduledDate.getTime()) || scheduledDate.getTime() <= Date.now() + 60_000) {
      throw new Error("INVALID_SCHEDULE_DATE");
    }

    // Validation unifiée de la checklist (titre, description, podcast actif, médias prêts, marché)
    await EpisodePublishValidationService.assertCanPublish(episodeId, {
      userId,
      checkMarket: true,
    });

    // Annule une éventuelle programmation précédente
    await prisma.jobQueueItem.updateMany({
      where: { queueName: "episodes-publisher", status: "PENDING", payload: { path: ["episodeId"], equals: episodeId } },
      data: { status: "CANCELLED" },
    }).catch(() => {});

    // Créateur soumis à validation : la date visée est conservée ; l'admin programmera à l'approbation.
    if (await ContentReviewService.requiresReview(userId)) {
      return prisma.episode.update({
        where: { id: episodeId },
        data: { status: EpisodeStatus.PENDING_REVIEW, publishedAt: scheduledDate, reviewNote: null },
      });
    }

    await prisma.jobQueueItem.create({
      data: {
        queueName: "episodes-publisher",
        jobType: "PUBLISH_EPISODE",
        payload: { episodeId },
        runAt: scheduledDate,
      },
    });

    return prisma.episode.update({
      where: { id: episodeId },
      data: {
        status: EpisodeStatus.SCHEDULED,
        publishedAt: scheduledDate,
      },
    });
  }
}
