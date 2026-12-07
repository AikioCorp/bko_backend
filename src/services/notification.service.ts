import { PermissionService } from "./permission.service.js";
import { PodcastMemberRole } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { MailService } from "./mail/mail.service.js";
import { Emails } from "./mail/email-templates.js";

export const NOTIFICATION_CATEGORIES = [
  "STUDIO",
  "EPISODE",
  "PODCAST",
  "TEAM",
  "ACCOUNT",
  "SUPPORT",
  "CAMPAIGN",
  "SYSTEM",
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export interface NotificationInput {
  type: string;
  category?: NotificationCategory;
  title: string;
  body?: string;
  /** Chemin interne du site (commence par "/"). Jamais de secret ni de jeton dans un lien. */
  link?: string;
  /** Alias canonique de `link` pour la redirection directe (toujours renseigné). */
  actionUrl?: string;
  /** Libellé du bouton d'action (ex: « Ouvrir l’émission », « Voir ma réservation ») */
  actionLabel?: string;
}

export interface ListNotificationsOptions {
  limit?: number;
  page?: number;
  before?: string;
  unreadOnly?: boolean;
  category?: NotificationCategory;
  type?: string;
}

const safeLink = (l?: string | null): string | undefined =>
  l && l.startsWith("/") && !l.startsWith("//") ? l : undefined;

export function inferNotificationCategory(
  type: string,
  explicitCategory?: string | null
): NotificationCategory {
  if (
    explicitCategory &&
    explicitCategory !== "SYSTEM" &&
    (NOTIFICATION_CATEGORIES as readonly string[]).includes(explicitCategory.toUpperCase())
  ) {
    return explicitCategory.toUpperCase() as NotificationCategory;
  }

  const upper = (type || "").toUpperCase();
  if (upper.startsWith("STUDIO_")) return "STUDIO";
  if (upper.startsWith("TEAM_") || upper.startsWith("INVITATION_")) return "TEAM";
  if (
    upper.startsWith("NEW_EPISODE") ||
    upper.startsWith("EPISODE_") ||
    upper.startsWith("MEDIA_")
  ) {
    return "EPISODE";
  }
  if (upper.startsWith("PODCAST_") || upper.startsWith("CLAIM_")) return "PODCAST";
  if (upper.startsWith("SUPPORT_")) return "SUPPORT";
  if (upper === "CAMPAIGN" || upper.startsWith("CAMPAIGN_")) return "CAMPAIGN";
  if (
    upper.startsWith("ACCOUNT_") ||
    upper.startsWith("SECURITY_") ||
    upper.startsWith("WELCOME") ||
    upper.startsWith("SUBSCRIPTION_")
  ) {
    return "ACCOUNT";
  }
  return "SYSTEM";
}

export function resolveNotificationActionUrl(
  type: string,
  category: NotificationCategory,
  actionUrl?: string | null,
  link?: string | null
): string {
  const valid = safeLink(actionUrl) || safeLink(link);
  if (valid) return valid;

  const upper = (type || "").toUpperCase();
  if (upper === "STUDIO_BOOKING_NEW") return "/admin/studio";
  switch (category) {
    case "STUDIO":
      return "/tarifs?tab=bookings";
    case "TEAM":
    case "PODCAST":
      return "/studio";
    case "EPISODE":
      return "/explore";
    case "SUPPORT":
      return "/support";
    case "ACCOUNT":
      return "/settings";
    case "CAMPAIGN":
      return "/explore";
    default:
      return "/notifications";
  }
}

export function resolveNotificationActionLabel(
  type: string,
  category: NotificationCategory,
  actionUrl: string,
  explicitLabel?: string | null
): string {
  if (explicitLabel && explicitLabel.trim()) return explicitLabel.trim();

  const upper = (type || "").toUpperCase();
  if (upper === "STUDIO_BOOKING_ADMIN_REPLY") return "Lire la réponse";
  if (upper === "STUDIO_DELIVERABLES_READY") return "Télécharger mes fichiers";
  if (actionUrl.startsWith("/admin/studio")) return "Ouvrir la réservation";
  if (category === "STUDIO") return "Voir ma réservation";
  if (actionUrl.includes("/episodes/") && !actionUrl.startsWith("/studio/")) {
    return "Écouter l’épisode";
  }
  if (actionUrl.startsWith("/studio/episodes/")) return "Ouvrir l’épisode";
  if (actionUrl.startsWith("/studio/podcasts/") || category === "TEAM") {
    return "Ouvrir l’émission";
  }
  if (category === "PODCAST") return "Voir l’émission";
  if (category === "SUPPORT") return "Voir le ticket";
  return "Voir";
}

function serializeNotification(n: {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string | null;
  link: string | null;
  actionUrl: string | null;
  actionLabel: string | null;
  readAt: Date | null;
  createdAt: Date;
}) {
  const category = inferNotificationCategory(n.type, n.category);
  const actionUrl = resolveNotificationActionUrl(n.type, category, n.actionUrl, n.link);
  const actionLabel = resolveNotificationActionLabel(n.type, category, actionUrl, n.actionLabel);

  return {
    id: n.id,
    type: n.type,
    category,
    title: n.title,
    body: n.body,
    link: actionUrl,
    actionUrl,
    actionLabel,
    isRead: n.readAt !== null,
    readAt: n.readAt,
    createdAt: n.createdAt,
  };
}

/**
 * Notifications dans l'application, avec push résilient (file Outbox) et email optionnel.
 * Les notifications ne doivent JAMAIS faire échouer l'action métier qui les déclenche :
 * toute erreur est journalisée puis avalée.
 */
export class NotificationService {
  static async notify(
    userIds: string[],
    n: NotificationInput,
    opts: { email?: boolean; push?: boolean } = {}
  ) {
    const ids = [...new Set(userIds)].filter(Boolean);
    if (ids.length === 0) return;
    try {
      const category = inferNotificationCategory(n.type, n.category);
      const actionUrl = resolveNotificationActionUrl(n.type, category, n.actionUrl, n.link);
      const actionLabel = resolveNotificationActionLabel(n.type, category, actionUrl, n.actionLabel);

      await prisma.notification.createMany({
        data: ids.map((userId) => ({
          userId,
          type: n.type,
          category,
          title: n.title,
          body: n.body,
          link: actionUrl,
          actionUrl,
          actionLabel,
        })),
      });

      // 1. File persistante Outbox pour livraison push résiliente (reprise après reboot, retries)
      if (opts.push !== false) {
        await prisma.jobQueueItem
          .create({
            data: {
              queueName: "push_notifications",
              jobType: "SEND_PUSH",
              payload: {
                userIds: ids,
                title: n.title,
                body: n.body || "",
                route: actionUrl,
                actionUrl,
                type: n.type,
                category,
                actionLabel,
              },
              maxAttempts: 3,
            },
          })
          .catch((err: any) =>
            console.error("[notification:outbox] échec mise en file push :", err.message)
          );
      }

      // 2. Email optionnel avec template adapté
      if (opts.email) {
        const users = await prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, email: true, fullName: true },
        });
        const podcastIdMatch = actionUrl.match(/\/studio\/podcasts\/([a-zA-Z0-9_-]+)/);
        const podcastId = podcastIdMatch ? podcastIdMatch[1] : undefined;

        await Promise.all(
          users.map((u) => {
            if (n.type === "TEAM_MEMBER_ADDED" && podcastId) {
              const podcastName =
                n.title.replace(/^Vous avez été ajouté à l'équipe (?:de )?:?\s*/i, "").trim() ||
                "l'émission";
              return MailService.enqueue(
                Emails.teamMemberAdded(u.email, {
                  podcastName,
                  roleLabel: n.body?.includes("propriétaire")
                    ? "propriétaire"
                    : n.body?.includes("administrateur")
                      ? "administrateur"
                      : n.body?.includes("analyste")
                        ? "analyste"
                        : "éditeur",
                  podcastId,
                })
              );
            }
            return MailService.enqueue(
              Emails.notification(u.email, { title: n.title, body: n.body, link: actionUrl })
            );
          })
        );
      }
    } catch (e: any) {
      console.error("[notification] échec :", e.message);
    }
  }

  /** Membres d'un podcast (par défaut ceux qui gèrent le contenu). */
  static async teamOf(
    podcastId: string,
    roles: PodcastMemberRole[] = ["OWNER", "ADMIN", "EDITOR"]
  ) {
    const members = await prisma.podcastMember.findMany({
      where: { podcastId, role: { in: roles } },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  }

  static async notifyTeam(
    podcastId: string,
    n: NotificationInput,
    opts: { email?: boolean; push?: boolean; exclude?: string } = {}
  ) {
    const ids = (await this.teamOf(podcastId)).filter((id) => id !== opts.exclude);
    await this.notify(ids, n, { email: opts.email, push: opts.push });
  }

  /** Prévient les abonnés (préférences in-app, push via outbox et email respectées, activées par défaut). */
  static async notifyFollowersOfEpisode(episodeId: string) {
    try {
      const episode = await prisma.episode.findUnique({
        where: { id: episodeId },
        select: {
          title: true,
          slug: true,
          podcastId: true,
          status: true,
          podcast: { select: { name: true, slug: true } },
        },
      });
      if (!episode || episode.status !== "PUBLISHED") return;

      const actionUrl = `/podcasts/${episode.podcast.slug}/episodes/${episode.slug}`;
      const actionLabel = "Écouter l’épisode";
      const title = `Nouvel épisode : ${episode.podcast.name}`;

      // Éviter les notifications répétées lorsqu'un épisode est republié ou qu'un traitement est relancé
      const alreadyNotified = await prisma.notification.findFirst({
        where: {
          type: "NEW_EPISODE",
          OR: [{ actionUrl }, { link: actionUrl }],
        },
        select: { id: true },
      });
      if (alreadyNotified) {
        console.log(`[notification] Épisode déjà notifié aux abonnés : ${episodeId}`);
        return;
      }

      const where = {
        podcastId: episode.podcastId,
        user: { isSuspended: false },
      };

      // Par lots, pour ne jamais charger tous les abonnés d'un gros podcast en mémoire.
      let cursor: { userId_podcastId: { userId: string; podcastId: string } } | undefined;
      for (;;) {
        const batch = await prisma.podcastFollow.findMany({
          where,
          take: 1000,
          orderBy: { userId: "asc" },
          select: {
            userId: true,
            user: {
              select: {
                id: true,
                email: true,
                isSuspended: true,
                notificationPreference: {
                  select: {
                    pushNewEpisodes: true,
                    emailNewEpisodes: true,
                  },
                },
              },
            },
          },
          ...(cursor ? { cursor, skip: 1 } : {}),
        });
        if (batch.length === 0) break;

        const activeUsers = batch.map((f) => f.user).filter((u) => u && !u.isSuspended);
        if (activeUsers.length === 0) {
          if (batch.length < 1000) break;
          cursor = {
            userId_podcastId: {
              userId: batch[batch.length - 1].userId,
              podcastId: episode.podcastId,
            },
          };
          continue;
        }

        // 1. Notification interne (toujours créée pour les abonnés non suspendus)
        await prisma.notification.createMany({
          data: activeUsers.map((u) => ({
            userId: u.id,
            type: "NEW_EPISODE",
            category: "EPISODE",
            title,
            body: episode.title,
            link: actionUrl,
            actionUrl,
            actionLabel,
          })),
        });

        // 2. Notification Push via file persistante Outbox (si activée ou non explicitement désactivée)
        const pushUserIds = activeUsers
          .filter((u) => u.notificationPreference?.pushNewEpisodes !== false)
          .map((u) => u.id);

        if (pushUserIds.length > 0) {
          await prisma.jobQueueItem
            .create({
              data: {
                queueName: "push_notifications",
                jobType: "SEND_PUSH",
                payload: {
                  userIds: pushUserIds,
                  title,
                  body: episode.title,
                  route: actionUrl,
                  actionUrl,
                  type: "NEW_EPISODE",
                  category: "EPISODE",
                  actionLabel,
                },
                maxAttempts: 3,
              },
            })
            .catch((err: any) =>
              console.error("[notification:outbox] échec push abonnés :", err.message)
            );
        }

        // 3. Email (si activé)
        const emailUsers = activeUsers.filter(
          (u) => u.notificationPreference?.emailNewEpisodes === true
        );
        if (emailUsers.length > 0) {
          await Promise.all(
            emailUsers.map((u) =>
              MailService.enqueue(
                Emails.notification(u.email, {
                  title,
                  body: episode.title,
                  link: actionUrl,
                })
              )
            )
          ).catch((err: any) =>
            console.error("[notification] échec envoi email abonnés :", err.message)
          );
        }

        if (batch.length < 1000) break;
        cursor = {
          userId_podcastId: {
            userId: batch[batch.length - 1].userId,
            podcastId: episode.podcastId,
          },
        };
      }
    } catch (e: any) {
      console.error("[notification] abonnés :", e.message);
    }
  }

  // ───────────── Lecture & gestion par l'utilisateur ─────────────

  private static async buildVisibilityWhere(userId: string) {
    const access = await PermissionService.getAccess(userId);
    return access.permissions.has("support.view") ? {} : { type: { not: "SUPPORT_STAFF" } };
  }

  static async list(userId: string, opts: ListNotificationsOptions = {}) {
    const limit = Math.min(50, Math.max(1, opts.limit ?? 20));
    const page = Math.max(1, opts.page ?? 1);
    const visible = await this.buildVisibilityWhere(userId);

    const baseWhere: any = {
      userId,
      ...visible,
      ...(opts.unreadOnly ? { readAt: null } : {}),
      ...(opts.category ? { category: opts.category } : {}),
      ...(opts.type ? { type: opts.type } : {}),
    };

    const queryWhere: any = {
      ...baseWhere,
      ...(opts.before ? { createdAt: { lt: new Date(opts.before) } } : {}),
    };

    const skip = opts.before ? 0 : (page - 1) * limit;

    const [rawItems, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: queryWhere,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit + 1,
        select: {
          id: true,
          type: true,
          category: true,
          title: true,
          body: true,
          link: true,
          actionUrl: true,
          actionLabel: true,
          readAt: true,
          createdAt: true,
        },
      }),
      prisma.notification.count({ where: baseWhere }),
      prisma.notification.count({ where: { userId, ...visible, readAt: null } }),
    ]);

    const hasMore = rawItems.length > limit;
    const sliced = hasMore ? rawItems.slice(0, limit) : rawItems;
    const items = sliced.map(serializeNotification);
    const nextCursor =
      hasMore && sliced.length > 0 ? sliced[sliced.length - 1].createdAt.toISOString() : null;

    return {
      items,
      unread: unreadCount,
      unreadCount,
      total,
      page: opts.before ? 1 : page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasMore,
      nextCursor,
    };
  }

  static async unreadCount(userId: string) {
    const visible = await this.buildVisibilityWhere(userId);
    return prisma.notification.count({ where: { userId, readAt: null, ...visible } });
  }

  /** Marque une notification précise comme lue (vérifie la propriété par userId). */
  static async markOneRead(userId: string, id: string) {
    const existing = await prisma.notification.findFirst({
      where: { id, userId },
      select: { id: true, readAt: true },
    });
    if (!existing) {
      const err: any = new Error("Notification introuvable");
      err.code = "NOT_FOUND";
      err.statusCode = 404;
      throw err;
    }

    const readAt = existing.readAt ?? new Date();
    let updated = 0;
    if (!existing.readAt) {
      const res = await prisma.notification.updateMany({
        where: { id, userId, readAt: null },
        data: { readAt },
      });
      updated = res.count;
    }

    const unreadCount = await this.unreadCount(userId);
    return {
      id: existing.id,
      updated,
      isRead: true,
      readAt,
      unread: unreadCount,
      unreadCount,
    };
  }

  /** Marque comme lues les notifications données (ou toutes, éventuellement par catégorie). */
  static async markRead(userId: string, ids?: string[], category?: NotificationCategory) {
    const r = await prisma.notification.updateMany({
      where: {
        userId,
        readAt: null,
        ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
        ...(category ? { category } : {}),
      },
      data: { readAt: new Date() },
    });
    const unreadCount = await this.unreadCount(userId);
    return { updated: r.count, unread: unreadCount, unreadCount };
  }

  /** Supprime une notification par son identifiant pour l'utilisateur connecté */
  static async delete(userId: string, id: string) {
    const r = await prisma.notification.deleteMany({
      where: { id, userId },
    });
    const unreadCount = await this.unreadCount(userId);
    return { deleted: r.count, unread: unreadCount, unreadCount };
  }

  /** Supprime toutes les notifications pour l'utilisateur connecté */
  static async clearAll(userId: string) {
    const r = await prisma.notification.deleteMany({
      where: { userId },
    });
    return { deleted: r.count, unread: 0, unreadCount: 0 };
  }

  /** Purge des notifications lues de plus de 90 jours (appelée périodiquement par le worker). */
  static async purgeOld() {
    const limit = new Date(Date.now() - 90 * 86400000);
    return prisma.notification.deleteMany({ where: { readAt: { not: null, lt: limit } } });
  }
}
