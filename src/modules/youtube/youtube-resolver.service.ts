import { SsrfProtectionService } from "../../services/ssrf-protection.service.js";

export interface ResolvedYouTubeChannel {
  channelId: string;
  title: string;
  description: string;
  thumbnailUrl?: string;
  customUrl?: string;
  uploadsPlaylistId: string;
  playlistId?: string;
  feedUrl: string;
}

const PLAYLIST_ID_REGEX = /^(PL|UU|OLAK5uy_|RDCLAK5uy_)[a-zA-Z0-9_-]{10,}$/;
const EXPLICIT_PLAYLIST_PARAM_REGEX = /^(PL|OLAK5uy_)[a-zA-Z0-9_-]{10,}$/;

export class YouTubeResolverService {
  private static safeDecodeSegment(segment: string): string {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  }

  /**
   * Encode proprement un handle YouTube (@...) contenant des accents ou caractères Unicode
   * sans jamais double-encoder un handle déjà pourcent-encodé (%C3%A9).
   */
  static encodeHandle(rawHandle: string): string {
    const decoded = this.safeDecodeSegment(String(rawHandle || "").trim());
    const body = decoded.startsWith("@") ? decoded.slice(1) : decoded;
    return `@${encodeURIComponent(body)}`;
  }

  /**
   * Encode proprement le chemin d'une URL YouTube (ex. handles ou /c/ avec accents)
   * sans double-encoder les segments déjà encodés.
   */
  static normalizeYouTubeUrl(rawUrl: string): string {
    const parsed = new URL(rawUrl);
    const encodedPath = parsed.pathname
      .split("/")
      .map((segment) => {
        if (!segment) return "";
        const decoded = this.safeDecodeSegment(segment);
        if (decoded.startsWith("@")) {
          return `@${encodeURIComponent(decoded.slice(1))}`;
        }
        return encodeURIComponent(decoded);
      })
      .join("/");
    parsed.pathname = encodedPath || "/";
    return parsed.href;
  }

  /**
   * Extrait et résout un identifiant de chaîne ou de playlist YouTube (ou une URL).
   * Gère :
   * - Identifiant direct : UCxxxxxxxxxxxxxxxxxxxx
   * - Playlist directe ou URL : PL... / https://www.youtube.com/playlist?list=PL...
   * - URL avec ID : https://www.youtube.com/channel/UCxxxxxxxxxxxxxxxxxxxx
   * - Handle : https://www.youtube.com/@MonHandle ou @MonHandle
   * - URL personnalisée : https://www.youtube.com/c/MonNom ou https://www.youtube.com/user/MonUser
   * Rejette explicitement les URLs de vidéos simples (sans playlist explicite) avec un message clair.
   */
  static parseInput(rawInput: string): { type: "CHANNEL_ID" | "HANDLE" | "CHANNEL_URL" | "CUSTOM_URL" | "PLAYLIST_ID"; value: string } {
    const input = String(rawInput || "").trim();
    if (!input) {
      throw new Error("URL_OR_ID_REQUIRED: Veuillez saisir une URL de chaîne, de playlist ou un identifiant YouTube.");
    }

    // 0. Identifiant direct de playlist (PL..., UU..., OLAK5uy_...)
    if (PLAYLIST_ID_REGEX.test(input)) {
      return { type: "PLAYLIST_ID", value: input };
    }

    // Détection d'URL de vidéo isolée (watch sans playlist explicite, shorts, live, embed, youtu.be)
    const hasExplicitPlaylistParam = /[?&]list=(PL|OLAK5uy_)[a-zA-Z0-9_-]{10,}/i.test(input);
    if (
      !hasExplicitPlaylistParam &&
      /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube(-nocookie)?\.com\/(watch(\?|\/|$)|shorts\/|live\/|embed\/|v\/)|youtu\.be\/)/i.test(input)
    ) {
      throw new Error(
        "VIDEO_URL_NOT_CHANNEL: Ceci est l'adresse d'une vidéo YouTube, pas d'une chaîne ou d'une playlist. Veuillez entrer l'URL de la chaîne (ex: https://www.youtube.com/@nomDeChaine), d'une playlist (?list=PL...) ou son identifiant (UC...)."
      );
    }

    // 1. Identifiant direct UC... (24 caractères)
    if (/^UC[a-zA-Z0-9_-]{22}$/.test(input)) {
      return { type: "CHANNEL_ID", value: input };
    }

    // 2. Handle direct (@...) — supporte les caractères Unicode / accents (ex. @Autourduthéml)
    if (/^@[^\s/?#]+$/.test(input)) {
      const decoded = this.safeDecodeSegment(input);
      if (decoded.length > 1) {
        return { type: "HANDLE", value: decoded };
      }
    }

    // 3. URL YouTube
    try {
      const url = new URL(input.startsWith("http") ? input : `https://${input}`);
      const hostname = url.hostname.toLowerCase();
      if (!["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be"].includes(hostname)) {
        throw new Error("NOT_YOUTUBE_URL: Cette adresse ne provient pas de YouTube.");
      }

      const pathname = url.pathname;
      const listParam = url.searchParams.get("list")?.trim() || "";

      // /playlist?list=PL...
      if (pathname === "/playlist" || pathname.startsWith("/playlist/")) {
        if (listParam && /^[a-zA-Z0-9_-]{10,64}$/.test(listParam)) {
          return { type: "PLAYLIST_ID", value: listParam };
        }
        throw new Error("INVALID_YOUTUBE_PLAYLIST: Identifiant de playlist YouTube manquant ou invalide.");
      }

      // /watch?v=...&list=PL... (lien copié depuis une playlist)
      if (
        (pathname === "/watch" || pathname.startsWith("/watch/")) &&
        listParam &&
        EXPLICIT_PLAYLIST_PARAM_REGEX.test(listParam)
      ) {
        return { type: "PLAYLIST_ID", value: listParam };
      }

      if (
        hostname === "youtu.be" ||
        hostname === "www.youtu.be" ||
        pathname === "/watch" ||
        pathname.startsWith("/watch/") ||
        pathname.startsWith("/shorts/") ||
        pathname.startsWith("/live/") ||
        pathname.startsWith("/embed/") ||
        pathname.startsWith("/v/") ||
        url.searchParams.has("v")
      ) {
        throw new Error(
          "VIDEO_URL_NOT_CHANNEL: Ceci est l'adresse d'une vidéo YouTube, pas d'une chaîne ou d'une playlist. Veuillez entrer l'URL de la chaîne (ex: https://www.youtube.com/@nomDeChaine), d'une playlist (?list=PL...) ou son identifiant (UC...)."
        );
      }

      const segments = pathname.split("/").filter(Boolean);

      // /channel/UC...
      const channelMatch = pathname.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/i);
      if (channelMatch) {
        return { type: "CHANNEL_ID", value: channelMatch[1] };
      }

      // /@handle (supporte accents et handles déjà pourcent-encodés, y compris /@handle/videos)
      if (segments[0]?.startsWith("@")) {
        const decodedHandle = this.safeDecodeSegment(segments[0]);
        if (decodedHandle.length > 1) {
          return { type: "HANDLE", value: decodedHandle };
        }
      }

      // /c/name ou /user/name (avec encodage sûr des accents)
      if ((segments[0] === "c" || segments[0] === "user") && segments[1]) {
        const decodedName = this.safeDecodeSegment(segments[1]);
        return {
          type: "CUSTOM_URL",
          value: `https://www.youtube.com/${segments[0]}/${encodeURIComponent(decodedName)}`,
        };
      }

      // Chemin direct /name qui pourrait être un handle sans @
      if (segments.length === 1) {
        const decodedDirect = this.safeDecodeSegment(segments[0]);
        if (decodedDirect) {
          return { type: "HANDLE", value: `@${decodedDirect}` };
        }
      }
    } catch (e: any) {
      if (
        e.message.startsWith("NOT_YOUTUBE_URL") ||
        e.message.startsWith("VIDEO_URL_NOT_CHANNEL") ||
        e.message.startsWith("INVALID_YOUTUBE_PLAYLIST")
      ) {
        throw e;
      }
      throw new Error("INVALID_YOUTUBE_INPUT: Impossible de reconnaître l'adresse ou l'identifiant YouTube saisi.");
    }

    throw new Error(
      "UNSUPPORTED_YOUTUBE_FORMAT: Format d'adresse non pris en charge. Utilisez https://www.youtube.com/@nom, une playlist (?list=PL...) ou l'identifiant UC..."
    );
  }

  /**
   * Résout une chaîne YouTube de manière fiable et sécurisée avec protection SSRF.
   * Retourne l'identifiant canonique UC..., la playlist d'uploads UU... et le flux Atom.
   */
  static async resolveChannel(rawInput: string): Promise<ResolvedYouTubeChannel> {
    const parsed = this.parseInput(rawInput);

    // Cas spécifique : Playlist YouTube (?list=PL... ou ID direct)
    if (parsed.type === "PLAYLIST_ID") {
      const playlistId = parsed.value;
      const feedUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${playlistId}`;
      const customUrl = `https://www.youtube.com/playlist?list=${playlistId}`;
      let channelId: string | null = playlistId.startsWith("UU") && playlistId.length === 24
        ? `UC${playlistId.slice(2)}`
        : null;
      let title = "Playlist YouTube";
      let description = "";
      let thumbnailUrl: string | undefined;

      try {
        const feedRes = await SsrfProtectionService.safeFetch(feedUrl);
        if (feedRes.status === 200 && feedRes.text) {
          const titleMatch = feedRes.text.match(/<title>([^<]+)<\/title>/i);
          if (titleMatch) title = this.decodeHtml(titleMatch[1]);

          const cidMatch = feedRes.text.match(/<yt:channelId>(UC[a-zA-Z0-9_-]{22})<\/yt:channelId>/i);
          if (cidMatch) channelId = cidMatch[1];

          const thumbMatch = feedRes.text.match(/<media:thumbnail[^>]+url="([^"]+)"/i);
          if (thumbMatch) thumbnailUrl = thumbMatch[1];
        }
      } catch {
        // Fallback page playlist ci-dessous
      }

      if (!channelId) {
        try {
          const res = await SsrfProtectionService.safeFetch(customUrl, {
            "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          });
          const html = res.text;
          const match =
            html.match(/"channelId":"(UC[a-zA-Z0-9_-]{22})"/i) ||
            html.match(/itemprop="identifier" content="(UC[a-zA-Z0-9_-]{22})"/i) ||
            html.match(/href="https:\/\/www\.youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{22})"/i);
          if (match) channelId = match[1];
        } catch {
          // handled below
        }
      }

      if (!channelId) {
        throw new Error(
          "PLAYLIST_NOT_RESOLVED: Impossible de résoudre cette playlist YouTube. Vérifiez qu'elle est publique et réessayez."
        );
      }

      return {
        channelId,
        title,
        description,
        thumbnailUrl,
        customUrl,
        uploadsPlaylistId: playlistId,
        playlistId,
        feedUrl,
      };
    }

    let channelId: string | null = null;
    let customUrl: string | undefined = undefined;

    if (parsed.type === "CHANNEL_ID") {
      channelId = parsed.value;
    } else {
      // Résolution par requête sécurisée sur la page publique YouTube (encodage sûr des accents)
      const targetUrl = parsed.type === "HANDLE"
        ? `https://www.youtube.com/${this.encodeHandle(parsed.value)}`
        : this.normalizeYouTubeUrl(parsed.value);

      customUrl = targetUrl;

      try {
        const res = await SsrfProtectionService.safeFetch(targetUrl, {
          "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        });

        const html = res.text;

        // Extraction de l'identifiant de chaîne dans les métadonnées officielles YouTube
        const match =
          html.match(/itemprop="identifier" content="(UC[a-zA-Z0-9_-]{22})"/i) ||
          html.match(/"channelId":"(UC[a-zA-Z0-9_-]{22})"/i) ||
          html.match(/href="https:\/\/www\.youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{22})"/i) ||
          html.match(/<meta property="og:url" content="https:\/\/www\.youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{22})"/i);

        if (match) {
          channelId = match[1];
        }
      } catch (err: any) {
        throw new Error(
          `YOUTUBE_PAGE_FETCH_FAILED: Impossible d'accéder à la page de la chaîne YouTube (${err?.message || "erreur réseau"}).`
        );
      }
    }

    if (!channelId) {
      throw new Error(
        "CHANNEL_NOT_RESOLVED: Impossible de trouver l'identifiant de cette chaîne YouTube. Vérifiez l'adresse ou essayez avec son identifiant direct UC..."
      );
    }

    // Récupérer le flux officiel Atom pour extraire le titre et la description
    const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
    const uploadsPlaylistId = `UU${channelId.slice(2)}`;

    let title = "Chaîne YouTube";
    let description = "";
    let thumbnailUrl: string | undefined;

    try {
      const feedRes = await SsrfProtectionService.safeFetch(feedUrl);
      if (feedRes.status === 200 && feedRes.text) {
        const titleMatch = feedRes.text.match(/<title>([^<]+)<\/title>/i);
        if (titleMatch) title = this.decodeHtml(titleMatch[1]);

        // Première miniature disponible comme repère visuel
        const thumbMatch = feedRes.text.match(/<media:thumbnail[^>]+url="([^"]+)"/i);
        if (thumbMatch) thumbnailUrl = thumbMatch[1];
      }
    } catch {
      // Le flux peut être temporairement indisponible mais l'identifiant est garanti
    }

    return {
      channelId,
      title,
      description,
      thumbnailUrl,
      customUrl,
      uploadsPlaylistId,
      feedUrl,
    };
  }

  private static decodeHtml(text: string): string {
    return text
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .trim();
  }
}
