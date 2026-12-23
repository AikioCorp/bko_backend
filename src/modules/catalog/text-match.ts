/** Outils de comparaison de textes (titres, noms d'émissions) : tolérants aux accents, casse et ponctuation. */

const NOISE = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "l", "et", "the", "a", "an", "of",
  "podcast", "podcasts", "official", "officiel", "officielle", "emission", "show", "video", "audio", "full",
  "episode", "ep", "hd",
]);

export function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** Titre normalisé : minuscules, sans accents ni ponctuation, mots vides retirés. */
export function normalizeTitle(text: string | null | undefined): string {
  return tokenize(text).join(" ");
}

export function tokenize(text: string | null | undefined): string[] {
  if (!text) return [];
  return stripAccents(String(text).toLowerCase())
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !NOISE.has(t));
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const compact = s.replace(/\s+/g, " ");
  for (let i = 0; i < compact.length - 1; i++) {
    const g = compact.slice(i, i + 2);
    m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
}

/** Similarité de Dice sur bigrammes (0..1) des textes normalisés. */
export function similarity(a: string | null | undefined, b: string | null | undefined): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ba = bigrams(na);
  const bb = bigrams(nb);
  let inter = 0;
  let total = 0;
  for (const v of ba.values()) total += v;
  for (const v of bb.values()) total += v;
  for (const [g, v] of ba) inter += Math.min(v, bb.get(g) || 0);
  return total === 0 ? 0 : (2 * inter) / total;
}

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}
