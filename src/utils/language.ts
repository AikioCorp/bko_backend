import { prisma } from "../config/prisma.js";
import { sanitizeEpisodeOutput, sanitizePodcastOutput } from "./text.js";

export class LanguageValidationError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400
  ) {
    super(message);
    this.name = "LanguageValidationError";
  }
}

export interface LanguageRecord {
  code: string;
  name: string;
  nativeName: string;
  isActive?: boolean;
}

export interface ParsedLanguageInput {
  provided: boolean;
  hasFullList: boolean;
  hasPrimary: boolean;
  hasSecondary: boolean;
  primaryCode: string | null;
  secondaryCodes: string[];
  allCodes: string[];
}

export interface ResolvedLanguageMutation {
  primaryCode: string | null;
  /** undefined = ne pas écraser les langues secondaires existantes (sauf suppression du doublon éventuel avec primaryCode). */
  secondaryCodes?: string[];
  removePrimaryFromSecondary?: boolean;
}

/**
 * Extrait un code de langue depuis une chaîne ou un objet ({ code, languageCode, id, language }).
 */
export function extractLanguageCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const candidate =
      obj.code ??
      obj.languageCode ??
      obj.id ??
      (obj.language && typeof obj.language === "object" ? (obj.language as Record<string, unknown>).code : undefined);
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

/**
 * Extrait une liste ordonnée et dédupliquée de codes de langue.
 */
export function extractLanguageCodeList(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (value === null) return [];

  const rawItems: unknown[] = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [value];

  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    const code = extractLanguageCode(item);
    if (!code) continue;
    const key = code.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(code);
    }
  }
  return result;
}

/**
 * Analyse un payload de création ou mise à jour (Admin / Studio / Import) pour en extraire
 * l'intention de langue, quelle que soit la convention de nommage utilisée par le client :
 * - Liste complète : `languageCodes`, `languages`, `languageIds`
 * - Langue principale : `primaryLanguageCode`, `languageCode`, `languageId`, `language`
 * - Langues secondaires : `secondaryLanguageCodes`, `secondaryLanguages`
 */
export function parseLanguageUpdatePayload(data: Record<string, any> | null | undefined): ParsedLanguageInput {
  if (!data || typeof data !== "object") {
    return {
      provided: false,
      hasFullList: false,
      hasPrimary: false,
      hasSecondary: false,
      primaryCode: null,
      secondaryCodes: [],
      allCodes: [],
    };
  }

  const rawFullList =
    data.languageCodes !== undefined
      ? data.languageCodes
      : data.languages !== undefined
        ? data.languages
        : data.languageIds !== undefined
          ? data.languageIds
          : Array.isArray(data.language)
            ? data.language
            : undefined;

  const hasFullList = rawFullList !== undefined;
  const fullList = extractLanguageCodeList(rawFullList) ?? [];

  const rawPrimaryKey =
    data.primaryLanguageCode !== undefined
      ? "primaryLanguageCode"
      : data.languageCode !== undefined
        ? "languageCode"
        : data.languageId !== undefined
          ? "languageId"
          : data.language !== undefined && !Array.isArray(data.language)
            ? "language"
            : null;

  const hasPrimary = rawPrimaryKey !== null;
  const primaryCode = hasPrimary ? extractLanguageCode(data[rawPrimaryKey]) : null;

  const rawSecondary =
    data.secondaryLanguageCodes !== undefined
      ? data.secondaryLanguageCodes
      : data.secondaryLanguages !== undefined
        ? data.secondaryLanguages
        : undefined;

  const hasSecondary = rawSecondary !== undefined;
  const secondaryList = extractLanguageCodeList(rawSecondary) ?? [];

  const provided = hasFullList || hasPrimary || hasSecondary;
  if (!provided) {
    return {
      provided: false,
      hasFullList: false,
      hasPrimary: false,
      hasSecondary: false,
      primaryCode: null,
      secondaryCodes: [],
      allCodes: [],
    };
  }

  // Si une liste complète est fournie, elle définit l'ensemble des langues (avec primary en tête si aussi fourni).
  if (hasFullList) {
    const merged: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (code: string | null) => {
      if (!code) return;
      const key = code.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(code);
      }
    };
    if (hasPrimary && primaryCode) pushUnique(primaryCode);
    for (const c of fullList) pushUnique(c);
    if (hasSecondary) {
      for (const c of secondaryList) pushUnique(c);
    }

    return {
      provided: true,
      hasFullList: true,
      hasPrimary,
      hasSecondary,
      primaryCode: merged[0] ?? null,
      secondaryCodes: merged.slice(1),
      allCodes: merged,
    };
  }

  const allCodes: string[] = [];
  const seen = new Set<string>();
  if (primaryCode) {
    seen.add(primaryCode.toLowerCase());
    allCodes.push(primaryCode);
  }
  for (const c of secondaryList) {
    const key = c.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      allCodes.push(c);
    }
  }

  return {
    provided: true,
    hasFullList: false,
    hasPrimary,
    hasSecondary,
    primaryCode,
    secondaryCodes: secondaryList.filter((c) => !primaryCode || c.toLowerCase() !== primaryCode.toLowerCase()),
    allCodes,
  };
}

/**
 * Valide et normalise une liste de codes de langue par rapport à la table `Language`
 * (correspondance insensible à la casse sur `code`, puis repli sur `name` / `nativeName`).
 */
export async function resolveCanonicalLanguageCodes(
  codes: string[],
  db: Pick<typeof prisma, "language"> = prisma
): Promise<string[]> {
  if (!codes.length) return [];

  const available = await db.language.findMany({
    select: { code: true, name: true, nativeName: true },
  });

  const byCode = new Map<string, string>();
  const byLabel = new Map<string, string>();
  for (const lang of available) {
    byCode.set(lang.code.toLowerCase(), lang.code);
    byLabel.set(lang.name.toLowerCase(), lang.code);
    byLabel.set(lang.nativeName.toLowerCase(), lang.code);
  }

  const resolved: string[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];

  for (const raw of codes) {
    const key = raw.trim().toLowerCase();
    const canonical = byCode.get(key) ?? byLabel.get(key);
    if (!canonical) {
      invalid.push(raw);
      continue;
    }
    if (!seen.has(canonical)) {
      seen.add(canonical);
      resolved.push(canonical);
    }
  }

  if (invalid.length > 0) {
    throw new LanguageValidationError(
      "INVALID_LANGUAGE_CODE",
      `Code de langue inconnu : ${invalid.join(", ")}.`,
      400
    );
  }

  return resolved;
}

/**
 * Calcule la mutation exacte (langue principale + langues secondaires) à appliquer sur un Podcast ou un Épisode.
 * Retourne `null` si aucun champ de langue n'était présent dans le payload.
 */
export async function resolveLanguageMutation(
  data: Record<string, any> | null | undefined,
  options: {
    currentPrimary?: string | null;
    allowNullPrimary: boolean;
    fallbackPrimary?: string;
    db?: Pick<typeof prisma, "language">;
  }
): Promise<ResolvedLanguageMutation | null> {
  const parsed = parseLanguageUpdatePayload(data);
  if (!parsed.provided) return null;

  const db = options.db ?? prisma;

  if (parsed.hasFullList) {
    const resolved = await resolveCanonicalLanguageCodes(parsed.allCodes, db);
    if (resolved.length === 0) {
      if (options.allowNullPrimary) {
        return { primaryCode: null, secondaryCodes: [] };
      }
      if (options.fallbackPrimary) {
        const fb = await resolveCanonicalLanguageCodes([options.fallbackPrimary], db);
        return { primaryCode: fb[0] ?? options.fallbackPrimary, secondaryCodes: [] };
      }
      throw new LanguageValidationError(
        "LANGUAGE_REQUIRED",
        "Au moins une langue doit être sélectionnée.",
        400
      );
    }
    return {
      primaryCode: resolved[0],
      secondaryCodes: resolved.slice(1),
    };
  }

  let nextPrimary: string | null = options.currentPrimary ?? null;
  if (parsed.hasPrimary) {
    if (parsed.primaryCode === null) {
      if (options.allowNullPrimary) {
        nextPrimary = null;
      } else if (options.fallbackPrimary) {
        const fb = await resolveCanonicalLanguageCodes([options.fallbackPrimary], db);
        nextPrimary = fb[0] ?? options.fallbackPrimary;
      } else {
        throw new LanguageValidationError(
          "LANGUAGE_REQUIRED",
          "La langue principale est obligatoire.",
          400
        );
      }
    } else {
      const resolvedPrimary = await resolveCanonicalLanguageCodes([parsed.primaryCode], db);
      nextPrimary = resolvedPrimary[0] ?? null;
    }
  }

  if (parsed.hasSecondary) {
    const resolvedSecondary = await resolveCanonicalLanguageCodes(parsed.secondaryCodes, db);
    const filtered = resolvedSecondary.filter((c) => c !== nextPrimary);
    if (nextPrimary === null && filtered.length > 0) {
      return {
        primaryCode: filtered[0],
        secondaryCodes: filtered.slice(1),
      };
    }
    return {
      primaryCode: nextPrimary,
      secondaryCodes: filtered,
    };
  }

  return {
    primaryCode: nextPrimary,
    secondaryCodes: undefined,
    removePrimaryFromSecondary: Boolean(nextPrimary),
  };
}

/**
 * Formate un podcast en exposant les champs rétrocompatibles (`primaryLanguageCode`, `primaryLanguage`, `secondaryLanguages`)
 * ainsi que les champs multi-langues unifiés (`languages`, `languageCodes`).
 */
export function formatPodcastLanguages<T extends Record<string, any> | null | undefined>(podcast: T): T {
  if (!podcast || typeof podcast !== "object") return podcast;

  const languages: LanguageRecord[] = [];
  const languageCodes: string[] = [];
  const seen = new Set<string>();

  const addLang = (code?: string | null, langObj?: LanguageRecord | null) => {
    const resolvedCode = langObj?.code ?? code ?? null;
    if (!resolvedCode || seen.has(resolvedCode)) return;
    seen.add(resolvedCode);
    languageCodes.push(resolvedCode);
    if (langObj) {
      languages.push(langObj);
    }
  };

  addLang(podcast.primaryLanguageCode, podcast.primaryLanguage);

  if (Array.isArray(podcast.secondaryLanguages)) {
    for (const item of podcast.secondaryLanguages) {
      if (!item) continue;
      if (typeof item === "string") {
        addLang(item, null);
      } else if (item.language) {
        addLang(item.languageCode ?? item.language.code, item.language);
      } else if (item.code) {
        addLang(item.code, item);
      } else if (item.languageCode) {
        addLang(item.languageCode, null);
      }
    }
  }

  return sanitizePodcastOutput({
    ...podcast,
    languages,
    languageCodes,
  });
}

/**
 * Formate un épisode en exposant les champs rétrocompatibles (`languageCode`, `language`, `secondaryLanguages`)
 * ainsi que les champs multi-langues unifiés (`languages`, `languageCodes`).
 * Formate également `episode.podcast` si présent.
 */
export function formatEpisodeLanguages<T extends Record<string, any> | null | undefined>(episode: T): T {
  if (!episode || typeof episode !== "object") return episode;

  const languages: LanguageRecord[] = [];
  const languageCodes: string[] = [];
  const seen = new Set<string>();

  const addLang = (code?: string | null, langObj?: LanguageRecord | null) => {
    const resolvedCode = langObj?.code ?? code ?? null;
    if (!resolvedCode || seen.has(resolvedCode)) return;
    seen.add(resolvedCode);
    languageCodes.push(resolvedCode);
    if (langObj) {
      languages.push(langObj);
    }
  };

  addLang(episode.languageCode, episode.language);

  if (Array.isArray(episode.secondaryLanguages)) {
    for (const item of episode.secondaryLanguages) {
      if (!item) continue;
      if (typeof item === "string") {
        addLang(item, null);
      } else if (item.language) {
        addLang(item.languageCode ?? item.language.code, item.language);
      } else if (item.code) {
        addLang(item.code, item);
      } else if (item.languageCode) {
        addLang(item.languageCode, null);
      }
    }
  }

  return sanitizeEpisodeOutput({
    ...episode,
    ...(episode.podcast ? { podcast: formatPodcastLanguages(episode.podcast) } : {}),
    languages,
    languageCodes,
  });
}

/**
 * Parse un paramètre de requête `?language=fr` ou `?language=fr,bm` (ou tableau) en liste de codes.
 */
export function parseLanguageFilterParam(raw: unknown): string[] {
  const list = extractLanguageCodeList(raw);
  return list ?? [];
}

/**
 * Construit un filtre Prisma `where` pour les podcasts correspondant à au moins une des langues demandées
 * (langue principale OU langue secondaire).
 */
export function buildPodcastLanguageWhere(raw: unknown): Record<string, any> | undefined {
  const codes = parseLanguageFilterParam(raw);
  if (codes.length === 0) return undefined;

  return {
    OR: [
      { primaryLanguageCode: { in: codes, mode: "insensitive" as const } },
      { secondaryLanguages: { some: { languageCode: { in: codes, mode: "insensitive" as const } } } },
    ],
  };
}

/**
 * Construit un filtre Prisma `where` pour les épisodes correspondant à au moins une des langues demandées :
 * - langue principale de l'épisode (`languageCode`)
 * - langues secondaires de l'épisode (`secondaryLanguages`)
 * - ou héritage des langues du podcast (principale ou secondaires) si l'épisode n'a aucune langue explicite définie.
 */
export function buildEpisodeLanguageWhere(raw: unknown): Record<string, any> | undefined {
  const codes = parseLanguageFilterParam(raw);
  if (codes.length === 0) return undefined;

  return {
    OR: [
      { languageCode: { in: codes, mode: "insensitive" as const } },
      { secondaryLanguages: { some: { languageCode: { in: codes, mode: "insensitive" as const } } } },
      {
        AND: [
          { languageCode: null },
          { secondaryLanguages: { none: {} } },
          {
            podcast: {
              OR: [
                { primaryLanguageCode: { in: codes, mode: "insensitive" as const } },
                { secondaryLanguages: { some: { languageCode: { in: codes, mode: "insensitive" as const } } } },
              ],
            },
          },
        ],
      },
    ],
  };
}

/**
 * Retourne tous les codes de langue effectifs d'un épisode (ses propres langues, ou à défaut celles de son podcast).
 */
export function getEffectiveEpisodeLanguageCodes(episode: {
  languageCode?: string | null;
  secondaryLanguages?: Array<{ languageCode?: string; code?: string }>;
  podcast?: {
    primaryLanguageCode?: string | null;
    secondaryLanguages?: Array<{ languageCode?: string; code?: string }>;
  } | null;
}): string[] {
  const ownCodes: string[] = [];
  const seen = new Set<string>();
  const push = (c?: string | null) => {
    if (!c) return;
    if (!seen.has(c)) {
      seen.add(c);
      ownCodes.push(c);
    }
  };

  push(episode.languageCode);
  for (const s of episode.secondaryLanguages ?? []) {
    push(s.languageCode ?? s.code);
  }
  if (ownCodes.length > 0) return ownCodes;

  push(episode.podcast?.primaryLanguageCode);
  for (const s of episode.podcast?.secondaryLanguages ?? []) {
    push(s.languageCode ?? s.code);
  }
  return ownCodes;
}
