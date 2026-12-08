import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../src/config/prisma.js";
import { JWT_SECRET } from "../src/config/jwt.js";
import { PermissionService } from "../src/services/permission.service.js";
import { invalidateAccountStatusCache } from "../src/middlewares/auth.middleware.js";
import { PosthogAnalyticsService as Analytics } from "../src/services/posthog-analytics.service.js";
import { PosthogRecommendationService as Recommendations } from "../src/modules/recommendations/posthog-recommendation.service.js";
import { posthogRouter } from "../src/modules/recommendations/posthog.routes.js";

const restore: (() => void)[] = [];
function stub(target: any, key: string, replacement: any) {
  const original = target[key]; target[key] = replacement;
  restore.push(() => { target[key] = original; });
}
function configure(key = "test-server-only-key") {
  for (const name of ["POSTHOG_PERSONAL_API_KEY", "POSTHOG_HOST", "POSTHOG_PROJECT_ID"]) {
    const original = process.env[name];
    restore.push(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
  process.env.POSTHOG_PERSONAL_API_KEY = key;
  delete process.env.POSTHOG_HOST; delete process.env.POSTHOG_PROJECT_ID;
  Analytics.clearCache();
}
afterEach(() => { restore.reverse().forEach(fn => fn()); restore.length = 0; Analytics.clearCache(); invalidateAccountStatusCache(); });
const card = (id: string) => ({ id, title: id, slug: id, podcastId: "pod", topics: [] });
function dbFallback() {
  stub(prisma.episodeDailyStats, "aggregate", async () => ({ _sum: { plays: 42 } }));
  stub(prisma.playbackHistory, "groupBy", async () => [{ userId: "user" }]);
  stub(prisma.episodeDailyStats, "groupBy", async () => [{ episodeId: "ep", _sum: { plays: 42 } }]);
  stub(prisma.studioBooking, "count", async () => 3);
  stub(prisma.episode, "findMany", async () => [{ id: "ep", title: "Episode" }]);
}

test("admin without a key makes no network call and returns truthful DB fallback", async () => {
  configure(""); dbFallback();
  stub(globalThis, "fetch", async () => { assert.fail("No network without key"); });
  const result = await Analytics.admin(30);
  assert.equal(result.configured, false); assert.equal(result.periodDays, 30);
  assert.deepEqual(result.overview, { activeUsers: 1, totalPlays: 42, webEvents: 0, mobileEvents: 0 });
  assert.equal(result.funnel.studioBookings, 3); assert.deepEqual(result.topTopics, []);
  assert.equal(result.replayUrl, "https://us.posthog.com/project/797046/replay/home");
});

test("admin HogQL uses tracked properties, enriches titles, caches and isolates periods", async () => {
  configure(); let calls = 0;
  stub(globalThis, "fetch", async (url: string, init: any) => {
    calls++;
    assert.equal(url, "https://us.posthog.com/api/projects/797046/query/");
    assert.equal(init.headers.Authorization, "Bearer test-server-only-key");
    assert.equal(init.redirect, "error"); assert.ok(init.signal);
    const body = JSON.parse(init.body); assert.equal(body.query.kind, "HogQLQuery");
    const sql = body.query.query;
    const results = sql.includes("uniq(distinct_id)") ? [[4, 12, 20, 8]]
      : sql.includes("GROUP BY episodeId") ? [["gone", 15], ["ep", 12]]
      : sql.includes("topic_selected") ? [["culture", 6]] : [[7, 5, 3, 2]];
    return Response.json({ results });
  });
  stub(prisma.episode, "findMany", async () => [{ id: "ep", title: "Culture" }]);
  const [result] = await Promise.all([Analytics.admin(7), Analytics.admin(7)]);
  assert.equal(calls, 4); assert.equal(result.configured, true);
  assert.deepEqual(result.overview, { activeUsers: 4, totalPlays: 12, webEvents: 20, mobileEvents: 8 });
  assert.deepEqual(result.topEpisodes, [{ episodeId: "ep", title: "Culture", plays: 12 }]);
  assert.deepEqual(result.topTopics, [{ topic: "culture", count: 6 }]);
  assert.deepEqual(result.funnel, { tarifsViews: 7, premiumViews: 5, becomeCreatorViews: 3, studioBookings: 2 });
  await Analytics.admin(7); assert.equal(calls, 4);
  await Analytics.admin(30); assert.equal(calls, 8);
  assert.ok(!JSON.stringify(result).includes("test-server-only-key"));
});

test("PostHog HTTP, timeout, invalid JSON and missing results all fall back", async () => {
  configure(); dbFallback(); let calls = 0;
  const failures = [async () => new Response("denied", { status: 403 }),
    async () => { throw new DOMException("timeout", "TimeoutError"); },
    async () => new Response("invalid json"), async () => Response.json({ results: null })];
  for (const fail of failures) {
    Analytics.clearCache();
    stub(globalThis, "fetch", async () => { calls++; return fail(); });
    const result = await Analytics.admin(7); assert.equal(result.configured, false);
    const previous = calls; await Analytics.admin(7); assert.equal(calls, previous, "Failures have a cooldown");
  }
});

test("cache expires after one hour for trends and ten minutes for admin", async () => {
  configure(); const start = Date.now(); let now = start; let calls = 0;
  stub(Date, "now", () => now);
  stub(globalThis, "fetch", async () => { calls++; return Response.json({ results: [["ep", 1]] }); });
  await Analytics.trending(); await Analytics.trending(); assert.equal(calls, 1);
  now += 3_600_001; await Analytics.trending(); assert.equal(calls, 2);
  stub(prisma.episode, "findMany", async () => [{ id: "ep", title: "Episode" }]);
  await Analytics.admin(7); const before = calls;
  now += 600_001; await Analytics.admin(7); assert.equal(calls, before + 4);
});

test("trends preserve PostHog ranking and fill sparse results from DB popularity and recency", async () => {
  configure();
  stub(globalThis, "fetch", async () => Response.json({ results: [["b", 8], ["a", 5], ["unpublished", 4]] }));
  const queries: any[] = [];
  stub(prisma.episode, "findMany", async (query: any) => {
    queries.push(query);
    const criteria = query.where.AND[1].AND[1].id;
    return criteria.in?.includes("b") ? [card("a"), card("b")]
      : criteria.in ? [card("c")] : [card("d")];
  });
  stub(prisma.episodeDailyStats, "groupBy", async () => [{ episodeId: "c", _sum: { plays: 4 } }]);
  const result = await Recommendations.trending(4);
  assert.deepEqual(result.items.map(item => item.id), ["b", "a", "c", "d"]);
  assert.equal(result.source, "mixed"); assert.equal(result.configured, true);
  for (const query of queries) {
    assert.equal(query.where.AND[0].status, "PUBLISHED");
    assert.equal(query.where.AND[0].podcast.status, "PUBLISHED");
    assert.equal(query.select.mediaSources, undefined);
  }
});

test("unconfigured trending falls back to DB and handles an empty catalogue", async () => {
  configure("");
  stub(prisma.episodeDailyStats, "groupBy", async () => []);
  stub(prisma.episode, "findMany", async () => []);
  const result = await Recommendations.trending(12);
  assert.equal(result.configured, false); assert.equal(result.source, "database"); assert.deepEqual(result.items, []);
});

function stubEmptyUserSignals() {
  stub(prisma.userTopicPreference, "findMany", async () => []);
  stub(prisma.podcastFollow, "findMany", async () => []);
  stub(prisma.playbackHistory, "findMany", async () => []);
  stub(prisma.listeningSession, "findMany", async () => []);
  stub(prisma.episodeLike, "findMany", async () => []);
  stub(prisma.savedEpisode, "findMany", async () => []);
}

test("for-you combines topics/follows, avoids duplicates and excludes history and hidden content", async () => {
  configure(""); const queries: any[] = [];
  stub(prisma.userRecommendationProfile, "findUnique", async () => ({ personalizationActive: true }));
  stubEmptyUserSignals();
  stub(prisma.episodeDailyStats, "groupBy", async () => []);
  stub(prisma.episode, "findMany", async (query: any) => {
    queries.push(query);
    return queries.length === 1
      ? [card("ep1"), card("ep2"), card("ep1")]
      : [card("ep3"), card("ep4")];
  });
  const result = await Recommendations.forYou({ userId: "user", topics: ["culture"], recentEpisodeIds: ["seen"], limit: 4 });
  assert.equal(result.source, "personalized"); assert.equal(result.items.length, 4);
  assert.equal(new Set(result.items.map(item => item.id)).size, 4);
  const exclusions = queries[0].where.AND[1].AND[0];
  assert.deepEqual(exclusions.id.notIn, ["seen"]);
  assert.deepEqual(exclusions.histories, { none: { userId: "user" } });
  assert.deepEqual(exclusions.listeningSessions, { none: { userId: "user" } });
  assert.equal(exclusions.podcast.contentFeedback.none.action, "HIDE_PODCAST");
  assert.ok(JSON.stringify(queries[0]).includes('"slug":{"in":["culture"]}'));
  assert.ok(JSON.stringify(queries[0]).includes('"followers":{"some":{"userId":"user"}}'));
});

test("for-you ranks personalized content differently for a logged-in listener vs an anonymous guest", async () => {
  configure("");
  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

  // Catalogue: 2 popular generic episodes (sport) + 3 episodes matching user's tech/culture listening history, likes & follows
  const epSportHot1 = {
    id: "ep-sport-hot-1", title: "Foot Bamako", slug: "ep-sport-hot-1", summary: null, cover: null,
    durationSeconds: 1800, publishedAt: daysAgo(1), episodeType: "FULL", isPremium: false, podcastId: "pod-sport",
    podcast: { id: "pod-sport", name: "Sport FM", slug: "sport-fm", cover: null, isPremium: false, topics: [{ topic: { id: "t-sport", name: "Sport", slug: "sport" } }], categories: [{ categoryId: "cat-sport" }] },
    topics: [{ topic: { id: "t-sport", name: "Sport", slug: "sport" } }],
  };
  const epSportHot2 = {
    id: "ep-sport-hot-2", title: "Basket Mali", slug: "ep-sport-hot-2", summary: null, cover: null,
    durationSeconds: 1500, publishedAt: daysAgo(1), episodeType: "FULL", isPremium: false, podcastId: "pod-sport",
    podcast: { id: "pod-sport", name: "Sport FM", slug: "sport-fm", cover: null, isPremium: false, topics: [{ topic: { id: "t-sport", name: "Sport", slug: "sport" } }], categories: [{ categoryId: "cat-sport" }] },
    topics: [{ topic: { id: "t-sport", name: "Sport", slug: "sport" } }],
  };
  const epTechNew = {
    id: "ep-tech-new", title: "IA à Bamako", slug: "ep-tech-new", summary: null, cover: null,
    durationSeconds: 2100, publishedAt: daysAgo(2), episodeType: "FULL", isPremium: false, podcastId: "pod-tech",
    podcast: { id: "pod-tech", name: "Tech Mali", slug: "tech-mali", cover: null, isPremium: false, topics: [{ topic: { id: "t-tech", name: "Tech", slug: "tech" } }], categories: [{ categoryId: "cat-tech" }] },
    topics: [{ topic: { id: "t-tech", name: "Tech", slug: "tech" } }],
  };
  const epCultureNew = {
    id: "ep-culture-new", title: "Kora & Griots", slug: "ep-culture-new", summary: null, cover: null,
    durationSeconds: 2400, publishedAt: daysAgo(3), episodeType: "FULL", isPremium: false, podcastId: "pod-culture",
    podcast: { id: "pod-culture", name: "Culture BKO", slug: "culture-bko", cover: null, isPremium: false, topics: [{ topic: { id: "t-culture", name: "Culture", slug: "culture" } }], categories: [{ categoryId: "cat-culture" }] },
    topics: [{ topic: { id: "t-culture", name: "Culture", slug: "culture" } }],
  };
  const epTechSimilar = {
    id: "ep-tech-similar", title: "Startups Sahel", slug: "ep-tech-similar", summary: null, cover: null,
    durationSeconds: 1900, publishedAt: daysAgo(4), episodeType: "FULL", isPremium: false, podcastId: "pod-sahel-tech",
    podcast: { id: "pod-sahel-tech", name: "Sahel Tech", slug: "sahel-tech", cover: null, isPremium: false, topics: [{ topic: { id: "t-tech", name: "Tech", slug: "tech" } }], categories: [{ categoryId: "cat-tech" }] },
    topics: [{ topic: { id: "t-tech", name: "Tech", slug: "tech" } }],
  };
  const epAlreadyListened = {
    id: "ep-tech-old-done", title: "Déjà écouté", slug: "ep-tech-old-done", summary: null, cover: null,
    durationSeconds: 1800, publishedAt: daysAgo(5), episodeType: "FULL", isPremium: false, podcastId: "pod-tech",
    podcast: { id: "pod-tech", name: "Tech Mali", slug: "tech-mali", cover: null, isPremium: false, topics: [{ topic: { id: "t-tech", name: "Tech", slug: "tech" } }], categories: [{ categoryId: "cat-tech" }] },
    topics: [{ topic: { id: "t-tech", name: "Tech", slug: "tech" } }],
  };
  const catalog = [epSportHot1, epSportHot2, epTechNew, epCultureNew, epTechSimilar, epAlreadyListened];
  const listenedIds = new Set(["ep-tech-old-done"]);

  stub(prisma.user, "findUnique", async () => ({ isSuspended: false }));
  stub(prisma.userRecommendationProfile, "findUnique", async () => ({
    personalizationActive: true,
    topicScores: { "t-tech": 2.5 },
    categoryScores: { "cat-tech": 1.5 },
    recentSignals: {},
  }));
  stub(prisma.userTopicPreference, "findMany", async () => [{ topicId: "t-culture" }]);
  stub(prisma.podcastFollow, "findMany", async () => [{
    podcastId: "pod-tech",
    podcast: { topics: [{ topicId: "t-tech" }], categories: [{ categoryId: "cat-tech" }] },
  }]);
  stub(prisma.playbackHistory, "findMany", async () => [{
    completed: true, positionSeconds: 1800, lastPlayedAt: daysAgo(1),
    episode: { podcastId: "pod-tech", topics: [{ topicId: "t-tech" }], podcast: { topics: [{ topicId: "t-tech" }], categories: [{ categoryId: "cat-tech" }] } },
  }]);
  stub(prisma.listeningSession, "findMany", async () => []);
  stub(prisma.episodeLike, "findMany", async () => [{
    createdAt: daysAgo(1),
    episode: { podcastId: "pod-culture", topics: [{ topicId: "t-culture" }], podcast: { topics: [{ topicId: "t-culture" }], categories: [{ categoryId: "cat-culture" }] } },
  }]);
  stub(prisma.savedEpisode, "findMany", async () => []);
  // Generic popularity favors Sport FM episodes
  stub(prisma.episodeDailyStats, "groupBy", async () => [
    { episodeId: "ep-sport-hot-1", _sum: { plays: 500 } },
    { episodeId: "ep-sport-hot-2", _sum: { plays: 400 } },
    { episodeId: "ep-tech-new", _sum: { plays: 20 } },
  ]);
  stub(prisma.episode, "findMany", async (query: any) => {
    const serialized = JSON.stringify(query.where);
    const excludeHistory = serialized.includes('"histories":{"none":{"userId":"listener-1"}}');
    const pool = catalog.filter(ep => !(excludeHistory && listenedIds.has(ep.id)));
    // Trending by explicit IDs
    const inIds: string[] | undefined = query.where?.AND?.[1]?.AND?.[1]?.id?.in;
    if (inIds) return pool.filter(ep => inIds.includes(ep.id));
    // Personalized candidate OR query
    const orClauses = query.where?.AND?.[1]?.AND?.[1]?.OR;
    if (Array.isArray(orClauses)) {
      return pool.filter(ep => {
        const epTopics = new Set([...ep.topics.map(t => t.topic.id), ...ep.podcast.topics.map(t => t.topic.id)]);
        const epCats = new Set(ep.podcast.categories.map(c => c.categoryId));
        return ep.podcastId === "pod-tech" || ep.podcastId === "pod-culture" || epTopics.has("t-tech") || epTopics.has("t-culture") || epCats.has("cat-tech");
      });
    }
    const notIn: string[] = query.where?.AND?.[1]?.AND?.[1]?.id?.notIn ?? [];
    return pool.filter(ep => !notIn.includes(ep.id));
  });

  const app = express();
  app.use("/api/v1", posthogRouter);
  app.use("/api", posthogRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const token = jwt.sign({ id: "listener-1", email: "salika@example.com", roles: ["USER"] }, JWT_SECRET);

  try {
    for (const prefix of ["/api", "/api/v1"]) {
      const guestRes = await fetch(`${base}${prefix}/recommendations/for-you?limit=3`);
      assert.equal(guestRes.status, 200);
      const guestData = (await guestRes.json()).data;

      const userRes = await fetch(`${base}${prefix}/recommendations/for-you?limit=3`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(userRes.status, 200);
      const userData = (await userRes.json()).data;

      const guestIds = guestData.items.map((item: any) => item.id);
      const userIds = userData.items.map((item: any) => item.id);

      assert.equal(guestData.source, "database");
      assert.deepEqual(guestIds, ["ep-sport-hot-1", "ep-sport-hot-2", "ep-tech-new"]);

      assert.equal(userData.source, "personalized");
      assert.deepEqual(userIds, ["ep-tech-new", "ep-tech-similar", "ep-culture-new"]);
      assert.notDeepEqual(userIds, guestIds);
      assert.ok(!userIds.includes("ep-tech-old-done"), "Already listened episode must be excluded");
      // Ensure internal scoring fields are stripped from public card payload
      assert.equal(userData.items[0].podcast.categories, undefined);
      assert.equal(userData.items[0].podcast.topics, undefined);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("for-you respects disabled personalization and works anonymously", async () => {
  configure(""); const queries: any[] = [];
  stub(prisma.userRecommendationProfile, "findUnique", async () => ({ personalizationActive: false }));
  stub(prisma.episodeDailyStats, "groupBy", async () => []);
  stub(prisma.episode, "findMany", async (query: any) => { queries.push(query); return []; });
  await Recommendations.forYou({ userId: "user", topics: [], recentEpisodeIds: [], limit: 12 });
  assert.ok(!JSON.stringify(queries).includes("followers"));
  queries.length = 0;
  await Recommendations.forYou({ topics: ["art"], recentEpisodeIds: [], limit: 12 });
  assert.ok(!JSON.stringify(queries).includes("followers"));
  assert.ok(!JSON.stringify(queries).includes("histories"));
});

test("input parsing bounds client-controlled lists and limits", () => {
  assert.equal(Recommendations.normalizeLimit("9999"), 50);
  assert.equal(Recommendations.normalizeLimit("0"), 1);
  for (const value of ["NaN", "-2", "3x", ["5"], {}, undefined]) assert.equal(Recommendations.normalizeLimit(value), 12);
  assert.deepEqual(Recommendations.parseList(" a,b,a, ,c ", 2), ["a", "b"]);
  assert.deepEqual(Recommendations.parseList(["a"]), []);
});

test("HTTP aliases enforce live admin permission and public optional auth", async () => {
  configure(""); dbFallback();
  stub(prisma.episodeDailyStats, "groupBy", async () => []);
  stub(prisma.episode, "findMany", async () => []);
  stub(prisma.user, "findUnique", async () => ({ isSuspended: false }));
  let allowed = false;
  stub(PermissionService, "getAccess", async () => ({ permissions: new Set(allowed ? ["dashboard.view"] : []), roles: [], isSuper: false }));
  const app = express(); app.use("/api/v1", posthogRouter); app.use("/api", posthogRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  const authorization = `Bearer ${jwt.sign({ id: "user", roles: ["ADMIN"] }, JWT_SECRET)}`;
  try {
    for (const prefix of ["/api", "/api/v1"]) {
      allowed = false;
      assert.equal((await fetch(`${base}${prefix}/admin/analytics/posthog`)).status, 401);
      assert.equal((await fetch(`${base}${prefix}/admin/analytics/posthog`, { headers: { authorization } })).status, 403);
      allowed = true;
      const admin = await fetch(`${base}${prefix}/admin/analytics/posthog?days=30`, { headers: { authorization } });
      assert.equal(admin.status, 200); assert.equal((await admin.json()).data.periodDays, 30);
      const trending = await fetch(`${base}${prefix}/recommendations/trending?limit=invalid`);
      assert.equal(trending.status, 200); assert.equal((await trending.json()).data.limit, 12);
      const forYou = await fetch(`${base}${prefix}/recommendations/for-you?topics=art`, { headers: { authorization: "Bearer invalid" } });
      assert.equal(forYou.status, 200); assert.equal(forYou.headers.get("cache-control"), "private, no-store");
    }
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
