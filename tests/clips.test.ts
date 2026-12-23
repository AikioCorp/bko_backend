import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma.js";
import {
  buildYouTubeThumbnailUrl,
  formatClipDTO,
  isYouTubeShortForClip,
  parseYouTubeVideoId,
} from "../src/modules/clips/clip.utils.js";
import { ClipService, ClipServiceError } from "../src/modules/clips/clip.service.js";
import { YouTubeWorkerService } from "../src/modules/youtube/youtube-worker.service.js";
import { YouTubeCatalogService } from "../src/modules/youtube/youtube-catalog.service.js";
import { YouTubeChannelService } from "../src/modules/youtube/youtube-channel.service.js";
import { SsrfProtectionService } from "../src/services/ssrf-protection.service.js";
import { RssParserService } from "../src/modules/rss/rss-parser.service.js";

test("parseYouTubeVideoId extrait l'ID depuis /shorts/, youtu.be/, watch?v=, /embed/ et rejette les URLs invalides", () => {
  const id = "dQw4w9WgXcQ";
  assert.equal(parseYouTubeVideoId(`https://www.youtube.com/shorts/${id}`), id);
  assert.equal(parseYouTubeVideoId(`https://youtube.com/shorts/${id}?feature=share`), id);
  assert.equal(parseYouTubeVideoId(`https://youtu.be/${id}?si=xyz`), id);
  assert.equal(parseYouTubeVideoId(`https://www.youtube.com/watch?v=${id}&t=12s`), id);
  assert.equal(parseYouTubeVideoId(`https://m.youtube.com/watch?v=${id}`), id);
  assert.equal(parseYouTubeVideoId(`https://www.youtube-nocookie.com/embed/${id}`), id);
  assert.equal(parseYouTubeVideoId(id), id);

  assert.equal(parseYouTubeVideoId("https://vimeo.com/123456789"), null);
  assert.equal(parseYouTubeVideoId("https://www.youtube.com/watch?v=short"), null);
  assert.equal(parseYouTubeVideoId("https://www.youtube.com/@bamakopodcast"), null);
  assert.equal(parseYouTubeVideoId(""), null);
});

test("isYouTubeShortForClip détecte /shorts/, durée <= 90s et tag #shorts", () => {
  assert.equal(
    isYouTubeShortForClip({ enclosureUrl: "https://www.youtube.com/shorts/abc12345678", durationSeconds: 0 }),
    true
  );
  assert.equal(isYouTubeShortForClip({ durationSeconds: 45, title: "Extrait rapide" }), true);
  assert.equal(isYouTubeShortForClip({ durationSeconds: 90, title: "Pile 90s" }), true);
  assert.equal(isYouTubeShortForClip({ durationSeconds: 120, title: "Moment fort #shorts" }), true);
  assert.equal(isYouTubeShortForClip({ durationSeconds: 120, description: "Regardez #Short ici" }), true);
  assert.equal(isYouTubeShortForClip({ durationSeconds: 91, title: "Épisode classique" }), false);
  assert.equal(isYouTubeShortForClip({ durationSeconds: 1800, title: "Grand entretien" }), false);
});

test("YouTubeWorkerService capture les Shorts dans Clip sans jamais créer d'Episode et respecte importShortsAsClips", async () => {
  const key = process.env.YOUTUBE_API_KEY;
  process.env.YOUTUBE_API_KEY = "test-only";

  const saved = {
    channel: prisma.youtubeChannelSync.findUnique,
    podcast: prisma.podcast.findUnique,
    runCreate: prisma.youtubeSyncRun.create,
    runUpdate: prisma.youtubeSyncRun.update,
    channelUpdate: prisma.youtubeChannelSync.update,
    safeFetch: SsrfProtectionService.safeFetch,
    parse: RssParserService.parseXml,
    page: YouTubeCatalogService.page,
    processVideoItem: (YouTubeWorkerService as any).processVideoItem,
    clipUpsert: prisma.clip.upsert,
  };

  const channelId = "UC" + "c".repeat(22);
  const shortId = "short123456";
  const longId = "long1234567";
  let importShortsAsClips = true;
  const createdEpisodes: string[] = [];
  const upsertedClips: any[] = [];

  const items: any[] = [
    {
      guid: shortId,
      title: "L&apos;instant fort|Bamako #shorts",
      description: "Un extrait &amp; résumé",
      pubDate: new Date("2026-12-20T10:00:00Z"),
      enclosureUrl: `https://www.youtube.com/shorts/${shortId}`,
      enclosureType: "video/youtube",
      enclosureLength: null,
      durationSeconds: 42,
      durationKnown: true,
      thumbnailUrl: undefined,
      mediaType: "VIDEO",
      provider: "YOUTUBE",
      youtubeVideoId: shortId,
      fingerprint: shortId,
      embeddable: true,
    },
    {
      guid: longId,
      title: "Épisode complet",
      description: "Discussion longue",
      pubDate: new Date("2026-12-20T12:00:00Z"),
      enclosureUrl: `https://www.youtube.com/watch?v=${longId}`,
      enclosureType: "video/youtube",
      enclosureLength: null,
      durationSeconds: 2400,
      durationKnown: true,
      mediaType: "VIDEO",
      provider: "YOUTUBE",
      youtubeVideoId: longId,
      fingerprint: longId,
      embeddable: true,
    },
  ];

  prisma.youtubeChannelSync.findUnique = (async () => ({
    id: "sync-1",
    podcastId: "pod-1",
    channelId,
    feedUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
    syncEnabled: true,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    importSettings: {
      excludeShorts: true,
      importShortsAsClips,
      futureSince: "2026-12-01T00:00:00Z",
    },
  })) as any;
  prisma.podcast.findUnique = (async () => ({ id: "pod-1", name: "Podcast Test" })) as any;
  prisma.youtubeSyncRun.create = (async () => ({ id: "run-1" })) as any;
  prisma.youtubeSyncRun.update = (async ({ data }: any) => data) as any;
  prisma.youtubeChannelSync.update = (async () => ({})) as any;
  SsrfProtectionService.safeFetch = (async () => ({ status: 200, text: "xml" })) as any;
  RssParserService.parseXml = (() => ({ items })) as any;
  YouTubeCatalogService.page = async () => ({ items, nextPageToken: null, totalResults: items.length });
  (YouTubeWorkerService as any).processVideoItem = async (_sync: any, _pod: any, item: any) => {
    createdEpisodes.push(item.youtubeVideoId);
    return "imported";
  };
  prisma.clip.upsert = (async (args: any) => {
    upsertedClips.push(args);
    return { id: "clip-1", ...args.create };
  }) as any;

  try {
    // 1. Par défaut (importShortsAsClips = true) : Short capturé en Clip, jamais en Episode
    await YouTubeWorkerService.handleSync("sync-1", "pod-1");
    assert.deepEqual(createdEpisodes, [longId]);
    assert.equal(upsertedClips.length, 1);
    assert.equal(upsertedClips[0].where.youtubeVideoId, shortId);
    assert.equal(upsertedClips[0].create.sourceType, "YOUTUBE_SHORT");
    assert.equal(upsertedClips[0].create.podcastId, "pod-1");
    assert.equal(upsertedClips[0].create.title, "L'instant fort | Bamako #shorts");
    assert.equal(upsertedClips[0].create.description, "Un extrait & résumé");
    assert.equal(upsertedClips[0].create.thumbnailUrl, buildYouTubeThumbnailUrl(shortId));

    // 2. Avec importShortsAsClips = false : Short ignoré (ni Episode, ni Clip)
    importShortsAsClips = false;
    createdEpisodes.length = 0;
    upsertedClips.length = 0;
    await YouTubeWorkerService.handleSync("sync-1", "pod-1");
    assert.deepEqual(createdEpisodes, [longId]);
    assert.equal(upsertedClips.length, 0);

    // 3. Vérifier la valeur par défaut de normalizeSettings
    const normalized = YouTubeChannelService.normalizeSettings({});
    assert.equal(normalized.excludeShorts, true);
    assert.equal(normalized.importShortsAsClips, true);
  } finally {
    if (key === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = key;
    prisma.youtubeChannelSync.findUnique = saved.channel;
    prisma.podcast.findUnique = saved.podcast;
    prisma.youtubeSyncRun.create = saved.runCreate;
    prisma.youtubeSyncRun.update = saved.runUpdate;
    prisma.youtubeChannelSync.update = saved.channelUpdate;
    SsrfProtectionService.safeFetch = saved.safeFetch;
    RssParserService.parseXml = saved.parse;
    YouTubeCatalogService.page = saved.page;
    (YouTubeWorkerService as any).processVideoItem = saved.processVideoItem;
    prisma.clip.upsert = saved.clipUpsert;
  }
});

test("formatClipDTO respecte le contrat JSON exact et nettoie les entités HTML", () => {
  const dto = formatClipDTO(
    {
      id: "clip_1",
      title: "L&apos;After|Bamako",
      description: "Culture &amp; société",
      sourceType: "YOUTUBE_SHORT",
      youtubeVideoId: "abc12345678",
      videoUrl: null,
      thumbnailUrl: null,
      durationSeconds: 58,
      viewsCount: 120,
      likesCount: 14,
      isFeatured: true,
      publishedAt: new Date("2026-12-22T08:00:00.000Z"),
      podcast: {
        id: "pod_1",
        slug: "after-bamako",
        name: "L&apos;After Bamako",
        cover: "https://cdn.example.com/pod.jpg",
      },
      episode: {
        id: "ep_1",
        slug: "ep-1",
        title: "Épisode 1|Spécial",
        durationSeconds: 1800,
        cover: "https://cdn.example.com/ep.jpg",
        creationSource: "CREATOR",
        mediaSources: [
          {
            type: "AUDIO",
            isPrimaryAudio: true,
            externalUrl: "https://cdn.example.com/ep1.mp3",
          },
        ],
      },
    },
    true
  );

  assert.deepEqual(dto, {
    id: "clip_1",
    title: "L'After | Bamako",
    description: "Culture & société",
    sourceType: "YOUTUBE_SHORT",
    youtubeVideoId: "abc12345678",
    videoUrl: null,
    thumbnailUrl: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
    durationSeconds: 58,
    viewsCount: 120,
    likesCount: 14,
    liked: true,
    isFeatured: true,
    publishedAt: "2026-12-22T08:00:00.000Z",
    podcast: {
      id: "pod_1",
      slug: "after-bamako",
      name: "L'After Bamako",
      cover: "https://cdn.example.com/pod.jpg",
    },
    episode: {
      id: "ep_1",
      slug: "ep-1",
      title: "Épisode 1 | Spécial",
      durationSeconds: 1800,
      audioUrl: "https://cdn.example.com/ep1.mp3",
      cover: "https://cdn.example.com/ep.jpg",
    },
  });
});

test("ClipService.listPublicClips gère le curseur, le tri et l'état liked", async () => {
  const rows = [
    {
      id: "clip_a",
      title: "Clip A",
      description: null,
      sourceType: "YOUTUBE_SHORT",
      youtubeVideoId: "aaaaaaaaaaa",
      videoUrl: null,
      thumbnailUrl: null,
      durationSeconds: 30,
      viewsCount: 10,
      likesCount: 2,
      isFeatured: true,
      publishedAt: new Date("2026-12-22T10:00:00Z"),
      podcast: null,
      episode: null,
    },
    {
      id: "clip_b",
      title: "Clip B",
      description: null,
      sourceType: "UPLOADED_VIDEO",
      youtubeVideoId: null,
      videoUrl: "https://cdn.example.com/b.mp4",
      thumbnailUrl: "https://cdn.example.com/b.jpg",
      durationSeconds: 45,
      viewsCount: 5,
      likesCount: 1,
      isFeatured: false,
      publishedAt: new Date("2026-12-21T10:00:00Z"),
      podcast: null,
      episode: null,
    },
    {
      id: "clip_c",
      title: "Clip C",
      description: null,
      sourceType: "UPLOADED_VIDEO",
      youtubeVideoId: null,
      videoUrl: "https://cdn.example.com/c.mp4",
      thumbnailUrl: null,
      durationSeconds: 20,
      viewsCount: 0,
      likesCount: 0,
      isFeatured: false,
      publishedAt: new Date("2026-12-20T10:00:00Z"),
      podcast: null,
      episode: null,
    },
  ];

  let capturedFindManyArgs: any = null;
  const fakeDb: any = {
    clip: {
      findMany: async (args: any) => {
        capturedFindManyArgs = args;
        return rows;
      },
      count: async () => 12,
    },
    clipLike: {
      findMany: async () => [{ clipId: "clip_b" }],
    },
  };

  const result = await ClipService.listPublicClips({ limit: "2", featured: "true" }, "user_1", fakeDb);
  assert.equal(capturedFindManyArgs.take, 3);
  assert.equal(capturedFindManyArgs.where.status, "PUBLISHED");
  assert.equal(capturedFindManyArgs.where.isFeatured, true);
  assert.deepEqual(capturedFindManyArgs.orderBy, [
    { isFeatured: "desc" },
    { publishedAt: "desc" },
    { id: "desc" },
  ]);
  assert.equal(result.items.length, 2);
  assert.equal(result.nextCursor, "clip_b");
  assert.equal(result.total, 12);
  assert.equal(result.items[0].liked, false);
  assert.equal(result.items[1].liked, true);
});

test("ClipService.toggleLike bascule le like en transaction et maintient likesCount", async () => {
  let likedInDb = false;
  let likesCount = 3;

  const fakeTx: any = {
    clip: {
      findFirst: async ({ where }: any) =>
        where.id === "clip_1" ? { id: "clip_1", likesCount } : null,
      update: async ({ data }: any) => {
        if (typeof data.likesCount === "number") {
          likesCount = data.likesCount;
        } else if (data.likesCount?.increment) {
          likesCount += data.likesCount.increment;
        }
        return { likesCount };
      },
    },
    clipLike: {
      findUnique: async () => (likedInDb ? { id: "like_1" } : null),
      create: async () => {
        likedInDb = true;
        return { id: "like_1" };
      },
      delete: async () => {
        likedInDb = false;
        return { id: "like_1" };
      },
    },
  };

  const fakeDb: any = {
    $transaction: async (fn: any) => fn(fakeTx),
  };

  const first = await ClipService.toggleLike("clip_1", "user_1", fakeDb);
  assert.deepEqual(first, { liked: true, likesCount: 4 });

  const second = await ClipService.toggleLike("clip_1", "user_1", fakeDb);
  assert.deepEqual(second, { liked: false, likesCount: 3 });

  await assert.rejects(
    () => ClipService.toggleLike("missing", "user_1", fakeDb),
    (err: any) => err instanceof ClipServiceError && err.statusCode === 404
  );
});

test("ClipService valide les entrées, les droits créateur et les URLs d'upload", async () => {
  const fakeDb: any = {
    podcastMember: {
      findUnique: async ({ where }: any) =>
        where.podcastId_userId.userId === "owner_1" ? { role: "OWNER" } : { role: "ANALYST" },
    },
    podcast: {
      findUnique: async () => ({ id: "pod_1" }),
    },
    clip: {
      findUnique: async () => null,
      create: async ({ data }: any) => ({
        id: "clip_new",
        viewsCount: 0,
        likesCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        podcast: null,
        episode: null,
        ...data,
      }),
    },
  };

  // Ni youtubeUrl ni videoUrl -> 400
  await assert.rejects(
    () => ClipService.createClip("admin_1", { title: "Sans source" }, { isAdmin: true, db: fakeDb }),
    (err: any) => err instanceof ClipServiceError && err.code === "CLIP_SOURCE_REQUIRED"
  );

  // URL YouTube invalide -> 400
  await assert.rejects(
    () =>
      ClipService.createClip(
        "admin_1",
        { title: "Mauvais lien", youtubeUrl: "https://example.com/video" },
        { isAdmin: true, db: fakeDb }
      ),
    (err: any) => err instanceof ClipServiceError && err.code === "INVALID_YOUTUBE_URL"
  );

  // Créateur sans podcastId -> 400
  await assert.rejects(
    () =>
      ClipService.createClip(
        "owner_1",
        { title: "Clip créateur", youtubeUrl: "https://youtu.be/dQw4w9WgXcQ" },
        { isAdmin: false, db: fakeDb }
      ),
    (err: any) => err instanceof ClipServiceError && err.code === "PODCAST_REQUIRED"
  );

  // Créateur avec rôle ANALYST -> 403
  await assert.rejects(
    () =>
      ClipService.createClip(
        "analyst_1",
        { title: "Clip interdit", podcastId: "pod_1", youtubeUrl: "https://youtu.be/dQw4w9WgXcQ" },
        { isAdmin: false, db: fakeDb }
      ),
    (err: any) => err instanceof ClipServiceError && err.statusCode === 403
  );

  // Créateur OWNER : succès, isFeatured forcé à false
  const created = await ClipService.createClip(
    "owner_1",
    {
      title: "Clip&nbsp;validé",
      podcastId: "pod_1",
      youtubeUrl: "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      isFeatured: true,
    },
    { isAdmin: false, db: fakeDb }
  );
  assert.equal(created.sourceType, "YOUTUBE_SHORT");
  assert.equal(created.youtubeVideoId, "dQw4w9WgXcQ");
  assert.equal(created.isFeatured, false);
  assert.equal(created.title, "Clip validé");

  // Upload URL : rejet MIME invalide
  await assert.rejects(
    () => ClipService.createUploadUrl("admin_1", { kind: "video", mimeType: "application/pdf" }),
    (err: any) => err instanceof ClipServiceError && err.code === "INVALID_MEDIA_TYPE"
  );
});
