import { Prisma, StudioBookingNeed } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { getStudioSpaceLabel, normalizeStudioSpaceKey } from "./studio-spaces.js";
import { parseScheduledSessions, ScheduledSession } from "./studio-booking.service.js";

export interface StudioDraftCartItem {
  id?: string;
  offerId?: string;
  name: string;
  type?: string;
  unitPrice?: number;
  quantity: number;
  subtotal?: number;
  unit?: string | null;
}

export interface UpsertStudioDraftInput {
  needType?: StudioBookingNeed | null;
  offerId?: string | null;
  studioLocation?: string | null;
  preferredDate?: string | null;
  timeSlot?: string | null;
  durationHours?: number | null;
  scheduledSessions?: ScheduledSession[] | null;
  items?: StudioDraftCartItem[] | null;
  options?: Record<string, unknown> | null;
  estimatedTotal?: number | null;
  estimatedPrice?: string | null;
  currency?: string | null;
  contactName?: string | null;
  podcastName?: string | null;
  company?: string | null;
  email?: string | null;
  phone?: string | null;
  countryCode?: string | null;
  notes?: string | null;
  formData?: Record<string, unknown> | null;
}

export function parseDraftItems(raw: unknown): StudioDraftCartItem[] {
  if (!Array.isArray(raw)) return [];
  const parsed: StudioDraftCartItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) continue;
    const quantityRaw = typeof obj.quantity === "number" ? obj.quantity : Number(obj.quantity ?? 1);
    const quantity = Number.isFinite(quantityRaw) && quantityRaw > 0 ? Math.round(quantityRaw) : 1;
    const unitPriceRaw =
      obj.unitPrice !== undefined && obj.unitPrice !== null ? Number(obj.unitPrice) : undefined;
    const unitPrice =
      unitPriceRaw !== undefined && Number.isFinite(unitPriceRaw) && unitPriceRaw >= 0
        ? Math.round(unitPriceRaw)
        : undefined;
    const subtotalRaw =
      obj.subtotal !== undefined && obj.subtotal !== null ? Number(obj.subtotal) : undefined;
    const subtotal =
      subtotalRaw !== undefined && Number.isFinite(subtotalRaw) && subtotalRaw >= 0
        ? Math.round(subtotalRaw)
        : unitPrice !== undefined
          ? unitPrice * quantity
          : undefined;

    parsed.push({
      ...(typeof obj.id === "string" && obj.id.trim() ? { id: obj.id.trim() } : {}),
      ...(typeof obj.offerId === "string" && obj.offerId.trim() ? { offerId: obj.offerId.trim() } : {}),
      name,
      ...(typeof obj.type === "string" && obj.type.trim() ? { type: obj.type.trim() } : {}),
      ...(unitPrice !== undefined ? { unitPrice } : {}),
      quantity,
      ...(subtotal !== undefined ? { subtotal } : {}),
      ...(typeof obj.unit === "string" ? { unit: obj.unit } : {}),
    });
  }
  return parsed;
}

function formatXofAmount(amount: number): string {
  return `${Math.round(amount).toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ")} FCFA`;
}

function enrichDraft<
  T extends {
    studioLocation: string | null;
    items: Prisma.JsonValue | null;
    scheduledSessions: Prisma.JsonValue | null;
    estimatedTotal: number | null;
    estimatedPrice: string | null;
  },
>(draft: T) {
  const items = parseDraftItems(draft.items);
  const scheduledSessions = parseScheduledSessions(draft.scheduledSessions);
  const itemCount = items.reduce((acc, it) => acc + it.quantity, 0);
  const itemsTotal = items.reduce((acc, it) => acc + (it.subtotal ?? 0), 0);
  const computedTotal =
    draft.estimatedTotal !== null && draft.estimatedTotal !== undefined
      ? draft.estimatedTotal
      : itemsTotal > 0
        ? itemsTotal
        : null;

  return {
    ...draft,
    items,
    scheduledSessions,
    itemCount,
    estimatedTotal: computedTotal,
    estimatedPrice:
      draft.estimatedPrice || (computedTotal && computedTotal > 0 ? formatXofAmount(computedTotal) : null),
    spaceLabel: draft.studioLocation ? getStudioSpaceLabel(draft.studioLocation) : null,
  };
}

export class StudioDraftService {
  static async getMyDraft(userId: string) {
    const draft = await prisma.studioBookingDraft.findUnique({
      where: { userId },
      include: {
        offer: true,
      },
    });
    if (!draft) return null;
    return enrichDraft(draft);
  }

  static async upsertMyDraft(userId: string, input: UpsertStudioDraftInput) {
    let validOfferId: string | null | undefined = undefined;
    if (input.offerId !== undefined) {
      if (!input.offerId || !input.offerId.trim()) {
        validOfferId = null;
      } else {
        const exists = await prisma.studioOffer.findUnique({
          where: { id: input.offerId.trim() },
          select: { id: true },
        });
        validOfferId = exists ? exists.id : null;
      }
    }

    const normalizedRoom =
      input.studioLocation === undefined
        ? undefined
        : input.studioLocation
          ? normalizeStudioSpaceKey(input.studioLocation) ?? input.studioLocation.trim()
          : null;

    const normalizedItems =
      input.items === undefined
        ? undefined
        : input.items === null
          ? null
          : parseDraftItems(input.items);

    const normalizedSessions =
      input.scheduledSessions === undefined
        ? undefined
        : input.scheduledSessions === null
          ? null
          : parseScheduledSessions(input.scheduledSessions);

    // Calcul automatique du cumul si items fournis sans estimatedTotal explicite
    let resolvedTotal = input.estimatedTotal;
    if (resolvedTotal === undefined && Array.isArray(normalizedItems) && normalizedItems.length > 0) {
      const sum = normalizedItems.reduce((acc, item) => acc + (item.subtotal ?? 0), 0);
      if (sum > 0) resolvedTotal = sum;
    }

    let resolvedPrice =
      input.estimatedPrice !== undefined ? input.estimatedPrice?.trim() || null : undefined;
    if (resolvedPrice === undefined && typeof resolvedTotal === "number" && resolvedTotal > 0) {
      resolvedPrice = formatXofAmount(resolvedTotal);
    }

    const sharedFields: Prisma.StudioBookingDraftUncheckedUpdateInput = {
      ...(input.needType !== undefined ? { needType: input.needType } : {}),
      ...(validOfferId !== undefined ? { offerId: validOfferId } : {}),
      ...(normalizedRoom !== undefined ? { studioLocation: normalizedRoom } : {}),
      ...(input.preferredDate !== undefined
        ? { preferredDate: input.preferredDate?.trim() || null }
        : {}),
      ...(input.timeSlot !== undefined ? { timeSlot: input.timeSlot?.trim() || null } : {}),
      ...(input.durationHours !== undefined ? { durationHours: input.durationHours } : {}),
      ...(normalizedSessions !== undefined
        ? {
            scheduledSessions:
              normalizedSessions === null
                ? Prisma.DbNull
                : (normalizedSessions as unknown as Prisma.InputJsonValue),
          }
        : {}),
      ...(normalizedItems !== undefined
        ? {
            items:
              normalizedItems === null
                ? Prisma.DbNull
                : (normalizedItems as unknown as Prisma.InputJsonValue),
          }
        : {}),
      ...(input.options !== undefined
        ? {
            options:
              input.options === null
                ? Prisma.DbNull
                : (input.options as unknown as Prisma.InputJsonValue),
          }
        : {}),
      ...(resolvedTotal !== undefined
        ? { estimatedTotal: resolvedTotal !== null ? Math.round(resolvedTotal) : null }
        : {}),
      ...(resolvedPrice !== undefined ? { estimatedPrice: resolvedPrice } : {}),
      ...(input.currency ? { currency: input.currency.trim().toUpperCase() } : {}),
      ...(input.contactName !== undefined ? { contactName: input.contactName?.trim() || null } : {}),
      ...(input.podcastName !== undefined ? { podcastName: input.podcastName?.trim() || null } : {}),
      ...(input.company !== undefined ? { company: input.company?.trim() || null } : {}),
      ...(input.email !== undefined ? { email: input.email?.trim().toLowerCase() || null } : {}),
      ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
      ...(input.countryCode !== undefined ? { countryCode: input.countryCode?.trim() || "+223" } : {}),
      ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
      ...(input.formData !== undefined
        ? {
            formData:
              input.formData === null
                ? Prisma.DbNull
                : (input.formData as unknown as Prisma.InputJsonValue),
          }
        : {}),
    };

    const createData: Prisma.StudioBookingDraftUncheckedCreateInput = {
      userId,
      needType: input.needType ?? null,
      offerId: validOfferId ?? null,
      studioLocation: normalizedRoom ?? null,
      preferredDate: input.preferredDate?.trim() || null,
      timeSlot: input.timeSlot?.trim() || null,
      durationHours: input.durationHours ?? null,
      ...(normalizedSessions && normalizedSessions.length > 0
        ? { scheduledSessions: normalizedSessions as unknown as Prisma.InputJsonValue }
        : {}),
      ...(normalizedItems && normalizedItems.length > 0
        ? { items: normalizedItems as unknown as Prisma.InputJsonValue }
        : {}),
      ...(input.options
        ? { options: input.options as unknown as Prisma.InputJsonValue }
        : {}),
      estimatedTotal:
        resolvedTotal !== undefined && resolvedTotal !== null ? Math.round(resolvedTotal) : null,
      estimatedPrice: resolvedPrice ?? null,
      currency: input.currency?.trim().toUpperCase() || "XOF",
      contactName: input.contactName?.trim() || null,
      podcastName: input.podcastName?.trim() || null,
      company: input.company?.trim() || null,
      email: input.email?.trim().toLowerCase() || null,
      phone: input.phone?.trim() || null,
      countryCode: input.countryCode?.trim() || "+223",
      notes: input.notes?.trim() || null,
      ...(input.formData
        ? { formData: input.formData as unknown as Prisma.InputJsonValue }
        : {}),
    };

    // Important : on ne réinitialise PAS reminderSentAt sur update, pour garantir 1 seul email de relance par brouillon.
    const draft = await prisma.studioBookingDraft.upsert({
      where: { userId },
      create: createData,
      update: sharedFields,
      include: {
        offer: true,
      },
    });

    return enrichDraft(draft);
  }

  static async deleteMyDraft(userId: string) {
    const res = await prisma.studioBookingDraft.deleteMany({
      where: { userId },
    });
    return { deleted: res.count > 0 };
  }

  static async clearDraftForUsers(userIds: Array<string | null | undefined>) {
    const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
    if (ids.length === 0) return;
    try {
      await prisma.studioBookingDraft.deleteMany({
        where: { userId: { in: ids } },
      });
    } catch (err: any) {
      console.error("[StudioDraft] Échec nettoyage brouillon après réservation :", err?.message || err);
    }
  }
}
