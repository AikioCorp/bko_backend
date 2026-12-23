import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma.js";
import {
  buildYouTubeThumbnailUrl,
  formatClipDTO,
  interleaveClipsByPodcast,
  isYouTubeShortForClip,
  parseYouTubeVideoId,
} from "../src/modules/clips/clip.utils.js";
import { ClipService, ClipServiceError } from "../src/modules/clips/clip.service.js";
import { clipRouter } from "../src/modules/clips/clip.routes.js";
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
  SsrfProtectionService.safeFetch = (async (url: string) => {
    if (url.includes("playlist_id=UUSH")) {
      throw new Error("RSS_FETCH_FAILED_HTTP_404");
    }
    return { status: 200, text: "xml" };
  }) as any;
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
      commentsCount: 5,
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
    commentsCount: 5,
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

  const findManyCalls: any[] = [];
  const fakeDb: any = {
    clip: {
      findMany: async (args: any) => {
        findManyCalls.push(args);
        if (args.where?.id?.in) {
          const idSet = new Set(args.where.id.in);
          return rows.filter((r) => idSet.has(r.id));
        }
        return rows;
      },
      count: async () => rows.length,
    },
    clipLike: {
      findMany: async () => [{ clipId: "clip_b" }],
    },
  };

  const result = await ClipService.listPublicClips({ limit: "2", featured: "true" }, "user_1", fakeDb);
  assert.equal(findManyCalls.length, 2);
  assert.equal(findManyCalls[0].where.status, "PUBLISHED");
  assert.equal(findManyCalls[0].where.isFeatured, true);
  assert.deepEqual(findManyCalls[0].orderBy, [
    { isFeatured: "desc" },
    { publishedAt: "desc" },
    { id: "desc" },
  ]);
  assert.deepEqual(findManyCalls[1].where, { id: { in: ["clip_a", "clip_b"] } });
  assert.equal(result.items.length, 2);
  assert.equal(result.nextCursor, "clip_b");
  assert.equal(result.total, 3);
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

test("ClipService.incrementView incrémente viewsCount et fait un upsert ClipView uniquement si connecté", async () => {
  let viewsCount = 7;
  const upsertCalls: any[] = [];

  const fakeDb: any = {
    clip: {
      findFirst: async ({ where }: any) => (where.id === "clip_1" ? { id: "clip_1" } : null),
      update: async () => {
        viewsCount += 1;
        return { viewsCount };
      },
    },
    clipView: {
      upsert: async (args: any) => {
        upsertCalls.push(args);
        return { id: "view_1", ...args.create };
      },
    },
  };

  // Visiteur anonyme
  const anonRes = await ClipService.incrementView("clip_1", undefined, fakeDb);
  assert.deepEqual(anonRes, { viewsCount: 8, seen: false });
  assert.equal(upsertCalls.length, 0);

  // Utilisateur connecté
  const authRes = await ClipService.incrementView("clip_1", "user_42", fakeDb);
  assert.deepEqual(authRes, { viewsCount: 9, seen: true });
  assert.equal(upsertCalls.length, 1);
  assert.deepEqual(upsertCalls[0].where, { clipId_userId: { clipId: "clip_1", userId: "user_42" } });
  assert.equal(upsertCalls[0].create.clipId, "clip_1");
  assert.equal(upsertCalls[0].create.userId, "user_42");
  assert.ok(upsertCalls[0].create.viewedAt instanceof Date);
  assert.ok(upsertCalls[0].update.viewedAt instanceof Date);

  // Clip introuvable -> 404
  await assert.rejects(
    () => ClipService.incrementView("missing_clip", "user_42", fakeDb),
    (err: any) => err instanceof ClipServiceError && err.statusCode === 404
  );
});

test("ClipService.listPublicClips supporte excludeSeen, excludeIds (max 200), totalAvailable et unseenTotal", async () => {
  const sampleRow = {
    id: "clip_unseen",
    title: "Clip non vu",
    description: null,
    sourceType: "YOUTUBE_SHORT",
    youtubeVideoId: "bbbbbbbbbbb",
    videoUrl: null,
    thumbnailUrl: null,
    durationSeconds: 25,
    viewsCount: 4,
    likesCount: 1,
    isFeatured: false,
    publishedAt: new Date("2026-12-22T12:00:00Z"),
    podcast: null,
    episode: null,
  };

  // 1. Utilisateur connecté avec excludeSeen=true
  let lastFindManyWhere: any = null;
  const countWheres: any[] = [];
  const fakeDbAuth: any = {
    clip: {
      findMany: async ({ where }: any) => {
        lastFindManyWhere = where;
        return [sampleRow];
      },
      count: async ({ where }: any) => {
        countWheres.push(where);
        return where.clipViews ? 3 : 10;
      },
    },
    clipLike: { findMany: async () => [] },
  };

  const resExcludeSeen = await ClipService.listPublicClips(
    { excludeSeen: "true", podcastId: "pod_1" },
    "user_1",
    fakeDbAuth
  );
  assert.deepEqual(lastFindManyWhere.clipViews, { none: { userId: "user_1" } });
  assert.equal(lastFindManyWhere.podcastId, "pod_1");
  assert.equal(resExcludeSeen.total, 3);
  assert.equal(resExcludeSeen.totalAvailable, 10);
  assert.equal(resExcludeSeen.unseenTotal, 3);

  // 2. Utilisateur connecté avec excludeSeen=false : total = totalAvailable, unseenTotal calculé séparément
  countWheres.length = 0;
  const resAllAuth = await ClipService.listPublicClips({ excludeSeen: "false" }, "user_1", fakeDbAuth);
  assert.equal(resAllAuth.total, 1);
  assert.equal(resAllAuth.totalAvailable, 1);
  assert.equal(resAllAuth.unseenTotal, 3);

  // 3. Visiteur anonyme avec excludeIds (dédupliqué, filtré, plafonné à 200)
  const rawIds = [
    ...Array.from({ length: 215 }, (_, i) => `clip_${i}`),
    "clip_0", // doublon
    "bad id with spaces!", // invalide
  ].join(",");

  let capturedAnonWhere: any = null;
  const fakeDbAnon: any = {
    clip: {
      findMany: async ({ where }: any) => {
        if (where.id?.notIn) {
          capturedAnonWhere = where;
        }
        return [sampleRow];
      },
      count: async ({ where }: any) => (where.id?.notIn ? 1 : 20),
    },
    clipLike: { findMany: async () => [] },
  };

  const resAnon = await ClipService.listPublicClips({ excludeIds: rawIds }, undefined, fakeDbAnon);
  assert.equal(capturedAnonWhere.id.notIn.length, 200);
  assert.equal(capturedAnonWhere.id.notIn[0], "clip_0");
  assert.equal(capturedAnonWhere.id.notIn[199], "clip_199");
  assert.equal(resAnon.total, 1);
  assert.equal(resAnon.totalAvailable, 20);
  assert.equal(resAnon.unseenTotal, 1);
});

test("ClipService.clearSeenClips supprime les ClipView de l'utilisateur et renvoie { cleared }", async () => {
  let capturedWhere: any = null;
  const fakeDb: any = {
    clipView: {
      deleteMany: async ({ where }: any) => {
        capturedWhere = where;
        return { count: 7 };
      },
    },
  };

  const res = await ClipService.clearSeenClips("user_99", fakeDb);
  assert.deepEqual(capturedWhere, { userId: "user_99" });
  assert.deepEqual(res, { cleared: 7 });
});

test("clipRouter place DELETE /clips/seen avant /clips/:id et monte optionalAuthenticateToken sur POST /clips/:id/view", () => {
  const routes = clipRouter.stack
    .filter((layer: any) => layer.route)
    .map((layer: any) => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods),
      handlers: layer.route.stack.map((s: any) => s.name),
    }));

  const deleteSeenIdx = routes.findIndex((r) => r.path === "/clips/seen" && r.methods.includes("delete"));
  const getByIdIdx = routes.findIndex((r) => r.path === "/clips/:id" && r.methods.includes("get"));
  assert.ok(deleteSeenIdx >= 0, "Route DELETE /clips/seen introuvable");
  assert.ok(getByIdIdx >= 0, "Route GET /clips/:id introuvable");
  assert.ok(deleteSeenIdx < getByIdIdx, "DELETE /clips/seen doit être déclarée avant /clips/:id");

  const viewRoute = routes.find((r) => r.path === "/clips/:id/view" && r.methods.includes("post"));
  assert.ok(viewRoute, "Route POST /clips/:id/view introuvable");
  assert.ok(
    viewRoute.handlers.includes("optionalAuthenticateToken"),
    "optionalAuthenticateToken doit être monté sur POST /clips/:id/view"
  );
});

test("YouTubeWorkerService synchronise la playlist UUSH des Shorts en Clip sans créer d'Episode et gère le 404", async () => {
  const key = process.env.YOUTUBE_API_KEY;
  delete process.env.YOUTUBE_API_KEY;

  const saved = {
    channel: prisma.youtubeChannelSync.findUnique,
    podcast: prisma.podcast.findUnique,
    runCreate: prisma.youtubeSyncRun.create,
    runUpdate: prisma.youtubeSyncRun.update,
    channelUpdate: prisma.youtubeChannelSync.update,
    safeFetch: SsrfProtectionService.safeFetch,
    parse: RssParserService.parseXml,
    processVideoItem: (YouTubeWorkerService as any).processVideoItem,
    clipUpsert: prisma.clip.upsert,
  };

  const suffix = "d".repeat(22);
  const channelId = `UC${suffix}`;
  const expectedUushUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=UUSH${suffix}`;
  const longId = "longvideo11";
  const uushShortId = "uushshort11";

  const fetchedUrls: string[] = [];
  const createdEpisodes: string[] = [];
  const upsertedClips: any[] = [];
  let uushMode: "ok" | "404_throw" | "404_status" = "ok";

  prisma.youtubeChannelSync.findUnique = (async () => ({
    id: "sync-uush",
    podcastId: "pod-uush",
    channelId,
    feedUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
    syncEnabled: true,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    importSettings: {
      excludeShorts: true,
      importShortsAsClips: true,
      futureSince: "2026-12-01T00:00:00Z",
    },
  })) as any;
  prisma.podcast.findUnique = (async () => ({ id: "pod-uush", name: "Podcast UUSH" })) as any;
  prisma.youtubeSyncRun.create = (async () => ({ id: "run-uush" })) as any;
  prisma.youtubeSyncRun.update = (async ({ data }: any) => data) as any;
  prisma.youtubeChannelSync.update = (async () => ({})) as any;
  (YouTubeWorkerService as any).processVideoItem = async (_sync: any, _pod: any, item: any) => {
    createdEpisodes.push(item.youtubeVideoId);
    return "imported";
  };
  prisma.clip.upsert = (async (args: any) => {
    upsertedClips.push(args);
    return { id: "clip-uush", ...args.create };
  }) as any;

  SsrfProtectionService.safeFetch = (async (url: string) => {
    fetchedUrls.push(url);
    if (url === expectedUushUrl) {
      if (uushMode === "404_throw") throw new Error("RSS_FETCH_FAILED_HTTP_404");
      if (uushMode === "404_status") return { status: 404, text: "" };
      return { status: 200, text: "uush-xml" };
    }
    return { status: 200, text: "channel-xml" };
  }) as any;

  RssParserService.parseXml = ((xml: string) => {
    if (xml === "uush-xml") {
      return {
        items: [
          {
            guid: uushShortId,
            title: "Short UUSH officiel",
            description: "Extrait vertical",
            pubDate: new Date("2026-12-22T15:00:00Z"),
            enclosureUrl: `https://www.youtube.com/shorts/${uushShortId}`,
            enclosureType: "video/youtube",
            enclosureLength: null,
            durationSeconds: 35,
            durationKnown: true,
            mediaType: "VIDEO",
            provider: "YOUTUBE",
            youtubeVideoId: uushShortId,
            fingerprint: uushShortId,
          },
        ],
      };
    }
    return {
      items: [
        {
          guid: longId,
          title: "Épisode principal",
          description: "Long format",
          pubDate: new Date("2026-12-22T14:00:00Z"),
          enclosureUrl: `https://www.youtube.com/watch?v=${longId}`,
          enclosureType: "video/youtube",
          enclosureLength: null,
          durationSeconds: 1800,
          durationKnown: true,
          mediaType: "VIDEO",
          provider: "YOUTUBE",
          youtubeVideoId: longId,
          fingerprint: longId,
        },
      ],
    };
  }) as any;

  try {
    // 1. Playlist UUSH disponible (200) : Short upserted en Clip, jamais en Episode
    await YouTubeWorkerService.handleSync("sync-uush", "pod-uush");
    assert.ok(fetchedUrls.includes(expectedUushUrl));
    assert.deepEqual(createdEpisodes, [longId]);
    assert.equal(upsertedClips.length, 1);
    assert.equal(upsertedClips[0].where.youtubeVideoId, uushShortId);
    assert.equal(upsertedClips[0].create.sourceType, "YOUTUBE_SHORT");
    assert.equal(upsertedClips[0].create.podcastId, "pod-uush");

    // 2. Playlist UUSH en 404 (exception safeFetch) : ignorée proprement sans erreur
    uushMode = "404_throw";
    upsertedClips.length = 0;
    createdEpisodes.length = 0;
    await YouTubeWorkerService.handleSync("sync-uush", "pod-uush");
    assert.deepEqual(createdEpisodes, [longId]);
    assert.equal(upsertedClips.length, 0);

    // 3. Playlist UUSH en 404 (status 404) : ignorée proprement sans erreur
    uushMode = "404_status";
    const synced = await YouTubeWorkerService.syncChannelShortsFeed(channelId, "pod-uush");
    assert.equal(synced, 0);

    // 4. channelId ne commençant pas par UC : ne fait aucun appel réseau
    fetchedUrls.length = 0;
    const nonUcSynced = await YouTubeWorkerService.syncChannelShortsFeed("PL1234567890", "pod-uush");
    assert.equal(nonUcSynced, 0);
    assert.equal(fetchedUrls.length, 0);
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
    (YouTubeWorkerService as any).processVideoItem = saved.processVideoItem;
    prisma.clip.upsert = saved.clipUpsert;
  }
});

test("ClipService.createClipComment crée un commentaire, aplatit les réponses à 1 niveau et incrémente commentsCount", async () => {
  let commentsCount = 0;
  let seq = 0;
  const stored = new Map<string, any>();

  const fakeTx: any = {
    clip: {
      findFirst: async ({ where }: any) =>
        where.id === "clip_1" ? { id: "clip_1" } : null,
      update: async ({ data }: any) => {
        if (data.commentsCount?.increment) {
          commentsCount += data.commentsCount.increment;
        }
        return { commentsCount };
      },
    },
    clipComment: {
      findUnique: async ({ where }: any) => stored.get(where.id) ?? null,
      create: async ({ data }: any) => {
        seq += 1;
        const row = {
          id: `cmt_${seq}`,
          clipId: data.clipId,
          userId: data.userId,
          parentId: data.parentId ?? null,
          content: data.content,
          likesCount: 0,
          createdAt: new Date("2026-12-23T12:00:00.000Z"),
          user: {
            id: data.userId,
            fullName: data.userId === "user_1" ? "Amina Diallo" : "Moussa Traoré",
            username: null,
            avatar: "https://cdn.example.com/avatar.jpg",
          },
        };
        stored.set(row.id, row);
        return row;
      },
    },
  };

  const fakeDb: any = {
    $transaction: async (fn: any) => fn(fakeTx),
  };

  // 1. Commentaire racine
  const rootRes = await ClipService.createClipComment(
    "clip_1",
    { id: "user_1", roles: ["USER"] },
    { content: "  Super extrait !  " },
    fakeDb
  );
  assert.equal(rootRes.commentsCount, 1);
  assert.equal(rootRes.comment.id, "cmt_1");
  assert.equal(rootRes.comment.parentId, null);
  assert.equal(rootRes.comment.content, "Super extrait !");
  assert.equal(rootRes.comment.canDelete, true);
  assert.deepEqual(rootRes.comment.author, {
    id: "user_1",
    name: "Amina Diallo",
    avatar: "https://cdn.example.com/avatar.jpg",
  });

  // 2. Réponse au commentaire racine
  const reply1 = await ClipService.createClipComment(
    "clip_1",
    { id: "user_2", roles: ["USER"] },
    { content: "Totalement d'accord", parentId: "cmt_1" },
    fakeDb
  );
  assert.equal(reply1.commentsCount, 2);
  assert.equal(reply1.comment.id, "cmt_2");
  assert.equal(reply1.comment.parentId, "cmt_1");

  // 3. Réponse à une réponse -> rattachée au commentaire racine (1 niveau façon TikTok)
  const reply2 = await ClipService.createClipComment(
    "clip_1",
    { id: "user_1", roles: ["USER"] },
    { content: "Merci !", parentId: "cmt_2" },
    fakeDb
  );
  assert.equal(reply2.commentsCount, 3);
  assert.equal(reply2.comment.parentId, "cmt_1");

  // 4. Parent d'un autre clip -> 400
  stored.set("other_cmt", { id: "other_cmt", clipId: "clip_other", parentId: null });
  await assert.rejects(
    () =>
      ClipService.createClipComment(
        "clip_1",
        { id: "user_1", roles: ["USER"] },
        { content: "Mauvais parent", parentId: "other_cmt" },
        fakeDb
      ),
    (err: any) => err instanceof ClipServiceError && err.code === "COMMENT_PARENT_MISMATCH" && err.statusCode === 400
  );

  // 5. Contenu vide -> erreur Zod
  await assert.rejects(
    () => ClipService.createClipComment("clip_1", { id: "user_1", roles: ["USER"] }, { content: "   " }, fakeDb)
  );
});

test("ClipService.listClipComments retourne commentaires racines, réponses, liked et canDelete", async () => {
  const rows = [
    {
      id: "cmt_root_1",
      clipId: "clip_1",
      userId: "user_1",
      parentId: null,
      content: "Premier avis",
      likesCount: 5,
      createdAt: new Date("2026-12-23T10:00:00.000Z"),
      user: { id: "user_1", fullName: "Amina", username: "amina", avatar: null },
      _count: { replies: 1 },
      replies: [
        {
          id: "cmt_reply_1",
          clipId: "clip_1",
          userId: "user_2",
          parentId: "cmt_root_1",
          content: "Réponse 1",
          likesCount: 2,
          createdAt: new Date("2026-12-23T10:05:00.000Z"),
          user: { id: "user_2", fullName: "Moussa", username: "moussa", avatar: "https://cdn.example.com/m.jpg" },
        },
      ],
    },
    {
      id: "cmt_root_2",
      clipId: "clip_1",
      userId: "user_3",
      parentId: null,
      content: "Deuxième avis",
      likesCount: 0,
      createdAt: new Date("2026-12-23T09:00:00.000Z"),
      user: { id: "user_3", fullName: "Fatou", username: "fatou", avatar: null },
      _count: { replies: 0 },
      replies: [],
    },
  ];

  const fakeDb: any = {
    clip: {
      findFirst: async ({ where }: any) => (where.id === "clip_1" ? { id: "clip_1" } : null),
    },
    clipComment: {
      findMany: async () => rows,
      count: async () => 3,
    },
    clipCommentLike: {
      findMany: async () => [{ commentId: "cmt_reply_1" }],
    },
  };

  const res = await ClipService.listClipComments(
    "clip_1",
    { limit: "1" },
    { id: "user_1", roles: ["USER"] },
    fakeDb
  );
  assert.equal(res.total, 3);
  assert.equal(res.items.length, 1);
  assert.equal(res.nextCursor, "cmt_root_1");
  assert.equal(res.items[0].canDelete, true);
  assert.equal(res.items[0].liked, false);
  assert.equal(res.items[0].repliesCount, 1);
  assert.equal(res.items[0].replies.length, 1);
  assert.equal(res.items[0].replies[0].liked, true);
  assert.equal(res.items[0].replies[0].canDelete, false);

  // Un modérateur peut supprimer n'importe quel commentaire
  const modRes = await ClipService.listClipComments(
    "clip_1",
    { limit: "1" },
    { id: "mod_1", roles: ["MODERATEUR"] },
    fakeDb
  );
  assert.equal(modRes.items[0].canDelete, true);
  assert.equal(modRes.items[0].replies[0].canDelete, true);
});

test("ClipService.toggleClipCommentLike bascule le like en transaction et met à jour likesCount", async () => {
  let likedInDb = false;
  let likesCount = 2;

  const fakeTx: any = {
    clipComment: {
      findFirst: async ({ where }: any) =>
        where.id === "cmt_1" && where.clipId === "clip_1" ? { id: "cmt_1", likesCount } : null,
      update: async ({ data }: any) => {
        if (typeof data.likesCount === "number") {
          likesCount = data.likesCount;
        } else if (data.likesCount?.increment) {
          likesCount += data.likesCount.increment;
        }
        return { likesCount };
      },
    },
    clipCommentLike: {
      findUnique: async () => (likedInDb ? { id: "cl_1" } : null),
      create: async () => {
        likedInDb = true;
        return { id: "cl_1" };
      },
      delete: async () => {
        likedInDb = false;
        return { id: "cl_1" };
      },
    },
  };

  const fakeDb: any = {
    $transaction: async (fn: any) => fn(fakeTx),
  };

  const first = await ClipService.toggleClipCommentLike("clip_1", "cmt_1", "user_1", fakeDb);
  assert.deepEqual(first, { liked: true, likesCount: 3 });

  const second = await ClipService.toggleClipCommentLike("clip_1", "cmt_1", "user_1", fakeDb);
  assert.deepEqual(second, { liked: false, likesCount: 2 });

  await assert.rejects(
    () => ClipService.toggleClipCommentLike("clip_1", "missing", "user_1", fakeDb),
    (err: any) => err instanceof ClipServiceError && err.statusCode === 404
  );
});

test("ClipService.deleteClipComment vérifie auteur/admin et resynchronise commentsCount après cascade", async () => {
  const comments = new Map<string, { id: string; clipId: string; userId: string; parentId: string | null }>([
    ["cmt_root", { id: "cmt_root", clipId: "clip_1", userId: "author_1", parentId: null }],
    ["cmt_reply", { id: "cmt_reply", clipId: "clip_1", userId: "other_2", parentId: "cmt_root" }],
    ["cmt_other", { id: "cmt_other", clipId: "clip_1", userId: "other_3", parentId: null }],
  ]);
  let clipCommentsCount = 3;

  const fakeTx: any = {
    clipComment: {
      findFirst: async ({ where }: any) => {
        const c = comments.get(where.id);
        return c && c.clipId === where.clipId ? c : null;
      },
      delete: async ({ where }: any) => {
        comments.delete(where.id);
        // Simule ON DELETE CASCADE sur les réponses
        for (const [key, val] of comments.entries()) {
          if (val.parentId === where.id) comments.delete(key);
        }
        return { id: where.id };
      },
      count: async ({ where }: any) =>
        Array.from(comments.values()).filter((c) => c.clipId === where.clipId).length,
    },
    clip: {
      update: async ({ data }: any) => {
        clipCommentsCount = data.commentsCount;
        return { commentsCount: clipCommentsCount };
      },
    },
  };

  const fakeDb: any = {
    $transaction: async (fn: any) => fn(fakeTx),
  };

  // Un autre utilisateur non-admin ne peut pas supprimer -> 403
  await assert.rejects(
    () => ClipService.deleteClipComment("clip_1", "cmt_root", { id: "intruder", roles: ["USER"] }, fakeDb),
    (err: any) => err instanceof ClipServiceError && err.statusCode === 403
  );

  // L'auteur supprime son commentaire racine (cascade sur cmt_reply) -> reste 1 commentaire
  const authorDel = await ClipService.deleteClipComment(
    "clip_1",
    "cmt_root",
    { id: "author_1", roles: ["USER"] },
    fakeDb
  );
  assert.deepEqual(authorDel, { deleted: true, commentsCount: 1 });
  assert.equal(clipCommentsCount, 1);

  // Un admin supprime le commentaire d'un autre utilisateur -> reste 0
  const adminDel = await ClipService.deleteClipComment(
    "clip_1",
    "cmt_other",
    { id: "admin_1", roles: ["ADMIN"] },
    fakeDb
  );
  assert.deepEqual(adminDel, { deleted: true, commentsCount: 0 });
  assert.equal(clipCommentsCount, 0);
});

test("clipRouter expose les routes de commentaires Clips avec les bons middlewares", () => {
  const routes = clipRouter.stack
    .filter((layer: any) => layer.route)
    .map((layer: any) => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods),
      handlers: layer.route.stack.map((s: any) => s.name),
    }));

  const getComments = routes.find((r) => r.path === "/clips/:id/comments" && r.methods.includes("get"));
  const postComment = routes.find((r) => r.path === "/clips/:id/comments" && r.methods.includes("post"));
  const likeComment = routes.find(
    (r) => r.path === "/clips/:clipId/comments/:commentId/like" && r.methods.includes("post")
  );
  const deleteComment = routes.find(
    (r) => r.path === "/clips/:clipId/comments/:commentId" && r.methods.includes("delete")
  );

  assert.ok(getComments?.handlers.includes("optionalAuthenticateToken"));
  assert.ok(postComment?.handlers.includes("authenticateToken"));
  assert.ok(likeComment?.handlers.includes("authenticateToken"));
  assert.ok(deleteComment?.handlers.includes("authenticateToken"));
});

test("ClipService.listPublicClips alterne les émissions en round-robin sans répétition consécutive et pagine par curseur sans doublon ni oubli", async () => {
  const podcasts = {
    argenlivre: { id: "pod_argenlivre", slug: "argenlivre", name: "Argenlivre", cover: "" },
    alain: { id: "pod_alain", slug: "alain-foka", name: "Alain Foka", cover: "" },
    edith: { id: "pod_edith", slug: "edith-brou", name: "Edith Brou", cover: "" },
  };

  const makeClip = (
    id: string,
    pod: keyof typeof podcasts,
    publishedIso: string,
    isFeatured = false
  ) => ({
    id,
    title: `Clip ${id}`,
    description: null,
    sourceType: "YOUTUBE_SHORT" as const,
    youtubeVideoId: id.padEnd(11, "x").slice(0, 11),
    videoUrl: null,
    thumbnailUrl: null,
    durationSeconds: 45,
    viewsCount: 0,
    likesCount: 0,
    commentsCount: 0,
    isFeatured,
    status: "PUBLISHED" as const,
    podcastId: podcasts[pod].id,
    publishedAt: new Date(publishedIso),
    podcast: podcasts[pod],
    episode: null,
  });

  // 5 clips Argenlivre les plus récents + 3 Alain Foka + 3 Edith Brou = 11 clips
  const dataset = [
    makeClip("arg_1", "argenlivre", "2026-12-23T12:00:00Z"),
    makeClip("arg_2", "argenlivre", "2026-12-23T11:50:00Z"),
    makeClip("arg_3", "argenlivre", "2026-12-23T11:40:00Z"),
    makeClip("arg_4", "argenlivre", "2026-12-23T11:30:00Z"),
    makeClip("arg_5", "argenlivre", "2026-12-23T11:20:00Z"),
    makeClip("ala_1", "alain", "2026-12-23T11:00:00Z"),
    makeClip("ala_2", "alain", "2026-12-23T10:50:00Z"),
    makeClip("ala_3", "alain", "2026-12-23T10:40:00Z"),
    makeClip("edi_1", "edith", "2026-12-23T10:00:00Z"),
    makeClip("edi_2", "edith", "2026-12-23T09:50:00Z"),
    makeClip("edi_3", "edith", "2026-12-23T09:40:00Z"),
  ];

  const fakeDb: any = {
    clip: {
      findMany: async (args: any) => {
        if (args.where?.id?.in) {
          const wanted = new Set<string>(args.where.id.in);
          // Retourne volontairement dans un ordre arbitraire pour vérifier le réordonnancement
          return dataset.filter((c) => wanted.has(c.id)).reverse();
        }
        let filtered = [...dataset];
        if (args.where?.isFeatured === true) {
          filtered = filtered.filter((c) => c.isFeatured);
        }
        if (args.where?.podcastId) {
          filtered = filtered.filter((c) => c.podcastId === args.where.podcastId);
        }
        if (args.where?.id?.notIn) {
          const excluded = new Set<string>(args.where.id.notIn);
          filtered = filtered.filter((c) => !excluded.has(c.id));
        }
        return filtered;
      },
      count: async ({ where }: any) => {
        let filtered = [...dataset];
        if (where?.isFeatured === true) filtered = filtered.filter((c) => c.isFeatured);
        if (where?.podcastId) filtered = filtered.filter((c) => c.podcastId === where.podcastId);
        if (where?.id?.notIn) {
          const excluded = new Set<string>(where.id.notIn);
          filtered = filtered.filter((c) => !excluded.has(c.id));
        }
        return filtered.length;
      },
    },
    clipLike: { findMany: async () => [] },
  };

  // 1. Chargement complet (limit=20) : 0 répétition consécutive d'émission
  const full = await ClipService.listPublicClips({ limit: "20" }, undefined, fakeDb);
  assert.equal(full.total, 11);
  assert.equal(full.items.length, 11);
  assert.equal(full.nextCursor, null);

  for (let i = 1; i < full.items.length; i++) {
    assert.notEqual(
      full.items[i].podcast?.id,
      full.items[i - 1].podcast?.id,
      `Deux clips consécutifs de la même émission détectés aux index ${i - 1} et ${i}`
    );
  }

  // Les 3 premiers clips doivent couvrir les 3 émissions dans l'ordre de fraîcheur
  assert.deepEqual(
    full.items.slice(0, 3).map((c) => c.id),
    ["arg_1", "ala_1", "edi_1"]
  );

  // 2. Pagination par curseur (limit=4) : aucun doublon, aucun oubli, ordre strictement identique
  const collectedIds: string[] = [];
  let cursor: string | undefined = undefined;
  let guard = 0;

  while (guard < 10) {
    guard += 1;
    const page = await ClipService.listPublicClips(
      { limit: "4", ...(cursor ? { cursor } : {}) },
      undefined,
      fakeDb
    );
    for (const item of page.items) {
      collectedIds.push(item.id);
    }
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }

  assert.equal(collectedIds.length, 11);
  assert.equal(new Set(collectedIds).size, 11);
  assert.deepEqual(
    collectedIds,
    full.items.map((c) => c.id)
  );

  // 3. Featured en tête (alternés eux aussi) sans collision avec le premier clip non-featured
  const withFeatured = interleaveClipsByPodcast([
    makeClip("feat_arg", "argenlivre", "2026-12-23T12:00:00Z", true),
    makeClip("feat_ala", "alain", "2026-12-23T11:55:00Z", true),
    makeClip("reg_ala_1", "alain", "2026-12-23T11:50:00Z", false),
    makeClip("reg_arg_1", "argenlivre", "2026-12-23T11:45:00Z", false),
    makeClip("reg_edi_1", "edith", "2026-12-23T11:40:00Z", false),
  ]);

  assert.deepEqual(
    withFeatured.slice(0, 2).map((c) => c.id),
    ["feat_arg", "feat_ala"]
  );
  // Après feat_ala (Alain Foka), le premier clip normal ne doit pas être Alain Foka
  assert.notEqual(withFeatured[2].podcastId, withFeatured[1].podcastId);
  for (let i = 1; i < withFeatured.length; i++) {
    assert.notEqual(withFeatured[i].podcastId, withFeatured[i - 1].podcastId);
  }
});
