export type StudioSpaceKey =
  | "STUDIO_PRINCIPAL"
  | "SALLE_CONFERENCE"
  | "SALLE_VIP"
  | "EXTERIEUR";

export type StudioSpaceStatus = "AVAILABLE" | "COMING_SOON";

export interface StudioSpaceInfo {
  key: StudioSpaceKey;
  label: string;
  shortLabel: string;
  status: StudioSpaceStatus;
  bookable: boolean;
  statusLabel: string;
  unavailableReason: string | null;
  description: string;
  pricing: {
    rawPerHour: number;
    expressPerHour: number;
    expressWithTeaserPerHour: number;
    currency: string;
  };
}

export const STUDIO_SPACES: StudioSpaceInfo[] = [
  {
    key: "STUDIO_PRINCIPAL",
    label: "Studio Principal",
    shortLabel: "Studio Principal",
    status: "AVAILABLE",
    bookable: true,
    statusLabel: "Disponible",
    unavailableReason: null,
    description:
      "Plateau principal traité acoustiquement avec micros Shure SM7B broadcast, caméras 4K et ingénieur du son dédié.",
    pricing: {
      rawPerHour: 20000,
      expressPerHour: 35000,
      expressWithTeaserPerHour: 45000,
      currency: "XOF",
    },
  },
  {
    key: "SALLE_CONFERENCE",
    label: "Salle de Conférence",
    shortLabel: "Salle Conférence",
    status: "AVAILABLE",
    bookable: true,
    statusLabel: "Disponible",
    unavailableReason: null,
    description:
      "Espace grand format pensé pour les tables rondes, panels, débats et émissions collectives.",
    pricing: {
      rawPerHour: 25000,
      expressPerHour: 40000,
      expressWithTeaserPerHour: 50000,
      currency: "XOF",
    },
  },
  {
    key: "SALLE_VIP",
    label: "Salle VIP",
    shortLabel: "Salle VIP",
    status: "COMING_SOON",
    bookable: false,
    statusLabel: "En cours d'aménagement",
    unavailableReason:
      "La Salle VIP est actuellement en cours d'aménagement et n'est pas encore ouverte à la réservation. Merci de choisir un autre espace (Studio Principal, Salle de Conférence ou Extérieur).",
    description:
      "Espace premium en cours d'aménagement — bientôt disponible à la réservation.",
    pricing: {
      rawPerHour: 25000,
      expressPerHour: 50000,
      expressWithTeaserPerHour: 60000,
      currency: "XOF",
    },
  },
  {
    key: "EXTERIEUR",
    label: "Extérieur (Hors studio)",
    shortLabel: "Extérieur",
    status: "AVAILABLE",
    bookable: true,
    statusLabel: "Disponible",
    unavailableReason: null,
    description:
      "Captation mobile audio & vidéo sur le lieu de votre choix (entreprise, événement, plateau externe).",
    pricing: {
      rawPerHour: 60000,
      expressPerHour: 75000,
      expressWithTeaserPerHour: 85000,
      currency: "XOF",
    },
  },
];

const SPACE_MAP = new Map<StudioSpaceKey, StudioSpaceInfo>(
  STUDIO_SPACES.map((s) => [s.key, s])
);

/**
 * Normalise n'importe quel libellé ou alias d'espace studio vers sa clé canonique.
 * Retourne null si la chaîne est vide ou non reconnue.
 */
export function normalizeStudioSpaceKey(raw?: string | null): StudioSpaceKey | null {
  if (!raw || !raw.trim()) return null;
  const normalized = raw
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[\s-]+/g, "_");

  if (
    normalized === "STUDIO_PRINCIPAL" ||
    normalized === "PRINCIPAL" ||
    normalized === "MAIN" ||
    normalized === "MAIN_STUDIO" ||
    normalized === "STUDIO_1"
  ) {
    return "STUDIO_PRINCIPAL";
  }

  if (
    normalized === "SALLE_CONFERENCE" ||
    normalized === "SALLE_DE_CONFERENCE" ||
    normalized === "CONFERENCE" ||
    normalized === "CONFERENCE_ROOM"
  ) {
    return "SALLE_CONFERENCE";
  }

  if (
    normalized === "SALLE_VIP" ||
    normalized === "VIP" ||
    normalized === "STUDIO_VIP" ||
    normalized === "VIP_ROOM" ||
    normalized === "ESPACE_VIP" ||
    normalized.includes("VIP")
  ) {
    return "SALLE_VIP";
  }

  if (
    normalized === "EXTERIEUR" ||
    normalized === "HORS_STUDIO" ||
    normalized === "EXTERIEUR_HORS_STUDIO" ||
    normalized === "EXTERIEUR_(HORS_STUDIO)" ||
    normalized === "OUTDOOR" ||
    normalized === "OFFSITE" ||
    normalized.includes("EXTERIEUR")
  ) {
    return "EXTERIEUR";
  }

  return null;
}

export function getStudioSpaceInfo(raw?: string | null): StudioSpaceInfo {
  const key = normalizeStudioSpaceKey(raw) ?? "STUDIO_PRINCIPAL";
  return SPACE_MAP.get(key)!;
}

export function getStudioSpaceLabel(raw?: string | null): string {
  if (!raw || !raw.trim()) return "Studio Principal";
  const key = normalizeStudioSpaceKey(raw);
  if (key) return SPACE_MAP.get(key)!.label;
  return raw.trim();
}

export function isStudioSpaceUnavailable(raw?: string | null): StudioSpaceInfo | null {
  const key = normalizeStudioSpaceKey(raw);
  if (!key) return null;
  const info = SPACE_MAP.get(key);
  if (info && !info.bookable) return info;
  return null;
}
