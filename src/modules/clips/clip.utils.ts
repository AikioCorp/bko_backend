import { cleanDisplayTitle, decodeHtmlEntities } from "../../utils/text.js";
import { formatEpisodeWithMediaFlags } from "../../utils/episode.js";

export type ClipSourceTypeValue = "YOUTUBE_SHORT" | "UPLOADED_VIDEO";
export type ClipStatusValue = "PUBLISHED" | "DRAFT" | "ARCHIVED";

export interface ClipPodcastDTO {
  id: string;
  slug: string;
  name: string;
  cover: string;
}

export interface ClipEpisodeDTO {
  id: string;
  slug: string;
  title: string;
  durationSeconds: number;
  duration: number;
  audioUrl: string | null;
  youtubeVideoId: string | null;
  cover: string | null;
  thumbnail: string | null;
}

export interface ClipDTO {
  id: string;
  title: string;
  description: string | null;
  sourceType: ClipSourceTypeValue;
  youtubeVideoId: string | null;
  videoUrl: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number;
  viewsCount: number;
  likesCount: number;
  commentsCount: number;
  liked: boolean;
  isFeatured: boolean;
  publishedAt: string;
  podcast: ClipPodcastDTO | null;
  episode: ClipEpisodeDTO | null;
  episodeId: string | null;
  matchSource: string | null;
  matchConfidence: number | null;
}

export interface ClipCommentAuthorDTO {
  id: string;
  name: string;
  avatar: string | null;
}

export interface ClipCommentDTO {
  id: string;
  clipId: string;
  parentId: string | null;
  content: string;
  likesCount: number;
  liked: boolean;
  repliesCount: number;
  replies: ClipCommentDTO[];
  canDelete: boolean;
  createdAt: string;
  author: ClipCommentAuthorDTO;
}

export interface ManageClipDTO extends ClipDTO {
  status: ClipStatusValue;
  podcastId: string | null;
  episodeId: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClipOrderable {
  id: string;
  podcastId?: string | null;
  isFeatured?: boolean | null;
  publishedAt?: Date | string | null;
}

function getClipPublishedTime(value: Date | string | null | undefined): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof value === "string" && value.length > 0) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? 0 : ms;
  }
  return 0;
}

function compareClipOrderableDesc(a: ClipOrderable, b: ClipOrderable): number {
  const timeDiff = getClipPublishedTime(b.publishedAt) - getClipPublishedTime(a.publishedAt);
  if (timeDiff !== 0) return timeDiff;
  if (a.id === b.id) return 0;
  return b.id > a.id ? 1 : -1;
}

function interleavePartitionByPodcast<T extends ClipOrderable>(
  items: T[],
  avoidFirstPodcastId?: string | null
): T[] {
  if (items.length <= 1) return [...items];

  const sorted = [...items].sort(compareClipOrderableDesc);
  const groupMap = new Map<string, { key: string; isPodcast: boolean; items: T[]; cursor: number }>();

  for (const item of sorted) {
    const isPodcast = Boolean(item.podcastId);
    const key = isPodcast ? String(item.podcastId) : `__solo__:${item.id}`;
    const existing = groupMap.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      groupMap.set(key, { key, isPodcast, items: [item], cursor: 0 });
    }
  }

  const groups = Array.from(groupMap.values());
  if (groups.length <= 1) return sorted;

  const result: T[] = [];
  let totalRemaining = sorted.length;
  let lastKey: string | null = avoidFirstPodcastId ?? null;
  let rrIndex = 0;

  while (totalRemaining > 0) {
    let chosenIdx = -1;

    // Anti-monopoly guard: si une émission détient plus de la moitié des clips restants,
    // on la place dès que possible (tant qu'elle diffère du clip précédent) afin d'éviter
    // une rafale de clips identiques en fin de liste.
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      const rem = group.items.length - group.cursor;
      if (rem > 0 && group.key !== lastKey && rem * 2 > totalRemaining) {
        chosenIdx = i;
        break;
      }
    }

    if (chosenIdx !== -1) {
      if (chosenIdx === rrIndex) {
        rrIndex = (chosenIdx + 1) % groups.length;
      }
    } else {
      // Round-robin classique dans l'ordre de fraîcheur des émissions
      for (let offset = 0; offset < groups.length; offset++) {
        const idx = (rrIndex + offset) % groups.length;
        const group = groups[idx];
        if (group.cursor < group.items.length && group.key !== lastKey) {
          chosenIdx = idx;
          rrIndex = (idx + 1) % groups.length;
          break;
        }
      }
    }

    // Repli : une seule émission reste disponible dans le lot
    if (chosenIdx === -1) {
      for (let i = 0; i < groups.length; i++) {
        if (groups[i].cursor < groups[i].items.length) {
          chosenIdx = i;
          break;
        }
      }
    }

    const chosen = groups[chosenIdx];
    result.push(chosen.items[chosen.cursor]);
    chosen.cursor += 1;
    totalRemaining -= 1;
    lastKey = chosen.isPodcast ? chosen.key : null;
  }

  return result;
}

/**
 * Ordonne les clips en alternant les émissions (round-robin) :
 * - les clips `isFeatured` restent en tête (eux aussi alternés par émission),
 * - les autres clips sont regroupés par `podcastId` (triés du plus récent au plus ancien),
 *   ordonnés par date du clip le plus récent, puis intercalés sans jamais répéter
 *   la même émission deux fois de suite tant qu'au moins 2 émissions sont disponibles.
 */
export function interleaveClipsByPodcast<T extends ClipOrderable>(clips: T[]): T[] {
  if (clips.length <= 1) return [...clips];

  const featured: T[] = [];
  const regular: T[] = [];
  for (const clip of clips) {
    if (clip.isFeatured) {
      featured.push(clip);
    } else {
      regular.push(clip);
    }
  }

  const orderedFeatured = interleavePartitionByPodcast(featured);
  const lastFeaturedPodcastId =
    orderedFeatured.length > 0 ? (orderedFeatured[orderedFeatured.length - 1].podcastId ?? null) : null;
  const orderedRegular = interleavePartitionByPodcast(regular, lastFeaturedPodcastId);

  return [...orderedFeatured, ...orderedRegular];
}

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
  "www.youtu.be",
]);

/**
 * Extrait un identifiant vidéo YouTube (11 caractères) depuis une URL
 * (`/shorts/`, `youtu.be/`, `watch?v=`, `/embed/`, `/live/`, `/v/`) ou un ID brut.
 */
export function parseYouTubeVideoId(rawInput: string | null | undefined): string | null {
  const input = String(rawInput || "").trim();
  if (!input) return null;

  if (YOUTUBE_ID_REGEX.test(input)) {
    return input;
  }

  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  const segments = parsed.pathname.split("/").filter(Boolean);

  if (host === "youtu.be" || host === "www.youtu.be") {
    const candidate = segments[0] || "";
    return YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
  }

  const vParam = parsed.searchParams.get("v")?.trim() || "";
  if (vParam && YOUTUBE_ID_REGEX.test(vParam)) {
    return vParam;
  }

  if (
    segments.length >= 2 &&
    ["shorts", "embed", "live", "v"].includes(segments[0].toLowerCase()) &&
    YOUTUBE_ID_REGEX.test(segments[1])
  ) {
    return segments[1];
  }

  return null;
}

export function buildYouTubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

/**
 * Détecte si un élément vidéo YouTube correspond à un Short à capturer dans Clips :
 * URL `/shorts/`, durée connue <= 90s, ou tag `#shorts` / `#short` dans le titre ou la description.
 */
export function isYouTubeShortForClip(item: {
  durationSeconds?: number | null;
  enclosureUrl?: string | null;
  canonicalUrl?: string | null;
  title?: string | null;
  description?: string | null;
}): boolean {
  const url = String(item.enclosureUrl || item.canonicalUrl || "");
  if (url.includes("/shorts/")) return true;

  const duration = Number(item.durationSeconds || 0);
  if (duration > 0 && duration <= 90) return true;

  const title = String(item.title || "");
  const description = String(item.description || "");
  if (/#shorts?\b/i.test(title) || /#shorts?\b/i.test(description)) {
    return true;
  }

  return false;
}

function extractEpisodeAudioUrl(episode: any): string | null {
  if (!episode) return null;
  const sources = Array.isArray(episode.mediaSources) ? episode.mediaSources : [];
  const primaryAudio =
    sources.find((s: any) => s.type === "AUDIO" && s.isPrimaryAudio) ||
    sources.find((s: any) => s.type === "AUDIO") ||
    null;
  return primaryAudio?.externalUrl || null;
}

function extractEpisodeYoutubeId(episode: any): string | null {
  if (!episode) return null;
  if (episode.youtubeVideoId) return episode.youtubeVideoId;
  const sources = Array.isArray(episode.mediaSources) ? episode.mediaSources : [];
  const yt = sources.find((s: any) => s.provider === "YOUTUBE" && s.externalId);
  return yt?.externalId || null;
}

export function formatClipDTO(clip: any, liked = false): ClipDTO {
  const youtubeVideoId: string | null = clip.youtubeVideoId ?? null;
  const thumbnailUrl: string | null =
    clip.thumbnailUrl || (youtubeVideoId ? buildYouTubeThumbnailUrl(youtubeVideoId) : null);

  const podcast: ClipPodcastDTO | null = clip.podcast
    ? {
        id: clip.podcast.id,
        slug: clip.podcast.slug,
        name: cleanDisplayTitle(clip.podcast.name),
        cover: clip.podcast.cover || "",
      }
    : null;

  let episode: ClipEpisodeDTO | null = null;
  if (clip.episode) {
    const flagged = formatEpisodeWithMediaFlags(clip.episode);
    episode = {
      id: clip.episode.id,
      slug: clip.episode.slug,
      title: cleanDisplayTitle(clip.episode.title),
      durationSeconds: Number(clip.episode.durationSeconds || 0),
      audioUrl: extractEpisodeAudioUrl(clip.episode),
      youtubeVideoId: extractEpisodeYoutubeId(clip.episode),
      cover: flagged?.cover || clip.episode.cover || podcast?.cover || null,
      duration: Number(clip.episode.durationSeconds || 0),
      thumbnail: flagged?.cover || clip.episode.cover || podcast?.cover || null,
    };
  }

  const publishedAt =
    clip.publishedAt instanceof Date
      ? clip.publishedAt.toISOString()
      : new Date(clip.publishedAt || Date.now()).toISOString();

  return {
    id: clip.id,
    title: cleanDisplayTitle(clip.title || ""),
    description: clip.description != null ? decodeHtmlEntities(String(clip.description)) : null,
    sourceType: clip.sourceType,
    youtubeVideoId,
    videoUrl: clip.videoUrl ?? null,
    thumbnailUrl,
    durationSeconds: Number(clip.durationSeconds || 0),
    viewsCount: Number(clip.viewsCount || 0),
    likesCount: Number(clip.likesCount || 0),
    commentsCount: Number(clip.commentsCount || 0),
    liked: Boolean(liked),
    isFeatured: Boolean(clip.isFeatured),
    publishedAt,
    podcast,
    episode,
    episodeId: clip.episodeId ?? null,
    matchSource: clip.matchSource ?? null,
    matchConfidence: clip.matchConfidence ?? null,
  };
}

export function formatManageClipDTO(clip: any, liked = false): ManageClipDTO {
  const base = formatClipDTO(clip, liked);
  return {
    ...base,
    status: clip.status,
    podcastId: clip.podcastId ?? null,
    createdById: clip.createdById ?? null,
    createdAt:
      clip.createdAt instanceof Date
        ? clip.createdAt.toISOString()
        : new Date(clip.createdAt || Date.now()).toISOString(),
    updatedAt:
      clip.updatedAt instanceof Date
        ? clip.updatedAt.toISOString()
        : new Date(clip.updatedAt || Date.now()).toISOString(),
  };
}

const MODERATOR_ROLES = new Set(["ADMIN", "SUPER_ADMIN", "MODERATOR", "MODERATEUR"]);

export function isClipCommentModerator(roles?: string[] | null): boolean {
  if (!Array.isArray(roles)) return false;
  return roles.some((role) => MODERATOR_ROLES.has(String(role).toUpperCase()));
}

export function formatClipCommentDTO(
  comment: any,
  options?: {
    likedIds?: Set<string>;
    viewer?: { id?: string; roles?: string[] } | null;
  }
): ClipCommentDTO {
  const likedIds = options?.likedIds;
  const viewer = options?.viewer;
  const isMod = isClipCommentModerator(viewer?.roles);
  const canDelete = Boolean(viewer?.id && (comment.userId === viewer.id || isMod));

  const rawReplies = Array.isArray(comment.replies) ? comment.replies : [];
  const replies: ClipCommentDTO[] = rawReplies.map((reply: any) =>
    formatClipCommentDTO(reply, { likedIds, viewer })
  );

  const repliesCount =
    typeof comment._count?.replies === "number" ? comment._count.replies : replies.length;

  const createdAt =
    comment.createdAt instanceof Date
      ? comment.createdAt.toISOString()
      : new Date(comment.createdAt || Date.now()).toISOString();

  const user = comment.user || comment.author || {};
  const authorName =
    String(user.fullName || user.name || user.username || "").trim() || "Utilisateur";

  return {
    id: comment.id,
    clipId: comment.clipId,
    parentId: comment.parentId ?? null,
    content: String(comment.content ?? ""),
    likesCount: Number(comment.likesCount || 0),
    liked: Boolean(likedIds?.has(comment.id)),
    repliesCount,
    replies,
    canDelete,
    createdAt,
    author: {
      id: user.id || comment.userId,
      name: authorName,
      avatar: user.avatar ?? null,
    },
  };
}
