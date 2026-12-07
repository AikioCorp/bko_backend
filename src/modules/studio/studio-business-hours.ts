/**
 * Règles métier du Studio Bamako Podcast en jours ouvrés (lundi à vendredi uniquement).
 * Fuseau horaire de référence : Africa/Bamako (UTC+00:00 toute l'année, sans changement d'heure).
 * Samedi et dimanche ne sont jamais comptés dans les délais de modification ou d'annulation.
 */

export const RESCHEDULE_MIN_BUSINESS_HOURS = 72; // 3 jours ouvrés (lun–ven)
export const CANCEL_FREE_MIN_BUSINESS_HOURS = 48; // 2 jours ouvrés (lun–ven) ; < 48h ouvrées = séance décomptée

export const STUDIO_TIMEZONE = "Africa/Bamako"; // UTC+00:00 toute l'année
export const STUDIO_OPEN_MINUTES = 9 * 60; // 09:00
export const STUDIO_CLOSE_MINUTES = 18 * 60; // 18:00 (fermeture stricte)
export const STUDIO_VISIT_LATEST_START_MINUTES = 17 * 60 + 30; // 17:30 max pour visite 15–30 min
export const MIN_BOOKING_ADVANCE_HOURS = 7; // Minimum 7h d'avance (heure Africa/Bamako)

export const VISIT_MIN_DURATION_HOURS = 0.25; // 15 min
export const VISIT_MAX_DURATION_HOURS = 0.5; // 30 min max
export const VISIT_DEFAULT_DURATION_HOURS = 0.5; // 30 min par défaut

export const RESCHEDULE_LOCK_MESSAGE =
  "Modification impossible à moins de 72h ouvrées (lundi à vendredi, hors week-end) avant la séance — contactez l'équipe studio";

export const CANCEL_LATE_MESSAGE =
  "Annulation effectuée à moins de 48h ouvrées (lundi à vendredi, hors week-end) avant la séance : la séance est décomptée.";

export const VISIT_DURATION_ERROR_MESSAGE =
  "La visite gratuite du studio est limitée à 15 à 30 minutes maximum (0.25h à 0.5h).";

export const WEEKEND_CLOSED_MESSAGE =
  "Le studio est fermé le week-end. Les réservations sont ouvertes du lundi au vendredi, de 09h00 à 18h00.";

export const OUTSIDE_OPENING_HOURS_MESSAGE =
  "Le studio est ouvert du lundi au vendredi de 09h00 à 18h00 (fermeture à 18h00). Aucune séance ne peut démarrer à 18h00 ni se terminer après 18h00.";

export const VISIT_LATEST_START_MESSAGE =
  "Les visites gratuites du studio (15 à 30 min) doivent démarrer entre 09h00 et 17h30 au plus tard (fermeture à 18h00).";

export const SAME_DAY_BOOKING_MESSAGE =
  "La réservation le jour même n'est pas autorisée. Veuillez choisir un jour ouvré ultérieur (minimum 7h d'avance, heure de Bamako).";

export const MIN_ADVANCE_BOOKING_MESSAGE =
  "Toute réservation doit être effectuée au minimum 7h à l'avance (heure de Bamako).";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Retourne true si la date UTC tombe un jour ouvré (lundi=1 à vendredi=5).
 * Samedi (6) et dimanche (0) retournent false.
 */
export function isBusinessDayUtc(date: Date): boolean {
  const day = date.getUTCDay();
  return day >= 1 && day <= 5;
}

/**
 * Retourne true si la chaîne YYYY-MM-DD correspond à un jour ouvré (lundi à vendredi)
 * en heure Africa/Bamako (UTC+00:00).
 */
export function isBusinessDateString(dateStr: string): boolean {
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return false;
  }
  return isBusinessDayUtc(d);
}

/**
 * Construit le timestamp UTC exact (Africa/Bamako = UTC+00:00) pour une date YYYY-MM-DD
 * et un nombre de minutes depuis minuit.
 */
export function getBamakoSlotUtcDate(dateStr: string, minutesFromMidnight: number): Date | null {
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  const hour = Math.floor(minutesFromMidnight / 60);
  const minute = minutesFromMidnight % 60;
  return new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
}

export type SlotValidationResult =
  | { valid: true }
  | {
      valid: false;
      code:
        | "INVALID_DATE"
        | "WEEKEND_CLOSED"
        | "OUTSIDE_OPENING_HOURS"
        | "PAST_SLOT"
        | "SAME_DAY_NOT_ALLOWED"
        | "MIN_ADVANCE_NOT_MET";
      message: string;
    };

/**
 * Valide un créneau studio selon les règles strictes :
 * - Lundi à vendredi uniquement (jamais le week-end)
 * - Horaires 09h00–18h00 (fermeture 18h00) : aucun début à 18h00, fin <= 18h00
 * - Visite gratuite (15–30 min) : début au plus tard à 17h30
 * - Jamais le même jour et minimum 7h d'avance (heure Africa/Bamako)
 */
export function validateStudioBookingSlot(params: {
  date: string;
  startMinutes?: number | null;
  endMinutes?: number | null;
  isVisit?: boolean;
  now?: Date;
  enforceAdvanceNotice?: boolean;
}): SlotValidationResult {
  const cleanDate = params.date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    return {
      valid: false,
      code: "INVALID_DATE",
      message: "Format de date invalide. Utilisez YYYY-MM-DD.",
    };
  }

  if (!isBusinessDateString(cleanDate)) {
    return {
      valid: false,
      code: "WEEKEND_CLOSED",
      message: WEEKEND_CLOSED_MESSAGE,
    };
  }

  if (
    params.startMinutes !== undefined &&
    params.startMinutes !== null &&
    params.endMinutes !== undefined &&
    params.endMinutes !== null
  ) {
    if (params.isVisit && params.startMinutes > STUDIO_VISIT_LATEST_START_MINUTES) {
      return {
        valid: false,
        code: "OUTSIDE_OPENING_HOURS",
        message: VISIT_LATEST_START_MESSAGE,
      };
    }

    if (
      params.startMinutes < STUDIO_OPEN_MINUTES ||
      params.startMinutes >= STUDIO_CLOSE_MINUTES ||
      params.endMinutes > STUDIO_CLOSE_MINUTES ||
      params.endMinutes <= params.startMinutes
    ) {
      return {
        valid: false,
        code: "OUTSIDE_OPENING_HOURS",
        message: OUTSIDE_OPENING_HOURS_MESSAGE,
      };
    }
  }

  if (params.enforceAdvanceNotice !== false) {
    const now = params.now ?? new Date();
    const todayStr = now.toISOString().slice(0, 10); // Africa/Bamako = UTC+00:00

    if (cleanDate < todayStr) {
      return {
        valid: false,
        code: "PAST_SLOT",
        message: `La date du ${cleanDate} est déjà passée. Veuillez choisir un jour ouvré futur.`,
      };
    }

    if (cleanDate === todayStr) {
      return {
        valid: false,
        code: "SAME_DAY_NOT_ALLOWED",
        message: SAME_DAY_BOOKING_MESSAGE,
      };
    }

    const startMin = params.startMinutes ?? STUDIO_OPEN_MINUTES;
    const slotStartUtc = getBamakoSlotUtcDate(cleanDate, startMin);
    if (slotStartUtc) {
      const diffMs = slotStartUtc.getTime() - now.getTime();
      if (diffMs < MIN_BOOKING_ADVANCE_HOURS * HOUR_MS) {
        return {
          valid: false,
          code: "MIN_ADVANCE_NOT_MET",
          message: MIN_ADVANCE_BOOKING_MESSAGE,
        };
      }
    }
  }

  return { valid: true };
}

/**
 * Calcule le nombre exact d'heures ouvrées (lundi à vendredi uniquement ; samedi et dimanche exclus)
 * entre `fromDate` (par défaut maintenant) et `targetDate`.
 *
 * Exemple :
 * - Client modifie vendredi à 10h00 pour une séance lundi à 10h00 :
 *   vendredi 10h→24h (14h) + samedi (0h) + dimanche (0h) + lundi 00h→10h (10h) = 24h ouvrées.
 * - Client modifie vendredi à 10h00 pour une séance mercredi à 10h00 :
 *   vendredi (14h) + sam/dim (0h) + lundi (24h) + mardi (24h) + mercredi (10h) = 72h ouvrées.
 *
 * Retourne 0 si `targetDate <= fromDate`.
 */
export function getBusinessHoursUntil(
  targetDate: Date,
  fromDate: Date = new Date()
): number {
  const startMs = fromDate.getTime();
  const endMs = targetDate.getTime();

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 0;
  }

  let totalBusinessMs = 0;
  let cursorMs = startMs;

  while (cursorMs < endMs) {
    const cursor = new Date(cursorMs);
    const dayOfWeek = cursor.getUTCDay(); // 0=Dim, 1=Lun .. 5=Ven, 6=Sam
    const nextDayStartMs = Date.UTC(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth(),
      cursor.getUTCDate() + 1,
      0,
      0,
      0,
      0
    );
    const segmentEndMs = Math.min(endMs, nextDayStartMs);

    if (dayOfWeek >= 1 && dayOfWeek <= 5) {
      totalBusinessMs += segmentEndMs - cursorMs;
    }

    cursorMs = segmentEndMs;
  }

  return totalBusinessMs / HOUR_MS;
}

/**
 * Calcule la date limite exacte en reculant de `businessHours` heures ouvrées
 * avant `targetDate` (en sautant samedi et dimanche).
 *
 * Exemple :
 * - `subtractBusinessHours(Mercredi 10h00, 72)` => Vendredi précédent à 10h00.
 * - `subtractBusinessHours(Lundi 10h00, 48)` => Jeudi précédent à 10h00.
 */
export function subtractBusinessHours(targetDate: Date, businessHours: number): Date {
  if (!Number.isFinite(businessHours) || businessHours <= 0) {
    return new Date(targetDate.getTime());
  }

  let remainingMs = businessHours * HOUR_MS;
  let cursorMs = targetDate.getTime();

  while (remainingMs > 0) {
    const cursor = new Date(cursorMs);
    const dayStartMs = Date.UTC(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth(),
      cursor.getUTCDate(),
      0,
      0,
      0,
      0
    );
    // Si on est exactement à 00:00:00.000, on recule sur le jour précédent
    const effectiveDayStartMs = cursorMs === dayStartMs ? dayStartMs - DAY_MS : dayStartMs;
    const effectiveDay = new Date(effectiveDayStartMs).getUTCDay();
    const availableInDayMs = cursorMs - effectiveDayStartMs;

    if (effectiveDay >= 1 && effectiveDay <= 5) {
      if (remainingMs <= availableInDayMs) {
        cursorMs -= remainingMs;
        remainingMs = 0;
      } else {
        remainingMs -= availableInDayMs;
        cursorMs = effectiveDayStartMs;
      }
    } else {
      // Week-end (samedi/dimanche) : non compté
      cursorMs = effectiveDayStartMs;
    }
  }

  return new Date(cursorMs);
}
