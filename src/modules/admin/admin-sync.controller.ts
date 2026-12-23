import { Response } from "express";
import { prisma } from "../../config/prisma.js";
import { sendError, sendSuccess } from "../../utils/response.js";
import type { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";

export class AdminSyncController {
  /** POST /admin/podcasts/:id/sync — force la synchronisation RSS et/ou YouTube d'une émission. */
  static async syncNow(req: AuthenticatedRequest, res: Response) {
    try {
      const podcast = await prisma.podcast.findFirst({
        where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
        include: { rssFeed: true, youtubeChannel: true },
      });
      if (!podcast) return sendError(res, "Émission introuvable", "NOT_FOUND", 404);
      if (!podcast.rssFeed && !podcast.youtubeChannel) {
        return sendError(res, "Aucune source RSS ou YouTube liée à cette émission.", "NO_SOURCE", 400);
      }

      const queued: string[] = [];
      if (podcast.rssFeed) {
        await prisma.jobQueueItem.create({
          data: {
            queueName: "rss-importer",
            jobType: "RSS_SYNC_FEED",
            payload: { rssFeedId: podcast.rssFeed.id, podcastId: podcast.id, feedUrl: podcast.rssFeed.url, manual: true },
          },
        });
        queued.push("RSS");
      }
      if (podcast.youtubeChannel) {
        await prisma.jobQueueItem.create({
          data: {
            queueName: "youtube-importer",
            jobType: "YOUTUBE_SYNC_FEED",
            payload: { youtubeChannelSyncId: podcast.youtubeChannel.id, podcastId: podcast.id, manual: true },
            status: "PENDING",
          },
        });
        queued.push("YOUTUBE");
      }
      return sendSuccess(res, { podcastId: podcast.id, queued }, "Synchronisation planifiée.");
    } catch (err: any) {
      return sendError(res, err.message, "ADMIN_SYNC_ERROR", 400);
    }
  }
}
