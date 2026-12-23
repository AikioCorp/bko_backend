import { YouTubeCatalogService } from "./youtube-catalog.service.js";
import crypto from "crypto";
import { PrismaClient } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { SsrfProtectionService } from "../../services/ssrf-protection.service.js";
import { RssParserService, ParsedRssItem } from "../rss/rss-parser.service.js";
import { slugify } from "../creator/creator-profile.service.js";
import { NotificationService } from "../../services/notification.service.js";
import { YouTubeChannelService, YouTubeImportSettings } from "./youtube-channel.service.js";
import { YouTubeEpisodeMatcherService } from "./youtube-episode-matcher.service.js";
import { ClipService } from "../clips/clip.service.js";
import { isYouTubeShortForClip } from "../clips/clip.utils.js";

export const YOUTUBE_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 heures par défaut
export const YOUTUBE_ERROR_BACKOFF_MS = 2 * 60 * 60 * 1000;
export const YOUTUBE_JOB_RETRY_DELAY_MS = 30 * 1000;

const WORKER_ID = "youtube-worker-1";

export class YouTubeWorkerService {
  /**
   * Planifie automatiquement les synchronisations des chaînes YouTube dont l'échéance est passée.
   */
  static async scheduleAutoSyncs() {
    const channels = await prisma.youtubeChannelSync.findMany({
      where: {
        syncEnabled: true,
        nextSyncAt: { lte: new Date() },
        syncStatus: { notIn: ["SYNCING", "PENDING"] },
      },
    });

    for (const channel of channels) {
      const lockResult = await prisma.youtubeChannelSync.updateMany({
        where: {
          id: channel.id,
          syncStatus: { notIn: ["SYNCING", "PENDING"] },
        },
        data: {
          syncStatus: "PENDING",
          nextSyncAt: null,
        },
      });

      if (lockResult.count === 0) continue;

      await prisma.jobQueueItem.create({
        data: {
          queueName: "youtube-importer",
          jobType: "YOUTUBE_SYNC_FEED",
          payload: {
            youtubeChannelSyncId: channel.id,
            podcastId: channel.podcastId,
          },
          status: "PENDING",
        },
      });

      console.log(`[YouTube Worker] Synchronisation automatique planifiée pour la chaîne ${channel.channelTitle} (${channel.channelId})`);
    }
  }

  /**
   * Traite la prochaine tâche YouTube en file d'attente (avec verrouillage atomique).
   */
  static async processNextJob(): Promise<boolean> {
    const now = new Date();

    const job = await prisma.$transaction(async (tx) => {
      const pending = await tx.jobQueueItem.findFirst({
        where: {
          status: "PENDING",
          queueName: "youtube-importer",
          runAt: { lte: now },
        },
        orderBy: { runAt: "asc" },
      });

      if (!pending) return null;

      const claimed = await tx.jobQueueItem.updateMany({
        where: { id: pending.id, status: "PENDING" },
        data: {
          status: "PROCESSING",
          lockedAt: now,
          lockedBy: WORKER_ID,
          attempts: { increment: 1 },
        },
      });

      if (claimed.count !== 1) return null;

      return tx.jobQueueItem.findUnique({ where: { id: pending.id } });
    });

    if (!job) return false;

    try {
      const payload = job.payload as any;
      await this.handleSync(
        payload.youtubeChannelSyncId,
        payload.podcastId,
        payload.selectedVideoIds,
        job.jobType === "YOUTUBE_INITIAL_IMPORT",
        payload.manual === true
      );

      await prisma.jobQueueItem.update({
        where: { id: job.id },
        data: { status: "COMPLETED", lastError: null, lockedAt: null, lockedBy: null },
      });
    } catch (err: any) {
      console.error(`[YouTube Worker] Échec tâche #${job.id}:`, err?.message || err);
      const isFinal = job.attempts >= job.maxAttempts;

      await prisma.jobQueueItem.update({
        where: { id: job.id },
        data: {
          status: isFinal ? "FAILED" : "PENDING",
          lastError: err?.message || "Erreur inconnue",
          lockedAt: null,
          lockedBy: null,
          ...(isFinal ? {} : { runAt: new Date(now.getTime() + YOUTUBE_JOB_RETRY_DELAY_MS * job.attempts) }),
        },
      });
    }

    return true;
  }

  /**
   * Exécute l'analyse du flux et la synchronisation des vidéos.
   */
  static async handleSync(
    youtubeChannelSyncId: string,
    podcastId: string,
    selectedVideoIds?: string[],
    isInitialImport = false,
    manual = false
  ) {
    const channelSync = await prisma.youtubeChannelSync.findUnique({
      where: { id: youtubeChannelSyncId },
    });
    if (!channelSync || channelSync.podcastId !== podcastId) return;
    if(!isInitialImport&&!manual&&!channelSync.syncEnabled)return;

    const podcast = await prisma.podcast.findUnique({ where: { id: podcastId } });
    if (!podcast) return;

    const now = new Date();
    const settings: YouTubeImportSettings = {
      autoPublish: false,
      autoMergeAudioEpisodes: true,
      excludeShorts: true,
      importShortsAsClips: true,
      importScope: "ALL",
      keepManualEdits: true,
      filterKeywords: [],
      excludeKeywords: [],
      ...((channelSync.importSettings as any) || {}),
    };
    const isCustomPlaylist = Boolean(
      channelSync.uploadsPlaylistId && !channelSync.uploadsPlaylistId.startsWith("UU")
    );
    const playlistOverride = isCustomPlaylist ? channelSync.uploadsPlaylistId || undefined : undefined;

    // 1. Démarrer la session de synchronisation
    const syncRun = await prisma.youtubeSyncRun.create({
      data: {
        youtubeChannelId: channelSync.id,
        status: "RUNNING",
        startedAt: now,
      },
    });

    await prisma.youtubeChannelSync.update({
      where: { id: channelSync.id },
      data: { syncStatus: "SYNCING", errorMessage: null },
    });

    const counts = { discovered: 0, imported: 0, updated: 0, skipped: 0, failed: 0 };
    const selectedSet = selectedVideoIds ? new Set(selectedVideoIds) : null;
    const errors:string[]=[];
    const upsertedShortIds = new Set<string>();

    try {
      // 2. Fetch du flux Atom YouTube
      let allItems: ParsedRssItem[] = [];
      try {
        if(!YouTubeCatalogService.available || !selectedVideoIds) {
        const feedRes = await SsrfProtectionService.safeFetch(channelSync.feedUrl);
        if (feedRes.status === 200 && feedRes.text) {
          const parsed = RssParserService.parseXml(feedRes.text);
          allItems = parsed.items;
        }
        }
      } catch (err: any) {
        console.warn(`[YouTube Worker] Lecture du flux Atom:`, err?.message);
      }

      if(YouTubeCatalogService.available){
        if(selectedVideoIds){
          allItems=await YouTubeCatalogService.videos(selectedVideoIds,channelSync.channelId,isCustomPlaylist);
          if(allItems.length!==new Set(selectedVideoIds).size)throw new Error("VIDEOS_UNAVAILABLE: Certaines vidéos sélectionnées ne sont plus accessibles. Actualisez la liste.");
        }else{
          // Catch up after an outage even if more than 15 videos were published.
          const since=new Date(channelSync.lastSuccessfulSyncAt || settings.futureSince || channelSync.createdAt).getTime();
          let pageToken:string|undefined;const seen=new Set<string>();const collected=new Map<string,ParsedRssItem>();
          let pagesFetched = 0;
          do{
            const page=await YouTubeCatalogService.page(channelSync.channelId,pageToken,playlistOverride);
            pagesFetched++;
            for(const item of page.items)collected.set(item.youtubeVideoId!,item);
            const hasOlder=!isInitialImport && page.items.some(item=>item.pubDate && item.pubDate.getTime()<=since);
            const hitInitialCap=isInitialImport && pagesFetched>=5;
            pageToken=!hasOlder && !hitInitialCap && page.items.length ? page.nextPageToken || undefined : undefined;
            if(pageToken){if(seen.has(pageToken))throw new Error("YOUTUBE_PAGINATION_ERROR: Actualisez la synchronisation.");seen.add(pageToken);}
          }while(pageToken);
          allItems=Array.from(collected.values());
        }
      }else if(selectedVideoIds?.some(id=>!allItems.some(i=>i.youtubeVideoId===id))){
        throw new Error("YOUTUBE_API_KEY_REQUIRED: La sélection contient des archives absentes du flux récent. Configurez la clé YouTube serveur puis réessayez.");
      }
      if(!allItems.length)throw new Error("YOUTUBE_EMPTY_SOURCE: Aucune vidéo accessible. Vérifiez la chaîne et réessayez.");

      counts.discovered = allItems.length;

      // 3. Traiter chaque vidéo
      for (const item of allItems) {
        const videoId = item.youtubeVideoId;
        if (!videoId) {
          counts.skipped++;
          continue;
        }

        // Si l'import initial cible une sélection explicite de vidéos
        if (selectedSet && !selectedSet.has(videoId)) {
          counts.skipped++;
          continue;
        }

        // An initial selection never restricts future uploads. Only import newly published
        // videos automatically; existing imports may still receive metadata updates,
        // and older videos can still enrich matching existing audio episodes without creating new ones.
        let mergeOnly = false;
        if(!isInitialImport){
          const cutoff=new Date(settings.futureSince || channelSync.createdAt).getTime();
          if(!item.pubDate || item.pubDate.getTime()<=cutoff){
            const existing=await prisma.youtubeImportedVideo.findUnique({where:{youtubeChannelId_videoId:{youtubeChannelId:channelSync.id,videoId}}});
            if(!existing){
              if(settings.autoMergeAudioEpisodes !== false){
                mergeOnly = true;
              } else {
                counts.skipped++;
                continue;
              }
            }
          }
        }
        if((item as any).embeddable===false){counts.failed++;errors.push(videoId+": intégration YouTube indisponible");continue;}

        // Filtrage des Shorts si excludeShorts est actif (par défaut true)
        // Les Shorts ne polluent jamais la table Episode ; si importShortsAsClips est actif (défaut true),
        // ils sont capturés en upsert idempotent dans la table Clip.
        const isShortForClip = isYouTubeShortForClip(item);
        const isShort =
          isShortForClip ||
          (item.durationSeconds > 0 && item.durationSeconds <= 180);

        if (settings.excludeShorts !== false && isShort) {
          if (settings.importShortsAsClips !== false && isShortForClip) {
            try {
              await ClipService.upsertYouTubeShortClip({
                youtubeVideoId: videoId,
                podcastId,
                title: item.title,
                description: item.description,
                thumbnailUrl: item.thumbnailUrl,
                durationSeconds: item.durationSeconds,
                publishedAt: item.pubDate,
              });
              upsertedShortIds.add(videoId);
            } catch (clipErr: any) {
              console.warn(`[YouTube Worker] Capture Short -> Clip ignorée (${videoId}):`, clipErr?.message || clipErr);
            }
          }
          counts.skipped++;
          continue;
        }

        // Vérification des filtres de mots-clés
        const titleLower = item.title.toLowerCase();
        const descLower = item.description.toLowerCase();

        if ((settings.filterKeywords || settings.includeKeywords)?.length) {
          const matchInc = (settings.filterKeywords || settings.includeKeywords || []).some(
            (k) => titleLower.includes(k.toLowerCase()) || descLower.includes(k.toLowerCase())
          );
          if (!matchInc) {
            counts.skipped++;
            continue;
          }
        }

        if (settings.excludeKeywords && settings.excludeKeywords.length > 0) {
          const matchExc = settings.excludeKeywords.some(
            (k) => titleLower.includes(k.toLowerCase()) || descLower.includes(k.toLowerCase())
          );
          if (matchExc) {
            counts.skipped++;
            continue;
          }
        }

        try {
          const outcome = await this.processVideoItem(
            channelSync.id,
            podcastId,
            item,
            settings,
            isInitialImport,
            { podcastName: podcast.name, mergeOnly }
          );
          counts[outcome]++;
        } catch (itemErr: any) {
          console.error(`[YouTube Worker] Erreur traitement vidéo ${videoId}:`, itemErr.message);
          counts.failed++;
          errors.push(videoId+": "+String(itemErr.message||"Import impossible").slice(0,150));
        }
      }

      // 3.5. Synchro automatique du flux RSS officiel des Shorts YouTube (playlist UUSH...)
      if (
        settings.importShortsAsClips !== false &&
        !selectedVideoIds &&
        channelSync.channelId?.startsWith("UC")
      ) {
        await this.syncChannelShortsFeed(channelSync.channelId, podcastId, upsertedShortIds);
      }

      // 4. Clôturer la synchronisation avec succès
      const nextSync = channelSync.syncEnabled ? new Date(now.getTime() + YOUTUBE_SYNC_INTERVAL_MS) : null;

      await prisma.youtubeSyncRun.update({
        where: { id: syncRun.id },
        data: {
          status: counts.failed ? "PARTIAL" : "SUCCESS",
          errorMessage: errors.length?errors.join("\n").slice(0,3000):null,
          completedAt: new Date(),
          videosDiscovered: counts.discovered,
          videosImported: counts.imported,
          videosUpdated: counts.updated,
          videosSkipped: counts.skipped,
          videosFailed: counts.failed,
        },
      });

      await prisma.youtubeChannelSync.update({
        where: { id: channelSync.id },
        data: {
          syncStatus: counts.failed ? "ERROR" : channelSync.syncEnabled ? "IDLE" : "PAUSED",
          errorMessage: errors.length?errors.join("\n").slice(0,3000):null,
          lastSyncAt: now,
          ...(counts.failed===0?{lastSuccessfulSyncAt:now}:{}),
          nextSyncAt: nextSync,
        },
      });
    } catch (err: any) {
      await prisma.youtubeSyncRun.update({
        where: { id: syncRun.id },
        data: {
          status: "FAILED",
          completedAt: new Date(),
          errorMessage: err?.message || "Erreur inconnue",
        },
      });

      await prisma.youtubeChannelSync.update({
        where: { id: channelSync.id },
        data: {
          syncStatus: "ERROR",
          lastSyncAt: now,
          nextSyncAt: channelSync.syncEnabled ? new Date(now.getTime() + YOUTUBE_ERROR_BACKOFF_MS) : null,
          errorMessage: err?.message || "Erreur lors de la synchronisation",
        },
      });

      throw err;
    }
  }

  /**
   * Interroge le flux RSS officiel des Shorts YouTube (`playlist_id=UUSH...`) d'une chaîne
   * et fait un upsert dans `Clip` sans jamais créer d'`Episode`.
   * Gère proprement le 404 lorsque la chaîne ne publie aucun Short.
   */
  static async syncChannelShortsFeed(
    channelId: string,
    podcastId: string,
    alreadySyncedIds?: Set<string>
  ): Promise<number> {
    if (!channelId || !channelId.startsWith("UC")) return 0;

    const shortsPlaylistId = `UUSH${channelId.slice(2)}`;
    const shortsFeedUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${shortsPlaylistId}`;

    let shortsItems: ParsedRssItem[] = [];
    try {
      const feedRes = await SsrfProtectionService.safeFetch(shortsFeedUrl);
      if (feedRes.status === 404) {
        return 0;
      }
      if (feedRes.status !== 200 || !feedRes.text) {
        console.warn(`[YouTube Worker] Flux Shorts UUSH indisponible (${shortsPlaylistId}): HTTP ${feedRes.status}`);
        return 0;
      }
      const parsed = RssParserService.parseXml(feedRes.text);
      shortsItems = parsed.items || [];
    } catch (err: any) {
      const status = err?.status || err?.statusCode;
      const msg = String(err?.message || err || "");
      if (status === 404 || /\b404\b/.test(msg) || msg.includes("HTTP_404")) {
        return 0;
      }
      console.warn(`[YouTube Worker] Lecture du flux Shorts UUSH (${shortsPlaylistId}):`, msg);
      return 0;
    }

    let syncedCount = 0;
    for (const shortItem of shortsItems) {
      const videoId = shortItem.youtubeVideoId;
      if (!videoId || alreadySyncedIds?.has(videoId)) continue;

      try {
        await ClipService.upsertYouTubeShortClip({
          youtubeVideoId: videoId,
          podcastId,
          title: shortItem.title,
          description: shortItem.description,
          thumbnailUrl: shortItem.thumbnailUrl,
          durationSeconds: shortItem.durationSeconds,
          publishedAt: shortItem.pubDate,
        });
        alreadySyncedIds?.add(videoId);
        syncedCount++;
      } catch (clipErr: any) {
        console.warn(`[YouTube Worker] Upsert Short UUSH -> Clip ignoré (${videoId}):`, clipErr?.message || clipErr);
      }
    }

    return syncedCount;
  }

  /**
   * Importe, fusionne avec un épisode audio existant, ou met à jour une vidéo YouTube.
   */
  static async processVideoItem(
    youtubeChannelId: string,
    podcastId: string,
    item: ParsedRssItem,
    settings: YouTubeImportSettings,
    isInitialImport: boolean,
    options: {
      podcastName?: string | null;
      mergeOnly?: boolean;
      db?: PrismaClient;
    } = {}
  ): Promise<"imported" | "updated" | "skipped"> {
    const db = options.db ?? prisma;
    const videoId = item.youtubeVideoId!;
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const embedUrl = `https://www.youtube-nocookie.com/embed/${videoId}`;

    // 1. Déduplication : Vérifier si cette vidéo est déjà répertoriée dans cette chaîne YouTube
    const existing = await db.youtubeImportedVideo.findUnique({
      where: {
        youtubeChannelId_videoId: {
          youtubeChannelId,
          videoId,
        },
      },
      include: {
        localEpisode: {
          include: {
            mediaSources: { select: { type: true } },
          },
        },
      },
    });

    if (existing) {
      if (!existing.localEpisodeId || !existing.localEpisode) {
        return "skipped"; // Épisode local supprimé explicitement par l'utilisateur
      }

      let hasChanged = false;
      const isMergedAudioEpisode =
        existing.localEpisode.creationSource !== "EXTERNAL_IMPORT" ||
        existing.localEpisode.mediaSources.some((s) => s.type === "AUDIO");

      if (isMergedAudioEpisode) {
        // Épisode audio fusionné : ne jamais écraser le titre ou la description audio
        if (!existing.localEpisode.cover && item.thumbnailUrl) {
          await db.episode.update({
            where: { id: existing.localEpisodeId },
            data: { cover: item.thumbnailUrl },
          });
          hasChanged = true;
        }
        if (existing.sourceHash !== item.fingerprint) {
          await db.youtubeImportedVideo.update({
            where: { id: existing.id },
            data: { sourceHash: item.fingerprint, videoTitle: item.title },
          });
          hasChanged = true;
        }
        return hasChanged ? "updated" : "skipped";
      }

      // Protection des modifications éditoriales locales
      const isProtected = settings.keepManualEdits && existing.localEpisode.isManuallyEdited;

      if (!isProtected && existing.sourceHash !== item.fingerprint) {
        await db.episode.update({
          where: { id: existing.localEpisodeId },
          data: {
            title: item.title,
            description: item.description,
            cover: item.thumbnailUrl || existing.localEpisode.cover,
          },
        });

        await db.youtubeImportedVideo.update({
          where: { id: existing.id },
          data: { sourceHash: item.fingerprint, videoTitle: item.title },
        });

        hasChanged = true;
      }

      return hasChanged ? "updated" : "skipped";
    }

    // 2. Déduplication croisée : Vérifier si un épisode de cette émission a déjà cette source YouTube
    const existingSource = await db.mediaSource.findFirst({
      where: {
        episode: { podcastId },
        type: "VIDEO",
        provider: "YOUTUBE",
        externalId: videoId,
      },
    });

    if (existingSource) {
      // Enregistrer le lien dans youtubeImportedVideo pour mémoire
      await db.youtubeImportedVideo.create({
        data: {
          youtubeChannelId,
          videoId,
          videoTitle: item.title,
          videoUrl: canonicalUrl,
          publishedAt: item.pubDate,
          sourceHash: item.fingerprint,
          status: "IMPORTED",
          localEpisodeId: existingSource.episodeId,
        },
      });
      return "skipped";
    }

    // 2.5. Fusion automatique YouTube ↔ Audio : chercher un épisode audio existant correspondant dans cette émission
    if (settings.autoMergeAudioEpisodes !== false) {
      const audioCandidates = await db.episode.findMany({
        where: {
          podcastId,
          status: { not: "ARCHIVED" },
          mediaSources: { some: { type: "AUDIO" } },
          NOT: {
            mediaSources: {
              some: { type: "VIDEO", provider: "YOUTUBE" },
            },
          },
        },
        select: {
          id: true,
          title: true,
          publishedAt: true,
          durationSeconds: true,
          episodeNumber: true,
          episodeType: true,
          cover: true,
          season: { select: { number: true } },
        },
      });

      const match = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
        {
          videoId,
          title: item.title,
          publishedAt: item.pubDate,
          durationSeconds: item.durationKnown ? item.durationSeconds : null,
        },
        audioCandidates.map((ep) => ({
          id: ep.id,
          title: ep.title,
          publishedAt: ep.publishedAt,
          durationSeconds: ep.durationSeconds,
          episodeNumber: ep.episodeNumber,
          seasonNumber: ep.season?.number ?? null,
          episodeType: ep.episodeType,
          cover: ep.cover,
        })),
        options.podcastName
      );

      if (match) {
        const merged = await db.$transaction(async (tx) => {
          const alreadyHasYoutube = await tx.mediaSource.findFirst({
            where: {
              episodeId: match.episode.id,
              type: "VIDEO",
              provider: "YOUTUBE",
            },
            select: { id: true },
          });
          if (alreadyHasYoutube) return false;

          await tx.mediaSource.updateMany({
            where: {
              episodeId: match.episode.id,
              type: "VIDEO",
              isPrimaryVideo: true,
            },
            data: { isPrimaryVideo: false },
          });

          await tx.mediaSource.create({
            data: {
              episodeId: match.episode.id,
              type: "VIDEO",
              sourceType: "RSS_FEED",
              provider: "YOUTUBE",
              playbackMode: "EMBED",
              isPrimaryVideo: true,
              isPrimaryAudio: false,
              externalId: videoId,
              externalUrl: canonicalUrl,
              embedUrl,
              durationSeconds: item.durationSeconds > 0 ? item.durationSeconds : null,
              mimeType: "video/youtube",
              status: "ACTIVE",
            },
          });

          const episodePatch: Record<string, unknown> = {
            youtubeVideoId: videoId,
            videoUrl: canonicalUrl,
            linkedBy: "AUTO",
          };
          if (!match.episode.cover && item.thumbnailUrl) {
            episodePatch.cover = item.thumbnailUrl;
          }
          if (
            (!match.episode.durationSeconds || match.episode.durationSeconds <= 0) &&
            item.durationSeconds > 0
          ) {
            episodePatch.durationSeconds = item.durationSeconds;
          }
          if (Object.keys(episodePatch).length > 0) {
            await tx.episode.update({
              where: { id: match.episode.id },
              data: episodePatch,
            });
          }

          await tx.youtubeImportedVideo.create({
            data: {
              youtubeChannelId,
              videoId,
              videoTitle: item.title,
              videoUrl: canonicalUrl,
              publishedAt: item.pubDate,
              sourceHash: item.fingerprint,
              status: "IMPORTED",
              localEpisodeId: match.episode.id,
            },
          });

          return true;
        });

        if (merged) {
          console.log(
            `[YouTube Worker] Fusion auto vidéo ${videoId} → épisode audio "${match.episode.title}" (${match.episode.id}) [score=${match.score}, ${match.reason}]`
          );
          return "updated";
        }
      }
    }

    // Mode enrichissement uniquement (anciennes vidéos antérieures à futureSince) : ne crée pas de nouvel épisode
    if (options.mergeOnly) {
      return "skipped";
    }

    // 3. Génération d'un slug unique pour l'épisode
    const slugBase = slugify(item.title) || `video-${videoId}`;
    let slug = slugBase;
    let c = 1;
    while (await db.episode.findUnique({ where: { podcastId_slug: { podcastId, slug } } })) {
      c++;
      slug = `${slugBase}-${c}`;
    }

    // 4. Déterminer le statut de publication
    // Brouillon par défaut. La publication automatique n'est appliquée que si explicitement activée.
    const status = settings.autoPublish ? "PUBLISHED" : "DRAFT";

    let createdEpisodeId: string | null = null;

    // 5. Création atomique de l'épisode et de sa source vidéo YouTube
    await db.$transaction(async (tx) => {
      const episode = await tx.episode.create({
        data: {
          podcastId,
          title: item.title,
          slug,
          description: item.description,
          durationSeconds: item.durationSeconds || 0,
          publishedAt: item.pubDate || new Date(),
          status,
          creationSource: "EXTERNAL_IMPORT",
          isManuallyEdited: false,
          youtubeVideoId: videoId,
          videoUrl: canonicalUrl,
          cover: item.thumbnailUrl,
          audioVideoSyncMode: "EXACT",
          audioVideoOffsetSeconds: 0,
          mediaSources: {
            create: {
              type: "VIDEO",
              sourceType: "RSS_FEED",
              provider: "YOUTUBE",
              playbackMode: "EMBED",
              isPrimaryVideo: true,
              isPrimaryAudio: false,
              externalId: videoId,
              externalUrl: canonicalUrl,
              embedUrl,
              durationSeconds: item.durationSeconds > 0 ? item.durationSeconds : null,
              mimeType: "video/youtube",
              status: "ACTIVE",
            },
          },
        },
      });

      createdEpisodeId = episode.id;

      await tx.youtubeImportedVideo.create({
        data: {
          youtubeChannelId,
          videoId,
          videoTitle: item.title,
          videoUrl: canonicalUrl,
          publishedAt: item.pubDate,
          sourceHash: item.fingerprint,
          status: "IMPORTED",
          localEpisodeId: episode.id,
        },
      });
    });

    // 6. Notification silencieuse lors de l'import initial / historique.
    // Seules les nouvelles publications confirmées lors de synchronisations ultérieures déclenchent une notification.
    if (!isInitialImport && status === "PUBLISHED" && createdEpisodeId) {
      void NotificationService.notifyFollowersOfEpisode(createdEpisodeId);
    }

    return "imported";
  }
}
