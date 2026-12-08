import { RssImportError } from "./rss-errors.js";
import { RssUrlError, RssUrlService } from "./rss-url.service.js";

export interface ResolvedRssFeedUrl {
  feedUrl: string;
  resolvedFromApple: boolean;
  applePodcastId?: string;
}

const APPLE_PODCAST_HOSTS = new Set(["podcasts.apple.com", "itunes.apple.com"]);
const APPLE_ID_PATH_REGEX = /\/id(\d+)(?:\/|$)/i;
const NUMERIC_ID_REGEX = /^\d+$/;
const ITUNES_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * Extrait l'identifiant numérique d'une URL Apple Podcasts si celle-ci correspond
 * à un hôte Apple Podcasts (podcasts.apple.com / itunes.apple.com).
 * Retourne `null` si l'URL n'est pas une URL Apple Podcasts.
 * Retourne `""` si c'est une URL Apple Podcasts mais sans identifiant numérique.
 */
export function extractApplePodcastId(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!APPLE_PODCAST_HOSTS.has(host)) {
    return null;
  }

  const pathMatch = APPLE_ID_PATH_REGEX.exec(parsed.pathname);
  if (pathMatch?.[1]) {
    return pathMatch[1];
  }

  const queryId = parsed.searchParams.get("id")?.trim();
  if (queryId && NUMERIC_ID_REGEX.test(queryId)) {
    return queryId;
  }

  return "";
}

/**
 * Résout une URL saisie pour l'import RSS :
 * - Si c'est un lien Apple Podcasts (`podcasts.apple.com/.../id<ID>`), interroge
 *   `https://itunes.apple.com/lookup?id=<ID>&entity=podcast` et retourne le vrai `feedUrl` RSS.
 * - Sinon, normalise directement l'URL via `RssUrlService.normalize`.
 */
export async function resolveRssFeedUrl(
  inputUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<ResolvedRssFeedUrl> {
  if (typeof inputUrl !== "string" || !inputUrl.trim()) {
    throw new RssUrlError("INVALID_RSS_URL");
  }

  const appleId = extractApplePodcastId(inputUrl);

  if (appleId === null) {
    return {
      feedUrl: RssUrlService.normalize(inputUrl),
      resolvedFromApple: false,
    };
  }

  if (!appleId) {
    throw new RssImportError(
      "APPLE_PODCAST_ID_NOT_FOUND",
      "Lien Apple Podcasts invalide : aucun identifiant de podcast (id...) n'a été trouvé dans l'URL.",
      400
    );
  }

  const lookupUrl = `https://itunes.apple.com/lookup?id=${encodeURIComponent(appleId)}&entity=podcast`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ITUNES_LOOKUP_TIMEOUT_MS);

  let data: { resultCount?: number; results?: Array<{ feedUrl?: unknown }> };
  try {
    const response = await fetchImpl(lookupUrl, {
      headers: {
        "User-Agent": "BamakoPodcast-RSSBot/1.0 (+https://bamakopodcast.studio)",
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new RssImportError(
        "APPLE_PODCAST_LOOKUP_FAILED",
        `Impossible de résoudre ce lien Apple Podcasts (réponse Apple HTTP ${response.status}). Réessayez ou collez directement l'URL du flux RSS.`,
        400
      );
    }

    data = (await response.json()) as { resultCount?: number; results?: Array<{ feedUrl?: unknown }> };
  } catch (err: unknown) {
    if (err instanceof RssImportError) throw err;
    throw new RssImportError(
      "APPLE_PODCAST_LOOKUP_FAILED",
      "Impossible de contacter Apple Podcasts pour résoudre ce lien. Réessayez ou collez directement l'URL du flux RSS.",
      400
    );
  } finally {
    clearTimeout(timeoutId);
  }

  const results = Array.isArray(data?.results) ? data.results : [];
  const rawFeedUrl = results.find(
    (entry) => typeof entry?.feedUrl === "string" && entry.feedUrl.trim().length > 0
  )?.feedUrl as string | undefined;

  if (!rawFeedUrl) {
    throw new RssImportError(
      "APPLE_PODCAST_FEED_NOT_FOUND",
      "Aucun flux RSS public n'a été trouvé pour ce podcast Apple (le podcast est peut-être privé ou introuvable). Demandez directement l'URL du flux RSS au créateur.",
      400
    );
  }

  const normalizedFeedUrl = RssUrlService.normalize(rawFeedUrl);
  return {
    feedUrl: normalizedFeedUrl,
    resolvedFromApple: true,
    applePodcastId: appleId,
  };
}
