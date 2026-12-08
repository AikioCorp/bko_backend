import crypto from "crypto";
import { prisma } from "../../config/prisma.js";
import { hashToken } from "../auth/auth.service.js";
import { PodcastMemberRole } from "@prisma/client";
import { MailService } from "../../services/mail/mail.service.js";
import { Emails } from "../../services/mail/email-templates.js";
import { NotificationService } from "../../services/notification.service.js";
import { AuditService } from "../../services/audit.service.js";

const ROLE_LABELS: Record<string, string> = { OWNER: "propriétaire", ADMIN: "administrateur", EDITOR: "éditeur", ANALYST: "analyste" };

export type PreviousOwnerRole = "ADMIN" | "EDITOR" | "ANALYST" | "REMOVE";

export interface PodcastTeamDeps {
  db?: typeof prisma;
  audit?: Pick<typeof AuditService, "logAction">;
  notify?: Pick<typeof NotificationService, "notify">;
}

export class PodcastTeamService {
  /** Recherche d'utilisateurs existants pour ajout direct à une équipe */
  static async searchUsers(query: string) {
    const q = (query || "").trim();
    if (q.length < 2) return [];
    return prisma.user.findMany({
      where: {
        isSuspended: false,
        OR: [
          { fullName: { contains: q, mode: "insensitive" } },
          { email: { contains: q, mode: "insensitive" } },
          { phoneNumber: { contains: q } },
        ],
      },
      take: 10,
      select: {
        id: true,
        fullName: true,
        email: true,
        avatar: true,
        phoneNumber: true,
      },
      orderBy: { fullName: "asc" },
    });
  }

  /**
   * Ajout direct d'un utilisateur existant à l'équipe d'un podcast (RÈGLE MÉTIER PRIORITAIRE).
   * L'appartenance et les droits deviennent actifs immédiatement. Aucune acceptation ni jeton n'est requis.
   */
  static async directAddMember(
    actorUserId: string,
    podcastId: string,
    input: { userId?: string; email?: string; role: PodcastMemberRole },
    isStaffAdmin: boolean = false,
    ip?: string,
    deps?: PodcastTeamDeps
  ) {
    const db = deps?.db ?? prisma;
    const audit = deps?.audit ?? AuditService;
    const notifier = deps?.notify ?? NotificationService;

    // 0. Vérifier que l'émission existe
    const podcast = await db.podcast.findUnique({
      where: { id: podcastId },
      select: { id: true, name: true, slug: true, ownershipStatus: true },
    });
    if (!podcast) {
      throw new Error("NOT_FOUND");
    }

    // 1. Contrôle des droits de l'acteur
    if (!isStaffAdmin) {
      const mine = await this.myRole(actorUserId, podcastId, db);
      if (mine !== "OWNER") throw new Error("FORBIDDEN");
    }

    // 2. Validation du rôle
    const validRoles: PodcastMemberRole[] = ["OWNER", "ADMIN", "EDITOR", "ANALYST"];
    if (!validRoles.includes(input.role)) {
      throw new Error("FORBIDDEN");
    }

    // 3. Résolution de l'utilisateur cible (par id ou par email)
    let targetUser = null;
    if (input.userId) {
      targetUser = await db.user.findUnique({
        where: { id: input.userId },
        select: { id: true, fullName: true, email: true, avatar: true, isSuspended: true },
      });
    } else if (input.email) {
      const normalizedEmail = input.email.trim().toLowerCase();
      targetUser = await db.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true, fullName: true, email: true, avatar: true, isSuspended: true },
      });
    }

    if (!targetUser) {
      throw new Error("USER_NOT_FOUND");
    }
    if (targetUser.isSuspended) {
      throw new Error("USER_SUSPENDED");
    }

    // 4. Vérification de l'état existant (idempotence stricte et protection contre réécriture silencieuse)
    const existing = await db.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId, userId: targetUser.id } },
      include: {
        user: { select: { id: true, fullName: true, email: true, avatar: true } },
      },
    });

    if (existing) {
      if (existing.role === input.role) {
        if (input.role === "OWNER" && podcast.ownershipStatus === "UNCLAIMED") {
          await db.podcast.update({
            where: { id: podcastId },
            data: { ownershipStatus: "CLAIMED" },
          });
        }
        return {
          success: true,
          alreadyMember: true,
          member: existing,
          message: `${targetUser.fullName} fait déjà partie de l'équipe avec le rôle ${ROLE_LABELS[existing.role]}.`,
        };
      }
      throw new Error("MEMBER_ALREADY_EXISTS_WITH_ROLE");
    }

    // 5. Création effective et immédiate de l'appartenance (+ statut CLAIMED si OWNER)
    const newMember = await db.$transaction(async (tx) => {
      const created = await tx.podcastMember.create({
        data: {
          podcastId,
          userId: targetUser.id,
          role: input.role,
        },
        include: {
          user: { select: { id: true, fullName: true, email: true, avatar: true } },
          podcast: { select: { id: true, name: true, slug: true } },
        },
      });
      if (input.role === "OWNER" && podcast.ownershipStatus === "UNCLAIMED") {
        await tx.podcast.update({
          where: { id: podcastId },
          data: { ownershipStatus: "CLAIMED" },
        });
      }
      return created;
    });

    // 6. Journalisation d'audit
    await audit.logAction({
      actorId: actorUserId,
      action: "PODCAST_MEMBER_DIRECT_ADDED",
      entityType: "Podcast",
      entityId: podcastId,
      newState: {
        targetUserId: targetUser.id,
        targetEmail: targetUser.email,
        role: input.role,
        addedByStaff: isStaffAdmin,
      },
      ipAddress: ip,
    });

    // 7. Notification de bout en bout (non bloquante)
    try {
      await notifier.notify(
        [targetUser.id],
        {
          type: "TEAM_MEMBER_ADDED",
          title: `Vous avez été ajouté à l'équipe : ${newMember.podcast.name}`,
          body: `Vous êtes maintenant ${ROLE_LABELS[input.role]} de ce podcast. Votre accès au Studio est immédiatement actif.`,
          link: `/studio/podcasts/${podcastId}`,
          actionLabel: "Ouvrir l’émission",
        },
        { email: true }
      );
    } catch (err) {
      console.error("[podcast-team] Notification directAddMember failed:", err);
    }

    return {
      success: true,
      alreadyMember: false,
      member: newMember,
      message: `${targetUser.fullName} a été ajouté(e) directement à l'équipe en tant que ${ROLE_LABELS[input.role]}.`,
    };
  }

  static async getMembers(userId: string, podcastId: string) {
    const member = await prisma.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId, userId } },
    });
    if (!member) throw new Error("FORBIDDEN");

    return prisma.podcastMember.findMany({
      where: { podcastId },
      include: {
        user: { select: { id: true, fullName: true, email: true, avatar: true } },
      },
    });
  }

  private static async myRole(userId: string, podcastId: string, db: typeof prisma = prisma) {
    const m = await db.podcastMember.findUnique({ where: { podcastId_userId: { podcastId, userId } } });
    if (!m) throw new Error("FORBIDDEN");
    return m.role;
  }

  private static async ownersCount(podcastId: string, db: typeof prisma = prisma) {
    return db.podcastMember.count({ where: { podcastId, role: "OWNER" } });
  }

  /** Change le rôle d'un membre. Seul un OWNER (ou staff admin) touche aux rôles OWNER/ADMIN ; on garde toujours un OWNER. */
  static async updateMemberRole(
    userId: string,
    podcastId: string,
    targetUserId: string,
    role: PodcastMemberRole,
    isStaffAdmin: boolean = false
  ) {
    if (!isStaffAdmin) {
      const mine = await this.myRole(userId, podcastId);
      if (mine !== "OWNER" && mine !== "ADMIN") throw new Error("FORBIDDEN");
      if (userId === targetUserId) throw new Error("CANNOT_EDIT_SELF");

      const targetCheck = await prisma.podcastMember.findUnique({ where: { podcastId_userId: { podcastId, userId: targetUserId } } });
      if (!targetCheck) throw new Error("MEMBER_NOT_FOUND");
      const elevated = (r: PodcastMemberRole) => r === "OWNER" || r === "ADMIN";
      if ((elevated(role) || elevated(targetCheck.role)) && mine !== "OWNER") throw new Error("FORBIDDEN");
    }

    const target = await prisma.podcastMember.findUnique({ where: { podcastId_userId: { podcastId, userId: targetUserId } } });
    if (!target) throw new Error("MEMBER_NOT_FOUND");
    if (target.role === "OWNER" && role !== "OWNER" && (await this.ownersCount(podcastId)) <= 1) throw new Error("CANNOT_REMOVE_OWNER");

    const updated = await prisma.$transaction(async (tx) => {
      const m = await tx.podcastMember.update({
        where: { podcastId_userId: { podcastId, userId: targetUserId } },
        data: { role },
        include: { user: { select: { id: true, fullName: true, email: true, avatar: true } }, podcast: { select: { name: true, ownershipStatus: true } } },
      });
      if (role === "OWNER" && m.podcast.ownershipStatus === "UNCLAIMED") {
        await tx.podcast.update({
          where: { id: podcastId },
          data: { ownershipStatus: "CLAIMED" },
        });
      }
      return m;
    });
    try {
      await NotificationService.notify([targetUserId], {
        type: "TEAM_ROLE_CHANGED",
        title: `Votre rôle a changé : ${updated.podcast.name}`,
        body: `Vous êtes maintenant ${ROLE_LABELS[role]} de ce podcast.`,
        link: `/studio/podcasts/${podcastId}`,
      });
    } catch (err) {
      console.error("[podcast-team] Notification updateMemberRole failed:", err);
    }
    return updated;
  }

  /** Retire un membre, ou permet à un membre de quitter l'équipe (targetUserId = soi-même). */
  static async removeMember(userId: string, podcastId: string, targetUserId: string) {
    const mine = await this.myRole(userId, podcastId);
    const target = await prisma.podcastMember.findUnique({ where: { podcastId_userId: { podcastId, userId: targetUserId } } });
    if (!target) throw new Error("MEMBER_NOT_FOUND");

    if (userId !== targetUserId) {
      if (mine !== "OWNER" && mine !== "ADMIN") throw new Error("FORBIDDEN");
      // Un ADMIN ne peut retirer ni un OWNER ni un autre ADMIN.
      if (mine === "ADMIN" && (target.role === "OWNER" || target.role === "ADMIN")) throw new Error("FORBIDDEN");
    }
    if (target.role === "OWNER" && (await this.ownersCount(podcastId)) <= 1) throw new Error("CANNOT_REMOVE_OWNER");

    await prisma.podcastMember.delete({ where: { podcastId_userId: { podcastId, userId: targetUserId } } });
    if (userId !== targetUserId) {
      const podcast = await prisma.podcast.findUnique({ where: { id: podcastId }, select: { name: true } });
      await NotificationService.notify([targetUserId], {
        type: "TEAM_REMOVED",
        title: `Vous ne faites plus partie de l'équipe : ${podcast?.name ?? "podcast"}`,
        link: "/studio",
      });
    }
    return { message: userId === targetUserId ? "Vous avez quitté l'équipe" : "Membre retiré de l'équipe" };
  }

  /**
   * Transfert atomique de propriété d'un podcast vers un utilisateur existant actif
   * (déjà membre ou non). Garantit qu'il reste toujours au moins un OWNER.
   */
  static async transferOwnership(
    actorUserId: string,
    podcastId: string,
    input: {
      newOwnerUserId?: string;
      userId?: string;
      email?: string;
      newOwnerEmail?: string;
      previousOwnerRole?: PreviousOwnerRole;
    },
    isStaffAdmin: boolean = false,
    ip?: string,
    deps?: PodcastTeamDeps
  ) {
    const db = deps?.db ?? prisma;
    const audit = deps?.audit ?? AuditService;
    const notifier = deps?.notify ?? NotificationService;

    const podcast = await db.podcast.findUnique({
      where: { id: podcastId },
      select: { id: true, name: true, slug: true, ownershipStatus: true },
    });
    if (!podcast) throw new Error("NOT_FOUND");

    if (!isStaffAdmin) {
      const mine = await this.myRole(actorUserId, podcastId, db);
      if (mine !== "OWNER") throw new Error("FORBIDDEN");
    }

    const previousOwnerRole: PreviousOwnerRole = input.previousOwnerRole ?? "ADMIN";
    const allowedPreviousRoles: PreviousOwnerRole[] = ["ADMIN", "EDITOR", "ANALYST", "REMOVE"];
    if (!allowedPreviousRoles.includes(previousOwnerRole)) {
      throw new Error("FORBIDDEN");
    }

    const targetId = input.newOwnerUserId ?? input.userId;
    const targetEmail = input.newOwnerEmail ?? input.email;
    let targetUser = null;
    if (targetId) {
      targetUser = await db.user.findUnique({
        where: { id: targetId },
        select: { id: true, fullName: true, email: true, avatar: true, isSuspended: true },
      });
    } else if (targetEmail) {
      targetUser = await db.user.findUnique({
        where: { email: targetEmail.trim().toLowerCase() },
        select: { id: true, fullName: true, email: true, avatar: true, isSuspended: true },
      });
    }
    if (!targetUser) throw new Error("USER_NOT_FOUND");
    if (targetUser.isSuspended) throw new Error("USER_SUSPENDED");

    if (!isStaffAdmin && actorUserId === targetUser.id) {
      throw new Error("CANNOT_TRANSFER_TO_SELF");
    }

    const txResult = await db.$transaction(async (tx) => {
      const existingNewOwner = await tx.podcastMember.findUnique({
        where: { podcastId_userId: { podcastId, userId: targetUser.id } },
        select: { role: true },
      });

      const previousOwnerIds = isStaffAdmin
        ? (
            await tx.podcastMember.findMany({
              where: { podcastId, role: "OWNER", userId: { not: targetUser.id } },
              select: { userId: true },
            })
          ).map((m) => m.userId)
        : [actorUserId];

      const newOwner = await tx.podcastMember.upsert({
        where: { podcastId_userId: { podcastId, userId: targetUser.id } },
        create: { podcastId, userId: targetUser.id, role: "OWNER" },
        update: { role: "OWNER" },
        include: {
          user: { select: { id: true, fullName: true, email: true, avatar: true } },
        },
      });

      if (previousOwnerIds.length > 0) {
        if (previousOwnerRole === "REMOVE") {
          await tx.podcastMember.deleteMany({
            where: { podcastId, userId: { in: previousOwnerIds } },
          });
        } else {
          await tx.podcastMember.updateMany({
            where: { podcastId, userId: { in: previousOwnerIds } },
            data: { role: previousOwnerRole },
          });
        }
      }

      if (podcast.ownershipStatus === "UNCLAIMED") {
        await tx.podcast.update({
          where: { id: podcastId },
          data: { ownershipStatus: "CLAIMED" },
        });
      }

      const members = await tx.podcastMember.findMany({
        where: { podcastId },
        include: {
          user: { select: { id: true, fullName: true, email: true, avatar: true } },
        },
        orderBy: { id: "asc" },
      });

      return {
        newOwner,
        members,
        previousOwnerIds,
        wasAlreadyMember: Boolean(existingNewOwner),
        wasAlreadyOwner: existingNewOwner?.role === "OWNER",
      };
    });

    await audit.logAction({
      actorId: actorUserId,
      action: "PODCAST_OWNERSHIP_TRANSFERRED",
      entityType: "Podcast",
      entityId: podcastId,
      newState: {
        newOwnerUserId: targetUser.id,
        newOwnerEmail: targetUser.email,
        previousOwnerIds: txResult.previousOwnerIds,
        previousOwnerRole,
        transferredByStaff: isStaffAdmin,
      },
      ipAddress: ip,
    });

    try {
      if (!txResult.wasAlreadyOwner) {
        await notifier.notify(
          [targetUser.id],
          {
            type: txResult.wasAlreadyMember ? "TEAM_ROLE_CHANGED" : "TEAM_MEMBER_ADDED",
            title: `Vous êtes désormais propriétaire : ${podcast.name}`,
            body: `La propriété de ce podcast vous a été transférée. Votre accès propriétaire au Studio est actif.`,
            link: `/studio/podcasts/${podcastId}`,
            actionLabel: "Ouvrir l’émission",
          },
          { email: true }
        );
      }

      const otherDemotedOwners = txResult.previousOwnerIds.filter((id) => id !== actorUserId);
      if (otherDemotedOwners.length > 0) {
        if (previousOwnerRole === "REMOVE") {
          await notifier.notify(
            otherDemotedOwners,
            {
              type: "TEAM_REMOVED",
              title: `Propriété transférée : ${podcast.name}`,
              body: `La propriété de ce podcast a été transférée à ${targetUser.fullName} et vous avez été retiré de l'équipe.`,
              link: "/studio",
            },
            { email: true }
          );
        } else {
          await notifier.notify(
            otherDemotedOwners,
            {
              type: "TEAM_ROLE_CHANGED",
              title: `Propriété transférée : ${podcast.name}`,
              body: `La propriété de ce podcast a été transférée à ${targetUser.fullName}. Votre rôle est désormais ${ROLE_LABELS[previousOwnerRole]}.`,
              link: `/studio/podcasts/${podcastId}`,
              actionLabel: "Ouvrir l’émission",
            },
            { email: true }
          );
        }
      }
    } catch (err) {
      console.error("[podcast-team] Notification transferOwnership failed:", err);
    }

    return {
      podcastId,
      newOwner: txResult.newOwner,
      previousOwnerRole,
      members: txResult.members,
    };
  }

  static async listInvitations(userId: string, podcastId: string) {
    const mine = await this.myRole(userId, podcastId);
    if (mine !== "OWNER" && mine !== "ADMIN") throw new Error("FORBIDDEN");
    return prisma.podcastInvitation.findMany({
      where: { podcastId, status: "PENDING", expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    });
  }

  static async revokeInvitation(userId: string, podcastId: string, invitationId: string) {
    const mine = await this.myRole(userId, podcastId);
    if (mine !== "OWNER" && mine !== "ADMIN") throw new Error("FORBIDDEN");
    const inv = await prisma.podcastInvitation.findUnique({ where: { id: invitationId } });
    if (!inv || inv.podcastId !== podcastId) throw new Error("INVITATION_NOT_FOUND");
    await prisma.podcastInvitation.update({ where: { id: invitationId }, data: { status: "REVOKED" } });
    return { id: invitationId };
  }

  /** La personne invitée (compte dont l'email correspond) rejoint l'équipe avec le rôle prévu. */
  static async acceptInvitation(userId: string, rawToken: string) {
    const inv = await prisma.podcastInvitation.findUnique({ where: { tokenHash: hashToken(rawToken) } });
    if (!inv || inv.status !== "PENDING") throw new Error("INVITATION_INVALID");
    if (inv.expiresAt < new Date()) throw new Error("INVITATION_INVALID");

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.email.toLowerCase() !== inv.email.toLowerCase()) throw new Error("INVITATION_EMAIL_MISMATCH");

    const existing = await prisma.podcastMember.findUnique({ where: { podcastId_userId: { podcastId: inv.podcastId, userId } } });
    await prisma.$transaction([
      // Jamais de rétrogradation d'un membre existant via une invitation.
      ...(existing ? [] : [prisma.podcastMember.create({ data: { podcastId: inv.podcastId, userId, role: inv.role } })]),
      prisma.podcastInvitation.update({ where: { id: inv.id }, data: { status: "ACCEPTED", acceptedAt: new Date() } }),
    ]);
    await NotificationService.notify([inv.invitedById], {
      type: "INVITATION_ACCEPTED",
      title: `${user.fullName} a rejoint l'équipe`,
      body: `Rôle : ${ROLE_LABELS[existing?.role ?? inv.role]}.`,
      link: `/studio/podcasts/${inv.podcastId}`,
    });
    return { podcastId: inv.podcastId, role: existing?.role ?? inv.role };
  }

  static async createInvitation(
    userId: string,
    podcastId: string,
    email: string,
    role: PodcastMemberRole
  ) {
    const currentMember = await prisma.podcastMember.findUnique({
      where: { podcastId_userId: { podcastId, userId } },
    });

    if (!currentMember || (currentMember.role !== "OWNER" && currentMember.role !== "ADMIN")) {
      throw new Error("FORBIDDEN");
    }

    // Anti-escalade : rôle valide, et seul un OWNER peut attribuer OWNER/ADMIN.
    if (!["OWNER", "ADMIN", "EDITOR", "ANALYST"].includes(role as string)) {
      throw new Error("FORBIDDEN");
    }
    if ((role === "OWNER" || role === "ADMIN") && currentMember.role !== "OWNER") {
      throw new Error("FORBIDDEN");
    }

    const normalizedEmail = email.trim().toLowerCase();
    // Une seule invitation en cours par adresse : l'ancienne est remplacée.
    await prisma.podcastInvitation.updateMany({
      where: { podcastId, email: normalizedEmail, status: "PENDING" },
      data: { status: "REVOKED" },
    });

    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const invitation = await prisma.podcastInvitation.create({
      data: {
        podcastId,
        email: normalizedEmail,
        role,
        tokenHash,
        expiresAt,
        invitedById: userId,
        status: "PENDING",
      },
    });

    // Email d'invitation (immédiat : il porte le lien secret, rien n'est conservé en base).
    const [podcast, inviter] = await Promise.all([
      prisma.podcast.findUnique({ where: { id: podcastId }, select: { name: true } }),
      prisma.user.findUnique({ where: { id: userId }, select: { fullName: true } }),
    ]);
    const emailSent = await MailService.sendNow(
      Emails.invitation(normalizedEmail, {
        podcastName: podcast?.name ?? "un podcast",
        inviterName: inviter?.fullName ?? "Un membre de l'équipe",
        roleLabel: ROLE_LABELS[role] ?? "membre",
        token: rawToken,
      })
    );

    return {
      invitationId: invitation.id,
      email: invitation.email,
      role: invitation.role,
      emailSent,
      invitationToken: rawToken, // Repli : lien à copier si l'email n'a pas pu partir
    };
  }
}
