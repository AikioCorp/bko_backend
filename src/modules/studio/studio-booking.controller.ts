import { Request, Response } from "express";
import { z } from "zod";
import { StudioBookingService } from "./studio-booking.service.js";
import { sendSuccess, sendError } from "../../utils/response.js";
import { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";
import { StudioBookingNeed, StudioBookingStatus } from "@prisma/client";

const optionalTrimmedString = z.preprocess(
  (v) => (v === null || v === "" ? undefined : typeof v === "string" ? v.trim() : v),
  z.string().optional()
);

const optionalPositiveNumber = (max: number) =>
  z.preprocess(
    (v) => (v === null || v === "" || v === undefined ? undefined : v),
    z.coerce.number().positive().max(max).optional()
  );

const optionalPositiveInt = (max: number) =>
  z.preprocess(
    (v) => (v === null || v === "" || v === undefined ? undefined : v),
    z.coerce.number().int().positive().max(max).optional()
  );

const optionalNonNegativeInt = (max: number) =>
  z.preprocess(
    (v) => (v === null || v === "" || v === undefined ? undefined : v),
    z.coerce.number().int().nonnegative().max(max).optional()
  );

const scheduledSessionSchema = z.object({
  index: optionalPositiveInt(100),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Format de date invalide (YYYY-MM-DD)"),
  timeSlot: z.string().trim().min(1, "Créneau horaire requis"),
  durationHours: optionalPositiveNumber(24),
  studioLocation: optionalTrimmedString,
  room: optionalTrimmedString,
  label: optionalTrimmedString,
  notes: optionalTrimmedString,
});

function normalizeIncomingSessions(
  sessions?: Array<z.infer<typeof scheduledSessionSchema>> | null
) {
  if (!sessions) return sessions;
  return sessions.map(({ room, studioLocation, ...rest }) => ({
    ...rest,
    studioLocation: studioLocation ?? room,
  }));
}

export const createBookingSchema = z.object({
  needType: z.nativeEnum(StudioBookingNeed),
  offerId: optionalTrimmedString,
  contactName: z.string().trim().min(2, "Le nom du contact est obligatoire"),
  podcastName: optionalTrimmedString,
  company: optionalTrimmedString,
  email: z.string().trim().email("Adresse email invalide"),
  phone: z.string().trim().min(6, "Numéro de téléphone invalide"),
  countryCode: z.preprocess(
    (v) => (v === null || v === "" || v === undefined ? "+223" : typeof v === "string" ? v.trim() : v),
    z.string().default("+223")
  ),
  preferredDate: optionalTrimmedString,
  timeSlot: optionalTrimmedString,
  durationHours: optionalPositiveNumber(24),
  scheduledSessions: z.preprocess(
    (v) => (v === null ? undefined : v),
    z.array(scheduledSessionSchema).max(20).optional()
  ),
  participantsCount: optionalPositiveInt(100),
  studioLocation: optionalTrimmedString,
  room: optionalTrimmedString,
  shootingNeeds: optionalTrimmedString,
  mediaFilesUrl: optionalTrimmedString,
  targetDeadline: optionalTrimmedString,
  expectedResult: optionalTrimmedString,
  snippetsCount: optionalNonNegativeInt(100),
  aspectRatios: z.preprocess(
    (v) => (v === null ? undefined : v),
    z.array(z.string()).optional()
  ),
  subtitlesNeeded: z.preprocess(
    (v) => (v === null ? undefined : v),
    z.boolean().optional()
  ),
  coachingGoal: optionalTrimmedString,
  projectStage: optionalTrimmedString,
  notes: optionalTrimmedString,
  estimatedPrice: z.preprocess(
    (v) => (v === null || v === "" ? undefined : typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : v),
    z.string().optional()
  ),
});

const rescheduleBookingSchema = z.object({
  preferredDate: z.string().optional(),
  timeSlot: z.string().optional(),
  durationHours: z.coerce.number().positive().max(24).optional(),
  studioLocation: z.string().optional(),
  room: z.string().optional(),
  sessionIndex: z.coerce.number().int().min(0).optional(),
  scheduledSessions: z.array(scheduledSessionSchema).max(20).optional(),
  reason: z.string().max(1000).optional(),
});

const adminUpdateBookingSchema = z.object({
  status: z.nativeEnum(StudioBookingStatus).optional(),
  adminNotes: z.string().nullable().optional(),
  clientReply: z.string().nullable().optional(),
  reply: z.string().nullable().optional(),
  assignedToId: z.string().nullable().optional(),
  assignedToName: z.string().nullable().optional(),
  preferredDate: z.string().nullable().optional(),
  timeSlot: z.string().nullable().optional(),
  durationHours: z.coerce.number().positive().max(24).nullable().optional(),
  scheduledSessions: z.array(scheduledSessionSchema).max(20).nullable().optional(),
  studioLocation: z.string().nullable().optional(),
  room: z.string().nullable().optional(),
  estimatedPrice: z.string().nullable().optional(),
  notifyClient: z.boolean().optional(),
});

export class StudioBookingController {
  static async getSpaces(_req: Request, res: Response) {
    try {
      return sendSuccess(res, StudioBookingService.getSpaces());
    } catch (error: any) {
      return sendError(res, error.message || "Impossible de récupérer les espaces du studio");
    }
  }

  static async getAvailability(req: Request, res: Response) {
    try {
      const date = typeof req.query.date === "string" ? req.query.date : "";
      const room =
        typeof req.query.room === "string"
          ? req.query.room
          : typeof req.query.studioLocation === "string"
            ? req.query.studioLocation
            : undefined;
      const rawDuration = req.query.duration ?? req.query.durationHours;
      const durationHours =
        typeof rawDuration === "string" && rawDuration.trim() !== ""
          ? Number(rawDuration)
          : undefined;
      const rawInterval = req.query.interval;
      const intervalMinutes =
        typeof rawInterval === "string" && rawInterval.trim() !== ""
          ? Number(rawInterval)
          : undefined;
      const needType =
        typeof req.query.type === "string"
          ? req.query.type
          : typeof req.query.needType === "string"
            ? req.query.needType
            : undefined;

      if (!date) {
        return sendError(res, "Paramètre date requis (YYYY-MM-DD)", "MISSING_PARAM", 400);
      }

      const data = await StudioBookingService.getAvailability({
        date,
        room,
        durationHours: Number.isFinite(durationHours) ? durationHours : undefined,
        intervalMinutes: Number.isFinite(intervalMinutes) ? intervalMinutes : undefined,
        needType,
      });
      return sendSuccess(res, data);
    } catch (error: any) {
      if (error?.statusCode === 400) {
        return sendError(res, error.message, error?.code || "VALIDATION_ERROR", 400);
      }
      return sendError(res, error.message || "Erreur lors de la vérification des disponibilités");
    }
  }

  static async submitBooking(req: Request, res: Response) {
    try {
      const parsed = createBookingSchema.parse(req.body);
      const { room, scheduledSessions, ...rest } = parsed;
      const userId = (req as AuthenticatedRequest).user?.id;
      const booking = await StudioBookingService.createBooking(
        {
          ...rest,
          studioLocation: rest.studioLocation ?? room,
          scheduledSessions: normalizeIncomingSessions(scheduledSessions) ?? undefined,
        },
        userId
      );
      return sendSuccess(res, booking, "Demande Studio enregistrée avec succès", 201);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return sendError(
          res,
          "Données de formulaire invalides",
          "VALIDATION_ERROR",
          400,
          error.flatten().fieldErrors
        );
      }
      if (error?.code === "SLOT_UNAVAILABLE" || error?.statusCode === 409) {
        return sendError(res, error.message, "SLOT_UNAVAILABLE", 409);
      }
      if (error?.code === "ROOM_UNAVAILABLE" || error?.statusCode === 400) {
        return sendError(res, error.message, error?.code || "VALIDATION_ERROR", 400);
      }
      return sendError(res, error.message || "Erreur lors de l'enregistrement de votre demande Studio");
    }
  }

  static async getMyBookings(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const bookings = await StudioBookingService.getMyBookings(req.user.id);
      return sendSuccess(res, bookings);
    } catch (error: any) {
      return sendError(res, error.message || "Impossible de récupérer vos réservations");
    }
  }

  static async rescheduleMyBooking(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const parsed = rescheduleBookingSchema.parse(req.body);
      const { room, scheduledSessions, ...rest } = parsed;
      const updated = await StudioBookingService.rescheduleMyBooking(req.params.id, req.user.id, {
        ...rest,
        studioLocation: rest.studioLocation ?? room,
        scheduledSessions: normalizeIncomingSessions(scheduledSessions) ?? undefined,
      });
      return sendSuccess(
        res,
        updated,
        "Demande de modification enregistrée. En attente de confirmation par l'équipe studio."
      );
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return sendError(
          res,
          "Données de modification invalides",
          "VALIDATION_ERROR",
          400,
          error.flatten().fieldErrors
        );
      }
      if (error?.code === "SLOT_UNAVAILABLE" || error?.statusCode === 409) {
        return sendError(res, error.message, "SLOT_UNAVAILABLE", 409);
      }
      if (error?.statusCode === 400 || error?.statusCode === 403 || error?.statusCode === 404) {
        return sendError(
          res,
          error.message,
          error?.code || "RESCHEDULE_ERROR",
          error.statusCode
        );
      }
      return sendError(
        res,
        error.message || "Impossible de modifier le créneau de cette réservation"
      );
    }
  }

  static async cancelMyBooking(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const updated = await StudioBookingService.cancelMyBooking(req.params.id, req.user.id);
      const message = updated.lateCancellation
        ? "Annulation enregistrée (moins de 48h ouvrées avant la séance : séance décomptée)"
        : "Réservation annulée avec succès";
      return sendSuccess(res, updated, message);
    } catch (error: any) {
      return sendError(
        res,
        error.message || "Impossible d'annuler cette réservation",
        error?.code || "CANCEL_ERROR",
        error?.statusCode || 400
      );
    }
  }

  static async payDeposit(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const depositAmount = Number(req.body?.depositAmount);
      const paymentMethod =
        typeof req.body?.paymentMethod === "string" ? req.body.paymentMethod : "ORANGE_MONEY";
      if (!Number.isFinite(depositAmount) || depositAmount < 1000) {
        return sendError(res, "Montant d'acompte invalide (min. 1 000 FCFA)", "INVALID_AMOUNT", 400);
      }
      const updated = await StudioBookingService.payDeposit(req.params.id, req.user.id, {
        depositAmount: Math.round(depositAmount),
        paymentMethod,
      });
      return sendSuccess(res, updated, "Acompte validé et créneau confirmé !");
    } catch (error: any) {
      return sendError(res, error.message || "Erreur lors du paiement de l'acompte", "DEPOSIT_ERROR", 400);
    }
  }

  static async downloadInvoice(req: AuthenticatedRequest, res: Response) {
    try {
      if (!req.user) return sendError(res, "Authentification requise", "UNAUTHORIZED", 401);
      const isAdmin = (req.user.roles || []).some((r: string) =>
        ["ADMIN", "SUPER_ADMIN"].includes(r.toUpperCase())
      );
      const { reference, buffer } = await StudioBookingService.getInvoicePdf(
        req.params.id,
        req.user.id,
        isAdmin
      );
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="facture-${reference}.pdf"`);
      return res.send(buffer);
    } catch (error: any) {
      return sendError(res, error.message || "Impossible de générer la facture", "INVOICE_ERROR", 400);
    }
  }

  static async adminSetDeliverables(req: Request, res: Response) {
    try {
      const deliverablesUrl =
        typeof req.body?.deliverablesUrl === "string" ? req.body.deliverablesUrl : "";
      const deliverablesNote =
        typeof req.body?.deliverablesNote === "string" ? req.body.deliverablesNote : undefined;
      if (!deliverablesUrl.trim()) {
        return sendError(res, "URL des fichiers livrables requise", "MISSING_URL", 400);
      }
      const updated = await StudioBookingService.adminSetDeliverables(req.params.id, {
        deliverablesUrl,
        deliverablesNote,
      });
      return sendSuccess(res, updated, "Livrables enregistrés et client notifié !");
    } catch (error: any) {
      return sendError(res, error.message || "Erreur lors de l'ajout des livrables");
    }
  }

  static async getBookingByReference(req: Request, res: Response) {
    try {
      const { reference } = req.params;
      if (!reference) return sendError(res, "Référence requise", "MISSING_PARAM", 400);
      const booking = await StudioBookingService.getBookingByReference(reference);
      if (!booking) return sendError(res, "Réservation introuvable", "NOT_FOUND", 404);
      return sendSuccess(res, booking);
    } catch (error: any) {
      return sendError(res, error.message || "Erreur lors de la recherche de la réservation");
    }
  }

  static async adminListBookings(req: Request, res: Response) {
    try {
      const { status, needType, room, studioLocation, assignedToId, date, preferredDate, search, page, limit } =
        req.query;
      const result = await StudioBookingService.adminListBookings({
        status: status as StudioBookingStatus,
        needType: needType as StudioBookingNeed,
        studioLocation: (room || studioLocation) as string | undefined,
        assignedToId: assignedToId as string | undefined,
        preferredDate: (date || preferredDate) as string | undefined,
        search: search as string,
        page: page ? parseInt(page as string, 10) : 1,
        limit: limit ? parseInt(limit as string, 10) : 20,
      });
      return sendSuccess(res, result);
    } catch (error: any) {
      return sendError(res, error.message || "Erreur lors du listing des demandes Studio");
    }
  }

  static async adminListTeamMembers(_req: Request, res: Response) {
    try {
      const members = await StudioBookingService.adminListTeamMembers();
      return sendSuccess(res, members);
    } catch (error: any) {
      return sendError(res, error.message || "Erreur lors de la récupération de l'équipe Studio");
    }
  }

  static async adminUpdateBooking(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const parsed = adminUpdateBookingSchema.parse(req.body);
      const { reply, room, scheduledSessions, ...rest } = parsed;
      const actor = (req as AuthenticatedRequest).user;
      const updated = await StudioBookingService.adminUpdateBookingStatus(id, {
        ...rest,
        clientReply: rest.clientReply !== undefined ? rest.clientReply : reply,
        studioLocation: rest.studioLocation !== undefined ? rest.studioLocation : room,
        scheduledSessions:
          scheduledSessions !== undefined
            ? normalizeIncomingSessions(scheduledSessions)
            : undefined,
        actorLabel: actor?.email || null,
      });
      return sendSuccess(res, updated, "Demande mise à jour avec succès");
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return sendError(
          res,
          "Données invalides",
          "VALIDATION_ERROR",
          400,
          error.flatten().fieldErrors
        );
      }
      if (error?.code === "SLOT_UNAVAILABLE" || error?.statusCode === 409) {
        return sendError(res, error.message, "SLOT_UNAVAILABLE", 409);
      }
      if (error?.statusCode === 404 || error?.statusCode === 400) {
        return sendError(res, error.message, error?.code || "VALIDATION_ERROR", error.statusCode);
      }
      return sendError(res, error.message || "Erreur lors de la mise à jour de la demande Studio");
    }
  }
}
