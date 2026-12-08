export interface MatchableYouTubeVideo {
  videoId?: string;
  title: string;
  publishedAt?: Date | string | null;
  durationSeconds?: number | null;
}

export interface MatchableAudioEpisode {
  id: string;
  title: string;
  publishedAt?: Date | string | null;
  durationSeconds?: number | null;
  episodeNumber?: number | null;
  seasonNumber?: number | null;
  episodeType?: string | null;
  cover?: string | null;
}

export interface EpisodeMarker {
  season: number | null;
  episode: number | null;
}

export type MatchReason =
  | "SEASON_EPISODE_MATCH"
  | "EPISODE_NUMBER_MATCH"
  | "TITLE_AND_DATE_MATCH"
  | "TITLE_SIMILARITY_MATCH"
  | "SEASON_MISMATCH"
  | "EPISODE_MISMATCH"
  | "TRAILER_MISMATCH"
  | "NO_MATCH";

export interface EpisodeMatchScore {
  score: number;
  reason: MatchReason;
  breakdown: {
    videoMarker: EpisodeMarker;
    episodeMarker: EpisodeMarker;
    titleSimilarity: number;
    dateDiffDays: number | null;
    durationDiffRatio: number | null;
  };
}

export interface EpisodeMatchResult<T extends MatchableAudioEpisode = MatchableAudioEpisode> {
  episode: T;
  score: number;
  reason: MatchReason;
  confidence: "HIGH" | "MEDIUM";
  breakdown: EpisodeMatchScore["breakdown"];
}

export const MATCH_SCORE_THRESHOLD = 70;
export const AMBIGUITY_MARGIN = 8;

const STOP_WORDS = new Set([
  // Français
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "l", "et", "ou", "en",
  "au", "aux", "avec", "sans", "sur", "sous", "pour", "par", "dans", "vers",
  "chez", "est", "sont", "qui", "que", "quoi", "dont", "ce", "cet", "cette",
  "ces", "mon", "ton", "son", "nos", "vos", "leur", "leurs", "nous", "vous",
  "ils", "elles", "mais", "plus", "tout", "tous", "toute", "toutes",
  // Anglais
  "the", "a", "an", "of", "with", "in", "on", "at", "to", "for", "from", "by",
  "and", "or", "is", "are", "how", "what", "why", "this", "that", "your", "our",
  // Mots génériques podcast / vidéo
  "podcast", "podcasts", "emission", "emissions", "episode", "episodes",
  "saison", "season", "video", "audio", "officiel", "officielle", "official",
  "complet", "complete", "full", "integrale", "integral", "hd", "4k", "ft", "feat",
  "featuring", "invite", "invitee", "guest", "interview", "talk", "show",
]);

const TRAILER_CLIP_REGEX =
  /\b(teaser|trailer|bande[\s-]*annonce|extrait|extraits|clip|clips|avant[\s-]*premiere|best[\s-]*of|preview|snippet|short|shorts)\b/i;

function stripAccents(text: string): string {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isLikelyYear(num: number): boolean {
  return num >= 1990 && num <= 2099;
}

function parsePositiveInt(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === "number" ? raw : parseInt(String(raw), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toDate(value?: Date | string | null): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }

  return prev[b.length];
}

function tokensMatchFuzzy(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5) return false;
  if (Math.abs(a.length - b.length) <= 2 && (a.startsWith(b) || b.startsWith(a))) {
    return true;
  }
  return levenshtein(a, b) <= 1;
}

export class YouTubeEpisodeMatcherService {
  /**
   * Extrait le numéro de saison et/ou d'épisode depuis un titre et des métadonnées optionnelles.
   * Reconnaît notamment : S01E01, S1 E3, S01-EP03, Saison 1 Épisode 3, EP 03, Épisode 12, #3, N° 5, 03 - ...
   */
  static extractEpisodeMarker(
    title: string,
    metadata?: { seasonNumber?: number | null; episodeNumber?: number | null }
  ): EpisodeMarker {
    const clean = stripAccents(title);
    let season: number | null = null;
    let episode: number | null = null;

    // 1. Formats combinés S01E03, S1 E3, S01-EP03, S2.E10
    const seMatch = clean.match(/\bS\s*0*(\d{1,2})\s*[-_.\s]*E(?:P(?:ISODE)?)?\s*0*(\d{1,4})\b/i);
    if (seMatch) {
      season = parsePositiveInt(seMatch[1]);
      episode = parsePositiveInt(seMatch[2]);
    }

    // 2. Saison 1 - Épisode 3 / Season 2, Ep 5 / Saison 1 #3
    if (episode === null) {
      const saisonEpMatch = clean.match(
        /\b(?:saison|season)\s*0*(\d{1,2})\s*(?:[-–—,:|/\s]+)?(?:(?:ep(?:isode)?\.?|n°|no\.?|#)\s*0*(\d{1,4}))\b/i
      );
      if (saisonEpMatch) {
        season = parsePositiveInt(saisonEpMatch[1]);
        episode = parsePositiveInt(saisonEpMatch[2]);
      }
    }

    // 3. Saison seule (si présente ailleurs dans le titre)
    if (season === null) {
      const sOnly = clean.match(/\b(?:saison|season)\s*0*(\d{1,2})\b/i);
      if (sOnly) {
        season = parsePositiveInt(sOnly[1]);
      }
    }

    // 4. Épisode seul : EP 03, Ep. 3, EP03, Épisode 12, Episode #4
    if (episode === null) {
      const epMatch = clean.match(
        /(?:^|[\s([\-–—|:,/])(?:ep(?:isode)?\.?)\s*#?0*(\d{1,4})\b/i
      );
      if (epMatch) {
        const candidate = parsePositiveInt(epMatch[1]);
        if (candidate !== null && !isLikelyYear(candidate)) {
          episode = candidate;
        }
      }
    }

    // 5. Marqueurs #3, #03, N° 3, No. 05 (en ignorant les années comme #2025)
    if (episode === null) {
      const hashMatch = clean.match(/(?:^|[\s([\-–—|:,/])(?:#|n°|no\.?)\s*0*(\d{1,4})\b/i);
      if (hashMatch) {
        const candidate = parsePositiveInt(hashMatch[1]);
        if (candidate !== null && !isLikelyYear(candidate)) {
          episode = candidate;
        }
      }
    }

    // 6. Préfixe numérique en début de titre : "03 - Aichatoun..." (sans confondre avec une date 03/02/2025 ou une année)
    if (episode === null) {
      const leadingMatch = clean.match(/^\s*0*(\d{1,3})\s*(?:[-–—|:]|\.\s)\s*([a-zA-Z])/);
      if (leadingMatch) {
        const candidate = parsePositiveInt(leadingMatch[1]);
        if (candidate !== null && !isLikelyYear(candidate)) {
          episode = candidate;
        }
      }
    }

    // 7. Compléter depuis les métadonnées structurées (RSS / BDD) si absent du titre
    if (season === null) {
      season = parsePositiveInt(metadata?.seasonNumber);
    }
    if (episode === null) {
      episode = parsePositiveInt(metadata?.episodeNumber);
    }

    return { season, episode };
  }

  /**
   * Détecte si le titre correspond à un teaser, extrait, clip ou bande-annonce.
   */
  static isTrailerOrClipTitle(title: string): boolean {
    return TRAILER_CLIP_REGEX.test(stripAccents(title));
  }

  /**
   * Normalise un titre en retirant accents, nom de l'émission, marqueurs S/E, ponctuation et mots vides.
   */
  static normalizeTitleForMatch(
    title: string,
    podcastName?: string | null
  ): { normalized: string; tokens: string[] } {
    let text = stripAccents(title).toLowerCase();

    // Retirer les hashtags génériques
    text = text.replace(/#(shorts?|podcast|podcasts|video|audio|youtube)\b/gi, " ");

    // Retirer le nom de l'émission s'il est répété dans le titre YouTube (ex. "| Bamako Business Podcast")
    if (podcastName) {
      const normPodcast = stripAccents(podcastName)
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();

      const podcastVariants = [normPodcast];
      const withoutPodcastWord = normPodcast.replace(/\bpodcasts?\b/g, "").replace(/\s+/g, " ").trim();
      if (withoutPodcastWord.length >= 8 && withoutPodcastWord.includes(" ")) {
        podcastVariants.push(withoutPodcastWord);
      }

      // On travaille sur un texte à ponctuation neutralisée pour supprimer proprement les variantes
      text = text.replace(/[^a-z0-9#°.\-\s]+/g, " ");
      for (const variant of podcastVariants) {
        if (variant.length >= 5) {
          const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
          text = text.replace(new RegExp(`\\b${escaped}\\b`, "gi"), " ");
        }
      }
    }

    // Retirer les marqueurs saison / épisode pour comparer le cœur éditorial (invité, sujet)
    text = text
      .replace(/\bs\s*0*\d{1,2}\s*[-_.\s]*e(?:p(?:isode)?)?\s*0*\d{1,4}\b/gi, " ")
      .replace(/\b(?:saison|season)\s*0*\d{1,2}\b/gi, " ")
      .replace(/(?:^|[\s([\-–—|:,/])(?:ep(?:isode)?\.?)\s*#?0*\d{1,4}\b/gi, " ")
      .replace(/(?:^|[\s([\-–—|:,/])(?:#|n°|no\.?)\s*0*\d{1,4}\b/gi, " ")
      .replace(/^\s*0*\d{1,3}\s*(?:[-–—|:]|\.\s)/, " ");

    // Nettoyage ponctuation -> tokens
    const cleaned = text.replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
    const rawTokens = cleaned ? cleaned.split(" ") : [];

    const seen = new Set<string>();
    const tokens: string[] = [];
    for (const token of rawTokens) {
      if (token.length < 2) continue;
      if (STOP_WORDS.has(token)) continue;
      if (/^\d+$/.test(token) && token.length <= 2) continue;
      if (!seen.has(token)) {
        seen.add(token);
        tokens.push(token);
      }
    }

    return {
      normalized: tokens.join(" "),
      tokens,
    };
  }

  /**
   * Calcule une similarité de titre dans [0, 1] robuste aux titres YouTube plus longs que les titres RSS.
   */
  static computeTitleSimilarity(
    tokensA: string[],
    tokensB: string[],
    normalizedA = "",
    normalizedB = ""
  ): number {
    if (normalizedA && normalizedA === normalizedB && normalizedA.length >= 4) {
      return 1;
    }
    if (tokensA.length === 0 || tokensB.length === 0) {
      return 0;
    }

    const usedB = new Set<number>();
    let matched = 0;

    for (const a of tokensA) {
      // Préférer un match exact avant le flou
      let idx = tokensB.findIndex((b, i) => !usedB.has(i) && b === a);
      if (idx === -1) {
        idx = tokensB.findIndex((b, i) => !usedB.has(i) && tokensMatchFuzzy(a, b));
      }
      if (idx !== -1) {
        usedB.add(idx);
        matched++;
      }
    }

    if (matched === 0) return 0;

    const minLen = Math.min(tokensA.length, tokensB.length);
    const dice = (2 * matched) / (tokensA.length + tokensB.length);
    const containment = matched / minLen;

    if (minLen >= 2) {
      return Number(Math.min(1, Math.max(dice, containment * 0.88)).toFixed(4));
    }

    // Un seul token significatif dans l'un des titres : on reste prudent pour éviter les faux positifs
    const singleToken = tokensA.length === 1 ? tokensA[0] : tokensB[0];
    if (singleToken.length >= 5) {
      return Number(Math.min(1, Math.max(dice * 0.85, 0.58)).toFixed(4));
    }
    return Number((dice * 0.6).toFixed(4));
  }

  /**
   * Évalue la correspondance entre une vidéo YouTube et un épisode audio existant (score 0..100).
   */
  static scoreVideoAgainstEpisode(
    video: MatchableYouTubeVideo,
    episode: MatchableAudioEpisode,
    podcastName?: string | null
  ): EpisodeMatchScore {
    const videoMarker = this.extractEpisodeMarker(video.title);
    const episodeMarker = this.extractEpisodeMarker(episode.title, {
      seasonNumber: episode.seasonNumber,
      episodeNumber: episode.episodeNumber,
    });

    const videoDate = toDate(video.publishedAt);
    const episodeDate = toDate(episode.publishedAt);
    const dateDiffDays =
      videoDate && episodeDate
        ? Number((Math.abs(videoDate.getTime() - episodeDate.getTime()) / 86_400_000).toFixed(2))
        : null;

    const vDur = video.durationSeconds && video.durationSeconds > 0 ? video.durationSeconds : null;
    const eDur = episode.durationSeconds && episode.durationSeconds > 0 ? episode.durationSeconds : null;
    const durationDiffRatio =
      vDur && eDur ? Number((Math.abs(vDur - eDur) / Math.max(vDur, eDur)).toFixed(3)) : null;

    const vNorm = this.normalizeTitleForMatch(video.title, podcastName);
    const eNorm = this.normalizeTitleForMatch(episode.title, podcastName);
    const titleSimilarity = this.computeTitleSimilarity(
      vNorm.tokens,
      eNorm.tokens,
      vNorm.normalized,
      eNorm.normalized
    );

    const breakdown: EpisodeMatchScore["breakdown"] = {
      videoMarker,
      episodeMarker,
      titleSimilarity,
      dateDiffDays,
      durationDiffRatio,
    };

    // Garde-fou 1 : Ne pas fusionner un extrait / teaser avec un épisode complet (et inversement)
    const videoIsClip = this.isTrailerOrClipTitle(video.title);
    const episodeIsClip =
      this.isTrailerOrClipTitle(episode.title) || episode.episodeType === "TRAILER";
    if (videoIsClip !== episodeIsClip) {
      return { score: 0, reason: "TRAILER_MISMATCH", breakdown };
    }

    // Garde-fou 2 : Conflit explicite de saison (ex. S01E01 vs S02E01)
    if (
      videoMarker.season !== null &&
      episodeMarker.season !== null &&
      videoMarker.season !== episodeMarker.season
    ) {
      return { score: 0, reason: "SEASON_MISMATCH", breakdown };
    }

    // Garde-fou 3 : Conflit explicite de numéro d'épisode (ex. EP 03 vs EP 04)
    if (
      videoMarker.episode !== null &&
      episodeMarker.episode !== null &&
      videoMarker.episode !== episodeMarker.episode
    ) {
      return { score: 0, reason: "EPISODE_MISMATCH", breakdown };
    }

    // Bonus / malus de durée (quand les deux durées sont connues)
    let durationDelta = 0;
    if (vDur && eDur && durationDiffRatio !== null) {
      if (durationDiffRatio <= 0.15) {
        durationDelta = 8;
      } else if (durationDiffRatio >= 0.75 && Math.abs(vDur - eDur) >= 600) {
        durationDelta = -20;
      }
    }

    const bothHaveContentTokens = vNorm.tokens.length >= 2 && eNorm.tokens.length >= 2;
    const eitherEmptyContentTokens = vNorm.tokens.length === 0 || eNorm.tokens.length === 0;

    // Tier 1 : Saison + Épisode identiques (ex. S01E03 == S01E03)
    if (
      videoMarker.season !== null &&
      episodeMarker.season !== null &&
      videoMarker.season === episodeMarker.season &&
      videoMarker.episode !== null &&
      episodeMarker.episode !== null &&
      videoMarker.episode === episodeMarker.episode
    ) {
      let score = 80;
      if (bothHaveContentTokens && titleSimilarity === 0) {
        score -= 25;
      } else {
        score += Math.round(titleSimilarity * 20);
      }
      if (dateDiffDays !== null) {
        if (dateDiffDays <= 3) score += 10;
        else if (dateDiffDays <= 7) score += 7;
        else if (dateDiffDays <= 14) score += 4;
        else if (dateDiffDays <= 30) score += 2;
      }
      score += durationDelta;
      return {
        score: Math.max(0, Math.min(100, score)),
        reason: "SEASON_EPISODE_MATCH",
        breakdown,
      };
    }

    // Tier 2 : Numéro d'épisode identique sans conflit de saison (ex. EP 03 / #3 ↔ S01E03)
    if (
      videoMarker.episode !== null &&
      episodeMarker.episode !== null &&
      videoMarker.episode === episodeMarker.episode
    ) {
      let score = 68;
      if (bothHaveContentTokens && titleSimilarity === 0) {
        score -= 28;
      } else if (eitherEmptyContentTokens) {
        score += 8;
      } else {
        score += Math.round(titleSimilarity * 28);
      }

      if (dateDiffDays !== null) {
        if (dateDiffDays <= 3) score += 14;
        else if (dateDiffDays <= 7) score += 10;
        else if (dateDiffDays <= 14) score += 6;
        else if (dateDiffDays <= 30) score += 3;
      }
      score += durationDelta;
      return {
        score: Math.max(0, Math.min(100, score)),
        reason: "EPISODE_NUMBER_MATCH",
        breakdown,
      };
    }

    // Tier 3 : Pas de numéro d'épisode commun → similarité du titre + proximité de date
    if (titleSimilarity < 0.55) {
      return {
        score: Math.max(0, Math.round(titleSimilarity * 60)),
        reason: "NO_MATCH",
        breakdown,
      };
    }

    let score = Math.round(titleSimilarity * 82);
    let dateBonus = 0;
    if (dateDiffDays !== null) {
      if (dateDiffDays <= 2) dateBonus = 20;
      else if (dateDiffDays <= 7) dateBonus = 14;
      else if (dateDiffDays <= 14) dateBonus = 10;
      else if (dateDiffDays <= 30) dateBonus = 5;
    }
    score += dateBonus + durationDelta;

    const clamped = Math.max(0, Math.min(100, score));
    return {
      score: clamped,
      reason:
        clamped >= MATCH_SCORE_THRESHOLD
          ? dateBonus >= 10
            ? "TITLE_AND_DATE_MATCH"
            : "TITLE_SIMILARITY_MATCH"
          : "NO_MATCH",
      breakdown,
    };
  }

  /**
   * Sélectionne le meilleur épisode audio candidat pour une vidéo YouTube.
   * Retourne null si aucun candidat n'atteint le seuil ou si deux candidats sont ambigus.
   */
  static findBestMatchingAudioEpisode<T extends MatchableAudioEpisode>(
    video: MatchableYouTubeVideo,
    candidates: T[],
    podcastName?: string | null
  ): EpisodeMatchResult<T> | null {
    if (!candidates.length) return null;

    const scored = candidates
      .map((episode) => ({
        episode,
        result: this.scoreVideoAgainstEpisode(video, episode, podcastName),
      }))
      .sort((a, b) => {
        if (b.result.score !== a.result.score) return b.result.score - a.result.score;
        const da = a.result.breakdown.dateDiffDays ?? Number.POSITIVE_INFINITY;
        const db = b.result.breakdown.dateDiffDays ?? Number.POSITIVE_INFINITY;
        return da - db;
      });

    const best = scored[0];
    if (!best || best.result.score < MATCH_SCORE_THRESHOLD) {
      return null;
    }

    const second = scored[1];
    if (
      second &&
      second.result.score >= MATCH_SCORE_THRESHOLD &&
      best.result.score - second.result.score < AMBIGUITY_MARGIN
    ) {
      return null;
    }

    return {
      episode: best.episode,
      score: best.result.score,
      reason: best.result.reason,
      confidence: best.result.score >= 88 ? "HIGH" : "MEDIUM",
      breakdown: best.result.breakdown,
    };
  }
}
