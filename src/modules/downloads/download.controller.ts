import { Response } from "express";
import { DownloadService, DownloadServiceError } from "./download.service.js";
import { sendSuccess, sendError } from "../../utils/response.js";
import { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";

function isAdminUser(req: AuthenticatedRequest): boolean {
  return Boolean(req.user?.roles?.some((r) => ["ADMIN", "SUPER_ADMIN"].includes(r.toUpperCase())));
}

function handleDownloadError(res: Response, error: any) {
  if (error instanceof DownloadServiceError) {
    return sendError(res, error.message, error.code, error.statusCode);
  }
  return sendError(res, error?.message || "Une erreur est survenue.");
}

export class DownloadController {
  /**
   * Liste la file de téléchargement à distance (PENDING par défaut)
   * GET /api/v1/me/download-queue | GET /api/me/download-queue
   */
  static async getDownloadQueue(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const rawStatus = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "PENDING";
      const allowedStatuses = new Set(["PENDING", "COMPLETED", "CANCELLED", "ALL"]);
      if (!allowedStatuses.has(rawStatus)) {
        return sendError(res, "Statut de file invalide (PENDING, COMPLETED, CANCELLED ou ALL).", "VALIDATION_ERROR", 400);
      }

      const items = await DownloadService.getDownloadQueue(req.user.id, {
        status: rawStatus as "PENDING" | "COMPLETED" | "CANCELLED" | "ALL",
        isAdmin: isAdminUser(req),
      });
      return sendSuccess(res, items, { total: items.length });
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Ajoute ou réactive un épisode en PENDING pour téléchargement sur le téléphone
   * POST /api/v1/me/download-queue | POST /api/me/download-queue
   */
  static async enqueueDownload(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const { episodeId, requestedFrom, clientSource } = req.body || {};
      if (!episodeId || typeof episodeId !== "string") {
        return sendError(res, "L'identifiant de l'épisode est obligatoire.", "VALIDATION_ERROR", 400);
      }

      const item = await DownloadService.enqueueDownload(req.user.id, episodeId, {
        requestedFrom: typeof requestedFrom === "string" ? requestedFrom : typeof clientSource === "string" ? clientSource : "WEB",
        isAdmin: isAdminUser(req),
      });
      return sendSuccess(res, item, null, 201);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Marque une demande de téléchargement comme COMPLETED (appelé par l'app mobile)
   * PATCH /api/v1/me/download-queue/:episodeId/complete | PATCH /api/me/download-queue/:episodeId/complete
   */
  static async completeDownload(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const item = await DownloadService.completeDownloadRequest(req.user.id, req.params.episodeId);
      return sendSuccess(res, item);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Annule/retire un épisode de la file de téléchargement à distance
   * DELETE /api/v1/me/download-queue/:episodeId | DELETE /api/me/download-queue/:episodeId
   */
  static async cancelDownload(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await DownloadService.cancelDownloadRequest(req.user.id, req.params.episodeId);
      return sendSuccess(res, result);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Lit les préférences Smart Téléchargement de l'utilisateur
   * GET /api/v1/me/smart-downloads | GET /api/me/smart-downloads
   */
  static async getSmartDownloads(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const settings = await DownloadService.getSmartDownloadSettings(req.user.id);
      return sendSuccess(res, settings);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Met à jour les préférences Smart Téléchargement de l'utilisateur
   * PATCH /api/v1/me/smart-downloads | PATCH /api/me/smart-downloads
   */
  static async updateSmartDownloads(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const settings = await DownloadService.updateSmartDownloadSettings(req.user.id, req.body);
      return sendSuccess(res, settings);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Enregistrement / heartbeat de l'appareil mobile
   * POST /api/v1/downloads/device-sync
   */
  static async syncDevice(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await DownloadService.syncDevice(req.user.id, req.body);
      return sendSuccess(res, result);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Vérifie si l'utilisateur possède un appareil mobile connecté
   * GET /api/v1/downloads/device-status
   */
  static async getDeviceStatus(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const status = await DownloadService.getMobileDeviceStatus(req.user.id);
      return sendSuccess(res, status);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Envoie un ordre de téléchargement distant depuis le web vers le mobile (legacy)
   * POST /api/v1/downloads/remote-queue
   */
  static async queueRemoteDownload(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const { episodeId, clientSource } = req.body;
      if (!episodeId) {
        return sendError(res, "L'identifiant de l'épisode est obligatoire", "BAD_REQUEST", 400);
      }
      const result = await DownloadService.queueRemoteDownload(
        req.user.id,
        episodeId,
        clientSource || "WEB"
      );
      return sendSuccess(res, result);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Récupère la liste des téléchargements en attente (appelé par le mobile - legacy)
   * GET /api/v1/downloads/remote-queue
   */
  static async getPendingRemoteDownloads(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const items = await DownloadService.getPendingRemoteDownloads(req.user.id);
      return sendSuccess(res, items);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }

  /**
   * Confirme la prise en compte / fin d'un téléchargement distant (legacy)
   * POST /api/v1/downloads/remote-queue/:id/ack
   */
  static async ackRemoteDownload(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const queueId = req.params.id;
      const { status } = req.body;
      const result = await DownloadService.ackRemoteDownload(
        req.user.id,
        queueId,
        status || "COMPLETED"
      );
      return sendSuccess(res, result);
    } catch (error: any) {
      return handleDownloadError(res, error);
    }
  }
}
