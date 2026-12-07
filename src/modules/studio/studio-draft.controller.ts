import { Response } from "express";
import { z } from "zod";
import { StudioBookingNeed } from "@prisma/client";
import { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";
import { sendError, sendSuccess } from "../../utils/response.js";
import { StudioDraftService } from "./studio-draft.service.js";

const draftCartItemSchema = z.object({
  id: z.string().max(120).optional(),
  offerId: z.string().max(120).optional(),
  name: z.string().min(1).max(200),
  type: z.string().max(50).optional(),
  unitPrice: z.coerce.number().nonnegative().optional(),
  quantity: z.coerce.number().int().positive().max(100).default(1),
  subtotal: z.coerce.number().nonnegative().optional(),
  unit: z.string().max(80).nullable().optional(),
});

const draftSessionSchema = z.object({
  index: z.coerce.number().int().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format de date invalide (YYYY-MM-DD)"),
  timeSlot: z.string().min(1).max(60),
  durationHours: z.coerce.number().positive().max(24).optional(),
  studioLocation: z.string().max(80).optional(),
  room: z.string().max(80).optional(),
  label: z.string().max(120).optional(),
  notes: z.string().max(500).optional(),
});

const upsertDraftSchema = z.object({
  needType: z.nativeEnum(StudioBookingNeed).nullable().optional(),
  offerId: z.string().max(120).nullable().optional(),
  studioLocation: z.string().max(80).nullable().optional(),
  room: z.string().max(80).nullable().optional(),
  preferredDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Format de date invalide (YYYY-MM-DD)")
    .or(z.literal(""))
    .nullable()
    .optional(),
  timeSlot: z.string().max(60).nullable().optional(),
  durationHours: z.coerce.number().positive().max(24).nullable().optional(),
  scheduledSessions: z.array(draftSessionSchema).max(20).nullable().optional(),
  items: z.array(draftCartItemSchema).max(50).nullable().optional(),
  options: z.record(z.unknown()).nullable().optional(),
  estimatedTotal: z.coerce.number().nonnegative().max(100_000_000).nullable().optional(),
  estimatedPrice: z.string().max(120).nullable().optional(),
  currency: z.string().max(10).nullable().optional(),
  contactName: z.string().max(160).nullable().optional(),
  podcastName: z.string().max(160).nullable().optional(),
  company: z.string().max(160).nullable().optional(),
  email: z.string().max(160).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  countryCode: z.string().max(12).nullable().optional(),
  notes: z.string().max(3000).nullable().optional(),
  formData: z.record(z.unknown()).nullable().optional(),
});

export class StudioDraftController {
  static async getMyDraft(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const draft = await StudioDraftService.getMyDraft(req.user.id);
      return sendSuccess(res, draft);
    } catch (error: any) {
      return sendError(res, error.message || "Impossible de récupérer votre panier studio");
    }
  }

  static async upsertMyDraft(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const parsed = upsertDraftSchema.parse(req.body ?? {});
      const { room, scheduledSessions, ...rest } = parsed;
      const normalizedSessions =
        scheduledSessions === undefined
          ? undefined
          : scheduledSessions === null
            ? null
            : scheduledSessions.map(({ room: sRoom, studioLocation, ...sRest }) => ({
                ...sRest,
                studioLocation: studioLocation ?? sRoom,
              }));

      const draft = await StudioDraftService.upsertMyDraft(req.user.id, {
        ...rest,
        studioLocation: rest.studioLocation !== undefined ? rest.studioLocation : room,
        scheduledSessions: normalizedSessions,
      });

      return sendSuccess(res, draft, "Panier studio sauvegardé");
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return sendError(
          res,
          "Données de brouillon invalides",
          "VALIDATION_ERROR",
          400,
          error.flatten().fieldErrors
        );
      }
      return sendError(res, error.message || "Impossible de sauvegarder votre panier studio");
    }
  }

  static async deleteMyDraft(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const result = await StudioDraftService.deleteMyDraft(req.user.id);
      return sendSuccess(res, result, "Panier studio effacé");
    } catch (error: any) {
      return sendError(res, error.message || "Impossible de supprimer votre panier studio");
    }
  }
}
