import { normalizeTitle, stripAccents } from "./text-match.js";

/**
 * Planification d'un import (ou d'une correction) par lots, sans accès base :
 * tout est calculé à partir d'un instantané des données existantes, ce qui rend la simulation sûre et testable.
 */

export interface ImportRow {
  line: number;
  name: string;
  rssUrl?: string;
  youtubeUrl?: string;
  country?: string;
  languages?: string;
  category?: string;
  city?: string;
  description?: string;
  cover?: string;
  /** Pour les corrections : identifiant, slug ou nom de l'émission existante. */
  target?: string;
}

export interface Snapshot {
  countries: { id: string; name: string }[];
  languages: { code: string; name: string }[];
  categories: { id: string; slug: string; name: string }[];
  podcasts: { id: string; name: string; slug?: string }[];
  rssUrls: string[]; // URLs de flux déjà en base
  youtubeChannelIds: string[]; // chaînes déjà connectées
  youtubeHandles?: string[];
}

export type RowStatus = "OK" | "DUPLICATE" | "BLOCKED_RFI" | "INVALID";

export interface PlannedRow {
  line: number;
  name: string;
  status: RowStatus;
  reasons: string[];
  resolved?: { countryId: string; primaryLanguage: string; secondaryLanguages: string[]; categoryIds: string[] };
  keys: { feed?: string; youtubeChannelId?: string; youtubeHandle?: string; name: string };
}

const ALIASES: Record<string, string> = {
  panafricain: "XA", panafricaine: "XA", "pan africain": "XA", "pan-africain": "XA", panafrique: "XA", "pan-african": "XA", "pan african": "XA",
  "royaume uni": "UK", "royaume-uni": "UK", gb: "UK", "grande bretagne": "UK",
  "cote d ivoire": "CI", "cote divoire": "CI", "etats unis": "US", "etats-unis": "US", usa: "US",
  peul: "ff", fulfulde: "ff", fula: "ff", fulani: "ff", pulaar: "ff",
  francais: "fr", anglais: "en", english: "en", bambara: "bm", bamanankan: "bm", soninke: "snk", wolof: "wo",
  haoussa: "ha", hausa: "ha", yoruba: "yo", igbo: "ig", twi: "tw", pidgin: "pcm", "pidgin nigerian": "pcm", "pidgin nigerien": "pcm",
};

const key = (s: string) => stripAccents(s.toLowerCase()).replace(/['’]/g, " ").replace(/\s+/g, " ").trim();

export function splitList(value?: string): string[] {
  return (value || "").split(/[;|]/).map((v) => v.trim()).filter(Boolean);
}

export function normalizeFeedUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    const params = [...u.searchParams.entries()].filter(([k]) => !/^utm_|^fbclid$/i.test(k)).sort(([a], [b]) => a.localeCompare(b));
    const qs = params.length ? "?" + params.map(([k, v]) => `${k}=${v}`).join("&") : "";
    return `${host}${path}${qs}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function parseYoutubeRef(raw?: string): { channelId?: string; handle?: string } {
  if (!raw) return {};
  const s = raw.trim();
  const id = s.match(/(UC[\w-]{22})/);
  if (id) return { channelId: id[1] };
  const h = s.match(/@([^/?#\s]+)/);
  if (h) {
    let handle = h[1];
    try { handle = decodeURIComponent(handle); } catch { /* garde tel quel */ }
    return { handle: handle.toLowerCase() };
  }
  return {};
}

/** Blocage RFI : nom, domaine du flux ou de la chaîne. Ne bloque pas un mot qui contient « rfi » au milieu. */
export function isRfi(row: Pick<ImportRow, "name" | "rssUrl" | "youtubeUrl" | "description">): boolean {
  const text = key(`${row.name} ${row.description || ""}`);
  if (/(^|[^a-z0-9])rfi([^a-z0-9]|$)/.test(text)) return true;
  if (text.includes("radio france internationale")) return true;
  for (const url of [row.rssUrl, row.youtubeUrl]) {
    if (!url) continue;
    let host = "";
    let path = "";
    try { const u = new URL(url.trim()); host = u.hostname.toLowerCase(); path = decodeURIComponent(u.pathname).toLowerCase(); } catch { host = url.toLowerCase(); }
    if (host === "rfi.fr" || host.endsWith(".rfi.fr")) return true;
    if (/(^|[^a-z0-9])rfi([^a-z0-9]|$)/.test(path.replace(/_/g, " "))) return true;
  }
  return false;
}

function resolveCountry(input: string | undefined, snap: Snapshot): string | null {
  if (!input?.trim()) return null;
  const k = key(input);
  const byCode = snap.countries.find((c) => c.id.toLowerCase() === k);
  if (byCode) return byCode.id;
  const byName = snap.countries.find((c) => key(c.name) === k);
  if (byName) return byName.id;
  const alias = ALIASES[k];
  return alias && snap.countries.some((c) => c.id === alias) ? alias : null;
}

function resolveLanguage(input: string, snap: Snapshot): string | null {
  const k = key(input);
  const byCode = snap.languages.find((l) => l.code.toLowerCase() === k);
  if (byCode) return byCode.code;
  const byName = snap.languages.find((l) => key(l.name) === k);
  if (byName) return byName.code;
  const alias = ALIASES[k];
  return alias && snap.languages.some((l) => l.code === alias) ? alias : null;
}

function resolveCategory(input: string, snap: Snapshot): string | null {
  const k = key(input);
  const c = snap.categories.find((c) => key(c.slug) === k || key(c.name) === k || key(c.name).startsWith(k + " "));
  return c ? c.id : null;
}

export function planImport(rows: ImportRow[], snap: Snapshot): PlannedRow[] {
  const feeds = new Set(snap.rssUrls.map(normalizeFeedUrl));
  const channels = new Set(snap.youtubeChannelIds);
  const handles = new Set((snap.youtubeHandles || []).map((h) => h.toLowerCase()));
  const names = new Set(snap.podcasts.map((p) => normalizeTitle(p.name)));
  const seen = { feed: new Set<string>(), yt: new Set<string>(), name: new Set<string>() };

  return rows.map((row): PlannedRow => {
    const reasons: string[] = [];
    let status: RowStatus = "OK";
    const yt = parseYoutubeRef(row.youtubeUrl);
    const feed = row.rssUrl ? normalizeFeedUrl(row.rssUrl) : undefined;
    const nameKey = normalizeTitle(row.name);
    const planned: PlannedRow = { line: row.line, name: row.name, status, reasons, keys: { feed, youtubeChannelId: yt.channelId, youtubeHandle: yt.handle, name: nameKey } };

    if (isRfi(row)) {
      planned.status = "BLOCKED_RFI";
      reasons.push("Émission RFI : exclue de la plateforme.");
      return planned;
    }

    const invalid: string[] = [];
    if (!row.name?.trim()) invalid.push("nom manquant");
    if (!row.rssUrl && !row.youtubeUrl) invalid.push("ni flux RSS ni chaîne YouTube");
    if (row.rssUrl && !/^https?:\/\//i.test(row.rssUrl)) invalid.push("URL du flux invalide");
    if (row.youtubeUrl && /(^|[?&/\s])(list=)?(PL|OLAK5uy_|RDCLAK5uy_)[\w-]{10,}/.test(row.youtubeUrl.trim()) && !yt.channelId) invalid.push("playlist YouTube non prise en charge par l'import par lots (elle importerait toute la chaîne) : ajouter cette émission à la main depuis l'admin");
    else if (row.youtubeUrl && !yt.channelId && !yt.handle) invalid.push("chaîne YouTube non reconnue (UC… ou @handle attendu)");

    const countryId = resolveCountry(row.country, snap);
    if (!row.country?.trim()) invalid.push("pays manquant");
    else if (!countryId) invalid.push(`pays inconnu : « ${row.country} » (à ajouter d'abord)`);

    const langs = splitList(row.languages);
    const langCodes: string[] = [];
    if (!langs.length) invalid.push("langue manquante");
    for (const l of langs) {
      const code = resolveLanguage(l, snap);
      if (!code) invalid.push(`langue inconnue : « ${l} »`);
      else if (!langCodes.includes(code)) langCodes.push(code);
    }

    const cats = splitList(row.category);
    const categoryIds: string[] = [];
    if (!cats.length) invalid.push("catégorie manquante");
    for (const c of cats) {
      const id = resolveCategory(c, snap);
      if (!id) invalid.push(`catégorie inconnue : « ${c} »`);
      else if (!categoryIds.includes(id)) categoryIds.push(id);
    }

    if (invalid.length) {
      planned.status = "INVALID";
      reasons.push(...invalid);
      return planned;
    }

    const dup: string[] = [];
    if (feed && feeds.has(feed)) dup.push("flux RSS déjà en base");
    if (feed && seen.feed.has(feed)) dup.push("flux RSS en double dans le fichier");
    if (yt.channelId && channels.has(yt.channelId)) dup.push("chaîne YouTube déjà connectée");
    if (yt.handle && handles.has(yt.handle)) dup.push("chaîne YouTube (handle) déjà connectée");
    if ((yt.channelId && seen.yt.has(yt.channelId)) || (yt.handle && seen.yt.has("@" + yt.handle))) dup.push("chaîne YouTube en double dans le fichier");
    if (nameKey && names.has(nameKey)) dup.push("une émission du même nom existe déjà");
    if (nameKey && seen.name.has(nameKey)) dup.push("même nom en double dans le fichier");

    if (feed) seen.feed.add(feed);
    if (yt.channelId) seen.yt.add(yt.channelId);
    if (yt.handle) seen.yt.add("@" + yt.handle);
    if (nameKey) seen.name.add(nameKey);

    if (dup.length) {
      planned.status = "DUPLICATE";
      reasons.push(...dup);
      return planned;
    }

    planned.resolved = { countryId: countryId!, primaryLanguage: langCodes[0], secondaryLanguages: langCodes.slice(1), categoryIds };
    return planned;
  });
}

/** Correction pays/langue d'émissions existantes : l'ancienne valeur est gardée par l'appelant (journal). */
export interface PlannedFix {
  line: number;
  target: string;
  status: "OK" | "INVALID" | "NOT_FOUND" | "AMBIGUOUS" | "UNCHANGED";
  reasons: string[];
  podcastId?: string;
  countryId?: string;
  primaryLanguage?: string;
  secondaryLanguages?: string[];
}

export function planFixes(rows: ImportRow[], snap: Snapshot): PlannedFix[] {
  return rows.map((row): PlannedFix => {
    const target = (row.target || row.name || "").trim();
    const fix: PlannedFix = { line: row.line, target, status: "OK", reasons: [] };
    const k = normalizeTitle(target);
    const matches = snap.podcasts.filter((p) => p.id === target || p.slug === target || normalizeTitle(p.name) === k);
    if (!target || matches.length === 0) { fix.status = "NOT_FOUND"; fix.reasons.push("émission introuvable"); return fix; }
    if (matches.length > 1) { fix.status = "AMBIGUOUS"; fix.reasons.push(`${matches.length} émissions portent ce nom`); return fix; }
    fix.podcastId = matches[0].id;
    if (!row.country?.trim() && !row.languages?.trim()) { fix.status = "INVALID"; fix.reasons.push("ni pays ni langue à corriger"); return fix; }
    if (row.country?.trim()) {
      const c = resolveCountry(row.country, snap);
      if (!c) { fix.status = "INVALID"; fix.reasons.push(`pays inconnu : « ${row.country} »`); return fix; }
      fix.countryId = c;
    }
    const langs = splitList(row.languages);
    if (langs.length) {
      const codes: string[] = [];
      for (const l of langs) {
        const code = resolveLanguage(l, snap);
        if (!code) { fix.status = "INVALID"; fix.reasons.push(`langue inconnue : « ${l} »`); return fix; }
        if (!codes.includes(code)) codes.push(code);
      }
      fix.primaryLanguage = codes[0];
      fix.secondaryLanguages = codes.slice(1);
    }
    return fix;
  });
}

/** Lecture CSV (en-têtes, guillemets, ; ou , comme séparateur) ou JSON (tableau d'objets). */
export function parseRows(text: string, format: "csv" | "json"): ImportRow[] {
  const alias: Record<string, keyof ImportRow> = {
    name: "name", nom: "name", titre: "name", rss: "rssUrl", rss_url: "rssUrl", rssurl: "rssUrl", flux: "rssUrl", feed: "rssUrl",
    youtube: "youtubeUrl", youtube_url: "youtubeUrl", youtubeurl: "youtubeUrl", chaine: "youtubeUrl", channel: "youtubeUrl",
    country: "country", pays: "country", languages: "languages", language: "languages", langue: "languages", langues: "languages",
    category: "category", categorie: "category", categories: "category", city: "city", ville: "city",
    description: "description", cover: "cover", image: "cover", target: "target", podcast: "target", id: "target", slug: "target",
  };
  const toRow = (obj: Record<string, unknown>, line: number): ImportRow => {
    const row: any = { line };
    for (const [k, v] of Object.entries(obj)) {
      const field = alias[key(k).replace(/\s+/g, "_")];
      if (field && v != null && String(v).trim() !== "") row[field] = Array.isArray(v) ? v.join(";") : String(v).trim();
    }
    row.name = row.name || "";
    return row as ImportRow;
  };
  if (format === "json") {
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error("Le JSON doit être un tableau d'objets.");
    return data.map((o, i) => toRow(o, i + 1));
  }
  const lines = parseCsv(text.replace(/^\uFEFF/, ""));
  if (lines.length < 2) return [];
  const header = lines[0];
  return lines.slice(1).filter((l) => l.some((c) => c.trim())).map((cells, i) => {
    const obj: Record<string, string> = {};
    header.forEach((h, idx) => { obj[h] = cells[idx] ?? ""; });
    return toRow(obj, i + 2);
  });
}

export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : (firstLine.includes("\t") ? "\t" : ",");
  const out: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = ""; out.push(row); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}
