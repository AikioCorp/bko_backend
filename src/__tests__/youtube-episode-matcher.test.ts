import test from "node:test";
import assert from "node:assert/strict";
import {
  YouTubeEpisodeMatcherService,
  MatchableAudioEpisode,
} from "../modules/youtube/youtube-episode-matcher.service.js";
import { YouTubeResolverService } from "../modules/youtube/youtube-resolver.service.js";
import { YouTubeWorkerService } from "../modules/youtube/youtube-worker.service.js";
import { ParsedRssItem } from "../modules/rss/rss-parser.service.js";

test("YouTubeEpisodeMatcherService: extracts season and episode markers across formats", () => {
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("S01E03 – Aichatoun A. TOURE"),
    { season: 1, episode: 3 }
  );
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("s2-ep12 | Financer sa PME"),
    { season: 2, episode: 12 }
  );
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("Saison 1 - Épisode 4 : L'agritech au Mali"),
    { season: 1, episode: 4 }
  );
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("EP 07 - Moussa Traoré"),
    { season: null, episode: 7 }
  );
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("Bamako Business Podcast #3 - Aichatoun Touré"),
    { season: null, episode: 3 }
  );
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("N° 05 : Entreprendre à Bamako"),
    { season: null, episode: 5 }
  );
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("08 - Construire une marque locale"),
    { season: null, episode: 8 }
  );
  // Ignore les années comme #2025
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("Bilan entrepreneurial #2025 au Mali"),
    { season: null, episode: null }
  );
  // Complète depuis les métadonnées BDD/RSS si absent du titre
  assert.deepEqual(
    YouTubeEpisodeMatcherService.extractEpisodeMarker("Aichatoun A. TOURE", {
      seasonNumber: 1,
      episodeNumber: 3,
    }),
    { season: 1, episode: 3 }
  );
});

test("YouTubeEpisodeMatcherService: matches Bamako Business Podcast episodes across S01E03, #3, and title+date", () => {
  const candidates: MatchableAudioEpisode[] = [
    {
      id: "ep-1",
      title: "S01E01 – Ibrahim Sangaré : Bâtir une entreprise industrielle",
      publishedAt: new Date("2025-01-10T10:00:00Z"),
      durationSeconds: 3100,
      seasonNumber: 1,
      episodeNumber: 1,
    },
    {
      id: "ep-2",
      title: "S01E02 – Fatoumata Keïta : E-commerce et logistique à Bamako",
      publishedAt: new Date("2025-01-24T10:00:00Z"),
      durationSeconds: 2800,
      seasonNumber: 1,
      episodeNumber: 2,
    },
    {
      id: "ep-3",
      title: "S01E03 – Aichatoun A. TOURE",
      publishedAt: new Date("2025-02-07T10:00:00Z"),
      durationSeconds: 3420,
      seasonNumber: 1,
      episodeNumber: 3,
    },
  ];

  // 1. Correspondance S01E03 + nom invité + nom du podcast ajouté sur YouTube
  const m1 = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      videoId: "vid11111111",
      title: "S01E03 | Aichatoun A. Touré - Entreprendre au Mali | Bamako Business Podcast",
      publishedAt: new Date("2025-02-08T15:00:00Z"),
      durationSeconds: 3450,
    },
    candidates,
    "Bamako Business Podcast"
  );
  assert.ok(m1);
  assert.equal(m1.episode.id, "ep-3");
  assert.equal(m1.reason, "SEASON_EPISODE_MATCH");
  assert.ok(m1.score >= 90);

  // 2. Correspondance #3 sans mention de saison
  const m2 = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      videoId: "vid22222222",
      title: "Aichatoun A. Touré : Réussir dans le business | Bamako Business Podcast #3",
      publishedAt: new Date("2025-02-09T12:00:00Z"),
    },
    candidates,
    "Bamako Business Podcast"
  );
  assert.ok(m2);
  assert.equal(m2.episode.id, "ep-3");
  assert.equal(m2.reason, "EPISODE_NUMBER_MATCH");

  // 3. Correspondance sans aucun numéro d'épisode sur YouTube (nom de l'invité + date proche)
  const m3 = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      videoId: "vid33333333",
      title: "Aichatoun A. Touré raconte son parcours entrepreneurial | Bamako Business Podcast",
      publishedAt: new Date("2025-02-08T09:00:00Z"),
    },
    candidates,
    "Bamako Business Podcast"
  );
  assert.ok(m3);
  assert.equal(m3.episode.id, "ep-3");
  assert.equal(m3.reason, "TITLE_AND_DATE_MATCH");
});

test("YouTubeEpisodeMatcherService: enforces conflict guards (season, episode, trailer, unrelated guest, ambiguity)", () => {
  const candidates: MatchableAudioEpisode[] = [
    {
      id: "ep-s1e1",
      title: "S01E01 – Ibrahim Sangaré",
      publishedAt: new Date("2025-01-10T10:00:00Z"),
      durationSeconds: 3200,
      seasonNumber: 1,
      episodeNumber: 1,
      episodeType: "FULL",
    },
    {
      id: "ep-s1e3",
      title: "S01E03 – Aichatoun A. TOURE",
      publishedAt: new Date("2025-02-07T10:00:00Z"),
      durationSeconds: 3400,
      seasonNumber: 1,
      episodeNumber: 3,
      episodeType: "FULL",
    },
  ];

  // Conflit de numéro d'épisode : EP 04 ne doit PAS fusionner avec S01E03
  const diffEp = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      title: "S01E04 – Mamadou Diarra",
      publishedAt: new Date("2025-02-08T10:00:00Z"),
    },
    candidates,
    "Bamako Business Podcast"
  );
  assert.equal(diffEp, null);

  // Conflit de saison : S02E01 ne doit PAS fusionner avec S01E01
  const diffSeason = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      title: "S02E01 – Nouveau lancement saison 2",
      publishedAt: new Date("2025-01-12T10:00:00Z"),
    },
    candidates,
    "Bamako Business Podcast"
  );
  assert.equal(diffSeason, null);

  // Teaser / extrait ne doit PAS fusionner avec l'épisode complet
  const teaser = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      title: "Teaser S01E03 – Aichatoun A. TOURE",
      publishedAt: new Date("2025-02-06T10:00:00Z"),
    },
    candidates,
    "Bamako Business Podcast"
  );
  assert.equal(teaser, null);

  // Même numéro d'épisode sans saison, mais invité totalement différent
  const wrongGuest = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      title: "EP 03 – Oumar Konaté parle d'immobilier à Dakar",
      publishedAt: new Date("2025-09-15T10:00:00Z"),
    },
    candidates,
    "Bamako Business Podcast"
  );
  assert.equal(wrongGuest, null);

  // Ambiguïté : deux candidats identiques en score -> refuse de deviner
  const ambiguous = YouTubeEpisodeMatcherService.findBestMatchingAudioEpisode(
    {
      title: "Spécial Financement PME",
      publishedAt: new Date("2025-03-01T10:00:00Z"),
    },
    [
      { id: "a", title: "Spécial Financement PME", publishedAt: new Date("2025-03-01T10:00:00Z") },
      { id: "b", title: "Spécial Financement PME", publishedAt: new Date("2025-03-01T10:00:00Z") },
    ]
  );
  assert.equal(ambiguous, null);
});

test("YouTubeResolverService: parses playlist URLs and IDs while still rejecting standalone video URLs", () => {
  const pl1 = YouTubeResolverService.parseInput(
    "https://www.youtube.com/playlist?list=PL1234567890abcdef"
  );
  assert.equal(pl1.type, "PLAYLIST_ID");
  assert.equal(pl1.value, "PL1234567890abcdef");

  const pl2 = YouTubeResolverService.parseInput(
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890abcdef"
  );
  assert.equal(pl2.type, "PLAYLIST_ID");
  assert.equal(pl2.value, "PL1234567890abcdef");

  const pl3 = YouTubeResolverService.parseInput("PL1234567890abcdef");
  assert.equal(pl3.type, "PLAYLIST_ID");
  assert.equal(pl3.value, "PL1234567890abcdef");

  // Vidéo isolée sans playlist toujours rejetée
  assert.throws(
    () => YouTubeResolverService.parseInput("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    /VIDEO_URL_NOT_CHANNEL/
  );
});

test("YouTubeWorkerService.processVideoItem: merges matching YouTube video into existing audio episode without creating duplicate", async () => {
  const episodes: any[] = [
    {
      id: "ep-audio-3",
      podcastId: "pod-1",
      slug: "s01e03-aichatoun-a-toure",
      title: "S01E03 – Aichatoun A. TOURE",
      description: "Description RSS originale à préserver",
      cover: null,
      durationSeconds: 3420,
      publishedAt: new Date("2025-02-07T10:00:00Z"),
      status: "PUBLISHED",
      creationSource: "RSS_IMPORT",
      isManuallyEdited: false,
      episodeNumber: 3,
      episodeType: "FULL",
      season: { number: 1 },
    },
  ];
  const mediaSources: any[] = [
    {
      id: "ms-audio-1",
      episodeId: "ep-audio-3",
      type: "AUDIO",
      sourceType: "RSS_FEED",
      provider: null,
      playbackMode: "NATIVE",
      isPrimaryAudio: true,
      isPrimaryVideo: false,
      externalUrl: "https://cdn.example.com/s01e03.mp3",
      externalId: null,
    },
  ];
  const importedVideos: any[] = [];
  let seq = 1;

  const mockDb: any = {
    youtubeImportedVideo: {
      findUnique: async ({ where }: any) => {
        const key = where.youtubeChannelId_videoId;
        const found = importedVideos.find(
          (v) => v.youtubeChannelId === key.youtubeChannelId && v.videoId === key.videoId
        );
        if (!found) return null;
        const ep = episodes.find((e) => e.id === found.localEpisodeId) || null;
        return {
          ...found,
          localEpisode: ep
            ? {
                ...ep,
                mediaSources: mediaSources.filter((m) => m.episodeId === ep.id),
              }
            : null,
        };
      },
      create: async ({ data }: any) => {
        const rec = { id: `ytv-${seq++}`, ...data };
        importedVideos.push(rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const rec = importedVideos.find((v) => v.id === where.id);
        Object.assign(rec, data);
        return rec;
      },
    },
    mediaSource: {
      findFirst: async ({ where }: any) => {
        return (
          mediaSources.find((m) => {
            if (where.episodeId && m.episodeId !== where.episodeId) return false;
            if (where.type && m.type !== where.type) return false;
            if (where.provider && m.provider !== where.provider) return false;
            if (where.externalId && m.externalId !== where.externalId) return false;
            if (where.episode?.podcastId) {
              const ep = episodes.find((e) => e.id === m.episodeId);
              if (!ep || ep.podcastId !== where.episode.podcastId) return false;
            }
            return true;
          }) || null
        );
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const m of mediaSources) {
          if (where.episodeId && m.episodeId !== where.episodeId) continue;
          if (where.type && m.type !== where.type) continue;
          if (where.isPrimaryVideo !== undefined && m.isPrimaryVideo !== where.isPrimaryVideo) continue;
          Object.assign(m, data);
          count++;
        }
        return { count };
      },
      create: async ({ data }: any) => {
        const rec = { id: `ms-${seq++}`, ...data };
        mediaSources.push(rec);
        return rec;
      },
    },
    episode: {
      findMany: async ({ where }: any) => {
        return episodes.filter((ep) => {
          if (where.podcastId && ep.podcastId !== where.podcastId) return false;
          if (where.status?.not && ep.status === where.status.not) return false;
          const epSources = mediaSources.filter((m) => m.episodeId === ep.id);
          if (where.mediaSources?.some?.type === "AUDIO" && !epSources.some((m) => m.type === "AUDIO")) {
            return false;
          }
          if (
            where.NOT?.mediaSources?.some?.provider === "YOUTUBE" &&
            epSources.some((m) => m.type === "VIDEO" && m.provider === "YOUTUBE")
          ) {
            return false;
          }
          return true;
        });
      },
      findUnique: async ({ where }: any) => {
        if (where.podcastId_slug) {
          return (
            episodes.find(
              (e) =>
                e.podcastId === where.podcastId_slug.podcastId &&
                e.slug === where.podcastId_slug.slug
            ) || null
          );
        }
        return episodes.find((e) => e.id === where.id) || null;
      },
      update: async ({ where, data }: any) => {
        const ep = episodes.find((e) => e.id === where.id);
        Object.assign(ep, data);
        return ep;
      },
      create: async ({ data }: any) => {
        const { mediaSources: msCreate, ...rest } = data;
        const ep = { id: `ep-${seq++}`, ...rest };
        episodes.push(ep);
        if (msCreate?.create) {
          mediaSources.push({ id: `ms-${seq++}`, episodeId: ep.id, ...msCreate.create });
        }
        return ep;
      },
    },
    $transaction: async (fn: any) => fn(mockDb),
  };

  const settings = {
    autoPublish: false,
    autoMergeAudioEpisodes: true,
    excludeShorts: true,
    importScope: "ALL" as const,
    keepManualEdits: true,
  };

  // 1. Vidéo correspondant à S01E03 → fusion automatique sur l'épisode audio existant
  const matchingItem: ParsedRssItem = {
    guid: "yt:video:abc12345678",
    title: "S01E03 | Aichatoun A. Touré - Entreprendre au Mali | Bamako Business Podcast",
    description: "Description YouTube",
    pubDate: new Date("2025-02-08T12:00:00Z"),
    enclosureUrl: "https://www.youtube.com/watch?v=abc12345678",
    enclosureType: "video/youtube",
    enclosureLength: null,
    durationSeconds: 3440,
    durationKnown: true,
    seasonNumber: null,
    episodeNumber: null,
    keywords: [],
    mediaType: "VIDEO",
    provider: "YOUTUBE",
    thumbnailUrl: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
    youtubeVideoId: "abc12345678",
    fingerprint: "hash-v1",
  };

  const outcome1 = await YouTubeWorkerService.processVideoItem(
    "yt-sync-1",
    "pod-1",
    matchingItem,
    settings,
    true,
    { podcastName: "Bamako Business Podcast", db: mockDb }
  );

  assert.equal(outcome1, "updated");
  assert.equal(episodes.length, 1, "Aucun épisode doublon ne doit être créé");
  assert.equal(episodes[0].title, "S01E03 – Aichatoun A. TOURE", "Le titre RSS doit rester intact");
  assert.equal(
    episodes[0].description,
    "Description RSS originale à préserver",
    "La description RSS doit rester intacte"
  );
  assert.equal(
    episodes[0].cover,
    "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
    "La miniature YouTube doit compléter une pochette absente"
  );
  assert.equal(mediaSources.length, 2, "L'épisode doit avoir AUDIO + VIDEO YouTube");
  const ytSource = mediaSources.find((m) => m.type === "VIDEO" && m.provider === "YOUTUBE");
  assert.ok(ytSource);
  assert.equal(ytSource.episodeId, "ep-audio-3");
  assert.equal(ytSource.externalId, "abc12345678");
  assert.equal(ytSource.isPrimaryVideo, true);
  assert.equal(ytSource.isPrimaryAudio, false);
  assert.equal(importedVideos.length, 1);
  assert.equal(importedVideos[0].localEpisodeId, "ep-audio-3");

  // 2. Resynchronisation ultérieure de la même vidéo avec titre YouTube modifié -> ne doit PAS écraser l'épisode audio
  const outcomeResync = await YouTubeWorkerService.processVideoItem(
    "yt-sync-1",
    "pod-1",
    { ...matchingItem, title: "NOUVEAU TITRE YOUTUBE", fingerprint: "hash-v2" },
    settings,
    false,
    { podcastName: "Bamako Business Podcast", db: mockDb }
  );
  assert.equal(outcomeResync, "updated");
  assert.equal(episodes[0].title, "S01E03 – Aichatoun A. TOURE");

  // 3. Ancienne vidéo sans correspondance en mode mergeOnly -> ignorée sans créer d'épisode
  const unmatchedItem: ParsedRssItem = {
    ...matchingItem,
    guid: "yt:video:xyz98765432",
    youtubeVideoId: "xyz98765432",
    enclosureUrl: "https://www.youtube.com/watch?v=xyz98765432",
    title: "S01E09 – Nouvel invité sans audio RSS",
    fingerprint: "hash-new",
  };
  const outcomeMergeOnly = await YouTubeWorkerService.processVideoItem(
    "yt-sync-1",
    "pod-1",
    unmatchedItem,
    settings,
    false,
    { podcastName: "Bamako Business Podcast", mergeOnly: true, db: mockDb }
  );
  assert.equal(outcomeMergeOnly, "skipped");
  assert.equal(episodes.length, 1);

  // 4. Nouvelle vidéo sans correspondance en mode normal -> crée bien un nouvel épisode vidéo
  const outcomeNew = await YouTubeWorkerService.processVideoItem(
    "yt-sync-1",
    "pod-1",
    unmatchedItem,
    settings,
    true,
    { podcastName: "Bamako Business Podcast", db: mockDb }
  );
  assert.equal(outcomeNew, "imported");
  assert.equal(episodes.length, 2);
});
