const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  quot: '"',
  lt: "<",
  gt: ">",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  eacute: "é",
  egrave: "è",
  ecirc: "ê",
  euml: "ë",
  agrave: "à",
  acirc: "â",
  ccedil: "ç",
  ocirc: "ô",
  ugrave: "ù",
  ucirc: "û",
  icirc: "î",
  iuml: "ï",
  oelig: "œ",
  Eacute: "É",
  Egrave: "È",
  Agrave: "À",
  Ccedil: "Ç",
  copy: "©",
  reg: "®",
  trade: "™",
};

const ENTITY_PATTERN = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g;

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(ENTITY_PATTERN, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }

    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }

    if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, entity)) {
      return NAMED_HTML_ENTITIES[entity];
    }
    const lower = entity.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)) {
      return NAMED_HTML_ENTITIES[lower];
    }
    return match;
  });
}

/**
 * Décode proprement les entités HTML nommées, décimales et hexadécimales
 * (y compris les cas doublement encodés comme `&amp;apos;` -> `'`).
 */
export function decodeHtmlEntities(input: string): string {
  if (!input || typeof input !== "string") return "";
  if (!input.includes("&")) return input;
  let current = input;
  for (let pass = 0; pass < 2; pass++) {
    const next = decodeHtmlEntitiesOnce(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * Nettoie un titre d'émission, d'épisode ou de section pour l'affichage :
 * - décode les entités HTML (`L&apos;After Afrique` -> `L'After Afrique`)
 * - aère les séparateurs `|` collés (`Lesson 42|Sheikh` -> `Lesson 42 | Sheikh`)
 * - normalise les espaces multiples.
 */
export function cleanDisplayTitle(input: string): string {
  if (!input || typeof input !== "string") return "";
  let text = decodeHtmlEntities(input);
  // Aérer les séparateurs `|` collés entre deux tokens non blancs (ex: `Lesson 42|Sheikh`)
  // sans toucher aux éventuelles URLs.
  if (text.includes("|") && !/https?:\/\//i.test(text)) {
    text = text.replace(/(\S)\|(\S)/g, "$1 | $2");
    text = text.replace(/(\S)\|\s+/g, "$1 | ");
    text = text.replace(/\s+\|(\S)/g, " | $1");
  }
  return text.replace(/\s+/g, " ").trim();
}

export function cleanOptionalTitle<T extends string | null | undefined>(input: T): T {
  if (typeof input !== "string") return input;
  return cleanDisplayTitle(input) as T;
}

export function decodeOptionalHtml<T extends string | null | undefined>(input: T): T {
  if (typeof input !== "string") return input;
  return decodeHtmlEntities(input).replace(/\s+/g, " ").trim() as T;
}

/**
 * Nettoie les champs textuels d'un objet Podcast en sortie API sans altérer son contrat JSON.
 */
export function sanitizePodcastOutput<T>(podcast: T): T {
  if (!podcast || typeof podcast !== "object") return podcast;
  const p = podcast as Record<string, any>;
  let changed = false;
  const next: Record<string, any> = { ...p };

  if (typeof p.name === "string") {
    const cleaned = cleanDisplayTitle(p.name);
    if (cleaned !== p.name) {
      next.name = cleaned;
      changed = true;
    }
  }
  if (typeof p.description === "string") {
    const cleaned = decodeHtmlEntities(p.description);
    if (cleaned !== p.description) {
      next.description = cleaned;
      changed = true;
    }
  }
  return (changed ? next : podcast) as T;
}

/**
 * Nettoie les champs textuels d'un objet Episode (et son podcast imbriqué) en sortie API.
 */
export function sanitizeEpisodeOutput<T>(episode: T): T {
  if (!episode || typeof episode !== "object") return episode;
  const e = episode as Record<string, any>;
  let changed = false;
  const next: Record<string, any> = { ...e };

  if (typeof e.title === "string") {
    const cleaned = cleanDisplayTitle(e.title);
    if (cleaned !== e.title) {
      next.title = cleaned;
      changed = true;
    }
  }
  if (typeof e.summary === "string") {
    const cleaned = decodeHtmlEntities(e.summary);
    if (cleaned !== e.summary) {
      next.summary = cleaned;
      changed = true;
    }
  }
  if (typeof e.description === "string") {
    const cleaned = decodeHtmlEntities(e.description);
    if (cleaned !== e.description) {
      next.description = cleaned;
      changed = true;
    }
  }
  if (e.podcast && typeof e.podcast === "object") {
    const cleanedPodcast = sanitizePodcastOutput(e.podcast);
    if (cleanedPodcast !== e.podcast) {
      next.podcast = cleanedPodcast;
      changed = true;
    }
  }
  return (changed ? next : episode) as T;
}

/**
 * Nettoie les champs textuels d'une section (titre, sous-titre, reason, seedPodcast, items).
 */
export function sanitizeSectionOutput<T>(section: T): T {
  if (!section || typeof section !== "object") return section;
  const s = section as Record<string, any>;
  const next: Record<string, any> = { ...s };

  if (typeof s.title === "string") next.title = cleanDisplayTitle(s.title);
  if (typeof s.subtitle === "string") next.subtitle = cleanDisplayTitle(s.subtitle);
  if (typeof s.reason === "string") next.reason = cleanDisplayTitle(s.reason);
  if (s.seedPodcast && typeof s.seedPodcast === "object") {
    next.seedPodcast = sanitizePodcastOutput(s.seedPodcast);
  }
  if (s.discoveryContext && typeof s.discoveryContext === "object" && typeof s.discoveryContext.label === "string") {
    next.discoveryContext = {
      ...s.discoveryContext,
      label: cleanDisplayTitle(s.discoveryContext.label),
    };
  }
  if (Array.isArray(s.items)) {
    next.items = s.items.map((item: any) => {
      if (!item || typeof item !== "object") return item;
      const cleanedItem: Record<string, any> = { ...item };
      if (typeof item.reason === "string") cleanedItem.reason = cleanDisplayTitle(item.reason);
      if (item.episode) cleanedItem.episode = sanitizeEpisodeOutput(item.episode);
      if (item.podcast) cleanedItem.podcast = sanitizePodcastOutput(item.podcast);
      if (item.collection && typeof item.collection === "object") {
        cleanedItem.collection = {
          ...item.collection,
          ...(typeof item.collection.title === "string" ? { title: cleanDisplayTitle(item.collection.title) } : {}),
          ...(typeof item.collection.description === "string"
            ? { description: decodeHtmlEntities(item.collection.description) }
            : {}),
        };
      }
      // Cas des DynamicShelf où items sont directement des cartes Episode (RecommendationCard)
      if (!item.episode && !item.podcast && typeof item.title === "string") {
        return sanitizeEpisodeOutput(item);
      }
      return cleanedItem;
    });
  }
  return next as T;
}

/**
 * Nettoie les champs textuels d'un HeroSlide.
 */
export function sanitizeHeroSlideOutput<T>(slide: T): T {
  if (!slide || typeof slide !== "object") return slide;
  const s = slide as Record<string, any>;
  return {
    ...s,
    ...(typeof s.label === "string" ? { label: cleanDisplayTitle(s.label) } : {}),
    ...(typeof s.reason === "string" ? { reason: cleanDisplayTitle(s.reason) } : {}),
    ...(s.episode ? { episode: sanitizeEpisodeOutput(s.episode) } : {}),
  } as T;
}
