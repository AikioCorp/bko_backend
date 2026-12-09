import { z } from "zod";
import { SubscriptionStatus } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { formatEpisodeWithMediaFlags, redactPremiumEpisodeMedia } from "../../utils/episode.js";

export class DownloadServiceError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 400) {
    super(message);
    this.name = "DownloadServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const DEFAULT_SMART_DOWNLOAD_SETTINGS = {
  smartDownloadsEnabled: false,
  wifiOnly: true,
  autoDeletePlayed: true,
  maxEpisodesPerShow: 2,
} as const;

export const updateSmartDownloadSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    smartDownloadsEnabled: z.boolean().optional(),
    wifiOnly: z.boolean().optional(),
    autoDeletePlayed: z.boolean().optional(),
    maxEpisodesPerShow: z.number().int().min(1).max(20).optional(),
  })
  .strict();

export type UpdateSmartDownloadSettingsInput = z.infer<typeof updateSmartDownloadSettingsSchema>;

export function formatSmartDownloadSettings(
  record?: {
    smartDownloadsEnabled: boolean;
    wifiOnly: boolean;
    autoDeletePlayed: boolean;
    maxEpisodesPerShow: number;
    updatedAt?: Date | null;
  } | null
) {
  const enabled = record?.smartDownloadsEnabled ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.smartDownloadsEnabled;
  return {
    enabled,
    smartDownloadsEnabled: enabled,
    wifiOnly: record?.wifiOnly ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.wifiOnly,
    autoDeletePlayed: record?.autoDeletePlayed ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.autoDeletePlayed,
    maxEpisodesPerShow: record?.maxEpisodesPerShow ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.maxEpisodesPerShow,
    updatedAt: record?.updatedAt ?? null,
  };
}

const downloadEpisodeInclude = {
  podcast: {
    select: {
      id: true,
      slug: true,
      name: true,
      cover: true,
      isPremium: true,
    },
  },
  mediaSources: {
    include: {
      mediaAsset: {
        select: {
          status: true,
          durationSeconds: true,
          mimeType: true,
        },
      },
    },
  },
} as const;

export function formatDownloadQueueItem(item: any, hasAccess = true) {
  const flagged = formatEpisodeWithMediaFlags(item.episode);
  const safeEpisode = redactPremiumEpisodeMedia(flagged, hasAccess);
  const primaryAudioSource = safeEpisode?.primaryAudioSource ?? null;
  const audioUrl: string | null = primaryAudioSource?.externalUrl ?? null;
  const durationSeconds: number =
    safeEpisode?.durationSeconds ||
    primaryAudioSource?.durationSeconds ||
    primaryAudioSource?.mediaAsset?.durationSeconds ||
    0;
  const cover: string | null = safeEpisode?.cover || safeEpisode?.podcast?.cover || null;

  return {
    id: item.id,
    userId: item.userId,
    episodeId: item.episodeId,
    status: item.status,
    requestedFrom: item.requestedFrom ?? "WEB",
    createdAt: item.createdAt,
    updatedAt: item.updatedAt ?? item.createdAt,
    completedAt: item.completedAt ?? null,
    audioUrl,
    title: safeEpisode?.title ?? "",
    slug: safeEpisode?.slug ?? "",
    durationSeconds,
    cover,
    publishedAt: safeEpisode?.publishedAt ?? null,
    podcast: safeEpisode?.podcast
      ? {
          id: safeEpisode.podcast.id,
          slug: safeEpisode.podcast.slug,
          name: safeEpisode.podcast.name,
          cover: safeEpisode.podcast.cover,
        }
      : null,
    episode: safeEpisode
      ? {
          ...safeEpisode,
          durationSeconds,
          audioUrl,
        }
      : null,
  };
}

export class DownloadService {
  private static async checkUserPremiumAccess(
    userId: string,
    episodeIds: string[],
    isAdmin = false,
    db: any = prisma
  ): Promise<{ hasActiveSubscription: boolean; purchasedEpisodeIds: Set<string> }> {
    if (isAdmin || episodeIds.length === 0) {
      return { hasActiveSubscription: isAdmin, purchasedEpisodeIds: new Set() };
    }

    const now = new Date();
    const [activeSub, purchased] = await Promise.all([
      db.userSubscription?.findFirst
        ? db.userSubscription.findFirst({
            where: {
              userId,
              status: SubscriptionStatus.ACTIVE,
              currentPeriodEnd: { gt: now },
            },
            select: { id: true },
          })
        : Promise.resolve(null),
      db.paymentTransaction?.findMany
        ? db.paymentTransaction.findMany({
            where: {
              userId,
              episodeId: { in: episodeIds },
              status: "SUCCESS",
            },
            select: { episodeId: true },
          })
        : Promise.resolve([]),
    ]);

    return {
      hasActiveSubscription: Boolean(activeSub),
      purchasedEpisodeIds: new Set(
        (purchased || []).map((p: any) => p.episodeId).filter((id: unknown): id is string => typeof id === "string")
      ),
    };
  }

  /**
   * Liste la file de téléchargement à distance de l'utilisateur (PENDING par défaut).
   */
  static async getDownloadQueue(
    userId: string,
    options?: {
      status?: "PENDING" | "COMPLETED" | "CANCELLED" | "ALL";
      isAdmin?: boolean;
      db?: any;
    }
  ) {
    const db = options?.db ?? prisma;
    const status = options?.status ?? "PENDING";

    const items = await db.remoteDownloadRequest.findMany({
      where: {
        userId,
        ...(status !== "ALL" ? { status } : {}),
      },
      orderBy: { createdAt: "asc" },
      include: {
        episode: {
          include: downloadEpisodeInclude,
        },
      },
    });

    const premiumEpisodeIds = items
      .filter((item: any) => item.episode && (item.episode.isPremium || item.episode.podcast?.isPremium))
      .map((item: any) => item.episodeId);

    const access =
      premiumEpisodeIds.length > 0
        ? await this.checkUserPremiumAccess(userId, premiumEpisodeIds, Boolean(options?.isAdmin), db)
        : { hasActiveSubscription: true, purchasedEpisodeIds: new Set<string>() };

    return items
      .filter((item: any) => Boolean(item.episode))
      .map((item: any) => {
        const isPremium = Boolean(item.episode.isPremium || item.episode.podcast?.isPremium);
        const hasAccess =
          !isPremium ||
          Boolean(options?.isAdmin) ||
          access.hasActiveSubscription ||
          access.purchasedEpisodeIds.has(item.episodeId);
        return formatDownloadQueueItem(item, hasAccess);
      });
  }

  /**
   * Ajoute ou réactive un épisode en PENDING dans la file de téléchargement à distance.
   */
  static async enqueueDownload(
    userId: string,
    episodeId: string,
    options?: {
      requestedFrom?: string;
      isAdmin?: boolean;
      db?: any;
    }
  ) {
    const db = options?.db ?? prisma;
    const cleanEpisodeId = typeof episodeId === "string" ? episodeId.trim() : "";
    if (!cleanEpisodeId) {
      throw new DownloadServiceError("L'identifiant de l'épisode est obligatoire.", "VALIDATION_ERROR", 400);
    }

    const episode = await db.episode.findUnique({
      where: { id: cleanEpisodeId },
      include: downloadEpisodeInclude,
    });

    if (!episode) {
      throw new DownloadServiceError("Épisode introuvable.", "EPISODE_NOT_FOUND", 404);
    }

    const isPremium = Boolean(episode.isPremium || episode.podcast?.isPremium);
    if (isPremium && !options?.isAdmin) {
      const access = await this.checkUserPremiumAccess(userId, [cleanEpisodeId], false, db);
      if (!access.hasActiveSubscription && !access.purchasedEpisodeIds.has(cleanEpisodeId)) {
        throw new DownloadServiceError(
          "Accès premium requis pour télécharger cet épisode.",
          "PREMIUM_ACCESS_REQUIRED",
          403
        );
      }
    }

    const requestedFrom = (options?.requestedFrom || "WEB").trim().toUpperCase() || "WEB";

    const record = await db.remoteDownloadRequest.upsert({
      where: {
        userId_episodeId: {
          userId,
          episodeId: cleanEpisodeId,
        },
      },
      create: {
        userId,
        episodeId: cleanEpisodeId,
        status: "PENDING",
        requestedFrom,
        completedAt: null,
      },
      update: {
        status: "PENDING",
        requestedFrom,
        completedAt: null,
      },
      include: {
        episode: {
          include: downloadEpisodeInclude,
        },
      },
    });

    const mobileStatus = await this.getMobileDeviceStatus(userId, db).catch(() => ({
      hasActiveMobile: false,
      device: null,
    }));

    return {
      ...formatDownloadQueueItem(record, true),
      hasActiveMobile: mobileStatus.hasActiveMobile,
      device: mobileStatus.device,
    };
  }

  /**
   * Marque une demande de téléchargement distant comme COMPLETED (appelé par l'app mobile).
   */
  static async completeDownloadRequest(
    userId: string,
    episodeId: string,
    options?: {
      db?: any;
    }
  ) {
    const db = options?.db ?? prisma;
    const cleanEpisodeId = typeof episodeId === "string" ? episodeId.trim() : "";
    if (!cleanEpisodeId) {
      throw new DownloadServiceError("L'identifiant de l'épisode est obligatoire.", "VALIDATION_ERROR", 400);
    }

    const existing = await db.remoteDownloadRequest.findUnique({
      where: {
        userId_episodeId: {
          userId,
          episodeId: cleanEpisodeId,
        },
      },
    });

    if (!existing) {
      throw new DownloadServiceError(
        "Demande de téléchargement introuvable pour cet épisode.",
        "DOWNLOAD_REQUEST_NOT_FOUND",
        404
      );
    }

    const updated = await db.remoteDownloadRequest.update({
      where: {
        userId_episodeId: {
          userId,
          episodeId: cleanEpisodeId,
        },
      },
      data: {
        status: "COMPLETED",
        completedAt: existing.status === "COMPLETED" && existing.completedAt ? existing.completedAt : new Date(),
      },
      include: {
        episode: {
          include: downloadEpisodeInclude,
        },
      },
    });

    return formatDownloadQueueItem(updated, true);
  }

  /**
   * Annule/retire un épisode de la file de téléchargement à distance (passe en CANCELLED).
   */
  static async cancelDownloadRequest(
    userId: string,
    episodeId: string,
    options?: {
      db?: any;
    }
  ) {
    const db = options?.db ?? prisma;
    const cleanEpisodeId = typeof episodeId === "string" ? episodeId.trim() : "";
    if (!cleanEpisodeId) {
      throw new DownloadServiceError("L'identifiant de l'épisode est obligatoire.", "VALIDATION_ERROR", 400);
    }

    const existing = await db.remoteDownloadRequest.findUnique({
      where: {
        userId_episodeId: {
          userId,
          episodeId: cleanEpisodeId,
        },
      },
    });

    if (!existing) {
      return {
        cancelled: true,
        id: null,
        episodeId: cleanEpisodeId,
        status: "CANCELLED" as const,
      };
    }

    const updated = await db.remoteDownloadRequest.update({
      where: {
        userId_episodeId: {
          userId,
          episodeId: cleanEpisodeId,
        },
      },
      data: {
        status: "CANCELLED",
        completedAt: null,
      },
    });

    return {
      cancelled: true,
      id: updated.id,
      episodeId: updated.episodeId,
      status: updated.status,
    };
  }

  /**
   * Lit les préférences Smart Téléchargement de l'utilisateur (avec valeurs par défaut).
   */
  static async getSmartDownloadSettings(userId: string, options?: { db?: any }) {
    const db = options?.db ?? prisma;
    const record = await db.userDownloadSettings.findUnique({
      where: { userId },
    });
    return formatSmartDownloadSettings(record);
  }

  /**
   * Met à jour les préférences Smart Téléchargement de l'utilisateur.
   */
  static async updateSmartDownloadSettings(
    userId: string,
    rawInput: unknown,
    options?: { db?: any }
  ) {
    const db = options?.db ?? prisma;
    const parsed = updateSmartDownloadSettingsSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new DownloadServiceError(
        issue ? `Paramètre invalide (${issue.path.join(".") || "body"}): ${issue.message}` : "Paramètres invalides.",
        "VALIDATION_ERROR",
        400
      );
    }

    const data = parsed.data;
    const resolvedEnabled =
      data.enabled !== undefined
        ? data.enabled
        : data.smartDownloadsEnabled !== undefined
          ? data.smartDownloadsEnabled
          : undefined;

    const updateData: {
      smartDownloadsEnabled?: boolean;
      wifiOnly?: boolean;
      autoDeletePlayed?: boolean;
      maxEpisodesPerShow?: number;
    } = {};

    if (resolvedEnabled !== undefined) updateData.smartDownloadsEnabled = resolvedEnabled;
    if (data.wifiOnly !== undefined) updateData.wifiOnly = data.wifiOnly;
    if (data.autoDeletePlayed !== undefined) updateData.autoDeletePlayed = data.autoDeletePlayed;
    if (data.maxEpisodesPerShow !== undefined) updateData.maxEpisodesPerShow = data.maxEpisodesPerShow;

    const record = await db.userDownloadSettings.upsert({
      where: { userId },
      create: {
        userId,
        smartDownloadsEnabled: resolvedEnabled ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.smartDownloadsEnabled,
        wifiOnly: data.wifiOnly ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.wifiOnly,
        autoDeletePlayed: data.autoDeletePlayed ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.autoDeletePlayed,
        maxEpisodesPerShow: data.maxEpisodesPerShow ?? DEFAULT_SMART_DOWNLOAD_SETTINGS.maxEpisodesPerShow,
      },
      update: updateData,
    });

    return formatSmartDownloadSettings(record);
  }

  /**
   * Enregistre ou met à jour la présence d'un appareil mobile actif pour l'utilisateur.
   */
  static async syncDevice(
    userId: string,
    data: {
      deviceType?: string;
      deviceName?: string;
      osVersion?: string;
      appVersion?: string;
      deviceFingerprint?: string;
    }
  ) {
    const deviceType = (data.deviceType || "MOBILE").toUpperCase();
    const now = new Date();

    let device = null;
    if (data.deviceFingerprint) {
      device = await prisma.device.findFirst({
        where: { userId, deviceFingerprint: data.deviceFingerprint },
      });
    }

    if (!device) {
      device = await prisma.device.findFirst({
        where: { userId, deviceType },
        orderBy: { lastActiveAt: "desc" },
      });
    }

    if (device) {
      return prisma.device.update({
        where: { id: device.id },
        data: {
          lastActiveAt: now,
          deviceName: data.deviceName || device.deviceName,
          osVersion: data.osVersion || device.osVersion,
          appVersion: data.appVersion || device.appVersion,
        },
      });
    }

    return prisma.device.create({
      data: {
        userId,
        deviceType,
        deviceName: data.deviceName || (deviceType === "MOBILE" ? "Téléphone mobile" : "Navigateur Web"),
        osVersion: data.osVersion,
        appVersion: data.appVersion,
        deviceFingerprint: data.deviceFingerprint,
        lastActiveAt: now,
      },
    });
  }

  /**
   * Vérifie si l'utilisateur possède au moins un appareil mobile actif (dans les 30 derniers jours).
   */
  static async getMobileDeviceStatus(userId: string, db: any = prisma) {
    if (!db?.device?.findFirst) {
      return { hasActiveMobile: false, device: null };
    }
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const mobileDevice = await db.device.findFirst({
      where: {
        userId,
        deviceType: "MOBILE",
        lastActiveAt: { gte: thirtyDaysAgo },
      },
      orderBy: { lastActiveAt: "desc" },
    });

    if (!mobileDevice) {
      return {
        hasActiveMobile: false,
        device: null,
      };
    }

    return {
      hasActiveMobile: true,
      device: {
        id: mobileDevice.id,
        deviceName: mobileDevice.deviceName,
        osVersion: mobileDevice.osVersion,
        appVersion: mobileDevice.appVersion,
        lastActiveAt: mobileDevice.lastActiveAt,
      },
    };
  }

  /**
   * Compatibilité descendante : met en file d'attente via l'ancien endpoint /downloads/remote-queue.
   */
  static async queueRemoteDownload(userId: string, episodeId: string, clientSource = "WEB") {
    const mobileStatus = await this.getMobileDeviceStatus(userId);
    if (!mobileStatus.hasActiveMobile) {
      return {
        queued: false,
        hasActiveMobile: false,
        device: null,
        message:
          "Aucun appareil mobile actif associé à ce compte. Veuillez vous connecter sur l'application mobile Bamako Podcast pour que vos téléchargements s'y lancent automatiquement.",
      };
    }

    const existing = await prisma.remoteDownloadRequest.findUnique({
      where: { userId_episodeId: { userId, episodeId } },
    });

    if (existing && existing.status === "PENDING") {
      return {
        queued: true,
        alreadyQueued: true,
        hasActiveMobile: true,
        device: mobileStatus.device,
        message: `Ce téléchargement est déjà en attente sur votre appareil (${mobileStatus.device?.deviceName || "Mobile"}). Il se lancera à l'ouverture de l'application.`,
      };
    }

    await this.enqueueDownload(userId, episodeId, { requestedFrom: clientSource });

    return {
      queued: true,
      alreadyQueued: false,
      hasActiveMobile: true,
      device: mobileStatus.device,
      message: `Téléchargement programmé ! Il démarrera automatiquement sur votre téléphone (${mobileStatus.device?.deviceName || "Mobile"}).`,
    };
  }

  /**
   * Compatibilité descendante : liste les ordres en attente pour /downloads/remote-queue.
   */
  static async getPendingRemoteDownloads(userId: string) {
    const items = await this.getDownloadQueue(userId, { status: "PENDING" });
    return items.map((item: any) => ({
      queueId: item.id,
      episodeId: item.episodeId,
      episode: item.episode,
      queuedAt: item.createdAt,
    }));
  }

  /**
   * Compatibilité descendante : confirme la fin d'un téléchargement distant via /downloads/remote-queue/:id/ack.
   */
  static async ackRemoteDownload(
    userId: string,
    queueId: string,
    status: "COMPLETED" | "FAILED" = "COMPLETED"
  ) {
    const reqItem = await prisma.remoteDownloadRequest.findUnique({
      where: { id: queueId },
    });

    if (reqItem) {
      if (reqItem.userId !== userId) {
        throw new DownloadServiceError("Accès refusé.", "FORBIDDEN", 403);
      }
      await prisma.remoteDownloadRequest.update({
        where: { id: queueId },
        data: {
          status: status === "COMPLETED" ? "COMPLETED" : "CANCELLED",
          completedAt: status === "COMPLETED" ? new Date() : null,
        },
      });
      return { success: true };
    }

    // Fallback sur les anciens JobQueueItem si des tâches préexistantes restent en attente
    const job = await prisma.jobQueueItem.findUnique({
      where: { id: queueId },
    });

    if (!job) {
      return { success: true };
    }

    const payload = job.payload as any;
    if (payload?.userId !== userId) {
      throw new DownloadServiceError("Accès refusé.", "FORBIDDEN", 403);
    }

    await prisma.jobQueueItem.update({
      where: { id: queueId },
      data: {
        status: status === "COMPLETED" ? "COMPLETED" : "FAILED",
        updatedAt: new Date(),
      },
    });

    return { success: true };
  }
}
