import { Response } from "express";
import { z } from "zod";
import { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";
import { prisma } from "../../config/prisma.js";
import { YouTubeChannelService } from "../youtube/youtube-channel.service.js";
import { YouTubeResolverService } from "../youtube/youtube-resolver.service.js";
import { slugify } from "../creator/creator-profile.service.js";
import { sendSuccess, sendError } from "../../utils/response.js";
import { LanguageValidationError, resolveLanguageMutation } from "../../utils/language.js";

export class AdminYouTubeController {
  /**
   * POST /admin/youtube/preview
   */
  static async preview(req: AuthenticatedRequest, res: Response) {
    try {
      const { url } = req.body;
      if (!url) return sendError(res, "URL ou identifiant YouTube requis.", "BAD_REQUEST", 400);

      const data = await YouTubeChannelService.previewChannel(url, req.body.podcastId, req.body.pageToken, {mode:req.body.mode||"ALL"});
      return sendSuccess(res, data, "Prévisualisation de la chaîne YouTube réussie.");
    } catch (err: any) {
      return sendError(res, err.message || "Erreur de prévisualisation.", "ADMIN_YOUTUBE_ERROR", 400);
    }
  }

  /**
   * POST /admin/youtube/imports
   * Crée une nouvelle émission (ou lie une émission existante) et démarre l'importation de la chaîne YouTube
   */
  static async createImport(req: AuthenticatedRequest, res: Response) {
    let createdPodcastId:string|undefined;
    try {
      const {
        channelUrl,
        existingPodcastId,
        name,
        description,
        cover,
        languageCode,
        categoryIds,
        countryId,
        autoPublish,
        selectedVideoIds,
      } = req.body;

      if (!channelUrl) return sendError(res, "URL ou identifiant YouTube requis.", "BAD_REQUEST", 400);

      // Résolution de la chaîne
      const channel = await YouTubeResolverService.resolveChannel(channelUrl);

      if (
        req.body.initialImportMode !== "FUTURE_ONLY" &&
        req.body.initialImportMode !== "ALL" &&
        (!Array.isArray(selectedVideoIds) || !selectedVideoIds.length)
      ) {
        return sendError(res, "Sélectionnez au moins une vidéo.", "EMPTY_SELECTION", 400);
      }
      let targetPodcastId = existingPodcastId;

      if (!targetPodcastId) {
        // Créer une nouvelle émission
        if (!countryId) return sendError(res,"Choisissez le pays de l’émission.","COUNTRY_REQUIRED",400);
        const linked=await prisma.youtubeChannelSync.findFirst({where:{channelId:channel.channelId},select:{podcastId:true}});
        if(linked)return sendError(res,"Cette chaîne est déjà connectée. Ouvrez son émission pour importer d’autres vidéos.","CHANNEL_ALREADY_CONNECTED",409,{podcastId:linked.podcastId});
        if (!name) return sendError(res, "Le nom de l'émission est obligatoire.", "BAD_REQUEST", 400);

        const slugBase = slugify(name) || "emission-youtube";
        let slug = slugBase;
        let c = 1;
        while (await prisma.podcast.findUnique({ where: { slug } })) {
          c++;
          slug = `${slugBase}-${c}`;
        }

        const langMutation = await resolveLanguageMutation(req.body, {
          allowNullPrimary: false,
          fallbackPrimary: "fr",
        });
        const resolvedPrimaryLanguageCode = langMutation?.primaryCode || languageCode || "fr";
        const resolvedSecondaryLanguages = langMutation?.secondaryCodes ?? [];

        const podcast = await prisma.podcast.create({
          data: {
            name,
            slug,
            description: description || channel.description || `Chaîne YouTube ${channel.title}`,
            shortDescription: (description || channel.description || "").slice(0, 160),
            cover: cover || channel.thumbnailUrl || "",
            primaryLanguageCode: resolvedPrimaryLanguageCode,
            countryId,
            status: autoPublish ? "PUBLISHED" : "DRAFT",
            creationSource: "ADMIN",
            ownershipStatus: "UNCLAIMED",
            managedByBamakoPodcast: true,
            ...(resolvedSecondaryLanguages.length > 0
              ? {
                  secondaryLanguages: {
                    create: resolvedSecondaryLanguages.map((code) => ({ languageCode: code })),
                  },
                }
              : {}),
            categories: categoryIds && categoryIds.length > 0 ? {
              create: categoryIds.map((cid: string) => ({ categoryId: cid })),
            } : undefined,
          },
        });
        targetPodcastId = podcast.id;
        createdPodcastId=podcast.id;

        // Associer l'administrateur comme propriétaire de l'émission créée
        await prisma.podcastMember.upsert({
          where: { podcastId_userId: { podcastId: podcast.id, userId: req.user!.id } },
          create: { podcastId: podcast.id, userId: req.user!.id, role: "OWNER" },
          update: { role: "OWNER" },
        });
      }

      // Connecter la chaîne à l'émission
      const connectResult = await YouTubeChannelService.connectChannel(
        req.user!.id,
        targetPodcastId,
        {
          channelId: channel.channelId,
          playlistId: channel.playlistId,
          channelTitle: channel.title,
          channelDescription: channel.description,
          thumbnailUrl: channel.thumbnailUrl,
          customUrl: channel.customUrl,
          uploadsPlaylistId: channel.uploadsPlaylistId,
          feedUrl: channel.feedUrl,
          selectedVideoIds,
          settings: {
            autoPublish: !!autoPublish,
            autoSyncFuture: req.body.autoSyncFuture !== false,
            autoMergeAudioEpisodes: req.body.autoMergeAudioEpisodes !== false,
            initialImportMode: req.body.initialImportMode || "SELECT",
            excludeShorts: req.body.excludeShorts !== false,
            importShortsAsClips: req.body.importShortsAsClips !== false,
            keepManualEdits: true,
            importScope: selectedVideoIds && selectedVideoIds.length > 0 ? "SELECT" : "ALL",
          },
        },
        true // isAdmin
      );

      return sendSuccess(
        res,
        { podcastId: targetPodcastId, ...connectResult },
        "Importation de la chaîne YouTube lancée avec succès."
      );
    } catch (err: any) {
      if(createdPodcastId)await prisma.podcast.delete({where:{id:createdPodcastId}}).catch(cleanup=>console.error("[YouTube import cleanup]",cleanup.message));
      if (err instanceof LanguageValidationError) return sendError(res, err.message, err.code, err.status);
      return sendError(res, err.message || "Erreur lors de la création de l'import.", "ADMIN_YOUTUBE_ERROR", 400);
    }
  }

  /**
   * POST /admin/podcasts/:podcastId/youtube/connect
   * Connecte une chaîne ou playlist YouTube directement à une émission existante (sans créer de doublon d'émission)
   */
  static async connectChannel(req: AuthenticatedRequest, res: Response) {
    try {
      const podcastId = req.params.podcastId;
      const body = req.body || {};
      const settings = {
        ...(body.settings || {}),
        ...(body.autoPublish !== undefined ? { autoPublish: !!body.autoPublish } : {}),
        ...(body.autoSyncFuture !== undefined ? { autoSyncFuture: body.autoSyncFuture !== false } : {}),
        ...(body.autoMergeAudioEpisodes !== undefined
          ? { autoMergeAudioEpisodes: body.autoMergeAudioEpisodes !== false }
          : {}),
        ...(body.initialImportMode !== undefined ? { initialImportMode: body.initialImportMode } : {}),
        ...(body.excludeShorts !== undefined ? { excludeShorts: body.excludeShorts !== false } : {}),
        ...(body.importShortsAsClips !== undefined
          ? { importShortsAsClips: body.importShortsAsClips !== false }
          : {}),
      };

      const data = await YouTubeChannelService.connectChannel(
        req.user!.id,
        podcastId,
        {
          url: body.url,
          channelUrl: body.channelUrl,
          playlistId: body.playlistId,
          channelId: body.channelId,
          channelTitle: body.channelTitle,
          channelDescription: body.channelDescription,
          channelHandle: body.channelHandle,
          thumbnailUrl: body.thumbnailUrl,
          customUrl: body.customUrl,
          uploadsPlaylistId: body.uploadsPlaylistId,
          feedUrl: body.feedUrl,
          selectedVideoIds: body.selectedVideoIds,
          settings,
        },
        true
      );
      return sendSuccess(res, { podcastId, ...data }, data.message);
    } catch (err: any) {
      const status = err.message?.startsWith("PODCAST_NOT_FOUND")
        ? 404
        : err.message?.startsWith("CHANNEL_ALREADY_CONNECTED")
          ? 409
          : 400;
      return sendError(res, err.message || "Erreur lors de la connexion YouTube.", "ADMIN_YOUTUBE_ERROR", status);
    }
  }

  /**
   * POST /admin/podcasts/:podcastId/youtube/sync
   */
  static async syncChannelNow(req: AuthenticatedRequest, res: Response) {
    try {
      const podcastId = req.params.podcastId;
      const channel = await prisma.youtubeChannelSync.findUnique({ where: { podcastId } });
      if (!channel) return sendError(res, "Aucune chaîne YouTube n'est liée à cette émission.", "NOT_FOUND", 404);

      await prisma.jobQueueItem.create({
        data: {
          queueName: "youtube-importer",
          jobType: "YOUTUBE_SYNC_FEED",
          payload: {
            youtubeChannelSyncId: channel.id,
            podcastId,
            manual: true,
          },
          status: "PENDING",
        },
      });

      return sendSuccess(res, { success: true }, "Synchronisation planifiée.");
    } catch (err: any) {
      return sendError(res, err.message, "ADMIN_YOUTUBE_ERROR", 400);
    }
  }

  /**
   * GET /admin/podcasts/:podcastId/youtube
   */
  static async getChannelStatus(req: AuthenticatedRequest, res: Response) {
    try {
      const podcastId = req.params.podcastId;
      const channel = await prisma.youtubeChannelSync.findUnique({
        where: { podcastId },
        include: {
          podcast: { select: { id: true, name: true, slug: true, status: true } },
          syncRuns: { orderBy: { startedAt: "desc" }, take: 10 },
          _count: { select: { importedVideos: true } },
        },
      });
      if (!channel) return sendSuccess(res, null);
      const draftCount = await YouTubeChannelService.countDraftEpisodes(channel.id, podcastId);
      const { webSubSecret, ...safeChannel } = channel;
      return sendSuccess(res, { ...safeChannel, draftCount });
    } catch (err: any) {
      return sendError(res, err.message, "ADMIN_YOUTUBE_ERROR", 400);
    }
  }

  /**
   * PATCH /admin/podcasts/:podcastId/youtube/settings
   */
  static async updateSettings(req: AuthenticatedRequest, res: Response) {
    try {
      const input = z.object({
        channelTitle: z.string().trim().min(1).max(200).optional(),
        channelDescription: z.string().trim().max(5000).optional(),
        syncEnabled: z.boolean().optional(),
        autoPublish: z.boolean().optional(),
        settings: z.record(z.unknown()).optional(),
      }).strict().parse(req.body);
      const podcastId = req.params.podcastId;
      const channel = await prisma.youtubeChannelSync.findUnique({ where: { podcastId } });
      if (!channel) return sendError(res, "Chaîne non trouvée", "NOT_FOUND", 404);

      const currentSettings = (channel.importSettings as any) || {};
      const mergedInput = {
        ...(input.settings || {}),
        ...(input.autoPublish !== undefined ? { autoPublish: input.autoPublish } : {}),
      };
      const updatedSettings = YouTubeChannelService.normalizeSettings(mergedInput, currentSettings);

      const updated = await prisma.youtubeChannelSync.update({
        where: { podcastId },
        data: {
          ...(input.channelTitle !== undefined ? { channelTitle: input.channelTitle } : {}),
          ...(input.channelDescription !== undefined ? { channelDescription: input.channelDescription } : {}),
          syncEnabled: input.syncEnabled ?? channel.syncEnabled,
          ...(input.syncEnabled===true?{nextSyncAt:new Date()}:input.syncEnabled===false?{nextSyncAt:null}:{}),
          importSettings: updatedSettings as any,
          syncStatus: input.syncEnabled === false ? "PAUSED" : input.syncEnabled === true && channel.syncStatus === "PAUSED" ? "IDLE" : channel.syncStatus,
        },
      });

      const draftCount = await YouTubeChannelService.countDraftEpisodes(updated.id, podcastId);
      const { webSubSecret, ...safeUpdated } = updated;
      return sendSuccess(res, { ...safeUpdated, draftCount }, "Paramètres mis à jour.");
    } catch (err: any) {
      if (err instanceof z.ZodError) return sendError(res, "Vérifiez les réglages de la chaîne.", "VALIDATION_ERROR", 400, err.flatten());
      return sendError(res, err.message, "ADMIN_YOUTUBE_ERROR", 400);
    }
  }

  static async listVideos(req: AuthenticatedRequest, res: Response) {
    try {
      const { page, q } = z.object({page:z.coerce.number().int().min(1).max(10000).default(1),q:z.string().trim().max(200).default("")}).parse(req.query);
      const channel = await prisma.youtubeChannelSync.findUnique({where:{podcastId:req.params.podcastId},select:{id:true}});
      if (!channel) return sendError(res,"Chaîne non trouvée","NOT_FOUND",404);
      const where = {youtubeChannelId:channel.id,...(q?{videoTitle:{contains:q,mode:"insensitive" as const}}:{})};
      const [items,total]=await Promise.all([
        prisma.youtubeImportedVideo.findMany({where,orderBy:[{publishedAt:"desc"},{id:"asc"}],take:25,skip:(page-1)*25,include:{localEpisode:{select:{id:true,title:true,status:true,durationSeconds:true}}}}),
        prisma.youtubeImportedVideo.count({where}),
      ]);
      return sendSuccess(res,{items,total,page,pageSize:25});
    }catch(err){return sendError(res,"Impossible de charger les vidéos.","YOUTUBE_VIDEOS_ERROR",err instanceof z.ZodError?400:500);}
  }

  /**
   * DELETE /admin/podcasts/:podcastId/youtube
   */
  static async disconnectChannel(req: AuthenticatedRequest, res: Response) {
    try {
      const podcastId = req.params.podcastId;
      const deleteEpisodes = req.query.deleteEpisodes === "true";

      const channel = await prisma.youtubeChannelSync.findUnique({ where: { podcastId } });
      if (!channel) return sendError(res, "Chaîne non trouvée", "NOT_FOUND", 404);

      if (deleteEpisodes) {
        const imported = await prisma.youtubeImportedVideo.findMany({
          where: { youtubeChannelId: channel.id, localEpisodeId: { not: null } },
          select: {
            localEpisodeId: true,
            localEpisode: {
              select: {
                mediaSources: { select: { type: true } },
              },
            },
          },
        });
        const pureVideoEpisodeIds: string[] = [];
        const mergedAudioEpisodeIds: string[] = [];
        for (const item of imported) {
          if (!item.localEpisodeId) continue;
          const hasAudio = item.localEpisode?.mediaSources.some((m) => m.type === "AUDIO");
          if (hasAudio) mergedAudioEpisodeIds.push(item.localEpisodeId);
          else pureVideoEpisodeIds.push(item.localEpisodeId);
        }
        if (mergedAudioEpisodeIds.length > 0) {
          await prisma.mediaSource.deleteMany({
            where: {
              episodeId: { in: mergedAudioEpisodeIds },
              type: "VIDEO",
              provider: "YOUTUBE",
            },
          });
        }
        if (pureVideoEpisodeIds.length > 0) {
          await prisma.episode.deleteMany({ where: { id: { in: pureVideoEpisodeIds } } });
        }
      }

      await prisma.youtubeChannelSync.delete({ where: { podcastId } });
      return sendSuccess(res, { success: true }, "Chaîne YouTube déconnectée.");
    } catch (err: any) {
      return sendError(res, err.message, "ADMIN_YOUTUBE_ERROR", 400);
    }
  }

  /**
   * GET /admin/youtube/imports
   * Liste toutes les chaînes YouTube connectées et leur état
   */
  static async listChannels(req: AuthenticatedRequest, res: Response) {
    try {
      const channels = await prisma.youtubeChannelSync.findMany({
        include: {
          podcast: { select: { id: true, name: true, slug: true, cover: true } },
          syncRuns: { orderBy: { startedAt: "desc" }, take: 1 },
          _count: { select: { importedVideos: true } },
        },
        orderBy: { createdAt: "desc" },
      });
      return sendSuccess(res, channels.map(({ webSubSecret, ...safeChannel }) => safeChannel));
    } catch (err: any) {
      return sendError(res, err.message, "ADMIN_YOUTUBE_ERROR", 400);
    }
  }

  /**
   * POST /admin/podcasts/:podcastId/youtube/publish-drafts
   */
  static async publishDrafts(req: AuthenticatedRequest, res: Response) {
    try {
      const podcastId = req.params.podcastId;
      const result = await YouTubeChannelService.publishDrafts(req.user!.id, podcastId, true);
      return sendSuccess(res, result, result.message);
    } catch (err: any) {
      const status = err.message.startsWith("YOUTUBE_NOT_CONNECTED") ? 404 : 400;
      return sendError(res, err.message, "ADMIN_YOUTUBE_ERROR", status);
    }
  }

  /**
   * POST /admin/podcasts/:podcastId/youtube/historical-import
   */
  static async historicalImport(req: AuthenticatedRequest, res: Response) {
    try {
      const podcastId = req.params.podcastId;
      const data = await YouTubeChannelService.historicalImport(req.user!.id, podcastId, req.body, true);
      return sendSuccess(res, data, "Vidéos historiques récupérées.");
    } catch (err: any) {
      return sendError(res, err.message, "ADMIN_YOUTUBE_ERROR", 400);
    }
  }
}
