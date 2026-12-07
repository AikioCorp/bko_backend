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

test("for-you combines topics/follows, avoids duplicates and excludes history and hidden content", async () => {
  configure(""); const queries: any[] = [];
  stub(prisma.userRecommendationProfile, "findUnique", async () => ({ personalizationActive: true }));
  stub(prisma.episodeDailyStats, "groupBy", async () => []);
  stub(prisma.episode, "findMany", async (query: any) => {
    queries.push(query); const id = `ep${queries.length}`; return [card(id)];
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
  assert.ok(JSON.stringify(queries[2]).includes('"followers":{"some":{"userId":"user"}}'));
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
