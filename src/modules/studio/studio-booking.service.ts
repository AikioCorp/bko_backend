import { prisma } from "../../config/prisma.js";
import { Prisma, StudioBookingNeed, StudioBookingStatus } from "@prisma/client";
import { MailService, Mail } from "../../services/mail/mail.service.js";
import { Emails } from "../../services/mail/email-templates.js";
import { NotificationService } from "../../services/notification.service.js";
import { generateStudioInvoicePdf } from "../../utils/pdf-invoice.js";
import {
  STUDIO_SPACES,
  getStudioSpaceInfo,
  getStudioSpaceLabel,
  isStudioSpaceUnavailable,
  normalizeStudioSpaceKey,
} from "./studio-spaces.js";

import {
  CANCEL_FREE_MIN_BUSINESS_HOURS,
  CANCEL_LATE_MESSAGE,
  MIN_BOOKING_ADVANCE_HOURS,
  RESCHEDULE_LOCK_MESSAGE,
  RESCHEDULE_MIN_BUSINESS_HOURS,
  STUDIO_CLOSE_MINUTES,
  STUDIO_OPEN_MINUTES,
  STUDIO_TIMEZONE,
  STUDIO_VISIT_LATEST_START_MINUTES,
  VISIT_DEFAULT_DURATION_HOURS,
  VISIT_DURATION_ERROR_MESSAGE,
  VISIT_MAX_DURATION_HOURS,
  VISIT_MIN_DURATION_HOURS,
  WEEKEND_CLOSED_MESSAGE,
  SAME_DAY_BOOKING_MESSAGE,
  getBamakoSlotUtcDate,
  getBusinessHoursUntil,
  isBusinessDateString,
  subtractBusinessHours,
  validateStudioBookingSlot,
} from "./studio-business-hours.js";
import { StudioDraftService } from "./studio-draft.service.js";

export {
  CANCEL_FREE_MIN_BUSINESS_HOURS,
  CANCEL_LATE_MESSAGE,
  MIN_BOOKING_ADVANCE_HOURS,
  RESCHEDULE_LOCK_MESSAGE,
  RESCHEDULE_MIN_BUSINESS_HOURS,
  STUDIO_CLOSE_MINUTES,
  STUDIO_OPEN_MINUTES,
  STUDIO_TIMEZONE,
  STUDIO_VISIT_LATEST_START_MINUTES,
  VISIT_DEFAULT_DURATION_HOURS,
  VISIT_DURATION_ERROR_MESSAGE,
  VISIT_MAX_DURATION_HOURS,
  VISIT_MIN_DURATION_HOURS,
  getBusinessHoursUntil,
  isBusinessDateString,
  subtractBusinessHours,
  validateStudioBookingSlot,
};

const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const RESCHEDULE_MIN_NOTICE_HOURS = RESCHEDULE_MIN_BUSINESS_HOURS;

export interface ScheduledSession {
  index?: number;
  date: string;
  timeSlot: string;
  durationHours?: number;
  studioLocation?: string;
  label?: string;
  notes?: string;
}

const NEED_LABELS: Record<StudioBookingNeed, string> = {
  AUDIO_PODCAST: "Podcast Audio",
  VIDEO_PODCAST: "Podcast Vidéo / Multi-caméras",
  STUDIO_VISIT: "Visite du studio (Gratuite)",
  EDITING: "Montage & Post-production",
  SNIPPETS: "Extraits / Reels verticaux",
  COACHING: "Coaching & Accompagnement",
  CUSTOM: "Demande sur mesure",
};

const STATUS_META: Record<
  StudioBookingStatus,
  { label: string; color: string; notifTitle: string }
> = {
  PENDING: {
    label: "En attente",
    color: "#F59E0B",
    notifTitle: "⏳ Demande Studio en attente",
  },
  REVIEWING: {
    label: "En cours d'étude",
    color: "#3B82F6",
    notifTitle: "🔎 Demande Studio en cours d'étude",
  },
  CONFIRMED: {
    label: "Confirmée",
    color: "#10B981",
    notifTitle: "✅ Réservation Studio confirmée !",
  },
  RESCHEDULED: {
    label: "Reportée",
    color: "#F59E0B",
    notifTitle: "📅 Réservation Studio reportée",
  },
  COMPLETED: {
    label: "Terminée",
    color: "#8B5CF6",
    notifTitle: "🎬 Session Studio terminée",
  },
  CANCELLED: {
    label: "Annulée",
    color: "#EF4444",
    notifTitle: "❌ Demande Studio annulée",
  },
};

function generateBookingReference(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `BKO-STU-${dateStr}-${rand}`;
}

export interface CreateBookingInput {
  needType: StudioBookingNeed;
  offerId?: string;
  contactName: string;
  podcastName?: string;
  company?: string;
  email: string;
  phone: string;
  countryCode?: string;
  preferredDate?: string;
  timeSlot?: string;
  durationHours?: number;
  scheduledSessions?: ScheduledSession[];
  participantsCount?: number;
  studioLocation?: string;
  shootingNeeds?: string;
  mediaFilesUrl?: string;
  targetDeadline?: string;
  expectedResult?: string;
  snippetsCount?: number;
  aspectRatios?: string[];
  subtitlesNeeded?: boolean;
  coachingGoal?: string;
  projectStage?: string;
  notes?: string;
  estimatedPrice?: string;
}

export interface AdminUpdateBookingInput {
  status?: StudioBookingStatus;
  adminNotes?: string | null;
  clientReply?: string | null;
  assignedToId?: string | null;
  assignedToName?: string | null;
  preferredDate?: string | null;
  timeSlot?: string | null;
  durationHours?: number | null;
  scheduledSessions?: ScheduledSession[] | null;
  studioLocation?: string | null;
  estimatedPrice?: string | null;
  notifyClient?: boolean;
  actorLabel?: string | null;
}

export interface ClientRescheduleInput {
  preferredDate?: string;
  timeSlot?: string;
  durationHours?: number;
  studioLocation?: string;
  sessionIndex?: number;
  scheduledSessions?: ScheduledSession[];
  reason?: string;
}

export interface AvailabilitySlot {
  start: string;
  end: string;
  label: string;
  status: "available" | "booked" | "past" | "unavailable";
  available: boolean;
  reason?: string;
}

function isFlexibleSlot(slot?: string | null): boolean {
  if (!slot) return true;
  const u = slot.trim().toUpperCase();
  return u === "FLEXIBLE" || u === "ACCORD_COMMUN";
}

function formatMinutes(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function formatSlotLabel(startMin: number, endMin: number): string {
  const f = (t: number) =>
    `${String(Math.floor(t / 60)).padStart(2, "0")}h${String(t % 60).padStart(2, "0")}`;
  return `${f(startMin)} - ${f(endMin)}`;
}

function formatDurationLabel(durationHours?: number | null): string | null {
  if (!durationHours || !Number.isFinite(durationHours) || durationHours <= 0) return null;
  if (durationHours < 1) {
    return `${Math.round(durationHours * 60)} min`;
  }
  if (Number.isInteger(durationHours)) {
    return `${durationHours} heure${durationHours > 1 ? "s" : ""}`;
  }
  const wholeHours = Math.floor(durationHours);
  const mins = Math.round((durationHours - wholeHours) * 60);
  return `${wholeHours}h${String(mins).padStart(2, "0")}`;
}

function parseSingleClockTime(raw: string): number | null {
  const m = raw.trim().match(/^(\d{1,2})\s*[:hH]\s*(\d{2})?$/);
  if (!m) return null;
  const hour = parseInt(m[1], 10);
  const minute = m[2] ? parseInt(m[2], 10) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/**
 * Convertit un créneau (ex: "09:00", "09h00", "09:00-11:00", "MATIN", "JOURNEE")
 * + une durée éventuelle en intervalle [startMin, endMin) en minutes depuis minuit.
 */
export function parseTimeSlotInterval(
  slot?: string | null,
  durationHours?: number | null
): { start: number; end: number } | null {
  if (!slot || isFlexibleSlot(slot)) return null;
  const trimmed = slot.trim();
  const upper = trimmed.toUpperCase();

  // Créneaux nommés historiques (rétro-compatibilité)
  if (upper === "MATIN") return { start: 9 * 60, end: 13 * 60 };
  if (upper === "MIDI") return { start: 12 * 60, end: 15 * 60 };
  if (upper === "APRES_MIDI" || upper === "APRES-MIDI") return { start: 14 * 60, end: 18 * 60 };
  if (upper === "SOIR") return { start: 18 * 60, end: 20 * 60 };
  if (upper === "JOURNEE" || upper === "JOURNÉE") return { start: STUDIO_OPEN_MINUTES, end: STUDIO_CLOSE_MINUTES };

  // Plage explicite ex: "09:00-11:00", "09h00 - 11h00", "14:30 à 15:00"
  const rangeParts = trimmed.split(/\s*(?:-|–|—|à|to)\s*/i);
  if (rangeParts.length === 2) {
    const start = parseSingleClockTime(rangeParts[0]);
    const end = parseSingleClockTime(rangeParts[1]);
    if (start !== null && end !== null && end > start) {
      return { start, end };
    }
  }

  // Heure de début unique ex: "10:00", "10h00", "14h30"
  const singleStart = parseSingleClockTime(trimmed);
  if (singleStart !== null) {
    const durMin =
      durationHours && Number.isFinite(durationHours) && durationHours > 0
        ? Math.max(15, Math.round(durationHours * 60))
        : 60;
    return { start: singleStart, end: singleStart + durMin };
  }

  return null;
}

function intervalsOverlap(
  a: { start: number; end: number },
  b: { start: number; end: number }
): boolean {
  return a.start < b.end && a.end > b.start;
}

function getBamakoNow(): { dateStr: string; minutesNow: number } {
  const now = new Date();
  // Africa/Bamako is UTC+00:00 all year round (no DST)
  const dateStr = now.toISOString().slice(0, 10);
  const minutesNow = now.getUTCHours() * 60 + now.getUTCMinutes();
  return { dateStr, minutesNow };
}

function extractEmailAddress(raw?: string | null): string | null {
  if (!raw) return null;
  const angleMatch = raw.match(/<([^>]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : raw).trim().toLowerCase();
  return EMAIL_RE.test(candidate) ? candidate : null;
}

function buildOptionsSummary(booking: {
  participantsCount?: number | null;
  shootingNeeds?: string | null;
  snippetsCount?: number | null;
  aspectRatios?: string[];
  subtitlesNeeded?: boolean | null;
  coachingGoal?: string | null;
  expectedResult?: string | null;
}): string[] {
  const opts: string[] = [];
  if (booking.participantsCount) opts.push(`${booking.participantsCount} participant(s)`);
  if (booking.shootingNeeds) opts.push(booking.shootingNeeds);
  if (booking.snippetsCount) opts.push(`${booking.snippetsCount} extrait(s)/reel(s)`);
  if (booking.aspectRatios && booking.aspectRatios.length > 0) {
    opts.push(`Formats : ${booking.aspectRatios.join(", ")}`);
  }
  if (booking.subtitlesNeeded) opts.push("Sous-titres inclus");
  if (booking.coachingGoal) opts.push(`Coaching : ${booking.coachingGoal}`);
  if (booking.expectedResult) opts.push(`Rendu : ${booking.expectedResult}`);
  return opts;
}

async function enqueueMailSafe(mail: Mail, contextLabel: string): Promise<void> {
  try {
    await MailService.enqueue(mail);
  } catch (err: any) {
    console.error(`[StudioBooking] Erreur envoi email (${contextLabel}):`, err?.message || err);
  }
}

async function resolveStudioNotificationRecipients(): Promise<string[]> {
  const recipients = new Set<string>();

  const envSources = [
    process.env.STUDIO_NOTIFICATION_EMAIL,
    process.env.ADMIN_NOTIFICATION_EMAIL,
  ];
  for (const src of envSources) {
    if (!src) continue;
    for (const part of src.split(/[,;]+/)) {
      const email = extractEmailAddress(part);
      if (email) recipients.add(email);
    }
  }

  if (recipients.size > 0) {
    return Array.from(recipients);
  }

  // Fallback : admins actifs en base de données
  try {
    const adminUsers = await prisma.user.findMany({
      where: {
        isSuspended: false,
        userRoles: {
          some: {
            role: {
              OR: [
                { name: { in: ["SUPER_ADMIN", "ADMIN"], mode: "insensitive" } },
                { rolePermissions: { some: { permission: { code: "offers.edit" } } } },
              ],
            },
          },
        },
      },
      select: { email: true },
      take: 10,
    });
    for (const u of adminUsers) {
      const email = extractEmailAddress(u.email);
      if (email) recipients.add(email);
    }
  } catch (err: any) {
    console.error("[StudioBooking] Impossible de récupérer les emails admin en base:", err?.message || err);
  }

  if (recipients.size > 0) {
    return Array.from(recipients);
  }

  // Dernier fallback : SMTP_FROM ou MAIL_FROM
  const fallbackFrom =
    extractEmailAddress(process.env.SMTP_FROM) || extractEmailAddress(process.env.MAIL_FROM);
  if (fallbackFrom) {
    recipients.add(fallbackFrom);
  }

  return Array.from(recipients);
}

async function resolveClientUserId(booking: {
  userId?: string | null;
  email: string;
}): Promise<string | null> {
  if (booking.userId) return booking.userId;
  try {
    const user = await prisma.user.findFirst({
      where: { email: { equals: booking.email.trim().toLowerCase(), mode: "insensitive" } },
      select: { id: true },
    });
    return user?.id ?? null;
  } catch {
    return null;
  }
}

export function parseScheduledSessions(raw: unknown): ScheduledSession[] {
  if (!Array.isArray(raw)) return [];
  const sessions: ScheduledSession[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const date = typeof obj.date === "string" ? obj.date.trim() : "";
    const timeSlot = typeof obj.timeSlot === "string" ? obj.timeSlot.trim() : "";
    if (!date || !timeSlot) continue;
    const durationHours =
      typeof obj.durationHours === "number" && Number.isFinite(obj.durationHours) && obj.durationHours > 0
        ? obj.durationHours
        : undefined;
    const studioLocation =
      typeof obj.studioLocation === "string" && obj.studioLocation.trim()
        ? normalizeStudioSpaceKey(obj.studioLocation) ?? obj.studioLocation.trim()
        : undefined;
    const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined;
    const notes = typeof obj.notes === "string" && obj.notes.trim() ? obj.notes.trim() : undefined;
    const index =
      typeof obj.index === "number" && Number.isInteger(obj.index) && obj.index > 0
        ? obj.index
        : i + 1;
    sessions.push({
      index,
      date,
      timeSlot,
      ...(durationHours !== undefined ? { durationHours } : {}),
      ...(studioLocation ? { studioLocation } : {}),
      ...(label ? { label } : {}),
      ...(notes ? { notes } : {}),
    });
  }
  return sessions;
}

export function formatScheduledSessionsSummary(
  sessions: ScheduledSession[],
  fallbackRoom?: string | null
): string[] {
  return sessions.map((s, idx) => {
    const title = s.label || `Séance ${s.index ?? idx + 1}`;
    const dur = formatDurationLabel(s.durationHours);
    const space = getStudioSpaceLabel(s.studioLocation ?? fallbackRoom);
    const parts = [`${title} : ${s.date} à ${s.timeSlot}`];
    if (dur) parts.push(`(${dur})`);
    if (space) parts.push(`— ${space}`);
    return parts.join(" ");
  });
}

/**
 * Calcule l'horodatage UTC exact du début d'une séance (fuseau Africa/Bamako = UTC+00:00).
 * Si le créneau est absent ou flexible, retient 09h00 (ouverture du studio) par précaution.
 */
export function getSessionStartUtc(dateStr?: string | null, timeSlot?: string | null): Date | null {
  if (!dateStr || !DATE_RE.test(dateStr.trim())) return null;
  const [yStr, mStr, dStr] = dateStr.trim().split("-");
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  const day = parseInt(dStr, 10);
  const parsed = parseTimeSlotInterval(timeSlot);
  const startMin = parsed ? parsed.start : STUDIO_OPEN_MINUTES;
  const hour = Math.floor(startMin / 60);
  const minute = startMin % 60;
  return new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
}

export function assertSessionOutsideRescheduleWindow(
  dateStr?: string | null,
  timeSlot?: string | null,
  nowMs: number = Date.now()
): void {
  const start = getSessionStartUtc(dateStr, timeSlot);
  if (!start) return;
  const businessHoursUntil = getBusinessHoursUntil(start, new Date(nowMs));
  if (businessHoursUntil < RESCHEDULE_MIN_BUSINESS_HOURS) {
    const err: any = new Error(RESCHEDULE_LOCK_MESSAGE);
    err.code = "RESCHEDULE_WINDOW_CLOSED";
    err.statusCode = 400;
    throw err;
  }
}

/** Alias conservé pour rétro-compatibilité interne (applique désormais la règle des 72h ouvrées). */
export const assertSessionOutside24hWindow = assertSessionOutsideRescheduleWindow;

export function getRescheduleEligibility(
  booking: {
    status: StudioBookingStatus;
    needType?: StudioBookingNeed;
    preferredDate?: string | null;
    timeSlot?: string | null;
    scheduledSessions?: unknown;
  },
  nowMs: number = Date.now()
): {
  canReschedule: boolean;
  rescheduleLockReason: string | null;
  rescheduleDeadline: string | null;
  canCancel: boolean;
  canCancelFree: boolean;
  cancelDeadline: string | null;
  cancelPolicyNote: string | null;
  businessHoursUntilSession: number | null;
} {
  if (
    booking.status === StudioBookingStatus.CANCELLED ||
    booking.status === StudioBookingStatus.COMPLETED
  ) {
    return {
      canReschedule: false,
      rescheduleLockReason: "Une réservation annulée ou terminée ne peut plus être modifiée.",
      rescheduleDeadline: null,
      canCancel: false,
      canCancelFree: false,
      cancelDeadline: null,
      cancelPolicyNote: "Une réservation annulée ou terminée ne peut plus être annulée.",
      businessHoursUntilSession: null,
    };
  }

  const nowDate = new Date(nowMs);
  const isVisit = booking.needType === StudioBookingNeed.STUDIO_VISIT;
  const sessions = parseScheduledSessions(booking.scheduledSessions);

  if (sessions.length > 0) {
    const sessionStarts = sessions
      .map((s) => getSessionStartUtc(s.date, s.timeSlot))
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime());

    if (sessionStarts.length === 0) {
      return {
        canReschedule: true,
        rescheduleLockReason: null,
        rescheduleDeadline: null,
        canCancel: true,
        canCancelFree: true,
        cancelDeadline: null,
        cancelPolicyNote: isVisit
          ? "Visite gratuite annulable en ligne."
          : "Annulation gratuite jusqu'à 48h ouvrées avant la séance (lun.–ven., hors week-end).",
        businessHoursUntilSession: null,
      };
    }

    const modifiableSessions = sessionStarts.filter(
      (d) => getBusinessHoursUntil(d, nowDate) >= RESCHEDULE_MIN_BUSINESS_HOURS
    );
    const nextReference = modifiableSessions[0] ?? sessionStarts[0];
    const earliestSession = sessionStarts[0];
    const rescheduleDeadline = subtractBusinessHours(
      nextReference,
      RESCHEDULE_MIN_BUSINESS_HOURS
    ).toISOString();
    const cancelDeadline = subtractBusinessHours(
      earliestSession,
      CANCEL_FREE_MIN_BUSINESS_HOURS
    ).toISOString();
    const businessHoursUntilEarliest = getBusinessHoursUntil(earliestSession, nowDate);
    const roundedHours = Math.round(businessHoursUntilEarliest * 10) / 10;
    const canCancelFree =
      isVisit || businessHoursUntilEarliest >= CANCEL_FREE_MIN_BUSINESS_HOURS;

    return {
      canReschedule: modifiableSessions.length > 0,
      rescheduleLockReason: modifiableSessions.length > 0 ? null : RESCHEDULE_LOCK_MESSAGE,
      rescheduleDeadline,
      canCancel: true,
      canCancelFree,
      cancelDeadline,
      cancelPolicyNote: canCancelFree
        ? isVisit
          ? "Visite gratuite annulable en ligne."
          : "Annulation gratuite jusqu'à 48h ouvrées avant la séance (lun.–ven., hors week-end)."
        : CANCEL_LATE_MESSAGE,
      businessHoursUntilSession: roundedHours,
    };
  }

  const start = getSessionStartUtc(booking.preferredDate, booking.timeSlot);
  if (!start) {
    return {
      canReschedule: true,
      rescheduleLockReason: null,
      rescheduleDeadline: null,
      canCancel: true,
      canCancelFree: true,
      cancelDeadline: null,
      cancelPolicyNote: isVisit
        ? "Visite gratuite annulable en ligne."
        : "Annulation gratuite jusqu'à 48h ouvrées avant la séance (lun.–ven., hors week-end).",
      businessHoursUntilSession: null,
    };
  }

  const businessHoursUntil = getBusinessHoursUntil(start, nowDate);
  const roundedHours = Math.round(businessHoursUntil * 10) / 10;
  const rescheduleDeadline = subtractBusinessHours(
    start,
    RESCHEDULE_MIN_BUSINESS_HOURS
  ).toISOString();
  const cancelDeadline = subtractBusinessHours(
    start,
    CANCEL_FREE_MIN_BUSINESS_HOURS
  ).toISOString();
  const canReschedule = businessHoursUntil >= RESCHEDULE_MIN_BUSINESS_HOURS;
  const canCancelFree = isVisit || businessHoursUntil >= CANCEL_FREE_MIN_BUSINESS_HOURS;

  return {
    canReschedule,
    rescheduleLockReason: canReschedule ? null : RESCHEDULE_LOCK_MESSAGE,
    rescheduleDeadline,
    canCancel: true,
    canCancelFree,
    cancelDeadline,
    cancelPolicyNote: canCancelFree
      ? isVisit
        ? "Visite gratuite annulable en ligne."
        : "Annulation gratuite jusqu'à 48h ouvrées avant la séance (lun.–ven., hors week-end)."
      : CANCEL_LATE_MESSAGE,
    businessHoursUntilSession: roundedHours,
  };
}

function pickEarliestSession(sessions: ScheduledSession[]): ScheduledSession | null {
  if (sessions.length === 0) return null;
  return [...sessions].sort((a, b) => {
    const aStart = getSessionStartUtc(a.date, a.timeSlot)?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const bStart = getSessionStartUtc(b.date, b.timeSlot)?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return aStart - bStart;
  })[0];
}

async function getConfirmedIntervalsForDate(
  cleanDate: string,
  roomKey: string,
  excludeBookingId?: string
): Promise<{
  intervals: Array<{ start: number; end: number }>;
  confirmedBookingsCount: number;
}> {
  const confirmedBookings = await prisma.studioBooking.findMany({
    where: {
      status: StudioBookingStatus.CONFIRMED,
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      OR: [
        { preferredDate: cleanDate },
        { NOT: { scheduledSessions: { equals: Prisma.AnyNull } } },
      ],
    },
    select: {
      id: true,
      preferredDate: true,
      timeSlot: true,
      durationHours: true,
      studioLocation: true,
      needType: true,
      scheduledSessions: true,
    },
  });

  const intervals: Array<{ start: number; end: number }> = [];
  const matchedBookingIds = new Set<string>();

  for (const b of confirmedBookings) {
    const bookingRoom = normalizeStudioSpaceKey(b.studioLocation) ?? "STUDIO_PRINCIPAL";
    const fallbackDur =
      b.durationHours ?? (b.needType === StudioBookingNeed.STUDIO_VISIT ? 0.5 : 1);
    const sessions = parseScheduledSessions(b.scheduledSessions);

    let matchedFromSessions = false;
    for (const s of sessions) {
      if (s.date !== cleanDate) continue;
      const sRoom = normalizeStudioSpaceKey(s.studioLocation) ?? bookingRoom;
      if (sRoom !== roomKey) continue;
      const parsed = parseTimeSlotInterval(s.timeSlot, s.durationHours ?? fallbackDur);
      if (parsed) {
        intervals.push(parsed);
        matchedBookingIds.add(b.id);
        matchedFromSessions = true;
      }
    }

    if (!matchedFromSessions && b.preferredDate === cleanDate && bookingRoom === roomKey) {
      const parsed = parseTimeSlotInterval(b.timeSlot, fallbackDur);
      if (parsed) {
        intervals.push(parsed);
        matchedBookingIds.add(b.id);
      }
    }
  }

  return {
    intervals,
    confirmedBookingsCount: matchedBookingIds.size,
  };
}

async function assertSlotNotConflicting(params: {
  date: string;
  timeSlot: string;
  durationHours: number;
  roomKey: string;
  excludeBookingId?: string;
  requireFuture?: boolean;
  isVisit?: boolean;
  enforceStrictHours?: boolean;
}) {
  if (!DATE_RE.test(params.date)) {
    const err: any = new Error("Format de date invalide. Utilisez YYYY-MM-DD.");
    err.code = "INVALID_DATE";
    err.statusCode = 400;
    throw err;
  }

  const flexible = isFlexibleSlot(params.timeSlot);
  const candidateInterval = flexible
    ? null
    : parseTimeSlotInterval(params.timeSlot, params.durationHours);

  if (params.enforceStrictHours !== false) {
    const validation = validateStudioBookingSlot({
      date: params.date,
      startMinutes: candidateInterval?.start ?? null,
      endMinutes: candidateInterval?.end ?? null,
      isVisit: params.isVisit,
      enforceAdvanceNotice: Boolean(params.requireFuture),
    });
    if (!validation.valid) {
      const err: any = new Error(validation.message);
      err.code = validation.code;
      err.statusCode = 400;
      throw err;
    }
  } else if (params.requireFuture && candidateInterval) {
    const { dateStr: todayStr, minutesNow } = getBamakoNow();
    if (params.date < todayStr || (params.date === todayStr && candidateInterval.start <= minutesNow)) {
      const err: any = new Error(
        `Le créneau du ${params.date} à ${params.timeSlot} est déjà passé. Veuillez choisir une date future.`
      );
      err.code = "PAST_SLOT";
      err.statusCode = 400;
      throw err;
    }
  }

  if (flexible || !candidateInterval) return;

  const { intervals } = await getConfirmedIntervalsForDate(
    params.date,
    params.roomKey,
    params.excludeBookingId
  );

  const conflict = intervals.some((ci) => intervalsOverlap(candidateInterval, ci));
  if (conflict) {
    const err: any = new Error(
      `Le créneau du ${params.date} (${params.timeSlot}) est déjà réservé pour cet espace. Veuillez choisir un autre horaire ou un autre espace.`
    );
    err.code = "SLOT_UNAVAILABLE";
    err.statusCode = 409;
    throw err;
  }
}

async function validateAndNormalizeScheduledSessions(
  rawSessions: ScheduledSession[],
  opts: {
    defaultRoom: string | null;
    defaultDuration: number;
    studioOnly: boolean;
    offerName?: string | null;
    requireFuture?: boolean;
    isVisit?: boolean;
    enforceStrictHours?: boolean;
    excludeBookingId?: string;
    skipFutureCheckIndexes?: Set<number>;
  }
): Promise<ScheduledSession[]> {
  const normalized: ScheduledSession[] = [];
  const internalByDateRoom = new Map<string, Array<{ start: number; end: number }>>();

  for (let i = 0; i < rawSessions.length; i++) {
    const raw = rawSessions[i];
    const cleanDate = raw.date?.trim();
    const cleanSlot = raw.timeSlot?.trim();

    if (!cleanDate || !DATE_RE.test(cleanDate)) {
      const err: any = new Error(
        `Date invalide pour la séance ${i + 1}. Utilisez le format YYYY-MM-DD.`
      );
      err.code = "INVALID_DATE";
      err.statusCode = 400;
      throw err;
    }
    if (!cleanSlot) {
      const err: any = new Error(`Créneau requis pour la séance ${i + 1}.`);
      err.code = "INVALID_SLOT";
      err.statusCode = 400;
      throw err;
    }

    const sessionRoomInput = raw.studioLocation ?? opts.defaultRoom;
    const unavailableSpace = isStudioSpaceUnavailable(sessionRoomInput);
    if (unavailableSpace) {
      const err: any = new Error(
        unavailableSpace.unavailableReason ||
          "Cet espace est temporairement indisponible à la réservation."
      );
      err.code = "ROOM_UNAVAILABLE";
      err.statusCode = 400;
      throw err;
    }

    const normalizedRoom =
      normalizeStudioSpaceKey(sessionRoomInput) ??
      (opts.studioOnly ? "STUDIO_PRINCIPAL" : sessionRoomInput?.trim() || "STUDIO_PRINCIPAL");

    if (opts.studioOnly && normalizedRoom === "EXTERIEUR") {
      const err: any = new Error(
        `L'offre « ${opts.offerName || "ce pack"} » est valable en studio uniquement (Studio Principal, hors extérieur).`
      );
      err.code = "ROOM_NOT_ELIGIBLE";
      err.statusCode = 400;
      throw err;
    }

    const durationHours =
      raw.durationHours && Number.isFinite(raw.durationHours) && raw.durationHours > 0
        ? raw.durationHours
        : opts.defaultDuration;

    const shouldCheckFuture = Boolean(opts.requireFuture && !opts.skipFutureCheckIndexes?.has(i));

    // Vérifier chevauchement interne dans le même pack
    const interval = parseTimeSlotInterval(cleanSlot, durationHours);
    if (interval) {
      const mapKey = `${cleanDate}::${normalizedRoom}`;
      const existingIntervals = internalByDateRoom.get(mapKey) ?? [];
      if (existingIntervals.some((existing) => intervalsOverlap(interval, existing))) {
        const err: any = new Error(
          `Deux séances de votre sélection se chevauchent le ${cleanDate} (${cleanSlot}).`
        );
        err.code = "SLOT_UNAVAILABLE";
        err.statusCode = 409;
        throw err;
      }
      existingIntervals.push(interval);
      internalByDateRoom.set(mapKey, existingIntervals);
    }

    await assertSlotNotConflicting({
      date: cleanDate,
      timeSlot: cleanSlot,
      durationHours,
      roomKey: normalizedRoom,
      excludeBookingId: opts.excludeBookingId,
      requireFuture: shouldCheckFuture,
      isVisit: opts.isVisit,
      enforceStrictHours: opts.enforceStrictHours,
    });

    normalized.push({
      index: i + 1,
      date: cleanDate,
      timeSlot: cleanSlot,
      durationHours,
      studioLocation: normalizedRoom,
      ...(raw.label?.trim() ? { label: raw.label.trim() } : { label: `Séance ${i + 1}` }),
      ...(raw.notes?.trim() ? { notes: raw.notes.trim() } : {}),
    });
  }

  return normalized;
}

async function notifyAllPartiesOfModification(params: {
  booking: {
    reference: string;
    userId?: string | null;
    contactName: string;
    email: string;
    phone: string;
    countryCode?: string | null;
    podcastName?: string | null;
    company?: string | null;
    needType: StudioBookingNeed;
    offer?: { name: string } | null;
    studioLocation?: string | null;
    preferredDate?: string | null;
    timeSlot?: string | null;
    durationHours?: number | null;
    scheduledSessions?: unknown;
    estimatedPrice?: string | null;
    status: StudioBookingStatus;
    clientReply?: string | null;
    adminNotes?: string | null;
    assignedToId?: string | null;
    assignedToName?: string | null;
    assignedTo?: { id: string; fullName: string | null; email: string | null } | null;
  };
  modifiedBy: "CLIENT" | "ADMIN";
  actorLabel?: string | null;
  changes: string[];
  clientVisibleChanges?: string[];
  reason?: string | null;
  notifyClient?: boolean;
  previousAssignedToEmail?: string | null;
}): Promise<void> {
  const { booking, modifiedBy, actorLabel, changes, reason } = params;
  const meta = STATUS_META[booking.status] ?? {
    label: booking.status,
    color: "#FFBF00",
    notifTitle: "🎙️ Mise à jour de votre demande Studio",
  };

  const needLabel = NEED_LABELS[booking.needType] ?? booking.needType;
  const spaceLabel = getStudioSpaceLabel(booking.studioLocation);
  const durationLabel = formatDurationLabel(booking.durationHours);
  const sessions = parseScheduledSessions(booking.scheduledSessions);
  const scheduledSessionsSummary = formatScheduledSessionsSummary(sessions, booking.studioLocation);
  const fullPhone = `${booking.countryCode || "+223"} ${booking.phone}`.trim();
  const assignedToName = booking.assignedToName || booking.assignedTo?.fullName || null;

  const clientChanges = params.clientVisibleChanges ?? changes;
  const shouldEmailClient = params.notifyClient !== false && clientChanges.length > 0;

  const clientEmail = extractEmailAddress(booking.email);
  const targetUserId = await resolveClientUserId(booking);

  const tasks: Array<Promise<void>> = [];

  // 1. Client (notification in-app + email)
  if (shouldEmailClient) {
    if (targetUserId) {
      const notifBodyParts = [
        `Votre réservation studio (${booking.reference}) a été mise à jour (${meta.label}).`,
        ...clientChanges.slice(0, 3),
      ];
      tasks.push(
        NotificationService.notify(
          [targetUserId],
          {
            type: "STUDIO_BOOKING_MODIFIED",
            title:
              modifiedBy === "CLIENT"
                ? "📅 Modification de créneau enregistrée"
                : meta.notifTitle,
            body: notifBodyParts.join(" — "),
            link: "/tarifs",
          },
          { email: false }
        ).then(() => undefined)
      );
    }

    if (clientEmail) {
      tasks.push(
        enqueueMailSafe(
          Emails.studioBookingModified(clientEmail, {
            audience: "CLIENT",
            modifiedBy,
            actorLabel,
            reference: booking.reference,
            contactName: booking.contactName,
            status: booking.status,
            statusLabel: meta.label,
            statusColor: meta.color,
            needLabel,
            offerName: booking.offer?.name,
            spaceLabel,
            preferredDate: booking.preferredDate,
            timeSlot: booking.timeSlot,
            durationLabel,
            scheduledSessionsSummary,
            estimatedPrice: booking.estimatedPrice,
            assignedToName,
            changes: clientChanges,
            reason,
            teamMessage: booking.clientReply,
          }),
          `modified-client:${booking.reference}`
        )
      );
    }
  }

  // 2. Équipe studio (STUDIO_NOTIFICATION_EMAIL / admins)
  const teamRecipients = await resolveStudioNotificationRecipients();
  const notifiedInternalEmails = new Set<string>();

  for (const teamEmail of teamRecipients) {
    const normalized = teamEmail.toLowerCase();
    if (notifiedInternalEmails.has(normalized)) continue;
    notifiedInternalEmails.add(normalized);

    tasks.push(
      enqueueMailSafe(
        Emails.studioBookingModified(teamEmail, {
          audience: "TEAM",
          modifiedBy,
          actorLabel,
          reference: booking.reference,
          contactName: booking.contactName,
          clientEmail: booking.email,
          clientPhone: fullPhone,
          podcastName: booking.podcastName,
          company: booking.company,
          status: booking.status,
          statusLabel: meta.label,
          statusColor: meta.color,
          needLabel,
          offerName: booking.offer?.name,
          spaceLabel,
          preferredDate: booking.preferredDate,
          timeSlot: booking.timeSlot,
          durationLabel,
          scheduledSessionsSummary,
          estimatedPrice: booking.estimatedPrice,
          assignedToName,
          changes,
          reason,
          teamMessage: booking.clientReply,
          adminNotes: booking.adminNotes,
        }),
        `modified-team:${booking.reference}:${teamEmail}`
      )
    );
  }

  // 3. Membre d'équipe assigné (assignedTo.email si présent et différent)
  const assigneeEmail = extractEmailAddress(booking.assignedTo?.email);
  if (assigneeEmail && !notifiedInternalEmails.has(assigneeEmail)) {
    notifiedInternalEmails.add(assigneeEmail);
    tasks.push(
      enqueueMailSafe(
        Emails.studioBookingModified(assigneeEmail, {
          audience: "ASSIGNEE",
          modifiedBy,
          actorLabel,
          reference: booking.reference,
          contactName: booking.contactName,
          clientEmail: booking.email,
          clientPhone: fullPhone,
          podcastName: booking.podcastName,
          company: booking.company,
          status: booking.status,
          statusLabel: meta.label,
          statusColor: meta.color,
          needLabel,
          offerName: booking.offer?.name,
          spaceLabel,
          preferredDate: booking.preferredDate,
          timeSlot: booking.timeSlot,
          durationLabel,
          scheduledSessionsSummary,
          estimatedPrice: booking.estimatedPrice,
          assignedToName,
          changes,
          reason,
          teamMessage: booking.clientReply,
          adminNotes: booking.adminNotes,
        }),
        `modified-assignee:${booking.reference}:${assigneeEmail}`
      )
    );
  }

  // Si l'assignation a changé, informer aussi l'ancien membre assigné s'il est distinct
  const prevAssigneeEmail = extractEmailAddress(params.previousAssignedToEmail);
  if (prevAssigneeEmail && !notifiedInternalEmails.has(prevAssigneeEmail)) {
    notifiedInternalEmails.add(prevAssigneeEmail);
    tasks.push(
      enqueueMailSafe(
        Emails.studioBookingModified(prevAssigneeEmail, {
          audience: "ASSIGNEE",
          modifiedBy,
          actorLabel,
          reference: booking.reference,
          contactName: booking.contactName,
          clientEmail: booking.email,
          clientPhone: fullPhone,
          podcastName: booking.podcastName,
          company: booking.company,
          status: booking.status,
          statusLabel: meta.label,
          statusColor: meta.color,
          needLabel,
          offerName: booking.offer?.name,
          spaceLabel,
          preferredDate: booking.preferredDate,
          timeSlot: booking.timeSlot,
          durationLabel,
          scheduledSessionsSummary,
          estimatedPrice: booking.estimatedPrice,
          assignedToName,
          changes,
          reason,
          teamMessage: booking.clientReply,
          adminNotes: booking.adminNotes,
        }),
        `modified-prev-assignee:${booking.reference}:${prevAssigneeEmail}`
      )
    );
  }

  if (booking.assignedToId && booking.assignedToId !== targetUserId) {
    tasks.push(
      NotificationService.notify(
        [booking.assignedToId],
        {
          type: "STUDIO_BOOKING_MODIFIED",
          title: `📅 Réservation assignée modifiée (${booking.reference})`,
          body: `${booking.contactName} — ${changes.slice(0, 2).join(" • ")}`,
          link: "/admin/studio",
        },
        { email: false }
      ).then(() => undefined)
    );
  }

  await Promise.all(tasks);
}

export class StudioBookingService {
  static getSpaces() {
    return STUDIO_SPACES;
  }

  /**
   * Disponibilités façon Calendly (tranches horaires strictes 09h00–18h00, lundi à vendredi).
   * - Jamais le week-end (samedi/dimanche fermés)
   * - Jamais le même jour et au minimum 7h d'avance (heure Africa/Bamako)
   * - Aucun créneau ne démarre à 18h00 ; toute séance se termine au plus tard à 18h00
   *   (17h max pour 1h, 16h max pour 2h, 17h30 max pour visite 15–30 min)
   */
  static async getAvailability(params: {
    date: string;
    room?: string;
    durationHours?: number;
    intervalMinutes?: number;
    needType?: string;
  }) {
    const cleanDate = params.date.trim();
    if (!DATE_RE.test(cleanDate)) {
      const err: any = new Error("Format de date invalide. Utilisez YYYY-MM-DD.");
      err.code = "INVALID_DATE";
      err.statusCode = 400;
      throw err;
    }

    const spaceInfo = getStudioSpaceInfo(params.room);
    const isVisit = params.needType?.toUpperCase() === StudioBookingNeed.STUDIO_VISIT;

    const rawDuration =
      params.durationHours && Number.isFinite(params.durationHours) && params.durationHours > 0
        ? params.durationHours
        : isVisit
          ? VISIT_DEFAULT_DURATION_HOURS
          : 1;
    const requestedDurationHours = isVisit
      ? Math.max(VISIT_MIN_DURATION_HOURS, Math.min(VISIT_MAX_DURATION_HOURS, rawDuration))
      : Math.max(0.5, Math.min(9, rawDuration));
    const requestedDurationMinutes = Math.round(requestedDurationHours * 60);

    const slotIntervalMinutes =
      params.intervalMinutes === 15
        ? 15
        : params.intervalMinutes === 30
          ? 30
          : isVisit
            ? requestedDurationMinutes <= 15
              ? 15
              : 30
            : 60;

    // Récupérer les créneaux CONFIRMES de cette date (incluant les séances multi-dates des packs)
    const { intervals: confirmedIntervals, confirmedBookingsCount } =
      await getConfirmedIntervalsForDate(cleanDate, spaceInfo.key);

    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const { dateStr: todayStr } = getBamakoNow();
    const isBusinessDay = isBusinessDateString(cleanDate);
    const isPastDate = cleanDate < todayStr;
    const isToday = cleanDate === todayStr;

    const slots: AvailabilitySlot[] = [];
    const bookedSlotStarts: string[] = [];

    for (
      let start = STUDIO_OPEN_MINUTES;
      start + slotIntervalMinutes <= STUDIO_CLOSE_MINUTES;
      start += slotIntervalMinutes
    ) {
      const end = start + slotIntervalMinutes;
      const startStr = formatMinutes(start);
      const endStr = formatMinutes(end);
      const label = formatSlotLabel(start, end);
      const candidateEnd = start + requestedDurationMinutes;

      if (!spaceInfo.bookable) {
        slots.push({
          start: startStr,
          end: endStr,
          label,
          status: "unavailable",
          available: false,
          reason: spaceInfo.status,
        });
        continue;
      }

      if (!isBusinessDay) {
        slots.push({
          start: startStr,
          end: endStr,
          label,
          status: "unavailable",
          available: false,
          reason: "WEEKEND_CLOSED",
        });
        continue;
      }

      if (isPastDate) {
        slots.push({
          start: startStr,
          end: endStr,
          label,
          status: "past",
          available: false,
          reason: "PAST_SLOT",
        });
        continue;
      }

      if (isToday) {
        slots.push({
          start: startStr,
          end: endStr,
          label,
          status: "unavailable",
          available: false,
          reason: "SAME_DAY_NOT_ALLOWED",
        });
        continue;
      }

      const slotStartUtc = getBamakoSlotUtcDate(cleanDate, start);
      if (
        slotStartUtc &&
        slotStartUtc.getTime() - nowMs < MIN_BOOKING_ADVANCE_HOURS * 60 * 60 * 1000
      ) {
        slots.push({
          start: startStr,
          end: endStr,
          label,
          status: "unavailable",
          available: false,
          reason: "MIN_ADVANCE_NOT_MET",
        });
        continue;
      }

      if (
        start >= STUDIO_CLOSE_MINUTES ||
        candidateEnd > STUDIO_CLOSE_MINUTES ||
        (isVisit && start > STUDIO_VISIT_LATEST_START_MINUTES)
      ) {
        slots.push({
          start: startStr,
          end: endStr,
          label,
          status: "unavailable",
          available: false,
          reason: "EXCEEDS_CLOSING_HOURS",
        });
        continue;
      }

      const candidateInterval = { start, end: candidateEnd };
      const hasOverlap = confirmedIntervals.some((ci) => intervalsOverlap(candidateInterval, ci));

      if (hasOverlap) {
        slots.push({
          start: startStr,
          end: endStr,
          label,
          status: "booked",
          available: false,
          reason: "BOOKED",
        });
        bookedSlotStarts.push(startStr);
        continue;
      }

      slots.push({
        start: startStr,
        end: endStr,
        label,
        status: "available",
        available: true,
      });
    }

    // Rétro-compatibilité : liste `bookedSlots` incluant aussi les périodes nommées qui chevauchent
    const legacyBooked = new Set<string>(bookedSlotStarts);
    const periodChecks: Array<[string, { start: number; end: number }]> = [
      ["MATIN", { start: 9 * 60, end: 13 * 60 }],
      ["MIDI", { start: 12 * 60, end: 15 * 60 }],
      ["APRES_MIDI", { start: 14 * 60, end: 18 * 60 }],
      ["JOURNEE", { start: STUDIO_OPEN_MINUTES, end: STUDIO_CLOSE_MINUTES }],
    ];
    for (const [key, interval] of periodChecks) {
      if (confirmedIntervals.some((ci) => intervalsOverlap(interval, ci))) {
        legacyBooked.add(key);
      }
    }

    const closedReason = !isBusinessDay
      ? WEEKEND_CLOSED_MESSAGE
      : isToday
        ? SAME_DAY_BOOKING_MESSAGE
        : null;

    return {
      date: cleanDate,
      room: spaceInfo.key,
      studioLocation: spaceInfo.key,
      roomLabel: spaceInfo.label,
      roomStatus: spaceInfo.status,
      bookable: spaceInfo.bookable,
      statusLabel: spaceInfo.statusLabel,
      unavailableReason: spaceInfo.unavailableReason,
      isOpenDay: isBusinessDay,
      closedReason,
      timezone: STUDIO_TIMEZONE,
      openingHours: {
        start: formatMinutes(STUDIO_OPEN_MINUTES),
        end: formatMinutes(STUDIO_CLOSE_MINUTES),
      },
      slotIntervalMinutes,
      requestedDurationHours,
      visitDurationRangeMinutes: { min: 15, max: 30 },
      policies: {
        openDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"],
        openingHours: "09:00-18:00",
        sameDayAllowed: false,
        minAdvanceHours: MIN_BOOKING_ADVANCE_HOURS,
        rescheduleMinBusinessHours: RESCHEDULE_MIN_BUSINESS_HOURS,
        cancelFreeMinBusinessHours: CANCEL_FREE_MIN_BUSINESS_HOURS,
        businessDaysOnly: true,
      },
      slots,
      bookedSlots: Array.from(legacyBooked),
      confirmedBookingsCount,
    };
  }

  /** Alias rétro-compatible */
  static async getBookedSlots(preferredDate: string, studioLocation?: string) {
    return this.getAvailability({ date: preferredDate, room: studioLocation });
  }

  static async createBooking(input: CreateBookingInput, userId?: string) {
    const isVisit = input.needType === StudioBookingNeed.STUDIO_VISIT;
    const cleanDate = input.preferredDate?.trim();
    const cleanSlot = input.timeSlot?.trim();

    // 1. Vérifier si l'espace demandé est disponible (ex: Salle VIP en cours d'aménagement)
    const unavailableSpace = isStudioSpaceUnavailable(input.studioLocation);
    if (unavailableSpace) {
      const err: any = new Error(
        unavailableSpace.unavailableReason ||
          "Cet espace est temporairement indisponible à la réservation."
      );
      err.code = "ROOM_UNAVAILABLE";
      err.statusCode = 400;
      throw err;
    }

    const normalizedRoom =
      normalizeStudioSpaceKey(input.studioLocation) ||
      (isVisit ||
      input.needType === StudioBookingNeed.AUDIO_PODCAST ||
      input.needType === StudioBookingNeed.VIDEO_PODCAST
        ? "STUDIO_PRINCIPAL"
        : input.studioLocation?.trim() || null);

    const selectedOffer =
      !isVisit && input.offerId
        ? await prisma.studioOffer.findUnique({ where: { id: input.offerId } })
        : null;

    if (selectedOffer?.studioOnly && normalizedRoom === "EXTERIEUR") {
      const err: any = new Error(
        `L'offre « ${selectedOffer.name} » est valable en studio uniquement (Studio Principal, hors extérieur). Pour un tournage extérieur, choisissez le Pack Sur Mesure & Extérieur ou le tarif horaire Extérieur.`
      );
      err.code = "ROOM_NOT_ELIGIBLE";
      err.statusCode = 400;
      throw err;
    }

    const finalRoom =
      selectedOffer?.studioOnly && !normalizedRoom ? "STUDIO_PRINCIPAL" : normalizedRoom;

    // 2. Durée résolue (Visite studio : 15 à 30 min max, défaut 30 min)
    let resolvedDuration = input.durationHours ?? null;
    if (isVisit) {
      if (resolvedDuration === null || resolvedDuration === undefined) {
        resolvedDuration = VISIT_DEFAULT_DURATION_HOURS;
      } else if (
        resolvedDuration < VISIT_MIN_DURATION_HOURS ||
        resolvedDuration > VISIT_MAX_DURATION_HOURS
      ) {
        const err: any = new Error(VISIT_DURATION_ERROR_MESSAGE);
        err.code = "INVALID_VISIT_DURATION";
        err.statusCode = 400;
        throw err;
      }
    }

    // 3. Valider les séances multi-dates (Packs) et/ou le créneau principal
    const requiresSlotCheck =
      input.needType === StudioBookingNeed.AUDIO_PODCAST ||
      input.needType === StudioBookingNeed.VIDEO_PODCAST ||
      input.needType === StudioBookingNeed.STUDIO_VISIT;

    const hasScheduledSessions =
      Array.isArray(input.scheduledSessions) && input.scheduledSessions.length > 0;

    let normalizedSessions: ScheduledSession[] = [];
    if (hasScheduledSessions) {
      normalizedSessions = await validateAndNormalizeScheduledSessions(input.scheduledSessions!, {
        defaultRoom: finalRoom,
        defaultDuration: resolvedDuration ?? (isVisit ? VISIT_DEFAULT_DURATION_HOURS : 1),
        studioOnly: Boolean(selectedOffer?.studioOnly),
        offerName: selectedOffer?.name,
        requireFuture: true,
        isVisit,
        enforceStrictHours: true,
      });
    }

    const earliestSession = pickEarliestSession(normalizedSessions);
    const resolvedDate = cleanDate || earliestSession?.date || null;
    const resolvedSlot = cleanSlot || earliestSession?.timeSlot || null;

    if (!hasScheduledSessions && requiresSlotCheck && resolvedDate) {
      await assertSlotNotConflicting({
        date: resolvedDate,
        timeSlot: resolvedSlot || "FLEXIBLE",
        durationHours: resolvedDuration ?? (isVisit ? VISIT_DEFAULT_DURATION_HOURS : 1),
        roomKey: finalRoom ?? "STUDIO_PRINCIPAL",
        requireFuture: true,
        isVisit,
        enforceStrictHours: true,
      });
    }

    // 4. Générer une référence unique
    let reference = generateBookingReference();
    let exists = await prisma.studioBooking.findUnique({ where: { reference } });
    while (exists) {
      reference = generateBookingReference();
      exists = await prisma.studioBooking.findUnique({ where: { reference } });
    }

    // 5. Résoudre le tarif estimatif (Gratuit pour Visite du studio)
    let resolvedPrice = input.estimatedPrice?.trim() || null;
    if (isVisit) {
      resolvedPrice = "Gratuit (Visite du studio)";
    } else if (selectedOffer && !resolvedPrice) {
      resolvedPrice = selectedOffer.unit
        ? `${selectedOffer.price} ${selectedOffer.unit}`.trim()
        : selectedOffer.price;
    }

    const booking = await prisma.studioBooking.create({
      data: {
        reference,
        userId: userId || null,
        needType: input.needType,
        offerId: isVisit ? null : selectedOffer?.id || null,
        contactName: input.contactName.trim(),
        podcastName: input.podcastName?.trim() || null,
        company: input.company?.trim() || null,
        email: input.email.trim().toLowerCase(),
        phone: input.phone.trim(),
        countryCode: input.countryCode?.trim() || "+223",
        preferredDate: resolvedDate,
        timeSlot: resolvedSlot,
        durationHours: resolvedDuration,
        ...(normalizedSessions.length > 0
          ? { scheduledSessions: normalizedSessions as unknown as Prisma.InputJsonValue }
          : {}),
        participantsCount: input.participantsCount || null,
        studioLocation: finalRoom,
        shootingNeeds: input.shootingNeeds?.trim() || null,
        mediaFilesUrl: input.mediaFilesUrl?.trim() || null,
        targetDeadline: input.targetDeadline?.trim() || null,
        expectedResult: input.expectedResult?.trim() || null,
        snippetsCount: input.snippetsCount || null,
        aspectRatios: Array.isArray(input.aspectRatios) ? input.aspectRatios : [],
        subtitlesNeeded: Boolean(input.subtitlesNeeded),
        coachingGoal: input.coachingGoal?.trim() || null,
        projectStage: input.projectStage?.trim() || null,
        notes: input.notes?.trim() || null,
        estimatedPrice: resolvedPrice,
        status: StudioBookingStatus.PENDING,
      },
      include: {
        offer: true,
        assignedTo: {
          select: { id: true, fullName: true, avatar: true },
        },
      },
    });

    const needLabel = NEED_LABELS[booking.needType] ?? booking.needType;
    const spaceLabel = getStudioSpaceLabel(booking.studioLocation);
    const durationLabel = formatDurationLabel(booking.durationHours);
    const optionsSummary = buildOptionsSummary(booking);
    const scheduledSessionsSummary = formatScheduledSessionsSummary(
      normalizedSessions,
      booking.studioLocation
    );
    const fullPhone = `${booking.countryCode || "+223"} ${booking.phone}`.trim();

    // 6. Notification in-app au client + nettoyage automatique du panier/brouillon studio
    const targetUserId = await resolveClientUserId(booking);
    await StudioDraftService.clearDraftForUsers([userId, targetUserId]);

    if (targetUserId) {
      await NotificationService.notify(
        [targetUserId],
        {
          type: "STUDIO_BOOKING_RECEIVED",
          title: isVisit
            ? "🎙️ Demande de visite Studio reçue"
            : "🎙️ Demande de réservation Studio reçue",
          body: `Votre demande (${booking.reference}) a bien été enregistrée et est en attente de confirmation par notre équipe.`,
          link: "/tarifs",
        },
        { email: false }
      );
    }

    // 7. Email d'accusé de réception au client (non bloquant)
    await enqueueMailSafe(
      Emails.studioBookingClientConfirmation(booking.email, {
        reference: booking.reference,
        contactName: booking.contactName,
        needLabel,
        isVisit,
        offerName: booking.offer?.name,
        spaceLabel,
        preferredDate: booking.preferredDate,
        timeSlot: booking.timeSlot,
        durationLabel,
        scheduledSessionsSummary,
        optionsSummary,
        estimatedPrice: booking.estimatedPrice,
        notes: booking.notes,
      }),
      "client-confirmation"
    );

    // 8. Email de notification à l'équipe Bamako Podcast (non bloquant)
    const teamRecipients = await resolveStudioNotificationRecipients();
    await Promise.all(
      teamRecipients.map((adminEmail) =>
        enqueueMailSafe(
          Emails.studioBookingTeamNotification(adminEmail, {
            reference: booking.reference,
            needLabel,
            isVisit,
            offerName: booking.offer?.name,
            spaceLabel,
            preferredDate: booking.preferredDate,
            timeSlot: booking.timeSlot,
            durationLabel,
            scheduledSessionsSummary,
            optionsSummary,
            estimatedPrice: booking.estimatedPrice,
            contactName: booking.contactName,
            podcastName: booking.podcastName,
            company: booking.company,
            clientEmail: booking.email,
            clientPhone: fullPhone,
            notes: booking.notes,
          }),
          `team-notification:${adminEmail}`
        )
      )
    );

    return {
      ...booking,
      ...getRescheduleEligibility(booking),
    };
  }

  /**
   * Toutes les demandes d'un client ou créateur connecté (liées à son compte ou soumises avec son email),
   * avec statut, réponses de l'équipe et interlocuteur assigné.
   */
  static async getMyBookings(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });

    const where: any = user?.email
      ? {
          OR: [
            { userId },
            { userId: null, email: { equals: user.email.toLowerCase(), mode: "insensitive" } },
          ],
        }
      : { userId };

    const bookings = await prisma.studioBooking.findMany({
      where,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        reference: true,
        needType: true,
        offerId: true,
        offer: true,
        contactName: true,
        podcastName: true,
        company: true,
        email: true,
        phone: true,
        countryCode: true,
        preferredDate: true,
        timeSlot: true,
        durationHours: true,
        scheduledSessions: true,
        participantsCount: true,
        studioLocation: true,
        shootingNeeds: true,
        mediaFilesUrl: true,
        targetDeadline: true,
        expectedResult: true,
        snippetsCount: true,
        aspectRatios: true,
        subtitlesNeeded: true,
        coachingGoal: true,
        projectStage: true,
        notes: true,
        estimatedPrice: true,
        currency: true,
        status: true,
        clientReply: true,
        clientRepliedAt: true,
        assignedToId: true,
        assignedToName: true,
        assignedTo: {
          select: { id: true, fullName: true, avatar: true },
        },
        depositAmount: true,
        depositStatus: true,
        depositMethod: true,
        depositRef: true,
        depositPaidAt: true,
        deliverablesUrl: true,
        deliverablesNote: true,
        deliveredAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return bookings.map((b) => ({
      ...b,
      needLabel: NEED_LABELS[b.needType] ?? b.needType,
      statusLabel: STATUS_META[b.status]?.label ?? b.status,
      spaceLabel: getStudioSpaceLabel(b.studioLocation),
      ...getRescheduleEligibility(b),
    }));
  }

  static async getBookingByReference(reference: string) {
    const booking = await prisma.studioBooking.findUnique({
      where: { reference },
      select: {
        id: true,
        reference: true,
        needType: true,
        podcastName: true,
        preferredDate: true,
        timeSlot: true,
        durationHours: true,
        scheduledSessions: true,
        participantsCount: true,
        studioLocation: true,
        estimatedPrice: true,
        currency: true,
        status: true,
        clientReply: true,
        clientRepliedAt: true,
        assignedToName: true,
        createdAt: true,
        updatedAt: true,
        offer: true,
      },
    });

    if (!booking) return null;

    return {
      ...booking,
      needLabel: NEED_LABELS[booking.needType] ?? booking.needType,
      statusLabel: STATUS_META[booking.status]?.label ?? booking.status,
      spaceLabel: getStudioSpaceLabel(booking.studioLocation),
      ...getRescheduleEligibility(booking),
    };
  }

  static async adminListBookings(params: {
    status?: StudioBookingStatus;
    needType?: StudioBookingNeed;
    studioLocation?: string;
    assignedToId?: string;
    preferredDate?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (params.status) where.status = params.status;
    if (params.needType) where.needType = params.needType;
    if (params.studioLocation) {
      const normalized = normalizeStudioSpaceKey(params.studioLocation);
      where.studioLocation = normalized ?? params.studioLocation.trim();
    }
    if (params.assignedToId) {
      if (params.assignedToId === "UNASSIGNED") {
        where.assignedToId = null;
        where.assignedToName = null;
      } else {
        where.assignedToId = params.assignedToId;
      }
    }
    if (params.preferredDate) {
      where.preferredDate = params.preferredDate.trim();
    }
    if (params.search) {
      const q = params.search.trim();
      where.OR = [
        { reference: { contains: q, mode: "insensitive" } },
        { contactName: { contains: q, mode: "insensitive" } },
        { email: { contains: q, mode: "insensitive" } },
        { phone: { contains: q, mode: "insensitive" } },
        { podcastName: { contains: q, mode: "insensitive" } },
        { company: { contains: q, mode: "insensitive" } },
        { assignedToName: { contains: q, mode: "insensitive" } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.studioBooking.count({ where }),
      prisma.studioBooking.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        include: {
          offer: true,
          user: {
            select: { id: true, fullName: true, email: true, avatar: true },
          },
          assignedTo: {
            select: { id: true, fullName: true, email: true, avatar: true },
          },
        },
      }),
    ]);

    return {
      items: items.map((b) => ({
        ...b,
        needLabel: NEED_LABELS[b.needType] ?? b.needType,
        statusLabel: STATUS_META[b.status]?.label ?? b.status,
        spaceLabel: getStudioSpaceLabel(b.studioLocation),
        ...getRescheduleEligibility(b),
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Liste les membres de l'équipe pouvant être assignés à une réservation studio.
   */
  static async adminListTeamMembers() {
    const staff = await prisma.user.findMany({
      where: {
        isSuspended: false,
        userRoles: {
          some: {
            role: {
              OR: [
                { name: { in: ["SUPER_ADMIN", "ADMIN", "MODERATOR", "STAFF", "STUDIO_MANAGER"], mode: "insensitive" } },
                { rolePermissions: { some: { permission: { code: { in: ["offers.view", "offers.edit"] } } } } },
              ],
            },
          },
        },
      },
      orderBy: { fullName: "asc" },
      select: {
        id: true,
        fullName: true,
        email: true,
        avatar: true,
        userRoles: {
          select: { role: { select: { name: true } } },
        },
      },
    });

    return staff.map((u) => ({
      id: u.id,
      fullName: u.fullName || u.email,
      email: u.email,
      avatar: u.avatar,
      roles: u.userRoles.map((ur) => ur.role.name),
    }));
  }

  static async adminUpdateBookingStatus(id: string, data: AdminUpdateBookingInput) {
    const existing = await prisma.studioBooking.findUnique({
      where: { id },
      include: {
        offer: true,
        assignedTo: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });
    if (!existing) {
      const err: any = new Error("Réservation introuvable");
      err.code = "NOT_FOUND";
      err.statusCode = 404;
      throw err;
    }

    const updatePayload: any = {};

    if (data.status !== undefined) {
      updatePayload.status = data.status;
    }

    if (data.adminNotes !== undefined) {
      updatePayload.adminNotes = data.adminNotes?.trim() || null;
    }

    const cleanClientReply =
      data.clientReply !== undefined ? data.clientReply?.trim() || null : undefined;
    const replyChanged =
      cleanClientReply !== undefined &&
      cleanClientReply !== null &&
      cleanClientReply !== (existing.clientReply ?? null);

    if (cleanClientReply !== undefined) {
      updatePayload.clientReply = cleanClientReply;
      if (cleanClientReply) {
        updatePayload.clientRepliedAt = new Date();
      }
    }

    // Assignation membre d'équipe (par ID utilisateur et/ou nom libre)
    if (data.assignedToId !== undefined) {
      if (data.assignedToId === null || data.assignedToId === "") {
        updatePayload.assignedToId = null;
        if (data.assignedToName === undefined) {
          updatePayload.assignedToName = null;
        }
      } else {
        const member = await prisma.user.findUnique({
          where: { id: data.assignedToId },
          select: { id: true, fullName: true, email: true },
        });
        if (!member) {
          const err: any = new Error("Membre d'équipe introuvable");
          err.code = "ASSIGNEE_NOT_FOUND";
          err.statusCode = 404;
          throw err;
        }
        updatePayload.assignedToId = member.id;
        if (data.assignedToName === undefined) {
          updatePayload.assignedToName = member.fullName || member.email;
        }
      }
    }
    if (data.assignedToName !== undefined) {
      updatePayload.assignedToName = data.assignedToName?.trim() || null;
    }

    // Réajustement de date / créneau / espace (report)
    if (data.studioLocation !== undefined) {
      if (data.studioLocation) {
        const unavailable = isStudioSpaceUnavailable(data.studioLocation);
        if (unavailable) {
          const err: any = new Error(
            unavailable.unavailableReason || "Cet espace est indisponible."
          );
          err.code = "ROOM_UNAVAILABLE";
          err.statusCode = 400;
          throw err;
        }
        const normalizedRoom =
          normalizeStudioSpaceKey(data.studioLocation) ?? data.studioLocation.trim();
        if (existing.offer?.studioOnly && normalizedRoom === "EXTERIEUR") {
          const err: any = new Error(
            `L'offre « ${existing.offer.name} » est valable en studio uniquement (hors extérieur).`
          );
          err.code = "ROOM_NOT_ELIGIBLE";
          err.statusCode = 400;
          throw err;
        }
        updatePayload.studioLocation = normalizedRoom;
      } else {
        updatePayload.studioLocation = null;
      }
    }

    if (data.preferredDate !== undefined) {
      const d = data.preferredDate?.trim() || null;
      if (d && !DATE_RE.test(d)) {
        const err: any = new Error("Format de date invalide. Utilisez YYYY-MM-DD.");
        err.code = "INVALID_DATE";
        err.statusCode = 400;
        throw err;
      }
      updatePayload.preferredDate = d;
    }

    if (data.timeSlot !== undefined) {
      updatePayload.timeSlot = data.timeSlot?.trim() || null;
    }

    if (data.durationHours !== undefined) {
      updatePayload.durationHours = data.durationHours;
    }

    if (data.scheduledSessions !== undefined) {
      if (data.scheduledSessions === null || data.scheduledSessions.length === 0) {
        updatePayload.scheduledSessions = Prisma.DbNull;
      } else {
        const effectiveRoom =
          updatePayload.studioLocation !== undefined
            ? updatePayload.studioLocation
            : existing.studioLocation;
        const effectiveDuration =
          updatePayload.durationHours !== undefined
            ? updatePayload.durationHours ?? 1
            : existing.durationHours ?? 1;
        const normalizedSessions = await validateAndNormalizeScheduledSessions(
          data.scheduledSessions,
          {
            defaultRoom: effectiveRoom,
            defaultDuration: effectiveDuration,
            studioOnly: Boolean(existing.offer?.studioOnly),
            offerName: existing.offer?.name,
            requireFuture: false,
            enforceStrictHours: false,
            excludeBookingId: existing.id,
          }
        );
        updatePayload.scheduledSessions =
          normalizedSessions as unknown as Prisma.InputJsonValue;

        const earliest = pickEarliestSession(normalizedSessions);
        if (earliest) {
          if (data.preferredDate === undefined) updatePayload.preferredDate = earliest.date;
          if (data.timeSlot === undefined) updatePayload.timeSlot = earliest.timeSlot;
        }
      }
    }

    if (data.estimatedPrice !== undefined) {
      updatePayload.estimatedPrice = data.estimatedPrice?.trim() || null;
    }

    const booking = await prisma.studioBooking.update({
      where: { id },
      data: updatePayload,
      include: {
        offer: true,
        user: {
          select: { id: true, fullName: true, email: true, avatar: true },
        },
        assignedTo: {
          select: { id: true, fullName: true, email: true, avatar: true },
        },
      },
    });

    // Construire la liste détaillée des modifications pour informer toutes les parties concernées
    const changes: string[] = [];
    const clientVisibleChanges: string[] = [];

    if (booking.status !== existing.status) {
      const oldLabel = STATUS_META[existing.status]?.label ?? existing.status;
      const newLabel = STATUS_META[booking.status]?.label ?? booking.status;
      const msg = `Statut : ${oldLabel} → ${newLabel}`;
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    if (booking.preferredDate !== existing.preferredDate) {
      const msg = `Date : ${existing.preferredDate || "Non définie"} → ${booking.preferredDate || "Non définie"}`;
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    if (booking.timeSlot !== existing.timeSlot) {
      const msg = `Créneau : ${existing.timeSlot || "Flexible"} → ${booking.timeSlot || "Flexible"}`;
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    if (booking.durationHours !== existing.durationHours) {
      const msg = `Durée : ${formatDurationLabel(existing.durationHours) || "Non définie"} → ${formatDurationLabel(booking.durationHours) || "Non définie"}`;
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    if (booking.studioLocation !== existing.studioLocation) {
      const msg = `Espace : ${getStudioSpaceLabel(existing.studioLocation)} → ${getStudioSpaceLabel(booking.studioLocation)}`;
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    const prevSessionsJson = JSON.stringify(parseScheduledSessions(existing.scheduledSessions));
    const nextSessions = parseScheduledSessions(booking.scheduledSessions);
    const nextSessionsJson = JSON.stringify(nextSessions);
    if (nextSessionsJson !== prevSessionsJson) {
      const msg =
        nextSessions.length > 0
          ? `Planning multi-dates mis à jour (${nextSessions.length} séance${nextSessions.length > 1 ? "s" : ""})`
          : "Planning multi-dates retiré";
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    if (booking.estimatedPrice !== existing.estimatedPrice) {
      const msg = `Tarif estimé : ${existing.estimatedPrice || "Sur devis"} → ${booking.estimatedPrice || "Sur devis"}`;
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    const oldAssignee = existing.assignedToName || existing.assignedTo?.fullName || null;
    const newAssignee = booking.assignedToName || booking.assignedTo?.fullName || null;
    if (booking.assignedToId !== existing.assignedToId || newAssignee !== oldAssignee) {
      const msg = `Interlocuteur assigné : ${oldAssignee || "Non assigné"} → ${newAssignee || "Non assigné"}`;
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    if (replyChanged && booking.clientReply) {
      const msg = "Nouveau message de l'équipe studio ajouté";
      changes.push(msg);
      clientVisibleChanges.push(msg);
    }

    if ((booking.adminNotes ?? null) !== (existing.adminNotes ?? null)) {
      changes.push("Notes internes studio mises à jour");
    }

    if (changes.length > 0) {
      await notifyAllPartiesOfModification({
        booking,
        modifiedBy: "ADMIN",
        actorLabel: data.actorLabel,
        changes,
        clientVisibleChanges,
        notifyClient: data.notifyClient,
        previousAssignedToEmail:
          existing.assignedToId !== booking.assignedToId ? existing.assignedTo?.email : null,
      });
    }

    return {
      ...booking,
      needLabel: NEED_LABELS[booking.needType] ?? booking.needType,
      statusLabel: STATUS_META[booking.status]?.label ?? booking.status,
      spaceLabel: getStudioSpaceLabel(booking.studioLocation),
      ...getRescheduleEligibility(booking),
    };
  }

  private static async assertBookingOwner(
    booking: { userId: string | null; email: string },
    userId: string
  ) {
    if (booking.userId === userId) return;
    if (booking.userId === null) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      if (user?.email && user.email.toLowerCase() === booking.email.toLowerCase()) {
        return;
      }
    }
    const err: any = new Error("Accès refusé à cette réservation");
    err.statusCode = 403;
    throw err;
  }

  /**
   * Demande de modification de date/créneau par le client (règle stricte des 72h ouvrées, lun.–ven.).
   * - Refuse avec 400 RESCHEDULE_WINDOW_CLOSED si la séance actuelle est à < 72h ouvrées (sam./dim. exclus).
   * - Vérifie que le(s) nouveau(x) créneau(x) sont libres et éligibles.
   * - Repasse le statut à RESCHEDULED (en attente de confirmation équipe).
   * - Envoie un email + notification in-app/push à toutes les parties (client, équipe studio, membre assigné).
   */
  static async rescheduleMyBooking(
    id: string,
    userId: string,
    input: ClientRescheduleInput
  ) {
    const existing = await prisma.studioBooking.findUnique({
      where: { id },
      include: {
        offer: true,
        assignedTo: {
          select: { id: true, fullName: true, email: true, avatar: true },
        },
      },
    });
    if (!existing) {
      const err: any = new Error("Réservation introuvable");
      err.code = "NOT_FOUND";
      err.statusCode = 404;
      throw err;
    }

    await this.assertBookingOwner(existing, userId);

    if (
      existing.status === StudioBookingStatus.CANCELLED ||
      existing.status === StudioBookingStatus.COMPLETED
    ) {
      const err: any = new Error("Une réservation annulée ou terminée ne peut plus être modifiée.");
      err.code = "CANNOT_RESCHEDULE";
      err.statusCode = 400;
      throw err;
    }

    const hasIncomingSessions =
      Array.isArray(input.scheduledSessions) && input.scheduledSessions.length > 0;
    const hasSingleFieldUpdate =
      input.preferredDate !== undefined ||
      input.timeSlot !== undefined ||
      input.studioLocation !== undefined ||
      input.durationHours !== undefined;

    if (!hasIncomingSessions && !hasSingleFieldUpdate) {
      const err: any = new Error(
        "Veuillez indiquer au moins une nouvelle date, un créneau ou une liste de séances."
      );
      err.code = "MISSING_RESCHEDULE_DATA";
      err.statusCode = 400;
      throw err;
    }

    const nowMs = Date.now();
    const existingSessions = parseScheduledSessions(existing.scheduledSessions);

    // Résoudre l'espace cible si changé
    let nextStudioLocation = existing.studioLocation;
    if (input.studioLocation !== undefined) {
      const unavailable = isStudioSpaceUnavailable(input.studioLocation);
      if (unavailable) {
        const err: any = new Error(
          unavailable.unavailableReason ||
            "Cet espace est temporairement indisponible à la réservation."
        );
        err.code = "ROOM_UNAVAILABLE";
        err.statusCode = 400;
        throw err;
      }
      const normalizedRoom =
        normalizeStudioSpaceKey(input.studioLocation) ?? input.studioLocation.trim();
      if (existing.offer?.studioOnly && normalizedRoom === "EXTERIEUR") {
        const err: any = new Error(
          `L'offre « ${existing.offer.name} » est valable en studio uniquement (Studio Principal, hors extérieur).`
        );
        err.code = "ROOM_NOT_ELIGIBLE";
        err.statusCode = 400;
        throw err;
      }
      nextStudioLocation = normalizedRoom;
    }

    const nextDurationHours =
      input.durationHours !== undefined ? input.durationHours : existing.durationHours;
    if (
      existing.needType === StudioBookingNeed.STUDIO_VISIT &&
      nextDurationHours !== null &&
      nextDurationHours !== undefined &&
      (nextDurationHours < VISIT_MIN_DURATION_HOURS || nextDurationHours > VISIT_MAX_DURATION_HOURS)
    ) {
      const err: any = new Error(VISIT_DURATION_ERROR_MESSAGE);
      err.code = "INVALID_VISIT_DURATION";
      err.statusCode = 400;
      throw err;
    }
    const effectiveDuration =
      nextDurationHours ??
      (existing.needType === StudioBookingNeed.STUDIO_VISIT ? VISIT_DEFAULT_DURATION_HOURS : 1);

    let nextPreferredDate = existing.preferredDate;
    let nextTimeSlot = existing.timeSlot;
    let nextScheduledSessions: ScheduledSession[] | undefined = undefined;
    const changes: string[] = [];

    if (hasIncomingSessions) {
      // Vérifier la règle stricte des 72h ouvrées sur chaque séance existante modifiée ou supprimée
      const unchangedIndexes = new Set<number>();
      for (let i = 0; i < existingSessions.length; i++) {
        const oldS = existingSessions[i];
        const newS = input.scheduledSessions![i];
        const oldRoom =
          normalizeStudioSpaceKey(oldS.studioLocation) ??
          existing.studioLocation ??
          "STUDIO_PRINCIPAL";
        const newRoom = newS
          ? normalizeStudioSpaceKey(newS.studioLocation) ??
            nextStudioLocation ??
            "STUDIO_PRINCIPAL"
          : null;
        const isSame =
          newS &&
          oldS.date === newS.date.trim() &&
          oldS.timeSlot === newS.timeSlot.trim() &&
          oldRoom === newRoom;

        if (isSame) {
          unchangedIndexes.add(i);
        } else {
          assertSessionOutsideRescheduleWindow(oldS.date, oldS.timeSlot, nowMs);
        }
      }

      if (existingSessions.length === 0 && existing.preferredDate) {
        assertSessionOutsideRescheduleWindow(existing.preferredDate, existing.timeSlot, nowMs);
      }

      const normalized = await validateAndNormalizeScheduledSessions(input.scheduledSessions!, {
        defaultRoom: nextStudioLocation,
        defaultDuration: effectiveDuration,
        studioOnly: Boolean(existing.offer?.studioOnly),
        offerName: existing.offer?.name,
        requireFuture: true,
        isVisit: existing.needType === StudioBookingNeed.STUDIO_VISIT,
        enforceStrictHours: true,
        excludeBookingId: existing.id,
        skipFutureCheckIndexes: unchangedIndexes,
      });

      nextScheduledSessions = normalized;
      const earliest = pickEarliestSession(normalized);
      nextPreferredDate = input.preferredDate?.trim() || earliest?.date || existing.preferredDate;
      nextTimeSlot = input.timeSlot?.trim() || earliest?.timeSlot || existing.timeSlot;
      changes.push(
        `Séances de tournage mises à jour (${normalized.length} séance${normalized.length > 1 ? "s" : ""})`
      );
    } else if (input.sessionIndex !== undefined && existingSessions.length > 0) {
      // Modification ciblée d'une seule séance dans un Pack (index 0-based)
      const idx = input.sessionIndex;
      if (!Number.isInteger(idx) || idx < 0 || idx >= existingSessions.length) {
        const err: any = new Error(
          `Index de séance invalide (attendu entre 0 et ${existingSessions.length - 1}).`
        );
        err.code = "INVALID_SESSION_INDEX";
        err.statusCode = 400;
        throw err;
      }

      const targetSession = existingSessions[idx];
      assertSessionOutsideRescheduleWindow(targetSession.date, targetSession.timeSlot, nowMs);

      const updatedSession: ScheduledSession = {
        ...targetSession,
        date: input.preferredDate?.trim() || targetSession.date,
        timeSlot: input.timeSlot?.trim() || targetSession.timeSlot,
        durationHours: input.durationHours ?? targetSession.durationHours ?? effectiveDuration,
        studioLocation: input.studioLocation
          ? nextStudioLocation ?? undefined
          : targetSession.studioLocation,
      };

      const candidateSessions = existingSessions.map((s, i) => (i === idx ? updatedSession : s));
      const unchangedIndexes = new Set<number>();
      for (let i = 0; i < candidateSessions.length; i++) {
        if (i !== idx) unchangedIndexes.add(i);
      }

      const normalized = await validateAndNormalizeScheduledSessions(candidateSessions, {
        defaultRoom: nextStudioLocation,
        defaultDuration: effectiveDuration,
        studioOnly: Boolean(existing.offer?.studioOnly),
        offerName: existing.offer?.name,
        requireFuture: true,
        isVisit: existing.needType === StudioBookingNeed.STUDIO_VISIT,
        enforceStrictHours: true,
        excludeBookingId: existing.id,
        skipFutureCheckIndexes: unchangedIndexes,
      });

      nextScheduledSessions = normalized;
      const earliest = pickEarliestSession(normalized);
      nextPreferredDate = earliest?.date || nextPreferredDate;
      nextTimeSlot = earliest?.timeSlot || nextTimeSlot;

      const label = targetSession.label || `Séance ${idx + 1}`;
      changes.push(
        `${label} : ${targetSession.date} (${targetSession.timeSlot}) → ${updatedSession.date} (${updatedSession.timeSlot})`
      );
    } else {
      // Modification du créneau principal (règle stricte des 72h ouvrées sur la séance actuelle)
      assertSessionOutsideRescheduleWindow(existing.preferredDate, existing.timeSlot, nowMs);
      if (existingSessions.length === 1) {
        assertSessionOutsideRescheduleWindow(existingSessions[0].date, existingSessions[0].timeSlot, nowMs);
      }

      const targetDate = input.preferredDate?.trim() || existing.preferredDate;
      const targetSlot = input.timeSlot?.trim() || existing.timeSlot;

      if (!targetDate || !DATE_RE.test(targetDate)) {
        const err: any = new Error("Format de date invalide. Utilisez YYYY-MM-DD.");
        err.code = "INVALID_DATE";
        err.statusCode = 400;
        throw err;
      }

      if (targetSlot || targetDate) {
        await assertSlotNotConflicting({
          date: targetDate,
          timeSlot: targetSlot || "FLEXIBLE",
          durationHours: effectiveDuration,
          roomKey: nextStudioLocation ?? "STUDIO_PRINCIPAL",
          excludeBookingId: existing.id,
          requireFuture: true,
          isVisit: existing.needType === StudioBookingNeed.STUDIO_VISIT,
          enforceStrictHours: true,
        });
      }

      nextPreferredDate = targetDate;
      nextTimeSlot = targetSlot;

      if (existingSessions.length === 1) {
        nextScheduledSessions = [
          {
            ...existingSessions[0],
            date: targetDate,
            timeSlot: targetSlot || existingSessions[0].timeSlot,
            durationHours: effectiveDuration,
            studioLocation: nextStudioLocation ?? existingSessions[0].studioLocation,
          },
        ];
      }
    }

    if (nextPreferredDate !== existing.preferredDate) {
      changes.push(
        `Date : ${existing.preferredDate || "Non définie"} → ${nextPreferredDate || "Non définie"}`
      );
    }
    if (nextTimeSlot !== existing.timeSlot) {
      changes.push(
        `Créneau : ${existing.timeSlot || "Flexible"} → ${nextTimeSlot || "Flexible"}`
      );
    }
    if (nextStudioLocation !== existing.studioLocation) {
      changes.push(
        `Espace : ${getStudioSpaceLabel(existing.studioLocation)} → ${getStudioSpaceLabel(nextStudioLocation)}`
      );
    }
    if (nextDurationHours !== existing.durationHours) {
      changes.push(
        `Durée : ${formatDurationLabel(existing.durationHours) || "Non définie"} → ${formatDurationLabel(nextDurationHours) || "Non définie"}`
      );
    }

    const oldStatusLabel = STATUS_META[existing.status]?.label ?? existing.status;
    changes.push(
      `Statut : ${oldStatusLabel} → ${STATUS_META[StudioBookingStatus.RESCHEDULED].label} (en attente de confirmation équipe)`
    );

    const updated = await prisma.studioBooking.update({
      where: { id },
      data: {
        preferredDate: nextPreferredDate,
        timeSlot: nextTimeSlot,
        durationHours: nextDurationHours,
        studioLocation: nextStudioLocation,
        ...(nextScheduledSessions !== undefined
          ? { scheduledSessions: nextScheduledSessions as unknown as Prisma.InputJsonValue }
          : {}),
        status: StudioBookingStatus.RESCHEDULED,
      },
      include: {
        offer: true,
        user: {
          select: { id: true, fullName: true, email: true, avatar: true },
        },
        assignedTo: {
          select: { id: true, fullName: true, email: true, avatar: true },
        },
      },
    });

    await notifyAllPartiesOfModification({
      booking: updated,
      modifiedBy: "CLIENT",
      actorLabel: updated.contactName,
      changes,
      reason: input.reason?.trim() || null,
    });

    return {
      ...updated,
      needLabel: NEED_LABELS[updated.needType] ?? updated.needType,
      statusLabel: STATUS_META[updated.status]?.label ?? updated.status,
      spaceLabel: getStudioSpaceLabel(updated.studioLocation),
      ...getRescheduleEligibility(updated),
    };
  }

  static async cancelMyBooking(id: string, userId: string) {
    const existing = await prisma.studioBooking.findUnique({
      where: { id },
      include: {
        offer: true,
        assignedTo: {
          select: { id: true, fullName: true, email: true, avatar: true },
        },
      },
    });
    if (!existing) {
      const err: any = new Error("Réservation introuvable");
      err.code = "NOT_FOUND";
      err.statusCode = 404;
      throw err;
    }
    await this.assertBookingOwner(existing, userId);
    if (
      existing.status === StudioBookingStatus.CANCELLED ||
      existing.status === StudioBookingStatus.COMPLETED
    ) {
      const err: any = new Error("Cette réservation est déjà annulée ou terminée.");
      err.code = "CANNOT_CANCEL";
      err.statusCode = 400;
      throw err;
    }

    const nowDate = new Date();
    const sessions = parseScheduledSessions(existing.scheduledSessions);
    const earliestSession = pickEarliestSession(sessions);
    const refStart = earliestSession
      ? getSessionStartUtc(earliestSession.date, earliestSession.timeSlot)
      : getSessionStartUtc(existing.preferredDate, existing.timeSlot);
    const businessHoursUntil = refStart ? getBusinessHoursUntil(refStart, nowDate) : null;
    const isVisit = existing.needType === StudioBookingNeed.STUDIO_VISIT;
    const isLateCancellation =
      !isVisit &&
      businessHoursUntil !== null &&
      businessHoursUntil < CANCEL_FREE_MIN_BUSINESS_HOURS;

    const lateNote = isLateCancellation
      ? `[Annulation tardive < 48h ouvrées] Séance décomptée (${Math.round(businessHoursUntil! * 10) / 10}h ouvrées avant la séance).`
      : null;
    const nextAdminNotes = lateNote
      ? [existing.adminNotes, lateNote].filter(Boolean).join("\n")
      : existing.adminNotes;

    const updated = await prisma.studioBooking.update({
      where: { id },
      data: {
        status: StudioBookingStatus.CANCELLED,
        ...(lateNote ? { adminNotes: nextAdminNotes } : {}),
      },
      include: {
        offer: true,
        assignedTo: {
          select: { id: true, fullName: true, email: true, avatar: true },
        },
      },
    });

    const cancelChanges = [
      `Statut : ${STATUS_META[existing.status]?.label ?? existing.status} → ${STATUS_META[StudioBookingStatus.CANCELLED].label}`,
      ...(isLateCancellation
        ? [
            "Annulation à moins de 48h ouvrées (lundi à vendredi, hors week-end) — séance décomptée",
          ]
        : []),
    ];

    await notifyAllPartiesOfModification({
      booking: updated,
      modifiedBy: "CLIENT",
      actorLabel: updated.contactName,
      changes: cancelChanges,
    });

    return {
      ...updated,
      needLabel: NEED_LABELS[updated.needType] ?? updated.needType,
      statusLabel: STATUS_META[updated.status]?.label ?? updated.status,
      spaceLabel: getStudioSpaceLabel(updated.studioLocation),
      lateCancellation: isLateCancellation,
      sessionDeducted: isLateCancellation,
      cancellationPolicyApplied: isLateCancellation
        ? "DEDUCTED_UNDER_48H_BUSINESS"
        : "FREE_OVER_48H_BUSINESS",
      ...getRescheduleEligibility(updated),
    };
  }

  static async payDeposit(
    id: string,
    userId: string,
    input: { depositAmount: number; paymentMethod: string }
  ) {
    const existing = await prisma.studioBooking.findUnique({
      where: { id },
      include: { offer: true },
    });
    if (!existing) throw new Error("Réservation introuvable");
    await this.assertBookingOwner(existing, userId);
    if (existing.status === StudioBookingStatus.CANCELLED) {
      throw new Error("Impossible de régler un acompte sur une réservation annulée.");
    }
    if (existing.depositStatus === "PAID") {
      throw new Error("L'acompte a déjà été réglé pour cette réservation.");
    }

    const depositRef = `BKO-DEP-${Date.now().toString(36).toUpperCase()}`;
    const nextStatus =
      existing.status === StudioBookingStatus.PENDING ||
      existing.status === StudioBookingStatus.REVIEWING
        ? StudioBookingStatus.CONFIRMED
        : existing.status;

    const updated = await prisma.studioBooking.update({
      where: { id },
      data: {
        depositAmount: input.depositAmount,
        depositStatus: "PAID",
        depositMethod: input.paymentMethod,
        depositRef,
        depositPaidAt: new Date(),
        status: nextStatus,
      },
      include: { offer: true },
    });

    await NotificationService.notify(
      [userId],
      {
        type: "STUDIO_DEPOSIT_PAID",
        title: "✅ Acompte Studio validé — Créneau confirmé",
        body: `Votre acompte de ${input.depositAmount.toLocaleString("fr-FR")} FCFA (${depositRef}) pour ${updated.reference} est enregistré. Votre facture PDF est disponible.`,
        link: "/tarifs",
      },
      { email: false }
    );

    return updated;
  }

  static async getInvoicePdf(id: string, userId?: string, isAdmin = false) {
    const booking = await prisma.studioBooking.findUnique({
      where: { id },
      include: { offer: true },
    });
    if (!booking) throw new Error("Réservation introuvable");
    if (!isAdmin) {
      if (!userId) throw new Error("Accès refusé à cette facture");
      await this.assertBookingOwner(booking, userId);
    }

    const sessions = parseScheduledSessions(booking.scheduledSessions);
    const buffer = generateStudioInvoicePdf({
      reference: booking.reference,
      createdAt: booking.createdAt.toLocaleDateString("fr-FR"),
      contactName: booking.contactName,
      email: booking.email,
      phone: `${booking.countryCode || "+223"} ${booking.phone}`.trim(),
      company: booking.company,
      podcastName: booking.podcastName,
      offerName: booking.offer?.name,
      offerPrice: booking.offer?.price,
      offerUnit: booking.offer?.unit,
      needType: booking.needType,
      needLabel: NEED_LABELS[booking.needType] ?? booking.needType,
      studioLocation: getStudioSpaceLabel(booking.studioLocation),
      preferredDate: booking.preferredDate,
      timeSlot: booking.timeSlot,
      durationHours: booking.durationHours,
      scheduledSessions: sessions,
      participantsCount: booking.participantsCount,
      shootingNeeds: booking.shootingNeeds,
      snippetsCount: booking.snippetsCount,
      aspectRatios: booking.aspectRatios,
      subtitlesNeeded: booking.subtitlesNeeded,
      coachingGoal: booking.coachingGoal,
      expectedResult: booking.expectedResult,
      estimatedPrice: booking.estimatedPrice,
      currency: booking.currency,
      depositAmount: booking.depositAmount,
      depositStatus: booking.depositStatus,
      depositMethod: booking.depositMethod,
      depositRef: booking.depositRef,
      depositPaidAt: booking.depositPaidAt
        ? booking.depositPaidAt.toLocaleDateString("fr-FR")
        : null,
      status: booking.status,
      statusLabel: STATUS_META[booking.status]?.label ?? booking.status,
      notes: booking.notes,
    });

    return { reference: booking.reference, buffer };
  }

  static async adminSetDeliverables(
    id: string,
    input: { deliverablesUrl: string; deliverablesNote?: string }
  ) {
    const updated = await prisma.studioBooking.update({
      where: { id },
      data: {
        deliverablesUrl: input.deliverablesUrl.trim(),
        deliverablesNote: input.deliverablesNote?.trim() || null,
        deliveredAt: new Date(),
        status: StudioBookingStatus.COMPLETED,
      },
      include: { offer: true },
    });

    const targetUserId = await resolveClientUserId(updated);
    if (targetUserId) {
      await NotificationService.notify(
        [targetUserId],
        {
          type: "STUDIO_DELIVERABLES_READY",
          title: "📦 Vos fichiers Studio sont prêts !",
          body: `Les livrables de votre session (${updated.reference}) sont disponibles au téléchargement dans votre espace réservations.`,
          link: "/tarifs",
        },
        { email: false }
      );
    }

    if (updated.email) {
      await enqueueMailSafe(
        {
          to: updated.email,
          subject: `Vos fichiers Studio sont prêts — ${updated.reference}`,
          text: `Bonjour ${updated.contactName},\n\nLes fichiers de votre session (${updated.reference}) sont disponibles :\n${updated.deliverablesUrl}\n${updated.deliverablesNote ? `\nNote du studio : ${updated.deliverablesNote}` : ""}\n\nMerci pour votre confiance !`,
          html: `<div style="font-family:sans-serif;max-width:560px;margin:auto;padding:24px;background:#111;color:#fff;border-radius:12px;">
            <h2 style="color:#FFBF00;">📦 Vos fichiers Studio sont prêts</h2>
            <p>Bonjour <strong>${updated.contactName}</strong>,</p>
            <p>Vos livrables pour la session <strong>${updated.reference}</strong> sont disponibles :</p>
            <p><a href="${updated.deliverablesUrl}" style="display:inline-block;padding:10px 18px;background:#FFBF00;color:#000;font-weight:bold;text-decoration:none;border-radius:8px;">Télécharger mes fichiers</a></p>
            ${updated.deliverablesNote ? `<p style="color:#ccc;font-size:13px;">${updated.deliverablesNote}</p>` : ""}
          </div>`,
        },
        `deliverables:${updated.reference}`
      );
    }

    return updated;
  }
}
