import { createHash } from "node:crypto";
import { prisma } from "../config/prisma.js";

type Row = (string | number | null)[];
export type EpisodePlays = { episodeId: string; plays: number };
const count = (value: unknown) => Number.isFinite(Number(value)) ? Math.max(0, Number(value) || 0) : 0;
const since = (days: number) => new Date(Date.now() - days * 86_400_000);

/** Server-only, bounded aggregate queries. No visitor data or key reaches clients. */
export class PosthogAnalyticsService {
  private static cache = new Map<string, { expires: number; rows: Row[] | null }>();
  private static pending = new Map<string, Promise<Row[] | null>>();

  static settings() {
    return {
      key: process.env.POSTHOG_PERSONAL_API_KEY?.trim() || "",
      projectId: process.env.POSTHOG_PROJECT_ID?.trim() || "797046",
      host: (process.env.POSTHOG_HOST?.trim() || "https://us.posthog.com").replace(/\/+$/, ""),
    };
  }

  static clearCache() {
    this.cache.clear();
  }

  private static async query(sql: string, ttl: number): Promise<Row[] | null> {
    const { key, projectId, host } = this.settings();
    if (!key) return null;
    const cacheKey = createHash("sha256").update(JSON.stringify([key, projectId, host, sql, ttl])).digest("hex");
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.rows;
    const inFlight = this.pending.get(cacheKey);
    if (inFlight) return inFlight;
    const request = (async () => {
      let rows: Row[] | null = null;
      try {
        const response = await fetch(`${host}/api/projects/${encodeURIComponent(projectId)}/query/`, {
          method: "POST",
          redirect: "error",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query: { kind: "HogQLQuery", query: sql } }),
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) throw new Error("PostHog unavailable");
        const body = await response.json() as { results?: Row[]; error?: unknown };
        if (body.error || !Array.isArray(body.results) || !body.results.every(Array.isArray)) {
          throw new Error("Invalid PostHog response");
        }
        rows = body.results;
      } catch {
        // Short negative cache prevents a failing provider from blocking every request.
        // Never log the response or headers: they may contain credentials or visitor data.
      }
      for (const [id, entry] of this.cache) if (entry.expires <= Date.now()) this.cache.delete(id);
      if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(cacheKey, { rows, expires: Date.now() + (rows ? ttl : 30_000) });
      return rows;
    })();
    this.pending.set(cacheKey, request);
    try { return await request; } finally { this.pending.delete(cacheKey); }
  }

  private static playsQuery(days: number) {
    return `SELECT coalesce(properties.episodeId, properties.episode_id) AS episodeId, count() AS plays
      FROM events WHERE timestamp >= now() - INTERVAL ${days} DAY AND timestamp <= now()
      AND event = 'episode_played' AND notEmpty(toString(episodeId))
      GROUP BY episodeId ORDER BY plays DESC, episodeId ASC LIMIT 100`;
  }

  static async trending(): Promise<{ configured: boolean; episodes: EpisodePlays[] }> {
    const rows = await this.query(this.playsQuery(7), 3_600_000);
    return { configured: rows !== null, episodes: (rows || []).map(row => ({ episodeId: String(row[0]), plays: count(row[1]) })) };
  }

  static async admin(days: 7 | 30) {
    const period = `timestamp >= now() - INTERVAL ${days} DAY AND timestamp <= now()`;
    const [overview, episodes, topics, funnel] = await Promise.all([
      this.query(`SELECT uniq(distinct_id), countIf(event = 'episode_played'),
        countIf(properties.$lib IN ('web', 'js', 'posthog-js') OR properties.platform = 'web'),
        countIf(properties.$lib IN ('flutter', 'posthog-flutter', 'posthog_flutter', 'android', 'ios') OR properties.platform IN ('mobile', 'android', 'ios'))
        FROM events WHERE ${period}`, 600_000),
      this.query(this.playsQuery(days), 600_000),
      this.query(`SELECT properties.topic AS topic, count() AS count FROM events
        WHERE ${period} AND event = 'topic_selected' AND notEmpty(toString(topic))
        GROUP BY topic ORDER BY count DESC, topic ASC LIMIT 10`, 600_000),
      this.query(`SELECT
        countIf(event = '$pageview' AND match(properties.$current_url, '^https?://[^/]+/tarifs/?([?#].*)?$')),
        countIf(event = '$pageview' AND match(properties.$current_url, '^https?://[^/]+/premium/?([?#].*)?$')),
        countIf(event = '$pageview' AND match(properties.$current_url, '^https?://[^/]+/(become-creator|devenir-createur)/?([?#].*)?$')),
        countIf(event = 'studio_booking_submitted') FROM events WHERE ${period}`, 600_000),
    ]);
    const replayUrl = `${this.settings().host}/project/${encodeURIComponent(this.settings().projectId)}/replay/home`;
    if (!overview?.length || !episodes || !topics || !funnel?.length) {
      return { ...await this.dbAdmin(days), replayUrl };
    }
    const titles = await prisma.episode.findMany({
      where: { id: { in: episodes.map(row => String(row[0])) } }, select: { id: true, title: true },
    });
    const titleMap = new Map(titles.map(episode => [episode.id, episode.title]));
    return {
      configured: true, source: "posthog" as const, periodDays: days,
      overview: { activeUsers: count(overview[0][0]), totalPlays: count(overview[0][1]), webEvents: count(overview[0][2]), mobileEvents: count(overview[0][3]) },
      topEpisodes: episodes.filter(row => titleMap.has(String(row[0]))).slice(0, 10)
        .map(row => ({ episodeId: String(row[0]), title: titleMap.get(String(row[0]))!, plays: count(row[1]) })),
      topTopics: topics.map(row => ({ topic: String(row[0]), count: count(row[1]) })),
      funnel: { tarifsViews: count(funnel[0][0]), premiumViews: count(funnel[0][1]), becomeCreatorViews: count(funnel[0][2]), studioBookings: count(funnel[0][3]) },
      replayUrl,
    };
  }

  private static async dbAdmin(days: 7 | 30) {
    const start = since(days);
    const [stats, active, rankings, studioBookings] = await Promise.all([
      prisma.episodeDailyStats.aggregate({ where: { date: { gte: start } }, _sum: { plays: true } }),
      prisma.playbackHistory.groupBy({ by: ["userId"], where: { lastPlayedAt: { gte: start } } }),
      prisma.episodeDailyStats.groupBy({ by: ["episodeId"], where: { date: { gte: start } },
        _sum: { plays: true }, orderBy: { _sum: { plays: "desc" } }, take: 10 }),
      prisma.studioBooking.count({ where: { createdAt: { gte: start } } }),
    ]);
    const episodes = await prisma.episode.findMany({ where: { id: { in: rankings.map(row => row.episodeId) } }, select: { id: true, title: true } });
    const titles = new Map(episodes.map(episode => [episode.id, episode.title]));
    return {
      configured: false, source: "database" as const, periodDays: days,
      overview: { activeUsers: active.length, totalPlays: stats._sum.plays || 0, webEvents: 0, mobileEvents: 0 },
      topEpisodes: rankings.filter(row => titles.has(row.episodeId)).map(row => ({ episodeId: row.episodeId, title: titles.get(row.episodeId)!, plays: row._sum.plays || 0 })),
      topTopics: [] as { topic: string; count: number }[],
      funnel: { tarifsViews: 0, premiumViews: 0, becomeCreatorViews: 0, studioBookings },
    };
  }
}
