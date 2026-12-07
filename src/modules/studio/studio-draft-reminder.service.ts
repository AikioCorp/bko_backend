import { StudioBookingNeed } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { MailService } from "../../services/mail/mail.service.js";
import { Emails } from "../../services/mail/email-templates.js";
import { getStudioSpaceLabel } from "./studio-spaces.js";
import {
  formatScheduledSessionsSummary,
  parseScheduledSessions,
} from "./studio-booking.service.js";
import { parseDraftItems } from "./studio-draft.service.js";

const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export const DRAFT_REMINDER_DELAY_HOURS = 24;
export const DRAFT_REMINDER_DELAY_MS = DRAFT_REMINDER_DELAY_HOURS * 60 * 60 * 1000;
const CHECK_INTERVAL_MS = 15 * 60 * 1000; // Vérification légère toutes les 15 min

const NEED_LABELS: Record<StudioBookingNeed, string> = {
  AUDIO_PODCAST: "Podcast Audio",
  VIDEO_PODCAST: "Podcast Vidéo / Multi-caméras",
  STUDIO_VISIT: "Visite du studio (Gratuite)",
  EDITING: "Montage & Post-production",
  SNIPPETS: "Extraits / Reels verticaux",
  COACHING: "Coaching & Accompagnement",
  CUSTOM: "Demande sur mesure",
};

function formatDurationLabel(durationHours?: number | null): string | null {
  if (!durationHours || !Number.isFinite(durationHours) || durationHours <= 0) return null;
  if (durationHours < 1) return `${Math.round(durationHours * 60)} min`;
  if (Number.isInteger(durationHours)) {
    return `${durationHours} heure${durationHours > 1 ? "s" : ""}`;
  }
  const h = Math.floor(durationHours);
  const m = Math.round((durationHours - h) * 60);
  return `${h}h${String(m).padStart(2, "0")}`;
}

/**
 * Tâche planifiée légère : relance douce unique par email pour les paniers/brouillons studio
 * non finalisés depuis plus de 24h (`reminderSentAt == null`).
 */
export class StudioDraftReminderService {
  private static lastCheckAt = 0;

  /**
   * Appelée dans la boucle worker : vérifie au maximum une fois toutes les 15 minutes.
   */
  static async runScheduledCheck(): Promise<boolean> {
    if (Date.now() - this.lastCheckAt < CHECK_INTERVAL_MS) {
      return false;
    }
    this.lastCheckAt = Date.now();
    const { sent } = await this.processPendingReminders();
    return sent > 0;
  }

  /**
   * Traite les brouillons éligibles (> 24h sans mise à jour et `reminderSentAt == null`).
   * Garanti atomique (1 seul email par brouillon) même si plusieurs instances worker tournent.
   */
  static async processPendingReminders(
    now: Date = new Date()
  ): Promise<{ checked: number; sent: number; skipped: number }> {
    const cutoff = new Date(now.getTime() - DRAFT_REMINDER_DELAY_MS);

    const candidates = await prisma.studioBookingDraft.findMany({
      where: {
        reminderSentAt: null,
        updatedAt: { lte: cutoff },
        user: { isSuspended: false },
      },
      include: {
        user: { select: { id: true, email: true, fullName: true } },
        offer: { select: { id: true, name: true, price: true, unit: true } },
      },
      orderBy: { updatedAt: "asc" },
      take: 50,
    });

    let sent = 0;
    let skipped = 0;

    for (const draft of candidates) {
      // Verrouillage atomique : empêche tout double envoi concurrent
      const claimed = await prisma.studioBookingDraft.updateMany({
        where: { id: draft.id, reminderSentAt: null },
        data: { reminderSentAt: now },
      });
      if (claimed.count === 0) {
        skipped++;
        continue;
      }

      const items = parseDraftItems(draft.items);
      const sessions = parseScheduledSessions(draft.scheduledSessions);
      const hasMeaningfulContent = Boolean(
        draft.offerId ||
          draft.needType ||
          items.length > 0 ||
          sessions.length > 0 ||
          draft.preferredDate ||
          draft.notes
      );

      const candidateEmail = (draft.email || draft.user.email || "").trim().toLowerCase();
      if (!hasMeaningfulContent || !EMAIL_RE.test(candidateEmail)) {
        skipped++;
        continue;
      }

      const itemsSummary = items.map((it) => {
        const qtyPrefix = it.quantity > 1 ? `${it.quantity} × ` : "";
        const priceSuffix =
          it.subtotal !== undefined && it.subtotal > 0
            ? ` (${it.subtotal.toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ")} FCFA)`
            : "";
        return `${qtyPrefix}${it.name}${priceSuffix}`;
      });

      const scheduledSessionsSummary = formatScheduledSessionsSummary(
        sessions,
        draft.studioLocation
      );

      const estimatedPrice =
        draft.estimatedPrice ||
        (draft.estimatedTotal && draft.estimatedTotal > 0
          ? `${draft.estimatedTotal.toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ")} FCFA`
          : draft.offer
            ? draft.offer.unit
              ? `${draft.offer.price} ${draft.offer.unit}`.trim()
              : draft.offer.price
            : null);

      try {
        await MailService.enqueue(
          Emails.studioDraftReminder(candidateEmail, {
            contactName: draft.contactName || draft.user.fullName || "",
            offerName: draft.offer?.name || null,
            needLabel: draft.needType ? NEED_LABELS[draft.needType] ?? draft.needType : null,
            spaceLabel: draft.studioLocation ? getStudioSpaceLabel(draft.studioLocation) : null,
            preferredDate: draft.preferredDate,
            timeSlot: draft.timeSlot,
            durationLabel: formatDurationLabel(draft.durationHours),
            itemsSummary,
            scheduledSessionsSummary,
            estimatedPrice,
          })
        );
        sent++;
      } catch (err: any) {
        console.error(
          `[StudioDraftReminder] Échec mise en file email pour draft ${draft.id}:`,
          err?.message || err
        );
        skipped++;
      }
    }

    return { checked: candidates.length, sent, skipped };
  }
}
