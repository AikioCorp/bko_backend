import { Response } from "express";
import { RssImportService } from "./rss-import.service.js";
import { RssImportError, describeRssError } from "./rss-errors.js";
import { RssUrlError } from "./rss-url.service.js";
import { sendSuccess, sendError } from "../../utils/response.js";
import { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";

export class RssController {
  static async previewFeed(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const targetUrl = req.body.feedUrl || req.body.url;
      if (!targetUrl) return sendError(res, "Lien du flux RSS requis", "VALIDATION_ERROR", 400);

      const podcastId = req.params.podcastId || req.body.podcastId || undefined;
      const preview = await RssImportService.previewFeed(req.user.id, targetUrl, podcastId);
      return sendSuccess(res, preview);
    } catch (error: any) {
      if (error instanceof RssImportError || error instanceof RssUrlError) {
        const info = describeRssError(error);
        return sendError(res, info.message, info.code, info.httpStatus);
      }
      if (error.message === "MARKET_RSS_IMPORT_DISABLED") {
        return sendError(res, "L'importation de flux RSS n'est pas activée pour ce pays", "MARKET_RSS_IMPORT_DISABLED", 403);
      }
      if (error.message === "RSS_SSRF_BLOCKED") {
        return sendError(res, "Lien RSS refusé (protection sécurité SSRF)", "SSRF_BLOCKED", 400);
      }
      return sendError(res, error.message || "Impossible d'analyser le flux RSS", "RSS_PREVIEW_ERROR", 400);
    }
  }

  static async connectFeed(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const { feedUrl, url, autoSync, importSettings, sourceAuthor } = req.body;
      const targetUrl = feedUrl || url;
      if (!targetUrl) return sendError(res, "Lien du flux RSS requis", "VALIDATION_ERROR", 400);
      const result = await RssImportService.connectFeed(req.user.id, req.params.podcastId, targetUrl, {
        autoSync: autoSync !== false,
        importSettings,
        sourceAuthor,
      });
      return sendSuccess(res, result, null, 201);
    } catch (error: any) {
      if (error instanceof RssImportError || error instanceof RssUrlError) {
        const info = describeRssError(error);
        return sendError(res, info.message, info.code, info.httpStatus);
      }
      if (error.message === "MARKET_RSS_IMPORT_DISABLED") {
        return sendError(res, "L'importation de flux RSS n'est pas activée pour ce pays", "MARKET_RSS_IMPORT_DISABLED", 403);
      }
      if (error.message === "RSS_SSRF_BLOCKED") {
        return sendError(res, "Lien RSS refusé (protection sécurité SSRF)", "SSRF_BLOCKED", 400);
      }
      return sendError(res, error.message || "Impossible de connecter le flux RSS", "RSS_CONNECT_ERROR", 400);
    }
  }

  static async togglePauseFeed(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await RssImportService.togglePauseFeed(req.user.id, req.params.podcastId);
      return sendSuccess(res, result);
    } catch (error: any) {
      return sendError(res, error.message);
    }
  }

  static async syncFeedNow(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await RssImportService.syncFeedNow(req.user.id, req.params.podcastId);
      return sendSuccess(res, result);
    } catch (error: any) {
      return sendError(res, error.message);
    }
  }

  static async disconnectFeed(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await RssImportService.disconnectFeed(req.user.id, req.params.podcastId);
      return sendSuccess(res, result);
    } catch (error: any) {
      return sendError(res, error.message);
    }
  }

  static async getFeedStatus(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const status = await RssImportService.getFeedStatus(req.user.id, req.params.podcastId);
      return sendSuccess(res, status);
    } catch (error: any) {
      return sendError(res, error.message);
    }
  }
}
