import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../src/config/prisma.js";
import { JWT_SECRET } from "../src/config/jwt.js";
import { PosthogAnalyticsService } from "../src/services/posthog-analytics.service.js";
import {
  AFFINITY_WEIGHTS,
  PosthogRecommendationService,
  applyControlledTopShuffle,
  applyEightyTwentyMix,
  computeListeningSignalWeight,
  createSeededRng,
  getBamakoTimeSlot,
  recencyDecay,
  resolveVisitSeed,
} from "../src/modules/recommendations/posthog-recommendation.service.js";
import { posthogRouter } from "../src/modules/recommendations/posthog.routes.js";
import { UserProfileService } from "../src/modules/recommendations/user-profile.service.js";

const restores: Array<() => void> = [];
const stub = <T extends object, K extends keyof T>(obj: T, key: K, value: unknown) => {
  const original = obj[key];
  (obj as any)[key] = value;
  restores.push(() => { (obj as any)[key] = original; });
};

afterEach(() => {
  while (restores.length) restores.pop()!();
  PosthogAnalyticsService.clearCache();
});

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

const makeEpisode = (overrides: {
  id: string;
  podcastId: string;
  podcastName?: string;
  topicId?: string;
  topicSlug?: string;
  categoryId?: string;
  languageCode?: string;
  durationSeconds?: number;
  episodeNumber?: number | null;
  publishedAt?: Date;
}) => ({
  id: overrides.id,
  title: `Episode ${overrides.id}`,
  slug: overrides.id,
  summary: null,
  cover: null,
  durationSeconds: overrides.durationSeconds ?? 1800,
  publishedAt: overrides.publishedAt ?? daysAgo(2),
  episodeType: "FULL",
  isPremium: false,
  podcastId: overrides.podcastId,
  languageCode: overrides.languageCode ?? "fr",
  episodeNumber: overrides.episodeNumber ?? null,
  podcast: {
    id: overrides.podcastId,
    name: overrides.podcastName ?? `Show ${overrides.podcastId}`,
    slug: overrides.podcastId,
    cover: "cover.jpg",
    isPremium: false,
    primaryLanguageCode: overrides.languageCode ?? "fr",
    topics: overrides.topicId
      ? [{ topic: { id: overrides.topicId, name: overrides.topicSlug ?? overrides.topicId, slug: overrides.topicSlug ?? overrides.topicId } }]
      : [],
    categories: overrides.categoryId ? [{ categoryId: overrides.categoryId }] : [],
  },
  topics: overrides.topicId
    ? [{ topic: { id: overrides.topicId, name: overrides.topicSlug ?? overrides.topicId, slug: overrides.topicSlug ?? overrides.topicId } }]
    : [],
});

test("computeListeningSignalWeight scores completed/70% (+10), partial (+3), quick abandon <30s (-3)", () => {
  assert.equal(
    computeListeningSignalWeight({ completed: true, listenedSeconds: 100, durationSeconds: 1000 }),
    AFFINITY_WEIGHTS.COMPLETED_OR_70_PCT,
  );
  assert.equal(
    computeListeningSignalWeight({ completed: false, listenedSeconds: 700, durationSeconds: 1000 }),
    10,
  );
  assert.equal(
    computeListeningSignalWeight({ completed: false, listenedSeconds: 18, durationSeconds: 1800 }),
    -3,
  );
  assert.equal(
    computeListeningSignalWeight({ completed: false, listenedSeconds: 120, durationSeconds: 1800 }),
    3,
  );
  assert.equal(
    computeListeningSignalWeight({ completed: false, listenedSeconds: 45, durationSeconds: 1800 }),
    0,
  );
});

test("recencyDecay decays older events monotonically", () => {
  const now = Date.now();
  const recent = recencyDecay(new Date(now - 1 * 86_400_000), 21, now);
  const old = recencyDecay(new Date(now - 30 * 86_400_000), 21, now);
  assert.ok(recent > old);
  assert.ok(recent <= 1 && old > 0);
});

test("applyEightyTwentyMix enforces 80% affinity and 20% discovery interleaved", () => {
  const affinity = Array.from({ length: 10 }, (_, i) => ({ id: `aff-${i + 1}` }));
  const discovery = Array.from({ length: 5 }, (_, i) => ({ id: `disc-${i + 1}` }));

  const mixed10 = applyEightyTwentyMix(affinity, discovery, 10);
  assert.equal(mixed10.items.length, 10);
  assert.equal(mixed10.affinityCount, 8);
  assert.equal(mixed10.discoveryCount, 2);
  // Les découvertes sont entrelacées (pas toutes à la fin)
  const discPositions = mixed10.items
    .map((item, idx) => (item.id.startsWith("disc-") ? idx : -1))
    .filter(idx => idx >= 0);
  assert.deepEqual(discPositions, [4, 9]);

  // Pour limit < 5, on reste 100 % affinité
  const mixed3 = applyEightyTwentyMix(affinity, discovery, 3);
  assert.equal(mixed3.affinityCount, 3);
  assert.equal(mixed3.discoveryCount, 0);
});

test("getBamakoTimeSlot picks short formats (<20m) morning/midday and long formats (>=20m) evening", () => {
  // Africa/Bamako is UTC+00:00
  const morning = getBamakoTimeSlot(new Date("2026-12-08T08:15:00Z"));
  assert.equal(morning.slot, "MORNING");
  assert.equal(morning.maxDurationSeconds, 1200);

  const midday = getBamakoTimeSlot(new Date("2026-12-08T13:30:00Z"));
  assert.equal(midday.slot, "MIDDAY");
  assert.equal(midday.maxDurationSeconds, 1200);

  const evening = getBamakoTimeSlot(new Date("2026-12-08T20:45:00Z"));
  assert.equal(evening.slot, "EVENING");
  assert.equal(evening.minDurationSeconds, 1200);
  assert.equal(evening.maxDurationSeconds, null);
});

test("for-you applies negative signals (quick abandon + NOT_INTERESTED) and 80/20 discovery mix", async () => {
  stub(PosthogAnalyticsService, "trending", async () => ({ configured: false, episodes: [] }));
  stub(prisma.userRecommendationProfile, "findUnique", async () => ({
    personalizationActive: true,
    topicScores: {},
    categoryScores: {},
    languageScores: {},
    recentSignals: {},
  }));
  stub(prisma.userTopicPreference, "findMany", async () => []);
  stub(prisma.podcastFollow, "findMany", async () => [
    { podcastId: "pod-good", podcast: { primaryLanguageCode: "fr", topics: [{ topicId: "t-tech" }], categories: [{ categoryId: "c-tech" }] } },
    { podcastId: "pod-bad", podcast: { primaryLanguageCode: "fr", topics: [{ topicId: "t-bad" }], categories: [{ categoryId: "c-bad" }] } },
  ]);
  stub(prisma.playbackHistory, "findMany", async () => [
    {
      completed: false,
      positionSeconds: 800, // 80% -> +10
      lastPlayedAt: daysAgo(1),
      episode: {
        podcastId: "pod-good",
        durationSeconds: 1000,
        languageCode: "fr",
        topics: [{ topicId: "t-tech" }],
        podcast: { primaryLanguageCode: "fr", topics: [{ topicId: "t-tech" }], categories: [{ categoryId: "c-tech" }] },
      },
    },
    {
      completed: false,
      positionSeconds: 10, // abandon rapide < 30s -> -3
      lastPlayedAt: daysAgo(1),
      episode: {
        podcastId: "pod-bad",
        durationSeconds: 1800,
        languageCode: "fr",
        topics: [{ topicId: "t-bad" }],
        podcast: { primaryLanguageCode: "fr", topics: [{ topicId: "t-bad" }], categories: [{ categoryId: "c-bad" }] },
      },
    },
  ]);
  stub(prisma.listeningSession, "findMany", async () => []);
  stub(prisma.episodeLike, "findMany", async () => []);
  stub(prisma.savedEpisode, "findMany", async () => []);
  stub(prisma.userContentFeedback, "findMany", async () => [
    {
      action: "NOT_INTERESTED",
      createdAt: daysAgo(1),
      podcastId: "pod-bad",
      episode: {
        podcastId: "pod-bad",
        durationSeconds: 1800,
        languageCode: "fr",
        topics: [{ topicId: "t-bad" }],
        podcast: { primaryLanguageCode: "fr", topics: [{ topicId: "t-bad" }], categories: [{ categoryId: "c-bad" }] },
      },
      podcast: null,
    },
  ]);

  const good1 = makeEpisode({ id: "ep-good-1", podcastId: "pod-good", topicId: "t-tech", categoryId: "c-tech" });
  const good2 = makeEpisode({ id: "ep-good-2", podcastId: "pod-good", topicId: "t-tech", categoryId: "c-tech" });
  const techOther = makeEpisode({ id: "ep-tech-other", podcastId: "pod-tech-2", topicId: "t-tech", categoryId: "c-tech" });
  const bad1 = makeEpisode({ id: "ep-bad-1", podcastId: "pod-bad", topicId: "t-bad", categoryId: "c-bad" });
  const discovery1 = makeEpisode({ id: "ep-disc-1", podcastId: "pod-new-music", topicId: "t-music", categoryId: "c-music" });

  stub(prisma.episodeDailyStats, "groupBy", async () => [{ episodeId: "ep-disc-1", _sum: { plays: 99 } }]);
  stub(prisma.episode, "findMany", async (query: any) => {
    const raw = JSON.stringify(query.where);
    if (raw.includes('"notIn":["pod-good","pod-bad"]')) return [discovery1];
    if (raw.includes('"OR"')) return [bad1, good1, good2, techOther];
    return [discovery1];
  });

  const res = await PosthogRecommendationService.forYou({
    userId: "u-1",
    topics: [],
    recentEpisodeIds: [],
    limit: 5,
  });

  assert.equal(res.source, "personalized");
  assert.equal(res.items.length, 5);
  assert.equal(res.mix.affinityCount, 4);
  assert.equal(res.mix.discoveryCount, 1);
  // pod-good doit devancer pod-bad (pénalisé par abandon rapide + NOT_INTERESTED)
  const ids = res.items.map(i => i.id);
  assert.ok(ids.indexOf("ep-good-1") < ids.indexOf("ep-bad-1"));
  assert.ok(ids.includes("ep-disc-1"), "20% discovery item must be included");
});

test("for-you supports guest personalization via recentPodcastIds without authentication", async () => {
  stub(PosthogAnalyticsService, "trending", async () => ({ configured: false, episodes: [] }));
  stub(prisma.podcast, "findMany", async () => [
    {
      id: "pod-guest-fav",
      primaryLanguageCode: "bm",
      topics: [{ topicId: "t-histoire" }],
      categories: [{ categoryId: "c-culture" }],
    },
  ]);
  const epMatch = makeEpisode({ id: "ep-match", podcastId: "pod-guest-fav", topicId: "t-histoire", categoryId: "c-culture", languageCode: "bm" });
  const epOther = makeEpisode({ id: "ep-other", podcastId: "pod-other", topicId: "t-sport", categoryId: "c-sport" });

  stub(prisma.episodeDailyStats, "groupBy", async () => []);
  stub(prisma.episode, "findMany", async (query: any) => {
    if (JSON.stringify(query.where).includes("pod-guest-fav")) return [epMatch];
    return [epOther];
  });

  const res = await PosthogRecommendationService.forYou({
    topics: [],
    recentEpisodeIds: [],
    recentPodcastIds: ["pod-guest-fav"],
    limit: 2,
  });

  assert.equal(res.source, "personalized");
  assert.equal(res.items[0].id, "ep-match");
});

test("shelves returns Because You Listened, Listeners Also Listen (SQL) and By Moment shelves", async () => {
  const seedPodcast = {
    id: "pod-seed",
    name: "Voix de Bamako",
    slug: "voix-de-bamako",
    cover: "seed.jpg",
    primaryLanguageCode: "fr",
    topics: [{ topicId: "t-culture" }],
    categories: [{ categoryId: "c-culture" }],
  };

  stub(prisma.playbackHistory, "findMany", async () => [
    { completed: true, positionSeconds: 1800, lastPlayedAt: daysAgo(1), episode: { durationSeconds: 1800, podcast: seedPodcast } },
  ]);
  stub(prisma.podcastFollow, "findMany", async () => []);
  stub(prisma.category, "findMany", async () => []);
  stub(prisma, "$queryRaw", async () => [{ podcastId: "pod-co", coListeners: 14 }]);

  const epSimilar = makeEpisode({ id: "ep-sim", podcastId: "pod-sim", topicId: "t-culture", categoryId: "c-culture", durationSeconds: 900 });
  const epCo = makeEpisode({ id: "ep-co", podcastId: "pod-co", topicId: "t-musique", categoryId: "c-culture", durationSeconds: 1500 });
  const epShortMorning = makeEpisode({ id: "ep-short", podcastId: "pod-matin", durationSeconds: 600 });

  stub(prisma.episode, "findMany", async (query: any) => {
    const raw = JSON.stringify(query.where);
    if (raw.includes('"podcastId":{"in":["pod-co"]}')) return [epCo];
    if (raw.includes('"durationSeconds"')) return [epShortMorning];
    if (raw.includes('"notIn":["pod-seed"]')) return [];
    return [epSimilar];
  });

  const res = await PosthogRecommendationService.shelves({
    userId: "u-1",
    limit: 4,
    seed: "visit-fixed-1",
    now: new Date("2026-12-08T08:00:00Z"), // 08:00 Africa/Bamako -> MORNING (< 20 min)
  });

  assert.equal(res.timezone, "Africa/Bamako");
  assert.equal(res.timeSlot, "MORNING");
  assert.equal(res.seed, "visit-fixed-1");
  assert.equal(res.shelves.length, 3);

  const becauseShelf = res.shelves.find(s => s.type === "BECAUSE_YOU_LISTENED");
  assert.ok(becauseShelf);
  assert.match(becauseShelf.title, /Parce que tu as écouté Voix de Bamako/);
  assert.equal(becauseShelf.items[0].id, "ep-sim");

  const coShelf = res.shelves.find(s => s.type === "LISTENERS_ALSO_LISTEN");
  assert.ok(coShelf);
  assert.match(coShelf.title, /Les auditeurs de Voix de Bamako écoutent aussi/);
  assert.equal(coShelf.items[0].id, "ep-co");

  const momentShelf = res.shelves.find(s => s.type === "BY_MOMENT");
  assert.ok(momentShelf);
  assert.equal(momentShelf.items[0].id, "ep-short");
});

test("resolveVisitSeed uses explicit seed or 15-minute bucket and applyControlledTopShuffle varies top 20 safely", () => {
  assert.equal(resolveVisitSeed("session-abc"), "session-abc");
  assert.equal(resolveVisitSeed(42), "42");
  const t1 = new Date("2026-12-08T10:02:00Z");
  const t2 = new Date("2026-12-08T10:14:00Z");
  const t3 = new Date("2026-12-08T10:16:00Z");
  assert.equal(resolveVisitSeed(undefined, t1), resolveVisitSeed(undefined, t2));
  assert.notEqual(resolveVisitSeed(undefined, t1), resolveVisitSeed(undefined, t3));

  const ranked = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `top-${i}`, score: 20 - i * 0.2 })),
    { id: "penalized", score: -10 },
  ];
  const orderA = applyControlledTopShuffle(ranked, createSeededRng("seed-A"), { topK: 20, maxJitter: 4.0 }).map(x => x.id);
  const orderA2 = applyControlledTopShuffle(ranked, createSeededRng("seed-A"), { topK: 20, maxJitter: 4.0 }).map(x => x.id);
  const orderB = applyControlledTopShuffle(ranked, createSeededRng("seed-B"), { topK: 20, maxJitter: 4.0 }).map(x => x.id);

  assert.deepEqual(orderA, orderA2, "Same seed must be deterministic");
  assert.notDeepEqual(orderA, orderB, "Different seeds must vary top ordering");
  assert.equal(orderA[orderA.length - 1], "penalized", "Penalized item must stay at the bottom");
  assert.equal(orderB[orderB.length - 1], "penalized", "Penalized item must stay at the bottom");
});

test("shelves rotates anchors among top 5 shows, rotates shelf order, and adds thematic shelves across seeds", async () => {
  const favorites = Array.from({ length: 5 }, (_, i) => ({
    id: `pod-fav-${i + 1}`,
    name: `Émission Favorite ${i + 1}`,
    slug: `emission-fav-${i + 1}`,
    cover: `cover-${i + 1}.jpg`,
    primaryLanguageCode: "fr",
    topics: [{ topicId: "t-culture" }],
    categories: [{ categoryId: "c-culture" }],
  }));

  stub(prisma.playbackHistory, "findMany", async () =>
    favorites.map((podcast, i) => ({
      completed: true,
      positionSeconds: 1800,
      lastPlayedAt: daysAgo(i + 1),
      episode: { durationSeconds: 1800, podcast },
    })),
  );
  stub(prisma.podcastFollow, "findMany", async () => []);
  stub(prisma.category, "findMany", async () => [
    { id: "c-culture", name: "Culture", slug: "culture" },
    { id: "c-tech", name: "Tech", slug: "tech" },
  ]);
  stub(prisma, "$queryRaw", async () => [{ podcastId: "pod-co", coListeners: 9 }]);

  const epPool = Array.from({ length: 12 }, (_, i) =>
    makeEpisode({
      id: `ep-pool-${i + 1}`,
      podcastId: `pod-other-${(i % 6) + 1}`,
      topicId: "t-culture",
      categoryId: i % 2 === 0 ? "c-culture" : "c-tech",
      durationSeconds: 700,
    }),
  );
  const epCo = makeEpisode({ id: "ep-co", podcastId: "pod-co", topicId: "t-culture", durationSeconds: 1500 });

  stub(prisma.episode, "findMany", async (query: any) => {
    const raw = JSON.stringify(query.where);
    if (raw.includes('"podcastId":{"in":["pod-co"]}')) return [epCo];
    return epPool;
  });

  const becauseAnchors = new Set<string>();
  const coAnchors = new Set<string>();
  const shelfOrders = new Set<string>();
  const thematicTypes = new Set<string>();

  for (let i = 1; i <= 25; i++) {
    const res = await PosthogRecommendationService.shelves({
      userId: "u-rot",
      limit: 6,
      seed: `visit-${i}`,
      now: new Date("2026-12-08T09:00:00Z"),
    });
    const because = res.shelves.find(s => s.type === "BECAUSE_YOU_LISTENED");
    const co = res.shelves.find(s => s.type === "LISTENERS_ALSO_LISTEN");
    if (because?.seedPodcast) becauseAnchors.add(because.seedPodcast.id);
    if (co?.seedPodcast) coAnchors.add(co.seedPodcast.id);
    if (because?.seedPodcast && co?.seedPodcast) {
      assert.notEqual(because.seedPodcast.id, co.seedPodcast.id, "With 5 favorites, anchors should differ");
    }
    shelfOrders.add(res.shelves.map(s => s.type).join(">"));
    for (const s of res.shelves) {
      if (s.type === "CATEGORY_MOOD" || s.type === "DAILY_DISCOVERIES") {
        thematicTypes.add(s.type);
      }
    }
  }

  assert.ok(becauseAnchors.size >= 3, `Expected anchor rotation across >=3 favorites, got ${becauseAnchors.size}`);
  assert.ok(coAnchors.size >= 3, `Expected co-listen anchor rotation across >=3 favorites, got ${coAnchors.size}`);
  assert.ok(shelfOrders.size >= 3, `Expected shelf order rotation, got ${shelfOrders.size} orders`);
  assert.ok(thematicTypes.has("CATEGORY_MOOD"), "Expected occasional CATEGORY_MOOD ('Ambiance [Catégorie]') shelf");
  assert.ok(thematicTypes.has("DAILY_DISCOVERIES"), "Expected occasional DAILY_DISCOVERIES ('Découvertes du jour') shelf");
});

test("for-you varies top 20 ordering deterministically by seed while keeping results relevant", async () => {
  stub(PosthogAnalyticsService, "trending", async () => ({ configured: false, episodes: [] }));
  stub(prisma.episodeDailyStats, "groupBy", async () => []);

  const candidates = Array.from({ length: 12 }, (_, i) =>
    makeEpisode({
      id: `ep-tech-${i + 1}`,
      podcastId: `pod-tech-${i + 1}`,
      topicId: "t-tech",
      topicSlug: "tech",
      categoryId: "c-tech",
      publishedAt: daysAgo(1 + (i % 3)),
    }),
  );
  stub(prisma.episode, "findMany", async () => candidates);

  const run1a = await PosthogRecommendationService.forYou({
    topics: ["tech"],
    recentEpisodeIds: [],
    limit: 8,
    seed: "session-alpha",
    now: new Date("2026-12-08T12:00:00Z"),
  });
  const run1b = await PosthogRecommendationService.forYou({
    topics: ["tech"],
    recentEpisodeIds: [],
    limit: 8,
    seed: "session-alpha",
    now: new Date("2026-12-08T12:00:00Z"),
  });
  const run2 = await PosthogRecommendationService.forYou({
    topics: ["tech"],
    recentEpisodeIds: [],
    limit: 8,
    seed: "session-beta",
    now: new Date("2026-12-08T12:00:00Z"),
  });

  assert.equal(run1a.seed, "session-alpha");
  assert.equal(run2.seed, "session-beta");
  assert.deepEqual(run1a.items.map(i => i.id), run1b.items.map(i => i.id));
  assert.notDeepEqual(run1a.items.map(i => i.id), run2.items.map(i => i.id));
});

test("upNext prioritizes next episode of the same podcast, then falls back to closest unplayed episode", async () => {
  const current = {
    id: "ep-1",
    podcastId: "pod-a",
    seasonId: null,
    episodeNumber: 1,
    publishedAt: daysAgo(10),
    languageCode: "fr",
    topics: [{ topicId: "t-tech" }],
    podcast: { id: "pod-a", name: "Tech Show", primaryLanguageCode: "fr", topics: [{ topicId: "t-tech" }], categories: [{ categoryId: "c-tech" }] },
  };
  const ep2Same = makeEpisode({ id: "ep-2", podcastId: "pod-a", episodeNumber: 2, publishedAt: daysAgo(5), topicId: "t-tech" });
  const ep3Same = makeEpisode({ id: "ep-3", podcastId: "pod-a", episodeNumber: 3, publishedAt: daysAgo(2), topicId: "t-tech" });
  const epSimilarOther = makeEpisode({ id: "ep-sim-tech", podcastId: "pod-b", topicId: "t-tech", categoryId: "c-tech" });

  stub(prisma.episode, "findUnique", async () => current);
  stub(PosthogAnalyticsService, "trending", async () => ({ configured: false, episodes: [] }));
  stub(prisma.episodeDailyStats, "groupBy", async () => []);

  // Cas 1 : suite de la même émission disponible
  stub(prisma.episode, "findMany", async (query: any) => {
    const raw = JSON.stringify(query.where);
    if (raw.includes('"podcastId":"pod-a"')) return [ep3Same, ep2Same];
    if (raw.includes('"not":"pod-a"')) return [epSimilarOther];
    return [];
  });

  const resSame = await PosthogRecommendationService.upNext("ep-1", { userId: "u-1", limit: 3 });
  assert.equal(resSame.strategy, "same_podcast");
  assert.equal(resSame.nextEpisode?.id, "ep-2");
  assert.deepEqual(resSame.queue.map(q => q.id), ["ep-2", "ep-3", "ep-sim-tech"]);

  // Cas 2 : plus d'épisode non écouté dans la même émission -> épisode le plus proche
  stub(prisma.episode, "findMany", async (query: any) => {
    const raw = JSON.stringify(query.where);
    if (raw.includes('"podcastId":"pod-a"')) return [];
    if (raw.includes('"not":"pod-a"')) return [epSimilarOther];
    return [];
  });

  const resSimilar = await PosthogRecommendationService.upNext("ep-1", { userId: "u-1", limit: 2 });
  assert.equal(resSimilar.strategy, "similar_content");
  assert.equal(resSimilar.nextEpisode?.id, "ep-sim-tech");
});

test("HTTP routes expose /shelves, /for-you (with seed), /up-next/:episodeId and /feedback on both /api and /api/v1", async () => {
  stub(prisma.user, "findUnique", async () => ({ isSuspended: false }));
  stub(prisma.playbackHistory, "findMany", async () => []);
  stub(prisma.podcastFollow, "findMany", async () => []);
  stub(prisma.category, "findMany", async () => []);
  stub(prisma.episode, "findMany", async () => [makeEpisode({ id: "ep-m", podcastId: "pod-m", durationSeconds: 900 })]);
  stub(prisma.episode, "findUnique", async (q: any) =>
    q.where.id === "ep-1"
      ? {
          id: "ep-1",
          podcastId: "pod-a",
          seasonId: null,
          episodeNumber: 1,
          publishedAt: daysAgo(5),
          languageCode: "fr",
          topics: [],
          podcast: { id: "pod-a", name: "Show A", primaryLanguageCode: "fr", topics: [], categories: [] },
        }
      : null,
  );
  stub(PosthogAnalyticsService, "trending", async () => ({ configured: false, episodes: [] }));
  stub(prisma.episodeDailyStats, "groupBy", async () => []);

  const recorded: any[] = [];
  stub(UserProfileService, "recordFeedback", async (userId: string, targetType: string, targetId: string, action: string, extra?: any) => {
    const entry = { userId, targetType, targetId, action, extra };
    recorded.push(entry);
    return entry;
  });

  const app = express();
  app.use(express.json());
  app.use("/api/v1", posthogRouter);
  app.use("/api", posthogRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(err.status || 500).json({ success: false, error: { code: err.code || "ERROR", message: err.message } });
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const token = jwt.sign({ id: "listener-1", email: "salika@example.com", roles: ["USER"] }, JWT_SECRET);

  try {
    for (const prefix of ["/api", "/api/v1"]) {
      const shelvesRes = await fetch(`${base}${prefix}/recommendations/shelves?seed=visit-42`);
      assert.equal(shelvesRes.status, 200);
      const shelvesBody = await shelvesRes.json();
      assert.equal(shelvesBody.data.timezone, "Africa/Bamako");
      assert.equal(shelvesBody.data.seed, "visit-42");

      const forYouRes = await fetch(`${base}${prefix}/recommendations/for-you?seed=visit-42`);
      assert.equal(forYouRes.status, 200);
      const forYouBody = await forYouRes.json();
      assert.equal(forYouBody.data.seed, "visit-42");

      const upNextRes = await fetch(`${base}${prefix}/recommendations/up-next/ep-1`);
      assert.equal(upNextRes.status, 200);
      const upNextBody = await upNextRes.json();
      assert.equal(upNextBody.data.episodeId, "ep-1");

      const missingRes = await fetch(`${base}${prefix}/recommendations/up-next/does-not-exist`);
      assert.equal(missingRes.status, 404);

      // Feedback sans auth -> 401
      const unauthFb = await fetch(`${base}${prefix}/recommendations/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ episodeId: "ep-1", action: "NOT_INTERESTED" }),
      });
      assert.equal(unauthFb.status, 401);

      // Feedback avec nouveau payload { episodeId, podcastId, action: "NOT_INTERESTED" }
      const fbRes = await fetch(`${base}${prefix}/recommendations/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ episodeId: "ep-1", podcastId: "pod-a", action: "NOT_INTERESTED" }),
      });
      assert.equal(fbRes.status, 200);
    }

    assert.equal(recorded.length, 2);
    assert.deepEqual(recorded[0], {
      userId: "listener-1",
      targetType: "EPISODE",
      targetId: "ep-1",
      action: "NOT_INTERESTED",
      extra: { podcastId: "pod-a" },
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
