import { prisma } from "../../config/prisma.js";
import { Request, Response } from "express";
import { z } from "zod";
import { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";
import { sendError, sendSuccess } from "../../utils/response.js";
import { ClipService, ClipServiceError } from "./clip.service.js";

function handleClipError(res: Response, err: unknown) {
  if (err instanceof ClipServiceError) {
    return sendError(res, err.message, err.code, err.statusCode);
  }
  if (err instanceof z.ZodError) {
    return sendError(res, "Données de clip invalides.", "VALIDATION_ERROR", 400, err.flatten());
  }
  const message = err instanceof Error ? err.message : "Erreur interne sur le module Clips.";
  return sendError(res, message, "CLIP_ERROR", 500);
}

export class ClipController {
  // --- PUBLIC ---

  static async listPublic(req: Request, res: Response) {
    try {
      const userId = (req as AuthenticatedRequest).user?.id;
      const result = await ClipService.listPublicClips(req.query, userId);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  /** GET /podcasts/:id/clips — clips publiés d'une émission (id ou slug). */
  static async listByPodcast(req: Request, res: Response) {
    try {
      const userId = (req as AuthenticatedRequest).user?.id;
      const podcast = await prisma.podcast.findFirst({
        where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
        select: { id: true },
      });
      if (!podcast) return sendSuccess(res, { items: [], nextCursor: null, total: 0 });
      const result = await ClipService.listPublicClips({ ...req.query, podcastId: podcast.id }, userId);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async getPublicById(req: Request, res: Response) {
    try {
      const userId = (req as AuthenticatedRequest).user?.id;
      const result = await ClipService.getPublicClipById(req.params.id, userId);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async recordView(req: Request, res: Response) {
    try {
      const userId = (req as AuthenticatedRequest).user?.id;
      const result = await ClipService.incrementView(req.params.id, userId);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async clearSeen(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.clearSeenClips(req.user.id);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async toggleLike(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.toggleLike(req.params.id, req.user.id);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async listComments(req: Request, res: Response) {
    try {
      const viewer = (req as AuthenticatedRequest).user;
      const result = await ClipService.listClipComments(req.params.id, req.query, viewer);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async createComment(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.createClipComment(req.params.id, req.user, req.body);
      return sendSuccess(res, result, null, 201);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async toggleCommentLike(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.toggleClipCommentLike(
        req.params.clipId,
        req.params.commentId,
        req.user.id
      );
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async deleteComment(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.deleteClipComment(
        req.params.clipId,
        req.params.commentId,
        req.user
      );
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  // --- ADMIN ---

  static async adminList(req: AuthenticatedRequest, res: Response) {
    try {
      const result = await ClipService.listAdminClips(req.query);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async adminCreate(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const clip = await ClipService.createClip(req.user.id, req.body, { isAdmin: true });
      return sendSuccess(res, { clip }, null, 201);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async adminCreateUploadUrl(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.createUploadUrl(req.user.id, req.body);
      return sendSuccess(res, result, null, 201);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async adminUpdate(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const clip = await ClipService.updateClip(req.params.id, req.user.id, req.body, { isAdmin: true });
      return sendSuccess(res, { clip });
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async adminDelete(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.deleteClip(req.params.id, req.user.id, { isAdmin: true });
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  // --- CRÉATEUR ---

  static async creatorList(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.listCreatorClips(req.user.id, req.query);
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async creatorCreate(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const clip = await ClipService.createClip(req.user.id, req.body, { isAdmin: false });
      return sendSuccess(res, { clip }, null, 201);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async creatorCreateUploadUrl(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.createUploadUrl(req.user.id, req.body);
      return sendSuccess(res, result, null, 201);
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async creatorUpdate(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const clip = await ClipService.updateClip(req.params.id, req.user.id, req.body, { isAdmin: false });
      return sendSuccess(res, { clip });
    } catch (err) {
      return handleClipError(res, err);
    }
  }

  static async creatorDelete(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Non autorisé", "UNAUTHORIZED", 401);
      const result = await ClipService.deleteClip(req.params.id, req.user.id, { isAdmin: false });
      return sendSuccess(res, result);
    } catch (err) {
      return handleClipError(res, err);
    }
  }
}
