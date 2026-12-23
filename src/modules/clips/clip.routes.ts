import { Router } from "express";
import rateLimit from "express-rate-limit";
import { authenticateToken, optionalAuthenticateToken } from "../../middlewares/auth.middleware.js";
import { requirePermission } from "../../middlewares/permission.middleware.js";
import { requireStudioAccess } from "../../middlewares/studio.middleware.js";
import { ClipController } from "./clip.controller.js";

const clipViewLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 60 : 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `clip-view:${req.ip}:${req.params.id}`,
  validate: { keyGeneratorIpFallback: false },
  message: {
    success: false,
    error: { code: "TOO_MANY_REQUESTS", message: "Trop d'évènements de vue sur ce clip." },
  },
});

const clipCommentLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 15 : 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `clip-comment:${(req as any).user?.id || req.ip}:${req.params.id}`,
  validate: { keyGeneratorIpFallback: false },
  message: {
    success: false,
    error: {
      code: "TOO_MANY_REQUESTS",
      message: "Trop de commentaires envoyés en peu de temps. Réessayez dans un instant.",
    },
  },
});

export const clipRouter = Router();

// --- CLIPS PUBLICS (/api/v1/clips) ---
clipRouter.get("/clips", optionalAuthenticateToken, ClipController.listPublic);
clipRouter.get("/podcasts/:id/clips", optionalAuthenticateToken, ClipController.listByPodcast);
clipRouter.delete("/clips/seen", authenticateToken, ClipController.clearSeen);
clipRouter.get("/clips/:id/share", async (req, res) => {
  try {
    const { prisma } = await import("../../config/prisma.js");
    const clip = await prisma.clip.findFirst({
      where: { id: req.params.id, status: "PUBLISHED" },
      select: { id: true, title: true, thumbnailUrl: true, podcast: { select: { name: true } } },
    });
    if (!clip) return res.status(404).json({ success: false, error: { code: "CLIP_NOT_FOUND", message: "Clip introuvable." } });
    const base = (process.env.APP_URL || "https://www.bamakopodcast.studio").replace(/\/$/, "");
    return res.json({
      success: true,
      data: {
        url: `${base}/clips/${clip.id}`,
        deepLink: `bamakopodcast://clips/${clip.id}`,
        title: clip.title,
        podcastName: clip.podcast?.name ?? null,
        thumbnail: clip.thumbnailUrl ?? null,
      },
    });
  } catch {
    return res.status(500).json({ success: false, error: { code: "INTERNAL_ERROR", message: "Erreur serveur." } });
  }
});
clipRouter.get("/clips/:id", optionalAuthenticateToken, ClipController.getPublicById);
clipRouter.post("/clips/:id/view", clipViewLimiter, optionalAuthenticateToken, ClipController.recordView);
clipRouter.post("/clips/:id/like", authenticateToken, ClipController.toggleLike);
clipRouter.get("/clips/:id/comments", optionalAuthenticateToken, ClipController.listComments);
clipRouter.post(
  "/clips/:id/comments",
  authenticateToken,
  clipCommentLimiter,
  ClipController.createComment
);
clipRouter.post(
  "/clips/:clipId/comments/:commentId/like",
  authenticateToken,
  ClipController.toggleCommentLike
);
clipRouter.delete(
  "/clips/:clipId/comments/:commentId",
  authenticateToken,
  ClipController.deleteComment
);

// --- CLIPS ADMIN (/api/v1/admin/clips) ---
clipRouter.get("/admin/clips", authenticateToken, requirePermission("catalog.view"), ClipController.adminList);
clipRouter.post("/admin/clips", authenticateToken, requirePermission("catalog.create"), ClipController.adminCreate);
clipRouter.post(
  "/admin/clips/upload-url",
  authenticateToken,
  requirePermission("catalog.create"),
  ClipController.adminCreateUploadUrl
);
clipRouter.patch("/admin/clips/:id", authenticateToken, requirePermission("catalog.edit"), ClipController.adminUpdate);
clipRouter.put("/admin/clips/:id", authenticateToken, requirePermission("catalog.edit"), ClipController.adminUpdate);
clipRouter.delete("/admin/clips/:id", authenticateToken, requirePermission("catalog.delete"), ClipController.adminDelete);

// --- CLIPS CRÉATEUR (/api/v1/creator/clips) ---
clipRouter.get("/creator/clips", authenticateToken, requireStudioAccess, ClipController.creatorList);
clipRouter.post("/creator/clips", authenticateToken, requireStudioAccess, ClipController.creatorCreate);
clipRouter.post("/creator/clips/upload-url", authenticateToken, requireStudioAccess, ClipController.creatorCreateUploadUrl);
clipRouter.patch("/creator/clips/:id", authenticateToken, requireStudioAccess, ClipController.creatorUpdate);
clipRouter.delete("/creator/clips/:id", authenticateToken, requireStudioAccess, ClipController.creatorDelete);
