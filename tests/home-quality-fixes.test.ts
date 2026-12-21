import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma.js";
import { PosthogAnalyticsService } from "../src/services/posthog-analytics.service.js";
import { cleanDisplayTitle, decodeHtmlEntities } from "../src/utils/text.js";
import { RssParserService } from "../src/modules/rss/rss-parser.service.js";
import { PosthogRecommendationService } from "../src/modules/recommendations/posthog-recommendation.service.js";
import { PersonalizationEngineService } from "../src/modules/recommendations/personalization-engine.service.js";
import { HeroService } from "../src/modules/discovery/hero.service.js";
import { RecommendationSectionDto } from "../src/modules/recommendations/recommendation.types.js";

const restores: Array<() => void> = [];
const stub = <T extends object, K extends keyof T>(obj: T, key: K, value: unknown) => {
  const original = obj[key];
  (obj as any)[key] = value;
  restores.push(() => {
    (obj as any)[key] = original;
  });
};

afterEach(() => {
  while (restores.length) restores.pop()!();
  PosthogAnalyticsService.clearCache();
});

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

const makeCandidate = (overrides: {
  id: string;
  title?: string;
  podcastId: string;
  podcastName?: string;
  topicId?: string;
  categoryId?: string;
  languageCode?: string;
  publishedAt?: Date;
  cover?: string | null;
}) => ({
  id: overrides.id,
  title: overrides.title ?? `Episode ${overrides.id}`,
  slug: overrides.id,
  summary: null,
  cover: overrides.cover ?? "cover.jpg",
  durationSeconds: 1800,
  publishedAt: overrides.publishedAt ?? daysAgo(3),
  episodeType: "FULL",
  isPremium: false,
  podcastId: overrides.podcastId,
  languageCode: overrides.languageCode ?? "fr",
  episodeNumber: null,
  podcast: {
    id: overrides.podcastId,
    name: overrides.podcastName ?? `Show ${overrides.podcastId}`,
    slug: overrides.podcastId,
    cover: "show-cover.jpg",
    isPremium: false,
    primaryLanguageCode: overrides.languageCode ?? "fr",
    topics: overrides.topicId
      ? [{ topic: { id: overrides.topicId, name: overrides.topicId, slug: overrides.topicId } }]
      : [],
    categories: overrides.categoryId ? [{ categoryId: overrides.categoryId }] : [],
  },
  topics: overrides.topicId
    ? [{ topic: { id: overrides.topicId, name: overrides.topicId, slug: overrides.topicId } }]
    : [],
});

test("HTML entity decoding and display title cleanup handle &apos;, double-encoded entities, and glued pipes", () => {
  assert.equal(decodeHtmlEntities("L&apos;After Afrique"), "L'After Afrique");
  assert.equal(decodeHtmlEntities("L&amp;apos;After Afrique"), "L'After Afrique");
  assert.equal(decodeHtmlEntities("C&#39;est &quot;Bamako&quot; &amp; Mali &#x27;26"), `C'est "Bamako" & Mali '26`);
  assert.equal(cleanDisplayTitle("Lesson 42|Sheikh Mohammad Jallow"), "Lesson 42 | Sheikh Mohammad Jallow");
  assert.equal(cleanDisplayTitle("L&apos;After Afrique | Sp&eacute;cial CAN"), "L'After Afrique | Spécial CAN");
});

test("RssParserService decodes HTML entities and cleans glued separators on podcast & episode titles", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
    <channel>
      <title>L&amp;apos;After Afrique</title>
      <description>D&apos;actualit&eacute; foot &amp; sport</description>
      <language>fr</language>
      <item>
        <guid>ep-1</guid>
        <title>Lesson 42|Sheikh &amp; l&apos;histoire</title>
        <description>R&eacute;sum&eacute; de l&apos;&eacute;pisode</description>
        <pubDate>Mon, 15 Dec 2026 10:00:00 GMT</pubDate>
        <enclosure url="https://cdn.example.com/ep1.mp3" type="audio/mpeg" length="12345" />
      </item>
    </channel>
  </rss>`;

  const parsed = RssParserService.parseXml(xml);
  assert.equal(parsed.title, "L'After Afrique");
  assert.equal(parsed.items[0].title, "Lesson 42 | Sheikh & l'histoire");
  assert.equal(parsed.items[0].description, "Résumé de l'épisode");
});

test("trending caps to max 1 episode per podcast, prioritizes recent episodes, and decodes HTML entities", async () => {
  stub(PosthogAnalyticsService, "trending", async () => ({ configured: false, episodes: [] }));

  const old2020 = makeCandidate({
    id: "ep-old-2020",
    podcastId: "pod-bambara",
    podcastName: "Basic Bambara",
    publishedAt: new Date("2020-02-10T10:00:00Z"),
  });
  const nk1 = makeCandidate({ id: "ep-nk-1", podcastId: "pod-nk", podcastName: "N&apos;kunsigui", publishedAt: daysAgo(5) });
  const nk2 = makeCandidate({ id: "ep-nk-2", podcastId: "pod-nk", podcastName: "N&apos;kunsigui", publishedAt: daysAgo(10) });
  const nk3 = makeCandidate({ id: "ep-nk-3", podcastId: "pod-nk", podcastName: "N&apos;kunsigui", publishedAt: daysAgo(15) });
  const the1 = makeCandidate({ id: "ep-the-1", podcastId: "pod-the", podcastName: "Autour du thé", publishedAt: daysAgo(12) });
  const the2 = makeCandidate({ id: "ep-the-2", podcastId: "pod-the", podcastName: "Autour du thé", publishedAt: daysAgo(20) });
  const foot = makeCandidate({ id: "ep-foot", podcastId: "pod-foot", podcastName: "L&apos;After Afrique", publishedAt: daysAgo(2) });

  stub(prisma.episodeDailyStats, "groupBy", async () => [
    { episodeId: "ep-old-2020", _sum: { plays: 500 } },
    { episodeId: "ep-nk-1", _sum: { plays: 300 } },
    { episodeId: "ep-nk-2", _sum: { plays: 250 } },
    { episodeId: "ep-nk-3", _sum: { plays: 200 } },
    { episodeId: "ep-the-1", _sum: { plays: 180 } },
    { episodeId: "ep-the-2", _sum: { plays: 160 } },
    { episodeId: "ep-foot", _sum: { plays: 150 } },
  ]);

  stub(prisma.episode, "findMany", async (query: any) => {
    const raw = JSON.stringify(query.where);
    if (raw.includes("ep-old-2020")) {
      return [old2020, nk1, nk2, nk3, the1, the2, foot];
    }
    return [];
  });

  const res = await PosthogRecommendationService.trending(3);
  assert.equal(res.items.length, 3);

  // Max 1 épisode par podcast
  const podcastIds = res.items.map(i => i.podcastId);
  assert.equal(new Set(podcastIds).size, 3);

  // Les épisodes récents (<60j) doivent passer devant l'épisode de 2020
  assert.ok(!res.items.some(i => i.id === "ep-old-2020"), "2020 episode must not outrank recent trending episodes");

  // Les entités HTML doivent être décodées en sortie
  const names = res.items.map(i => i.podcast.name);
  assert.ok(names.includes("N'kunsigui"));
  assert.ok(names.includes("L'After Afrique"));
});

test("deduplicateAndDiversifyHomeSections eliminates duplicates between new-podcasts and voices-discover and hides mono-show language shelves", () => {
  const makePodItem = (id: string) => ({
    id: `item_${id}`,
    targetType: "PODCAST" as const,
    position: 0,
    reason: "test",
    attribution: { batchId: "b", engineVersion: "v1", variant: "control", sectionSlug: "s" },
    podcast: { id, name: `Show ${id}` },
  });
  const makeEpItem = (id: string, podcastId: string) => ({
    id: `item_${id}`,
    targetType: "EPISODE" as const,
    position: 0,
    reason: "test",
    attribution: { batchId: "b", engineVersion: "v1", variant: "control", sectionSlug: "s" },
    episode: { id, title: `Ep ${id}`, podcastId, podcast: { id: podcastId, name: `Show ${podcastId}` } },
  });

  const sections: RecommendationSectionDto[] = [
    {
      id: "section_new_podcasts",
      slug: "new-podcasts",
      title: "Nouvelles émissions",
      type: "PODCAST_ROW",
      sourceMode: "AUTOMATIC",
      position: 0,
      isFixedPlacement: false,
      priority: 50,
      items: ["p1", "p2", "p3", "p4"].map(makePodItem),
    },
    {
      id: "section_voices_discover",
      slug: "voices-discover",
      title: "Des voix à découvrir",
      type: "PODCAST_ROW",
      sourceMode: "AUTOMATIC",
      position: 1,
      isFixedPlacement: false,
      priority: 50,
      items: ["p1", "p2", "p3", "p4", "p5", "p6"].map(makePodItem),
    },
    {
      id: "section_lang_snk",
      slug: "lang-snk",
      title: "Sélection en Soninké",
      type: "EPISODE_ROW",
      sourceMode: "AUTOMATIC",
      position: 2,
      isFixedPlacement: false,
      priority: 48,
      // Mono-émission : 6 épisodes du même podcast
      items: Array.from({ length: 6 }, (_, i) => makeEpItem(`snk-${i}`, "pod-soninke-only")),
    },
    {
      id: "section_lang_bm",
      slug: "lang-selection",
      title: "Sélection en Bamanankan",
      type: "EPISODE_ROW",
      sourceMode: "AUTOMATIC",
      position: 3,
      isFixedPlacement: false,
      priority: 48,
      // 3 émissions distinctes, dont une qui a 5 épisodes d'affilée
      items: [
        makeEpItem("bm-1", "pod-bm-a"),
        makeEpItem("bm-2", "pod-bm-a"),
        makeEpItem("bm-3", "pod-bm-a"),
        makeEpItem("bm-4", "pod-bm-a"),
        makeEpItem("bm-5", "pod-bm-b"),
        makeEpItem("bm-6", "pod-bm-c"),
      ],
    },
  ];

  PersonalizationEngineService.deduplicateAndDiversifyHomeSections(sections, []);

  const newIds = sections[0].items.map(i => i.podcast.id);
  const voiceIds = sections[1].items.map(i => i.podcast.id);
  assert.deepEqual(newIds, ["p1", "p2", "p3", "p4"]);
  assert.deepEqual(voiceIds, ["p5", "p6"], "voices-discover must not duplicate podcasts already in new-podcasts");

  // Mono-show language section is emptied (will be omitted from Home)
  assert.equal(sections[2].items.length, 0, "mono-show language shelf must be hidden on Home");

  // Multi-show language section caps to max 2 per show and interleaves 1 per show first
  const bmPodCounts = new Map<string, number>();
  for (const item of sections[3].items) {
    const pid = item.episode.podcastId;
    bmPodCounts.set(pid, (bmPodCounts.get(pid) ?? 0) + 1);
  }
  assert.ok((bmPodCounts.get("pod-bm-a") ?? 0) <= 2, "must cap at max 2 episodes per show");
  assert.deepEqual(
    sections[3].items.slice(0, 3).map(i => i.episode.podcastId),
    ["pod-bm-a", "pod-bm-b", "pod-bm-c"],
    "round-robin must surface 1 episode per distinct show first",
  );
});

test("shelves enforces strict theme+language coherence for BECAUSE_YOU_LISTENED and LISTENERS_ALSO_LISTEN", async () => {
  const footSeed = {
    id: "pod-foot",
    name: "L&apos;After Afrique",
    slug: "after-afrique",
    cover: "foot.jpg",
    primaryLanguageCode: "fr",
    topics: [{ topicId: "t-football" }],
    categories: [{ categoryId: "c-sport" }],
  };

  stub(prisma.playbackHistory, "findMany", async () => [
    { completed: true, positionSeconds: 1800, lastPlayedAt: daysAgo(1), episode: { durationSeconds: 1800, podcast: footSeed } },
  ]);
  stub(prisma.podcastFollow, "findMany", async () => []);
  stub(prisma.category, "findMany", async () => []);
  stub(prisma, "$queryRaw", async () => [
    { podcastId: "pod-bbc-en", coListeners: 2 },
    { podcastId: "pod-soninke-rel", coListeners: 1 },
    { podcastId: "pod-foot-fr-2", coListeners: 2 },
  ]);

  const arabicPrayer = makeCandidate({
    id: "ep-prayer",
    title: "Prière de Joumoua",
    podcastId: "pod-prayer",
    topicId: "t-religion",
    categoryId: "c-religion",
    languageCode: "ar",
  });
  const frenchPolitics = makeCandidate({
    id: "ep-politics",
    title: "Économie sous pression",
    podcastId: "pod-politics",
    topicId: "t-politics",
    categoryId: "c-news",
    languageCode: "fr",
  });
  const frenchFootball = makeCandidate({
    id: "ep-foot-2",
    title: "Débrief CAN",
    podcastId: "pod-foot-fr-2",
    podcastName: "Afrique Football Club",
    topicId: "t-football",
    categoryId: "c-sport",
    languageCode: "fr",
  });
  const englishNews = makeCandidate({
    id: "ep-bbc",
    title: "Sudan news",
    podcastId: "pod-bbc-en",
    podcastName: "Focus on Africa",
    topicId: "t-news",
    categoryId: "c-news",
    languageCode: "en",
  });
  const soninkeReligion = makeCandidate({
    id: "ep-soninke",
    title: "Lesson 9|Sheikh",
    podcastId: "pod-soninke-rel",
    podcastName: "Soninke Islamic Voice",
    topicId: "t-religion",
    categoryId: "c-religion",
    languageCode: "snk",
  });

  stub(prisma.episode, "findMany", async (query: any) => {
    const raw = JSON.stringify(query.where);
    if (raw.includes("pod-bbc-en")) {
      return [englishNews, soninkeReligion, frenchFootball];
    }
    if (raw.includes('"durationSeconds"')) return [];
    return [arabicPrayer, frenchPolitics, frenchFootball];
  });

  const res = await PosthogRecommendationService.shelves({
    userId: "u-foot",
    limit: 6,
    seed: "coherence-test",
    now: new Date("2026-12-21T10:00:00Z"),
  });

  const because = res.shelves.find(s => s.type === "BECAUSE_YOU_LISTENED");
  assert.ok(because, "BECAUSE_YOU_LISTENED should be present with coherent match");
  assert.equal(because.title, "Parce que tu as écouté L'After Afrique");
  assert.deepEqual(because.items.map(i => i.id), ["ep-foot-2"], "must reject Arabic prayer and off-topic French politics");

  const co = res.shelves.find(s => s.type === "LISTENERS_ALSO_LISTEN");
  assert.ok(co, "LISTENERS_ALSO_LISTEN should be present with coherent match");
  assert.equal(co.title, "Les auditeurs de L'After Afrique écoutent aussi");
  assert.deepEqual(co.items.map(i => i.id), ["ep-foot-2"], "must reject English news and Soninké religious lessons");
});

test("HeroService avoids featuring serial lesson #42 episodes when flagship episodes with artwork exist", async () => {
  stub(HeroService as any, "mostListened", async () => []);
  stub(HeroService as any, "topRated", async () => []);
  stub(HeroService as any, "latestOfPodcasts", async () => []);

  const pool = [
    {
      id: "ep-lesson-42",
      title: "Matn Al-Ashmawiyyah - Lesson 42|Sheikh Mohammad Jallow",
      podcastId: "pod-lesson",
      episodeNumber: 42,
      cover: "lesson.jpg",
      podcast: { id: "pod-lesson", name: "Soninke Islamic Voice", cover: "lesson.jpg" },
    },
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `ep-flagship-${i + 1}`,
      title: `L&apos;invité de la semaine ${i + 1}`,
      podcastId: `pod-flagship-${i + 1}`,
      cover: `flagship-${i + 1}.jpg`,
      podcast: { id: `pod-flagship-${i + 1}`, name: `L&apos;After Afrique ${i + 1}`, cover: `flagship-${i + 1}.jpg` },
    })),
  ];

  const slides = await HeroService.build(undefined, pool, [], { seed: "hero-quality" });
  assert.ok(slides.length >= 5);
  assert.ok(!slides.some(s => s.episode.id === "ep-lesson-42"), "Lesson #42 should not take Hero slots over flagship shows");
  assert.ok(slides.every(s => !s.episode.title.includes("&apos;")), "Hero titles must have decoded HTML entities");
  assert.ok(slides.every(s => !s.episode.podcast.name.includes("&apos;")), "Hero podcast names must have decoded HTML entities");
});
