import { sanitizeEpisodeOutput } from "./text.js";

export function formatEpisodeWithMediaFlags(episode: any) {
  if (!episode) return episode;

  const mediaSources = episode.mediaSources || [];
  const audioAvailable = mediaSources.some((s: any) => s.type === "AUDIO");
  const videoAvailable = mediaSources.some((s: any) => s.type === "VIDEO");

  const primaryAudioSource =
    mediaSources.find((s: any) => s.isPrimaryAudio) ||
    mediaSources.find((s: any) => s.type === "AUDIO") ||
    null;

  const primaryVideoSource =
    mediaSources.find((s: any) => s.isPrimaryVideo) ||
    mediaSources.find((s: any) => s.type === "VIDEO") ||
    null;

  const defaultMode = audioAvailable ? "AUDIO" : "VIDEO";

  // Extraction de la pochette vidéo
  let videoCover: string | null = null;
  if (primaryVideoSource) {
    if (primaryVideoSource.provider === "YOUTUBE" && primaryVideoSource.externalId) {
      videoCover = `https://i1.ytimg.com/vi/${primaryVideoSource.externalId}/hqdefault.jpg`;
    } else if (primaryVideoSource.mediaAsset?.thumbnailUrl) {
      videoCover = primaryVideoSource.mediaAsset.thumbnailUrl;
    }
  }
  if (!videoCover && (episode.creationSource === "EXTERNAL_IMPORT" || !audioAvailable)) {
    videoCover = episode.cover || null;
  }

  // Extraction de la pochette audio
  const audioCover: string | null =
    episode.audioCover ||
    (episode.creationSource === "RSS_IMPORT" || episode.creationSource === "CREATOR" ? episode.cover : null) ||
    episode.podcast?.cover ||
    null;

  // Règle de dominance Bko :
  // Quand il y a vidéo ET audio, la pochette de l'audio est dominante, sinon celle de la vidéo le cas échéant.
  let dominantCover: string | null = episode.cover || null;
  let dominantCoverType: "AUDIO" | "VIDEO" = "AUDIO";

  if (audioAvailable && videoAvailable) {
    if (audioCover) {
      dominantCover = audioCover;
      dominantCoverType = "AUDIO";
    } else if (videoCover) {
      dominantCover = videoCover;
      dominantCoverType = "VIDEO";
    } else {
      dominantCover = episode.cover || episode.podcast?.cover || null;
    }
  } else if (audioAvailable) {
    dominantCover = audioCover || episode.cover || episode.podcast?.cover || null;
    dominantCoverType = "AUDIO";
  } else if (videoAvailable) {
    dominantCover = videoCover || episode.cover || episode.podcast?.cover || null;
    dominantCoverType = "VIDEO";
  } else {
    dominantCover = episode.cover || episode.podcast?.cover || null;
  }

  // Épisode unifié : audio (RSS) + vidéo (YouTube) sur la même fiche.
  const ytSource = mediaSources.find((s: any) => s.provider === "YOUTUBE" && s.externalId) || null;
  const youtubeVideoId: string | null = episode.youtubeVideoId || ytSource?.externalId || null;
  const videoUrl: string | null =
    episode.videoUrl ||
    ytSource?.externalUrl ||
    (youtubeVideoId ? `https://www.youtube.com/watch?v=${youtubeVideoId}` : null) ||
    (primaryVideoSource && primaryVideoSource.provider !== "YOUTUBE" ? primaryVideoSource.externalUrl || null : null);
  const audioUrl: string | null = primaryAudioSource?.externalUrl || null;
  const episodeSources: Array<"rss" | "youtube"> = [];
  if (audioAvailable || (!ytSource && mediaSources.length > 0)) episodeSources.push("rss");
  if (ytSource) episodeSources.push("youtube");

  return sanitizeEpisodeOutput({
    ...episode,
    audioUrl,
    youtubeVideoId,
    videoUrl,
    hasAudio: audioAvailable,
    hasVideo: videoAvailable,
    sources: episodeSources,
    cover: dominantCover,
    effectiveCover: dominantCover,
    audioCover,
    videoCover,
    dominantCoverType,
    audioAvailable,
    videoAvailable,
    defaultMode,
    primaryAudioSource,
    primaryVideoSource,
  });
}

export function redactPremiumEpisodeMedia(episode: any, hasAccess: boolean) {
  if (!episode) return episode;
  const isLocked = Boolean(episode.isPremium || episode.podcast?.isPremium) && !hasAccess;
  if (!isLocked) return episode;

  const redactedSources = (episode.mediaSources || []).map((s: any) => ({
    ...s,
    externalUrl: null,
    embedUrl: null,
    externalId: null,
    mediaAssetId: null,
  }));

  return {
    ...episode,
    isLocked: true,
    audioUrl: null,
    videoUrl: null,
    youtubeVideoId: null,
    mediaSources: redactedSources,
    primaryAudioSource: null,
    primaryVideoSource: null,
    transcripts: [],
  };
}
