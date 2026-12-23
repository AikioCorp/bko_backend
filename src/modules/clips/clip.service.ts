import { ClipSourceType, ClipStatus, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ClipMatchService } from "../catalog/clip-match.service.js";
import { prisma } from "../../config/prisma.js";
import { StorageFactory } from "../../services/storage/storage.factory.js";
import { cleanDisplayTitle, decodeHtmlEntities } from "../../utils/text.js";
import {
  buildYouTubeThumbnailUrl,
  ClipCommentDTO,
  ClipDTO,
  formatClipCommentDTO,
  formatClipDTO,
  formatManageClipDTO,
  interleaveClipsByPodcast,
  isClipCommentModerator,
  ManageClipDTO,
  parseYouTubeVideoId,
} from "./clip.utils.js";

export class ClipServiceError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 400) {
    super(message);
    this.name = "ClipServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

const MAX_CLIP_VIDEO_BYTES = 200 * 1024 * 1024; // 200 Mo
const MAX_CLIP_THUMBNAIL_BYTES = 10 * 1024 * 1024; // 10 Mo

const VIDEO_EXT_BY_MIME: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

const THUMB_EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const clipInclude = {
  podcast: {
    select: {
      id: true,
      slug: true,
      name: true,
      cover: true,
    },
  },
  episode: {
    select: {
      id: true,
      slug: true,
      title: true,
      durationSeconds: true,
      cover: true,
      youtubeVideoId: true,
      creationSource: true,
      podcast: {
        select: {
          cover: true,
        },
      },
      mediaSources: {
        select: {
          type: true,
          provider: true,
          externalId: true,
          externalUrl: true,
          isPrimaryAudio: true,
          isPrimaryVideo: true,
        },
      },
    },
  },
} as const;

const MAX_EXCLUDE_IDS = 200;
const VALID_CLIP_ID_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;

function parseExcludeIds(raw: unknown): string[] {
  if (!raw) return [];
  const rawStr = Array.isArray(raw) ? raw.join(",") : typeof raw === "string" ? raw : "";
  if (!rawStr.trim()) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of rawStr.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || !VALID_CLIP_ID_REGEX.test(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_EXCLUDE_IDS) break;
  }
  return result;
}

export const publicListClipsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().trim().min(1).optional(),
  podcastId: z.string().trim().min(1).optional(),
  featured: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === true || v === "true" || v === "1") return true;
      if (v === false || v === "false" || v === "0") return false;
      return undefined;
    }),
  excludeSeen: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === "true" || v === "1"),
  excludeIds: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => parseExcludeIds(v)),
});

export const manageListClipsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(["PUBLISHED", "DRAFT", "ARCHIVED"]).optional(),
  sourceType: z.enum(["YOUTUBE_SHORT", "UPLOADED_VIDEO"]).optional(),
  podcastId: z.string().trim().min(1).optional(),
  featured: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === true || v === "true" || v === "1") return true;
      if (v === false || v === "false" || v === "0") return false;
      return undefined;
    }),
  matched: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === true || v === "true" || v === "1") return true;
      if (v === false || v === "false" || v === "0") return false;
      return undefined;
    }),
  q: z.string().trim().max(200).optional(),
  search: z.string().trim().max(200).optional(),
});

const optionalHttpUrl = z
  .string()
  .trim()
  .url("URL invalide")
  .refine((u) => /^https?:\/\//i.test(u), "L'URL doit commencer par http:// ou https://");

export const createClipSchema = z.object({
  title: z.string().trim().min(1, "Le titre est obligatoire.").max(240),
  description: z.string().trim().max(5000).nullable().optional(),
  youtubeUrl: z.string().trim().max(500).nullable().optional(),
  youtubeVideoId: z.string().trim().max(50).nullable().optional(),
  videoUrl: optionalHttpUrl.nullable().optional(),
  thumbnailUrl: optionalHttpUrl.nullable().optional(),
  durationSeconds: z.coerce.number().int().min(0).max(3600).default(0),
  isFeatured: z.boolean().optional(),
  status: z.enum(["PUBLISHED", "DRAFT", "ARCHIVED"]).optional(),
  publishedAt: z.coerce.date().optional(),
  podcastId: z.string().trim().min(1).nullable().optional(),
  episodeId: z.string().trim().min(1).nullable().optional(),
});

export const updateClipSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  youtubeUrl: z.string().trim().max(500).nullable().optional(),
  youtubeVideoId: z.string().trim().max(50).nullable().optional(),
  videoUrl: optionalHttpUrl.nullable().optional(),
  thumbnailUrl: optionalHttpUrl.nullable().optional(),
  durationSeconds: z.coerce.number().int().min(0).max(3600).optional(),
  isFeatured: z.boolean().optional(),
  status: z.enum(["PUBLISHED", "DRAFT", "ARCHIVED"]).optional(),
  publishedAt: z.coerce.date().optional(),
  podcastId: z.string().trim().min(1).nullable().optional(),
  episodeId: z.string().trim().min(1).nullable().optional(),
});

export const clipUploadUrlSchema = z
  .object({
    kind: z.enum(["video", "thumbnail"]).default("video"),
    mimeType: z.string().trim().min(1).optional(),
    contentType: z.string().trim().min(1).optional(),
    filename: z.string().trim().max(255).optional(),
    sizeBytes: z.coerce.number().int().positive().optional(),
  })
  .transform((val) => ({
    kind: val.kind,
    mimeType: val.mimeType || val.contentType || "",
    sizeBytes: val.sizeBytes,
  }))
  .refine((val) => val.mimeType.length > 0, {
    message: "Le type MIME (mimeType ou contentType) est obligatoire.",
    path: ["mimeType"],
  });

const clipCommentAuthorSelect = {
  id: true,
  fullName: true,
  username: true,
  avatar: true,
} as const;

const MAX_REPLIES_PER_ROOT_COMMENT = 20;

export const listClipCommentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().trim().min(1).optional(),
});

export const createClipCommentSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Le commentaire ne peut pas être vide.")
    .max(1000, "Le commentaire ne peut pas dépasser 1000 caractères."),
  parentId: z.string().trim().min(1).nullable().optional(),
});

export type CreateClipInput = z.infer<typeof createClipSchema>;
export type UpdateClipInput = z.infer<typeof updateClipSchema>;

export class ClipService {
  /**
   * Liste publique paginée par curseur des clips publiés.
   */
  static async listPublicClips(
    rawQuery: unknown,
    userId?: string,
    db: PrismaClient = prisma
  ): Promise<{
    items: ClipDTO[];
    nextCursor: string | null;
    total: number;
    totalAvailable: number;
    unseenTotal: number;
  }> {
    const query = publicListClipsQuerySchema.parse(rawQuery || {});
    const excludeIds = query.excludeIds;
    const shouldExcludeSeen = Boolean(query.excludeSeen && userId);

    const baseWhere: Prisma.ClipWhereInput = {
      status: "PUBLISHED",
      ...(query.podcastId ? { podcastId: query.podcastId } : {}),
      ...(query.featured === true ? { isFeatured: true } : {}),
    };

    const where: Prisma.ClipWhereInput = {
      ...baseWhere,
      ...(shouldExcludeSeen && userId ? { clipViews: { none: { userId } } } : {}),
      ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
    };

    const unseenWhere: Prisma.ClipWhereInput = {
      ...baseWhere,
      ...(userId ? { clipViews: { none: { userId } } } : {}),
      ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
    };

    const hasQueryExclusion = shouldExcludeSeen || excludeIds.length > 0;
    const needsSeparateUnseenCount = Boolean(userId && !shouldExcludeSeen);

    let pageRows: any[] = [];
    let total = 0;
    let totalAvailable: number | null = null;
    let extraUnseenTotal: number | null = null;
    let nextCursor: string | null = null;

    if (query.podcastId) {
      // Filtre sur une émission précise : tri chronologique direct par curseur Prisma.
      const [rows, countWhere, countAvailable, countUnseen] = await Promise.all([
        db.clip.findMany({
          where,
          include: clipInclude,
          orderBy: [{ isFeatured: "desc" }, { publishedAt: "desc" }, { id: "desc" }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        }),
        db.clip.count({ where }),
        hasQueryExclusion ? db.clip.count({ where: baseWhere }) : Promise.resolve(null),
        needsSeparateUnseenCount ? db.clip.count({ where: unseenWhere }) : Promise.resolve(null),
      ]);

      total = countWhere;
      totalAvailable = countAvailable;
      extraUnseenTotal = countUnseen;

      const hasMore = rows.length > query.limit;
      pageRows = hasMore ? rows.slice(0, query.limit) : rows;
      nextCursor = hasMore ? pageRows[pageRows.length - 1].id : null;
    } else {
      // Flux public multi-émissions : sélection légère, alternance round-robin par émission,
      // découpage déterministe par curseur puis hydratation uniquement de la tranche demandée.
      const [candidates, countAvailable, countUnseen] = await Promise.all([
        db.clip.findMany({
          where,
          select: {
            id: true,
            podcastId: true,
            isFeatured: true,
            publishedAt: true,
          },
          orderBy: [{ isFeatured: "desc" }, { publishedAt: "desc" }, { id: "desc" }],
        }),
        hasQueryExclusion ? db.clip.count({ where: baseWhere }) : Promise.resolve(null),
        needsSeparateUnseenCount ? db.clip.count({ where: unseenWhere }) : Promise.resolve(null),
      ]);

      const orderedCandidates = interleaveClipsByPodcast(candidates);
      total = orderedCandidates.length;
      totalAvailable = countAvailable;
      extraUnseenTotal = countUnseen;

      let startIndex = 0;
      if (query.cursor) {
        const cursorIndex = orderedCandidates.findIndex((c) => c.id === query.cursor);
        startIndex = cursorIndex >= 0 ? cursorIndex + 1 : orderedCandidates.length;
      }

      const pageSlice = orderedCandidates.slice(startIndex, startIndex + query.limit);
      const hasMore = startIndex + query.limit < orderedCandidates.length;
      nextCursor = hasMore && pageSlice.length > 0 ? pageSlice[pageSlice.length - 1].id : null;

      if (pageSlice.length > 0) {
        const pageIds = pageSlice.map((c) => c.id);
        const hydratedRows = await db.clip.findMany({
          where: { id: { in: pageIds } },
          include: clipInclude,
        });
        const byId = new Map(hydratedRows.map((row) => [row.id, row]));
        pageRows = pageIds
          .map((id) => byId.get(id))
          .filter((row): row is NonNullable<typeof row> => Boolean(row));
      }
    }

    const resolvedTotalAvailable = totalAvailable ?? total;
    const resolvedUnseenTotal =
      extraUnseenTotal !== null
        ? extraUnseenTotal
        : shouldExcludeSeen || excludeIds.length > 0
          ? total
          : resolvedTotalAvailable;

    let likedIds = new Set<string>();
    if (userId && pageRows.length > 0) {
      const likes = await db.clipLike.findMany({
        where: {
          userId,
          clipId: { in: pageRows.map((c) => c.id) },
        },
        select: { clipId: true },
      });
      likedIds = new Set(likes.map((l) => l.clipId));
    }

    return {
      items: pageRows.map((clip) => formatClipDTO(clip, likedIds.has(clip.id))),
      nextCursor,
      total,
      totalAvailable: resolvedTotalAvailable,
      unseenTotal: resolvedUnseenTotal,
    };
  }

  /**
   * Détail public d'un clip publié.
   */
  static async getPublicClipById(
    id: string,
    userId?: string,
    db: PrismaClient = prisma
  ): Promise<{ clip: ClipDTO }> {
    const clip = await db.clip.findFirst({
      where: { id, status: "PUBLISHED" },
      include: clipInclude,
    });
    if (!clip) {
      throw new ClipServiceError("Clip introuvable.", "CLIP_NOT_FOUND", 404);
    }

    let liked = false;
    if (userId) {
      const existingLike = await db.clipLike.findUnique({
        where: { clipId_userId: { clipId: clip.id, userId } },
        select: { id: true },
      });
      liked = Boolean(existingLike);
    }

    return { clip: formatClipDTO(clip, liked) };
  }

  /**
   * Incrémente le compteur de vues d'un clip publié et enregistre le suivi `ClipView`
   * si l'utilisateur est connecté.
   */
  static async incrementView(
    id: string,
    userId?: string,
    db: PrismaClient = prisma
  ): Promise<{ viewsCount: number; seen: boolean }> {
    const existing = await db.clip.findFirst({
      where: { id, status: "PUBLISHED" },
      select: { id: true },
    });
    if (!existing) {
      throw new ClipServiceError("Clip introuvable.", "CLIP_NOT_FOUND", 404);
    }

    const updated = await db.clip.update({
      where: { id },
      data: { viewsCount: { increment: 1 } },
      select: { viewsCount: true },
    });

    if (userId) {
      const now = new Date();
      await db.clipView.upsert({
        where: { clipId_userId: { clipId: id, userId } },
        create: { clipId: id, userId, viewedAt: now },
        update: { viewedAt: now },
      });
    }

    return { viewsCount: updated.viewsCount, seen: Boolean(userId) };
  }

  /**
   * Supprime l'historique des clips déjà vus pour un utilisateur connecté.
   */
  static async clearSeenClips(
    userId: string,
    db: PrismaClient = prisma
  ): Promise<{ cleared: number }> {
    const result = await db.clipView.deleteMany({
      where: { userId },
    });
    return { cleared: result.count };
  }

  /**
   * Toggle atomique du like sur un clip publié.
   */
  static async toggleLike(
    id: string,
    userId: string,
    db: PrismaClient = prisma
  ): Promise<{ liked: boolean; likesCount: number }> {
    return db.$transaction(async (tx) => {
      const clip = await tx.clip.findFirst({
        where: { id, status: "PUBLISHED" },
        select: { id: true, likesCount: true },
      });
      if (!clip) {
        throw new ClipServiceError("Clip introuvable.", "CLIP_NOT_FOUND", 404);
      }

      const existing = await tx.clipLike.findUnique({
        where: { clipId_userId: { clipId: id, userId } },
        select: { id: true },
      });

      if (existing) {
        await tx.clipLike.delete({
          where: { clipId_userId: { clipId: id, userId } },
        });
        const nextCount = Math.max(0, clip.likesCount - 1);
        const updated = await tx.clip.update({
          where: { id },
          data: { likesCount: nextCount },
          select: { likesCount: true },
        });
        return { liked: false, likesCount: updated.likesCount };
      }

      await tx.clipLike.create({
        data: { clipId: id, userId },
      });
      const updated = await tx.clip.update({
        where: { id },
        data: { likesCount: { increment: 1 } },
        select: { likesCount: true },
      });
      return { liked: true, likesCount: updated.likesCount };
    });
  }

  /**
   * Liste paginée par curseur des commentaires racines d'un clip publié,
   * avec leurs réponses (1 niveau, max 20 par racine) et l'état `liked` / `canDelete`.
   */
  static async listClipComments(
    clipId: string,
    rawQuery: unknown,
    viewer?: { id?: string; roles?: string[] } | null,
    db: PrismaClient = prisma
  ): Promise<{ items: ClipCommentDTO[]; nextCursor: string | null; total: number }> {
    const query = listClipCommentsQuerySchema.parse(rawQuery || {});

    const clip = await db.clip.findFirst({
      where: { id: clipId, status: "PUBLISHED" },
      select: { id: true },
    });
    if (!clip) {
      throw new ClipServiceError("Clip introuvable.", "CLIP_NOT_FOUND", 404);
    }

    const [rows, total] = await Promise.all([
      db.clipComment.findMany({
        where: { clipId, parentId: null },
        include: {
          user: { select: clipCommentAuthorSelect },
          replies: {
            include: { user: { select: clipCommentAuthorSelect } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: MAX_REPLIES_PER_ROOT_COMMENT,
          },
          _count: { select: { replies: true } },
        },
        orderBy: [{ likesCount: "desc" }, { createdAt: "desc" }, { id: "desc" }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      }),
      db.clipComment.count({ where: { clipId } }),
    ]);

    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const nextCursor = hasMore ? pageRows[pageRows.length - 1].id : null;

    let likedIds = new Set<string>();
    if (viewer?.id && pageRows.length > 0) {
      const allIds: string[] = [];
      for (const root of pageRows) {
        allIds.push(root.id);
        if (Array.isArray(root.replies)) {
          for (const reply of root.replies) {
            allIds.push(reply.id);
          }
        }
      }
      if (allIds.length > 0) {
        const likes = await db.clipCommentLike.findMany({
          where: { userId: viewer.id, commentId: { in: allIds } },
          select: { commentId: true },
        });
        likedIds = new Set(likes.map((l) => l.commentId));
      }
    }

    return {
      items: pageRows.map((row) => formatClipCommentDTO(row, { likedIds, viewer })),
      nextCursor,
      total,
    };
  }

  /**
   * Crée un commentaire (ou une réponse rattachée au commentaire racine sur 1 niveau)
   * et incrémente `Clip.commentsCount` en transaction.
   */
  static async createClipComment(
    clipId: string,
    viewer: { id: string; roles?: string[] },
    rawInput: unknown,
    db: PrismaClient = prisma
  ): Promise<{ comment: ClipCommentDTO; commentsCount: number }> {
    const input = createClipCommentSchema.parse(rawInput || {});

    const result = await db.$transaction(async (tx) => {
      const clip = await tx.clip.findFirst({
        where: { id: clipId, status: "PUBLISHED" },
        select: { id: true },
      });
      if (!clip) {
        throw new ClipServiceError("Clip introuvable.", "CLIP_NOT_FOUND", 404);
      }

      let resolvedParentId: string | null = null;
      if (input.parentId) {
        const parent = await tx.clipComment.findUnique({
          where: { id: input.parentId },
          select: { id: true, clipId: true, parentId: true },
        });
        if (!parent) {
          throw new ClipServiceError("Commentaire parent introuvable.", "CLIP_COMMENT_NOT_FOUND", 404);
        }
        if (parent.clipId !== clipId) {
          throw new ClipServiceError(
            "Le commentaire parent n'appartient pas à ce clip.",
            "COMMENT_PARENT_MISMATCH",
            400
          );
        }
        // 1 niveau propre façon TikTok : si on répond à une réponse, on rattache au commentaire racine.
        resolvedParentId = parent.parentId || parent.id;
      }

      const created = await tx.clipComment.create({
        data: {
          clipId,
          userId: viewer.id,
          parentId: resolvedParentId,
          content: input.content,
        },
        include: {
          user: { select: clipCommentAuthorSelect },
        },
      });

      const updatedClip = await tx.clip.update({
        where: { id: clipId },
        data: { commentsCount: { increment: 1 } },
        select: { commentsCount: true },
      });

      return { created, commentsCount: updatedClip.commentsCount };
    });

    return {
      comment: formatClipCommentDTO(result.created, { viewer }),
      commentsCount: result.commentsCount,
    };
  }

  /**
   * Toggle atomique du like sur un commentaire de clip.
   */
  static async toggleClipCommentLike(
    clipId: string,
    commentId: string,
    userId: string,
    db: PrismaClient = prisma
  ): Promise<{ liked: boolean; likesCount: number }> {
    return db.$transaction(async (tx) => {
      const comment = await tx.clipComment.findFirst({
        where: { id: commentId, clipId },
        select: { id: true, likesCount: true },
      });
      if (!comment) {
        throw new ClipServiceError("Commentaire introuvable.", "CLIP_COMMENT_NOT_FOUND", 404);
      }

      const existing = await tx.clipCommentLike.findUnique({
        where: { commentId_userId: { commentId, userId } },
        select: { id: true },
      });

      if (existing) {
        await tx.clipCommentLike.delete({
          where: { commentId_userId: { commentId, userId } },
        });
        const nextCount = Math.max(0, comment.likesCount - 1);
        const updated = await tx.clipComment.update({
          where: { id: commentId },
          data: { likesCount: nextCount },
          select: { likesCount: true },
        });
        return { liked: false, likesCount: updated.likesCount };
      }

      await tx.clipCommentLike.create({
        data: { commentId, userId },
      });
      const updated = await tx.clipComment.update({
        where: { id: commentId },
        data: { likesCount: { increment: 1 } },
        select: { likesCount: true },
      });
      return { liked: true, likesCount: updated.likesCount };
    });
  }

  /**
   * Supprime un commentaire (auteur ou admin/modérateur), cascade sur ses réponses
   * et resynchronise `Clip.commentsCount` en transaction.
   */
  static async deleteClipComment(
    clipId: string,
    commentId: string,
    viewer: { id: string; roles?: string[] },
    db: PrismaClient = prisma
  ): Promise<{ deleted: true; commentsCount: number }> {
    return db.$transaction(async (tx) => {
      const comment = await tx.clipComment.findFirst({
        where: { id: commentId, clipId },
        select: { id: true, userId: true },
      });
      if (!comment) {
        throw new ClipServiceError("Commentaire introuvable.", "CLIP_COMMENT_NOT_FOUND", 404);
      }

      if (comment.userId !== viewer.id && !isClipCommentModerator(viewer.roles)) {
        throw new ClipServiceError(
          "Vous n'êtes pas autorisé à supprimer ce commentaire.",
          "FORBIDDEN",
          403
        );
      }

      await tx.clipComment.delete({ where: { id: commentId } });
      const remaining = await tx.clipComment.count({ where: { clipId } });
      const updatedClip = await tx.clip.update({
        where: { id: clipId },
        data: { commentsCount: remaining },
        select: { commentsCount: true },
      });

      return { deleted: true, commentsCount: updatedClip.commentsCount };
    });
  }

  /**
   * Génère une URL présignée pour téléverser une vidéo MP4/WebM ou une miniature de clip.
   */
  static async createUploadUrl(userId: string, rawInput: unknown) {
    const input = clipUploadUrlSchema.parse(rawInput || {});
    const mimeType = input.mimeType.toLowerCase().trim();

    let ext: string;
    let folder: string;

    if (input.kind === "video") {
      ext = VIDEO_EXT_BY_MIME[mimeType];
      if (!ext) {
        throw new ClipServiceError(
          "Format vidéo non supporté (MP4, WebM ou MOV uniquement).",
          "INVALID_MEDIA_TYPE",
          400
        );
      }
      if (input.sizeBytes !== undefined && input.sizeBytes > MAX_CLIP_VIDEO_BYTES) {
        throw new ClipServiceError("La vidéo dépasse la limite de 200 Mo.", "FILE_TOO_LARGE", 400);
      }
      folder = "clips/videos";
    } else {
      ext = THUMB_EXT_BY_MIME[mimeType];
      if (!ext) {
        throw new ClipServiceError(
          "Format de miniature non supporté (JPEG, PNG ou WebP uniquement).",
          "INVALID_MEDIA_TYPE",
          400
        );
      }
      if (input.sizeBytes !== undefined && input.sizeBytes > MAX_CLIP_THUMBNAIL_BYTES) {
        throw new ClipServiceError("La miniature dépasse la limite de 10 Mo.", "FILE_TOO_LARGE", 400);
      }
      folder = "clips/thumbnails";
    }

    const storageKey = `${folder}/${userId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const storage = StorageFactory.getProvider();
    const presigned = await storage.createPresignedUploadUrl(storageKey, mimeType, 3600);
    const publicUrl = await storage.createPresignedDownloadUrl(storageKey);

    return {
      kind: input.kind,
      uploadUrl: presigned.uploadUrl,
      publicUrl,
      storageKey,
      expiresAt: presigned.expiresAt,
    };
  }

  /**
   * Liste backoffice admin (tous statuts, filtres et pagination).
   */
  static async listAdminClips(
    rawQuery: unknown,
    db: PrismaClient = prisma
  ): Promise<{ items: ManageClipDTO[]; total: number; page: number; limit: number }> {
    const query = manageListClipsQuerySchema.parse(rawQuery || {});
    const searchTerm = query.q || query.search;
    const where: Prisma.ClipWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.sourceType ? { sourceType: query.sourceType } : {}),
      ...(query.podcastId ? { podcastId: query.podcastId } : {}),
      ...(query.featured !== undefined ? { isFeatured: query.featured } : {}),
      ...(query.matched !== undefined ? { episodeId: query.matched ? { not: null } : null } : {}),
      ...(searchTerm
        ? {
            OR: [
              { title: { contains: searchTerm, mode: "insensitive" } },
              { description: { contains: searchTerm, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      db.clip.findMany({
        where,
        include: clipInclude,
        orderBy: [{ isFeatured: "desc" }, { publishedAt: "desc" }, { createdAt: "desc" }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      db.clip.count({ where }),
    ]);

    return {
      items: rows.map((row) => formatManageClipDTO(row, false)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Liste créateur : uniquement les clips des émissions dont le créateur est membre.
   */
  static async listCreatorClips(
    userId: string,
    rawQuery: unknown,
    db: PrismaClient = prisma
  ): Promise<{ items: ManageClipDTO[]; total: number; page: number; limit: number }> {
    const query = manageListClipsQuerySchema.parse(rawQuery || {});

    const memberships = await db.podcastMember.findMany({
      where: { userId },
      select: { podcastId: true },
    });
    const allowedPodcastIds = memberships.map((m) => m.podcastId);

    if (query.podcastId && !allowedPodcastIds.includes(query.podcastId)) {
      throw new ClipServiceError(
        "Vous n'avez pas accès aux clips de cette émission.",
        "FORBIDDEN",
        403
      );
    }

    if (allowedPodcastIds.length === 0) {
      return { items: [], total: 0, page: query.page, limit: query.limit };
    }

    const searchTerm = query.q || query.search;
    const where: Prisma.ClipWhereInput = {
      podcastId: query.podcastId ? query.podcastId : { in: allowedPodcastIds },
      ...(query.status ? { status: query.status } : {}),
      ...(query.sourceType ? { sourceType: query.sourceType } : {}),
      ...(searchTerm
        ? {
            OR: [
              { title: { contains: searchTerm, mode: "insensitive" } },
              { description: { contains: searchTerm, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      db.clip.findMany({
        where,
        include: clipInclude,
        orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      db.clip.count({ where }),
    ]);

    return {
      items: rows.map((row) => formatManageClipDTO(row, false)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Vérifie qu'un créateur peut écrire sur un podcast donné (OWNER, ADMIN ou EDITOR).
   */
  private static async assertCreatorPodcastWriteAccess(
    userId: string,
    podcastId: string,
    db: PrismaClient
  ) {
    const member = await db.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId, userId } },
      select: { role: true },
    });
    if (!member || member.role === "ANALYST") {
      throw new ClipServiceError(
        "Vous n'avez pas les droits nécessaires sur cette émission.",
        "FORBIDDEN",
        403
      );
    }
  }

  /**
   * Crée un clip (admin ou créateur).
   */
  static async createClip(
    userId: string,
    rawInput: unknown,
    options: { isAdmin: boolean; db?: PrismaClient }
  ): Promise<ManageClipDTO> {
    const db = options.db ?? prisma;
    const input = createClipSchema.parse(rawInput || {});

    const rawYoutube = input.youtubeUrl || input.youtubeVideoId || null;
    const rawVideoUrl = input.videoUrl || null;

    let sourceType: ClipSourceType;
    let youtubeVideoId: string | null = null;
    let videoUrl: string | null = null;
    let thumbnailUrl: string | null = input.thumbnailUrl ?? null;

    if (rawYoutube) {
      const parsedId = parseYouTubeVideoId(rawYoutube);
      if (!parsedId) {
        throw new ClipServiceError(
          "URL ou identifiant YouTube invalide (formats acceptés : /shorts/, youtu.be/, watch?v=).",
          "INVALID_YOUTUBE_URL",
          400
        );
      }
      sourceType = "YOUTUBE_SHORT";
      youtubeVideoId = parsedId;
      videoUrl = null;
      if (!thumbnailUrl) {
        thumbnailUrl = buildYouTubeThumbnailUrl(parsedId);
      }
    } else if (rawVideoUrl) {
      sourceType = "UPLOADED_VIDEO";
      videoUrl = rawVideoUrl;
    } else {
      throw new ClipServiceError(
        "Fournissez soit une URL YouTube (youtubeUrl), soit une URL vidéo (videoUrl).",
        "CLIP_SOURCE_REQUIRED",
        400
      );
    }

    let resolvedPodcastId = input.podcastId ?? null;
    const resolvedEpisodeId = input.episodeId ?? null;

    if (resolvedEpisodeId) {
      const episode = await db.episode.findUnique({
        where: { id: resolvedEpisodeId },
        select: { id: true, podcastId: true },
      });
      if (!episode) {
        throw new ClipServiceError("Épisode introuvable.", "EPISODE_NOT_FOUND", 404);
      }
      if (resolvedPodcastId && episode.podcastId !== resolvedPodcastId) {
        throw new ClipServiceError(
          "L'épisode sélectionné n'appartient pas à cette émission.",
          "EPISODE_PODCAST_MISMATCH",
          400
        );
      }
      if (!resolvedPodcastId) {
        resolvedPodcastId = episode.podcastId;
      }
    }

    if (!options.isAdmin) {
      if (!resolvedPodcastId) {
        throw new ClipServiceError(
          "L'identifiant de l'émission (podcastId) est obligatoire pour créer un clip créateur.",
          "PODCAST_REQUIRED",
          400
        );
      }
      await this.assertCreatorPodcastWriteAccess(userId, resolvedPodcastId, db);
    } else if (resolvedPodcastId) {
      const podcast = await db.podcast.findUnique({
        where: { id: resolvedPodcastId },
        select: { id: true },
      });
      if (!podcast) {
        throw new ClipServiceError("Émission introuvable.", "PODCAST_NOT_FOUND", 404);
      }
    }

    if (youtubeVideoId) {
      const duplicate = await db.clip.findUnique({
        where: { youtubeVideoId },
        select: { id: true },
      });
      if (duplicate) {
        throw new ClipServiceError(
          "Un clip existe déjà pour cette vidéo YouTube.",
          "CLIP_ALREADY_EXISTS",
          409
        );
      }
    }

    const created = await db.clip.create({
      data: {
        title: cleanDisplayTitle(input.title),
        description: input.description != null ? decodeHtmlEntities(input.description) : null,
        sourceType,
        youtubeVideoId,
        videoUrl,
        thumbnailUrl,
        durationSeconds: input.durationSeconds ?? 0,
        isFeatured: options.isAdmin ? Boolean(input.isFeatured) : false,
        status: (input.status as ClipStatus | undefined) ?? "PUBLISHED",
        publishedAt: input.publishedAt ?? new Date(),
        podcastId: resolvedPodcastId,
        episodeId: resolvedEpisodeId,
        createdById: userId,
      },
      include: clipInclude,
    });

    if (!resolvedEpisodeId) ClipMatchService.matchNewClip(created.id).catch(() => undefined);
    return formatManageClipDTO(created, false);
  }

  /**
   * Met à jour un clip existant (admin ou créateur propriétaire/éditeur de l'émission).
   */
  static async updateClip(
    clipId: string,
    userId: string,
    rawInput: unknown,
    options: { isAdmin: boolean; db?: PrismaClient }
  ): Promise<ManageClipDTO> {
    const db = options.db ?? prisma;
    const input = updateClipSchema.parse(rawInput || {});

    const existing = await db.clip.findUnique({
      where: { id: clipId },
    });
    if (!existing) {
      throw new ClipServiceError("Clip introuvable.", "CLIP_NOT_FOUND", 404);
    }

    if (!options.isAdmin) {
      if (!existing.podcastId) {
        throw new ClipServiceError("Accès refusé à ce clip.", "FORBIDDEN", 403);
      }
      await this.assertCreatorPodcastWriteAccess(userId, existing.podcastId, db);
      if (input.podcastId !== undefined) {
        if (!input.podcastId) {
          throw new ClipServiceError(
            "Un clip créateur doit rester associé à une émission.",
            "PODCAST_REQUIRED",
            400
          );
        }
        if (input.podcastId !== existing.podcastId) {
          await this.assertCreatorPodcastWriteAccess(userId, input.podcastId, db);
        }
      }
    }

    const data: Prisma.ClipUpdateInput = {};

    if (input.title !== undefined) {
      data.title = cleanDisplayTitle(input.title);
    }
    if (input.description !== undefined) {
      data.description = input.description != null ? decodeHtmlEntities(input.description) : null;
    }
    if (input.durationSeconds !== undefined) {
      data.durationSeconds = input.durationSeconds;
    }
    if (input.status !== undefined) {
      data.status = input.status;
    }
    if (input.publishedAt !== undefined) {
      data.publishedAt = input.publishedAt;
    }
    if (options.isAdmin && input.isFeatured !== undefined) {
      data.isFeatured = input.isFeatured;
    }

    if (input.youtubeUrl !== undefined || input.youtubeVideoId !== undefined) {
      const rawYt = input.youtubeUrl || input.youtubeVideoId;
      if (rawYt) {
        const parsedId = parseYouTubeVideoId(rawYt);
        if (!parsedId) {
          throw new ClipServiceError("URL ou identifiant YouTube invalide.", "INVALID_YOUTUBE_URL", 400);
        }
        if (parsedId !== existing.youtubeVideoId) {
          const dup = await db.clip.findUnique({ where: { youtubeVideoId: parsedId }, select: { id: true } });
          if (dup && dup.id !== clipId) {
            throw new ClipServiceError(
              "Un autre clip utilise déjà cette vidéo YouTube.",
              "CLIP_ALREADY_EXISTS",
              409
            );
          }
        }
        data.sourceType = "YOUTUBE_SHORT";
        data.youtubeVideoId = parsedId;
        data.videoUrl = null;
        if (input.thumbnailUrl === undefined && !existing.thumbnailUrl) {
          data.thumbnailUrl = buildYouTubeThumbnailUrl(parsedId);
        }
      }
    } else if (input.videoUrl !== undefined && input.videoUrl) {
      data.sourceType = "UPLOADED_VIDEO";
      data.videoUrl = input.videoUrl;
      data.youtubeVideoId = null;
    }

    if (input.thumbnailUrl !== undefined) {
      data.thumbnailUrl = input.thumbnailUrl;
    }

    const targetPodcastId = input.podcastId !== undefined ? input.podcastId : existing.podcastId;

    if (input.podcastId !== undefined) {
      if (input.podcastId) {
        const podcast = await db.podcast.findUnique({
          where: { id: input.podcastId },
          select: { id: true },
        });
        if (!podcast) {
          throw new ClipServiceError("Émission introuvable.", "PODCAST_NOT_FOUND", 404);
        }
        data.podcast = { connect: { id: input.podcastId } };
      } else {
        data.podcast = { disconnect: true };
      }
    }

    if (input.episodeId !== undefined) {
      if (input.episodeId) {
        const episode = await db.episode.findUnique({
          where: { id: input.episodeId },
          select: { id: true, podcastId: true },
        });
        if (!episode) {
          throw new ClipServiceError("Épisode introuvable.", "EPISODE_NOT_FOUND", 404);
        }
        if (targetPodcastId && episode.podcastId !== targetPodcastId) {
          throw new ClipServiceError(
            "L'épisode sélectionné n'appartient pas à cette émission.",
            "EPISODE_PODCAST_MISMATCH",
            400
          );
        }
        data.episode = { connect: { id: input.episodeId } };
      } else {
        data.episode = { disconnect: true };
      }
    }

    const updated = await db.clip.update({
      where: { id: clipId },
      data,
      include: clipInclude,
    });

    return formatManageClipDTO(updated, false);
  }

  /**
   * Supprime un clip (admin ou créateur autorisé).
   */
  static async deleteClip(
    clipId: string,
    userId: string,
    options: { isAdmin: boolean; db?: PrismaClient }
  ): Promise<{ deleted: true; id: string }> {
    const db = options.db ?? prisma;
    const existing = await db.clip.findUnique({
      where: { id: clipId },
      select: { id: true, podcastId: true },
    });
    if (!existing) {
      throw new ClipServiceError("Clip introuvable.", "CLIP_NOT_FOUND", 404);
    }

    if (!options.isAdmin) {
      if (!existing.podcastId) {
        throw new ClipServiceError("Accès refusé à ce clip.", "FORBIDDEN", 403);
      }
      await this.assertCreatorPodcastWriteAccess(userId, existing.podcastId, db);
    }

    await db.clip.delete({ where: { id: clipId } });
    return { deleted: true, id: clipId };
  }

  /**
   * Upsert idempotent d'un YouTube Short vers la table `Clip` (appelé par la synchro YouTube).
   * Ne crée jamais d'entrée dans `Episode` et préserve les statuts/compteurs existants lors des mises à jour.
   */
  static async upsertYouTubeShortClip(
    params: {
      youtubeVideoId: string;
      podcastId: string;
      title: string;
      description?: string | null;
      thumbnailUrl?: string | null;
      durationSeconds?: number | null;
      publishedAt?: Date | null;
    },
    db: PrismaClient = prisma
  ) {
    const cleanTitle = cleanDisplayTitle(params.title || "") || `Clip ${params.youtubeVideoId}`;
    const cleanDescription =
      params.description != null && params.description.trim().length > 0
        ? decodeHtmlEntities(params.description)
        : null;
    const thumbnailUrl = params.thumbnailUrl || buildYouTubeThumbnailUrl(params.youtubeVideoId);
    const durationSeconds = Math.max(0, Math.round(Number(params.durationSeconds || 0)));

    const upserted = await db.clip.upsert({
      where: { youtubeVideoId: params.youtubeVideoId },
      create: {
        title: cleanTitle,
        description: cleanDescription,
        sourceType: "YOUTUBE_SHORT",
        youtubeVideoId: params.youtubeVideoId,
        videoUrl: null,
        thumbnailUrl,
        durationSeconds,
        status: "PUBLISHED",
        publishedAt: params.publishedAt || new Date(),
        podcastId: params.podcastId,
      },
      update: {
        title: cleanTitle,
        ...(cleanDescription !== null ? { description: cleanDescription } : {}),
        thumbnailUrl,
        ...(durationSeconds > 0 ? { durationSeconds } : {}),
        podcastId: params.podcastId,
      },
    });
    ClipMatchService.matchNewClip(upserted.id).catch(() => undefined);
    return upserted;
  }
}
