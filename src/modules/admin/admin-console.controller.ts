import { Response } from "express";
import { z } from "zod";
import { AdminConsoleService } from "./admin-console.service.js";
import { AdminRbacService } from "./admin-rbac.service.js";
import { PodcastTeamService } from "../creator/podcast-team.service.js";
import { PermissionService } from "../../services/permission.service.js";
import { sendSuccess, sendError } from "../../utils/response.js";
import { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";

// Erreurs métier → (code HTTP, message). Tout le reste est une 500 générique.
const KNOWN: Record<string, [number, string]> = {
  NOT_FOUND: [404, "Ressource introuvable"],
  FORBIDDEN: [403, "Permissions insuffisantes pour cette opération"],
  NOT_PENDING_REVIEW: [409, "Ce contenu n'est pas en attente de validation"],
  REVIEW_NOTE_REQUIRED: [400, "Un motif est requis pour refuser un contenu"],
  REPORT_ALREADY_OPEN: [409, "Vous avez déjà un signalement en cours pour ce contenu"],
  ACTION_NOT_SUPPORTED_FOR_TARGET: [400, "Cette action n'est pas disponible pour ce type de cible"],
  CANNOT_DEMOTE_SELF: [400, "Vous ne pouvez pas retirer vos propres droits d'administration"],
  CANNOT_SUSPEND_SELF: [400, "Vous ne pouvez pas suspendre votre propre compte"],
  CANNOT_DELETE_SELF: [400, "Vous ne pouvez pas supprimer votre propre compte depuis la console d'administration"],
  UNKNOWN_ROLE: [400, "Rôle inconnu"],
  UNKNOWN_PERMISSION: [400, "Permission inconnue"],
  INVALID_ROLE_NAME: [400, "Nom de rôle invalide (3 à 40 caractères : lettres, chiffres, _)"],
  ROLE_EXISTS: [409, "Un rôle porte déjà ce nom"],
  PERMISSION_ESCALATION: [403, "Vous ne pouvez pas accorder des droits que vous ne possédez pas"],
  SUPER_ADMIN_LOCKED: [403, "Le rôle SUPER_ADMIN ne peut pas être modifié"],
  SYSTEM_ROLE_LOCKED: [403, "Ce rôle système ne peut pas être supprimé"],
  ROLE_IN_USE: [409, "Ce rôle est encore attribué à des utilisateurs"],
  CANNOT_EDIT_SELF: [400, "Vous ne pouvez pas modifier vos propres rôles"],
  CANNOT_LOCK_YOURSELF_OUT: [400, "Vous ne pouvez pas vous retirer la gestion des rôles"],
  REASON_REQUIRED: [400, "Un motif est requis pour suspendre un compte"],
  CREATOR_PROFILE_NOT_FOUND: [404, "Cet utilisateur n'a pas de profil créateur"],
  CREATOR_ALREADY_EXISTS: [409, "Cet utilisateur possède déjà un profil créateur"],
  SLUG_ALREADY_EXISTS: [409, "Ce slug d'artiste/créateur est déjà utilisé"],
  JOB_NOT_FOUND: [404, "Tâche introuvable"],
  JOB_NOT_FAILED: [409, "Seules les tâches en échec peuvent être relancées"],
  USER_NOT_FOUND: [404, "Utilisateur introuvable"],
  EMAIL_ALREADY_EXISTS: [409, "Cette adresse e-mail est déjà utilisée"],
  PHONE_ALREADY_EXISTS: [409, "Ce numéro de téléphone est déjà utilisé"],
  USERNAME_ALREADY_EXISTS: [409, "Ce nom d'utilisateur est déjà utilisé"],
  FULLNAME_REQUIRED: [400, "Le nom complet est requis"],
  INVALID_EMAIL: [400, "Adresse e-mail invalide"],
  PASSWORD_TOO_SHORT: [400, "Le mot de passe doit contenir au moins 8 caractères"],
  PLAN_NOT_FOUND: [404, "Formule d'abonnement introuvable"],
  SUBSCRIPTION_NOT_FOUND: [404, "Abonnement introuvable"],
  USER_SUSPENDED: [403, "Ce compte utilisateur est actuellement suspendu"],
  MEMBER_ALREADY_EXISTS_WITH_ROLE: [409, "Cet utilisateur fait déjà partie de l'équipe avec un rôle différent. Modifiez son rôle directement."],
  CANNOT_REMOVE_OWNER: [409, "Un podcast doit toujours conserver au moins un propriétaire"],
  CANNOT_TRANSFER_TO_SELF: [400, "Vous êtes déjà propriétaire de ce podcast"],
};

function fail(res: Response, error: unknown) {
  if (error instanceof z.ZodError) {
    return sendError(res, "Données invalides", "VALIDATION_ERROR", 400, error.flatten().fieldErrors);
  }
  const code = error instanceof Error ? error.message : "";
  const known = KNOWN[code];
  if (known) return sendError(res, known[1], code, known[0]);
  console.error("[admin-console]", error);
  return sendError(res, "Une erreur inattendue est survenue.");
}

const REPORT_REASONS = ["COPYRIGHT", "INAPPROPRIATE", "SPAM", "IMPERSONATION", "MISINFORMATION", "OTHER"] as const;
const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const decision = z.object({ decision: z.enum(["APPROVE", "REJECT"]), note: z.string().max(2000).optional() });
const actor = (req: AuthenticatedRequest) => req.user!;
const idParam = (req: AuthenticatedRequest) => z.string().min(1).max(64).parse(req.params.id);

export class AdminConsoleController {
  static async overview(_req: AuthenticatedRequest, res: Response) {
    try {
      const data = await AdminConsoleService.getOverview();
      const access = await PermissionService.getAccess(_req.user!.id);
      if (!access.permissions.has("audit.view")) data.recentAudit = [];
      if (!access.permissions.has("moderation.view")) data.reportsByReason = [];
      return sendSuccess(res, data);
    } catch (e) {
      return fail(res, e);
    }
  }

  static async reviewQueue(_req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.listReviewQueue());
    } catch (e) {
      return fail(res, e);
    }
  }

  static async reviewEpisode(req: AuthenticatedRequest, res: Response) {
    try {
      const b = decision.parse(req.body);
      return sendSuccess(res, await AdminConsoleService.reviewEpisode(actor(req).id, idParam(req), b.decision, b.note, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async reviewPodcast(req: AuthenticatedRequest, res: Response) {
    try {
      const b = decision.parse(req.body);
      return sendSuccess(res, await AdminConsoleService.reviewPodcast(actor(req).id, idParam(req), b.decision, b.note, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  // Signalement public (utilisateur connecté)
  static async createReport(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          targetType: z.enum(["PODCAST", "EPISODE", "PERSON", "COMMENT", "CREATOR_PROFILE"]),
          targetId: z.string().min(1).max(64),
          reason: z.enum(REPORT_REASONS),
          description: z.string().max(2000).optional(),
        })
        .parse(req.body);
      const r = await AdminConsoleService.createReport(actor(req).id, b);
      return sendSuccess(res, { id: r.id, status: r.status }, null, 201);
    } catch (e) {
      return fail(res, e);
    }
  }

  static async listReports(req: AuthenticatedRequest, res: Response) {
    try {
      const q = z
        .object({
          status: z.enum(["OPEN", "IN_REVIEW", "RESOLVED", "REJECTED", "DISMISSED"]).optional(),
          reason: z.enum(REPORT_REASONS).optional(),
          page,
          limit,
        })
        .parse(req.query);
      return sendSuccess(res, await AdminConsoleService.listReports(q));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async handleReport(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          status: z.enum(["IN_REVIEW", "RESOLVED", "REJECTED", "DISMISSED"]),
          note: z.string().max(2000).optional(),
          action: z.literal("SUSPEND_TARGET").optional(),
        })
        .parse(req.body);
      return sendSuccess(res, await AdminConsoleService.handleReport(actor(req).id, idParam(req), b, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async listUsers(req: AuthenticatedRequest, res: Response) {
    try {
      const q = z
        .object({ search: z.string().max(100).optional(), role: z.string().max(40).optional(), page, limit })
        .parse(req.query);
      return sendSuccess(res, await AdminConsoleService.listUsers(q));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async myAccess(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminRbacService.getMyAccess(actor(req).id));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async permissionsCatalog(_req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, AdminRbacService.getCatalog());
    } catch (e) {
      return fail(res, e);
    }
  }

  static async listRoles(_req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminRbacService.listRoles());
    } catch (e) {
      return fail(res, e);
    }
  }

  static async assignableRoles(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminRbacService.listAssignableRoles(actor(req).id));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async createRole(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({ name: z.string().min(3).max(60), description: z.string().max(120).optional(), permissions: z.array(z.string().max(60)).max(100) })
        .parse(req.body);
      return sendSuccess(res, await AdminRbacService.createRole(actor(req), b, req.ip), null, 201);
    } catch (e) {
      return fail(res, e);
    }
  }

  static async updateRole(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z.object({ description: z.string().max(120).optional(), permissions: z.array(z.string().max(60)).max(100) }).parse(req.body);
      return sendSuccess(res, await AdminRbacService.updateRole(actor(req), idParam(req), b, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async deleteRole(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminRbacService.deleteRole(actor(req), idParam(req), req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async setUserRoles(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z.object({ roles: z.array(z.string().min(1).max(40)).min(1).max(10) }).parse(req.body);
      return sendSuccess(res, await AdminRbacService.setUserRoles(actor(req), idParam(req), b.roles, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async setUserSuspension(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z.object({ suspended: z.boolean(), reason: z.string().max(500).nullish() }).parse(req.body);
      return sendSuccess(res, await AdminRbacService.setUserSuspension(actor(req), idParam(req), b.suspended, b.reason ?? undefined, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async deleteUser(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminRbacService.deleteUser(actor(req), idParam(req), req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async createUser(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          fullName: z.string().min(1).max(100),
          email: z.string().email().max(254),
          password: z.string().min(8).max(72),
          phoneNumber: z.string().max(30).nullable().optional(),
          username: z.string().min(3).max(40).nullable().optional(),
          isVerified: z.boolean().optional(),
          roles: z.array(z.string()).max(10).optional(),
        })
        .parse(req.body);
      return sendSuccess(res, await AdminRbacService.createUser(actor(req), b, req.ip), 201);
    } catch (e) {
      return fail(res, e);
    }
  }

  static async updateUser(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          fullName: z.string().min(1).max(100).optional(),
          email: z.string().email().max(254).optional(),
          phoneNumber: z.string().max(30).nullable().optional(),
          username: z.string().min(3).max(40).nullable().optional(),
          isVerified: z.boolean().optional(),
        })
        .parse(req.body);
      return sendSuccess(res, await AdminRbacService.updateUser(actor(req), idParam(req), b, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async adminResetPassword(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          mode: z.enum(["DIRECT", "GENERATE", "SEND_EMAIL"]),
          password: z.string().min(8).max(72).optional(),
          revokeSessions: z.boolean().optional(),
          notifyUser: z.boolean().optional(),
        })
        .parse(req.body);
      return sendSuccess(res, await AdminRbacService.adminResetPassword(actor(req), idParam(req), b, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async setCreatorVerification(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z.object({ verified: z.boolean() }).parse(req.body);
      return sendSuccess(res, await AdminConsoleService.setCreatorVerification(actor(req).id, idParam(req), b.verified, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async listCreators(req: AuthenticatedRequest, res: Response) {
    try {
      const q = z
        .object({
          page: page.optional(),
          limit: limit.optional(),
          search: z.string().optional(),
          verified: z.enum(["true", "false"]).optional(),
          countryId: z.string().optional(),
        })
        .parse(req.query);
      return sendSuccess(
        res,
        await AdminConsoleService.listCreators({
          page: q.page,
          limit: q.limit,
          search: q.search,
          verified: q.verified !== undefined ? q.verified === "true" : undefined,
          countryId: q.countryId,
        })
      );
    } catch (e) {
      return fail(res, e);
    }
  }

  static async createCreator(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          userId: z.string().min(1),
          displayName: z.string().min(1).max(100),
          slug: z.string().min(1).max(100).optional(),
          bio: z.string().max(3000).optional(),
          website: z.string().url().or(z.literal("")).optional(),
          countryId: z.string().optional(),
          isVerified: z.boolean().optional(),
        })
        .parse(req.body);
      return sendSuccess(res, await AdminConsoleService.createCreator(actor(req).id, b, req.ip), null, 201);
    } catch (e) {
      return fail(res, e);
    }
  }

  static async updateCreator(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          displayName: z.string().min(1).max(100).optional(),
          slug: z.string().min(1).max(100).optional(),
          bio: z.string().max(3000).optional(),
          website: z.string().url().or(z.literal("")).optional(),
          countryId: z.string().optional(),
          isVerified: z.boolean().optional(),
          avatar: z.string().optional(),
          banner: z.string().optional(),
          socialLinks: z.any().optional(),
        })
        .parse(req.body);
      return sendSuccess(res, await AdminConsoleService.updateCreator(actor(req).id, idParam(req), b, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async deleteCreatorProfile(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.deleteCreatorProfile(actor(req).id, idParam(req), req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async assignPodcastToCreator(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          podcastId: z.string().min(1),
          role: z.enum(["OWNER", "ADMIN", "EDITOR", "ANALYST"]).default("OWNER"),
        })
        .parse(req.body);
      return sendSuccess(
        res,
        await AdminConsoleService.assignPodcastToCreator(actor(req).id, idParam(req), b.podcastId, b.role as any, req.ip)
      );
    } catch (e) {
      return fail(res, e);
    }
  }

  static async getPodcastMembers(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.getPodcastMembers(idParam(req)));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async addPodcastMember(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          userId: z.string().min(1).optional(),
          email: z.string().email().optional(),
          role: z.enum(["OWNER", "ADMIN", "EDITOR", "ANALYST"]).default("EDITOR"),
        })
        .refine((d) => d.userId || d.email, { message: "userId ou email requis" })
        .parse(req.body);

      const result = await AdminConsoleService.addPodcastMember(actor(req).id, idParam(req), b as any, req.ip);
      return sendSuccess(res, result, null, 201);
    } catch (e) {
      return fail(res, e);
    }
  }

  static async updatePodcastMemberRole(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z.object({ role: z.enum(["OWNER", "ADMIN", "EDITOR", "ANALYST"]) }).parse(req.body);
      return sendSuccess(
        res,
        await AdminConsoleService.updatePodcastMemberRole(actor(req).id, idParam(req), req.params.userId, b.role as any, req.ip)
      );
    } catch (e) {
      return fail(res, e);
    }
  }

  static async removePodcastMember(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(
        res,
        await AdminConsoleService.removePodcastMember(actor(req).id, idParam(req), req.params.userId, req.ip)
      );
    } catch (e) {
      return fail(res, e);
    }
  }

  static async transferPodcastOwnership(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          newOwnerUserId: z.string().min(1).max(64).optional(),
          userId: z.string().min(1).max(64).optional(),
          email: z.string().trim().email().optional(),
          newOwnerEmail: z.string().trim().email().optional(),
          previousOwnerRole: z.enum(["ADMIN", "EDITOR", "ANALYST", "REMOVE"]).default("ADMIN"),
        })
        .refine((d) => d.newOwnerUserId || d.userId || d.email || d.newOwnerEmail, {
          message: "newOwnerUserId, userId ou email requis",
        })
        .parse(req.body);

      const result = await AdminConsoleService.transferPodcastOwnership(
        actor(req).id,
        idParam(req),
        b,
        req.ip
      );
      return sendSuccess(res, result);
    } catch (e) {
      return fail(res, e);
    }
  }

  static async searchUsers(req: AuthenticatedRequest, res: Response) {
    try {
      const q = typeof req.query.q === "string" ? req.query.q : "";
      return sendSuccess(res, await PodcastTeamService.searchUsers(q));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async storage(_req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.getStorageOverview());
    } catch (e) {
      return fail(res, e);
    }
  }

  static async retryJob(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.retryJob(actor(req).id, idParam(req), req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async settings(_req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, AdminConsoleService.getSettings());
    } catch (e) {
      return fail(res, e);
    }
  }

  static async system(_req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.getSystemHealth());
    } catch (e) {
      return fail(res, e);
    }
  }

  // ───────────────────────── VUE 360° & ABONNEMENTS ─────────────────────────

  static async getUser360(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.getUser360(idParam(req)));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async listSubscriptionPlans(_req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.listSubscriptionPlans());
    } catch (e) {
      return fail(res, e);
    }
  }

  static async createSubscriptionPlan(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          name: z.string().min(2).max(100),
          slug: z.string().min(2).max(100),
          description: z.string().max(1000).optional(),
          price: z.number().int().min(0),
          currency: z.string().default("XOF"),
          interval: z.enum(["MONTHLY", "YEARLY", "LIFETIME", "ONE_TIME"]).default("MONTHLY"),
          features: z.array(z.string()).default([]),
          scope: z.enum(["PLATFORM", "PODCAST"]).default("PLATFORM"),
          podcastId: z.string().optional(),
        })
        .parse(req.body);

      return sendSuccess(res, await AdminConsoleService.createSubscriptionPlan(actor(req).id, b, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async grantUserSubscription(req: AuthenticatedRequest, res: Response) {
    try {
      const b = z
        .object({
          planId: z.string().min(1),
          durationDays: z.number().int().min(1).max(3650).optional(),
          paymentMethod: z.string().optional(),
          note: z.string().max(500).optional(),
        })
        .parse(req.body);

      return sendSuccess(res, await AdminConsoleService.grantUserSubscription(actor(req).id, idParam(req), b, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async cancelUserSubscription(req: AuthenticatedRequest, res: Response) {
    try {
      const subId = z.string().min(1).parse(req.params.subId);
      const note = req.body?.note ? z.string().max(500).parse(req.body.note) : undefined;
      return sendSuccess(res, await AdminConsoleService.cancelUserSubscription(actor(req).id, subId, note, req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }

  static async revokeUserSessions(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await AdminConsoleService.revokeUserSessions(actor(req).id, idParam(req), req.ip));
    } catch (e) {
      return fail(res, e);
    }
  }
}

