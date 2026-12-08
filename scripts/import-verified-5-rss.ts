import "dotenv/config";
import { prisma } from "../src/config/prisma.js";
import { resolveRssFeedUrl } from "../src/modules/rss/rss-resolve-url.js";
import { SsrfProtectionService } from "../src/services/ssrf-protection.service.js";
import { RssParserService } from "../src/modules/rss/rss-parser.service.js";
import { RssWorkerService } from "../src/modules/rss/rss-worker.service.js";
import { slugify } from "../src/modules/creator/creator-profile.service.js";

interface VerifiedFeedDef {
  label: string;
  url: string;
  countryId: string;
  primaryLanguageCode: string;
  categorySlugs: string[];
}

const VERIFIED_FEEDS: VerifiedFeedDef[] = [
  {
    label: "TounkaPodcast",
    url: "https://feeds.soundcloud.com/users/soundcloud:users:1036960048/sounds.rss",
    countryId: "ML",
    primaryLanguageCode: "fr",
    categorySlugs: ["culture", "diaspora"],
  },
  {
    label: "Essence by K",
    url: "https://anchor.fm/s/ad0c1130/podcast/rss",
    countryId: "FR",
    primaryLanguageCode: "fr",
    categorySlugs: ["business", "voix-de-femmes", "sant-bien-tre"],
  },
  {
    label: "Voyage Malien",
    url: "https://www.radiolaser.fr/rssmedias.php?valeur=663",
    countryId: "ML",
    primaryLanguageCode: "fr",
    categorySlugs: ["culture", "tradition-orale-contes", "histoire-patrimoine"],
  },
  {
    label: "Nawari Podcast",
    url: "https://feed.ausha.co/4wWEMS2060m9",
    countryId: "ML",
    primaryLanguageCode: "fr",
    categorySlugs: ["culture", "diaspora", "business"],
  },
  {
    label: "LA CHAINE SONINKE",
    url: "https://anchor.fm/s/56ccda48/podcast/rss",
    countryId: "ML",
    primaryLanguageCode: "fr",
    categorySlugs: ["culture", "histoire-patrimoine"],
  },
];

function normalizeWebsite(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

async function main() {
  const dbUrl = process.env.DATABASE_URL || "";
  let dbTarget = "unknown";
  try {
    const u = new URL(dbUrl);
    dbTarget = `${u.protocol}//${u.hostname}:${u.port || "5432"}${u.pathname}`;
  } catch {
    // ignore
  }
  console.log(`🎯 Target DB: ${dbTarget}`);

  // Preload categories and languages from DB to guarantee valid existing referentials
  const allCategories = await prisma.category.findMany({
    where: { isActive: true },
    select: { id: true, slug: true, name: true },
  });
  const categoryBySlug = new Map(allCategories.map((c) => [c.slug, c]));

  const allLanguages = await prisma.language.findMany({
    select: { code: true, name: true },
  });
  const languageByCode = new Map(allLanguages.map((l) => [l.code, l]));

  const report: Array<Record<string, unknown>> = [];

  for (const def of VERIFIED_FEEDS) {
    console.log(`\n--- Processing: ${def.label} ---`);

    if (!languageByCode.has(def.primaryLanguageCode)) {
      throw new Error(`Langue inexistante en base: ${def.primaryLanguageCode}`);
    }
    const resolvedCategories = def.categorySlugs.map((slug) => {
      const cat = categoryBySlug.get(slug);
      if (!cat) throw new Error(`Catégorie inexistante en base: ${slug}`);
      return cat;
    });

    // 1. Resolve & normalize URL via real RSS resolver
    const { feedUrl: normalizedUrl } = await resolveRssFeedUrl(def.url);

    // 2. Duplicate check by URL (any podcast status)
    const existingByUrl = await prisma.rssFeed.findFirst({
      where: {
        OR: [{ url: normalizedUrl }, { url: def.url }],
      },
      include: {
        podcast: { select: { id: true, name: true, status: true } },
        _count: { select: { importedEpisodes: true } },
      },
    });
    if (existingByUrl) {
      console.log(`⏩ Skip (flux déjà existant): ${existingByUrl.podcast.name} [${existingByUrl.podcast.status}]`);
      report.push({
        label: def.label,
        action: "SKIPPED_DUPLICATE_URL",
        podcastId: existingByUrl.podcastId,
        name: existingByUrl.podcast.name,
        status: existingByUrl.podcast.status,
      });
      continue;
    }

    // 3. Fetch & parse real RSS metadata via SSRF-protected fetcher & real parser
    const fetchResult = await SsrfProtectionService.safeFetch(normalizedUrl);
    if (fetchResult.status !== 200) {
      throw new Error(`HTTP ${fetchResult.status} lors de la récupération de ${normalizedUrl}`);
    }
    const parsed = RssParserService.parseXml(fetchResult.text);
    const title = parsed.title.trim();

    // 4. Duplicate check by title (published, draft, or any status)
    const existingByTitle = await prisma.podcast.findFirst({
      where: { name: { equals: title, mode: "insensitive" } },
      select: { id: true, name: true, status: true },
    });
    if (existingByTitle) {
      console.log(`⏩ Skip (titre déjà existant): ${existingByTitle.name} [${existingByTitle.status}]`);
      report.push({
        label: def.label,
        action: "SKIPPED_DUPLICATE_TITLE",
        podcastId: existingByTitle.id,
        name: existingByTitle.name,
        status: existingByTitle.status,
      });
      continue;
    }

    // 5. Generate unique slug
    const slugBase = slugify(title) || "podcast";
    let slug = slugBase;
    const existingSlug = await prisma.podcast.findUnique({ where: { slug }, select: { id: true } });
    if (existingSlug) {
      slug = `${slugBase}-${Date.now()}`;
    }

    const importSettings = {
      importScope: "ALL" as const,
      newEpisodesTreatment: "PUBLISHED" as const,
      keepManualEdits: true,
      selectedGuids: [] as string[],
    };

    // 6. Create Podcast + RssFeed atomically
    const { podcast, rssFeed } = await prisma.$transaction(async (tx) => {
      const p = await tx.podcast.create({
        data: {
          name: title,
          slug,
          description: (parsed.description || "").trim(),
          cover: (parsed.image || "").trim(),
          website: normalizeWebsite(parsed.website),
          primaryLanguageCode: def.primaryLanguageCode,
          countryId: def.countryId,
          status: "PUBLISHED",
          creationSource: "ADMIN",
          ownershipStatus: "UNCLAIMED",
          managedByBamakoPodcast: false,
          categories: {
            create: resolvedCategories.map((c) => ({ categoryId: c.id })),
          },
        },
      });

      const r = await tx.rssFeed.create({
        data: {
          url: normalizedUrl,
          podcastId: p.id,
          syncStatus: "PENDING",
          syncEnabled: true,
          sourceAuthor: parsed.author?.trim() || null,
          importSettings,
        },
      });

      return { podcast: p, rssFeed: r };
    });

    console.log(`✅ Podcast créé: "${podcast.name}" (id=${podcast.id}, slug=${podcast.slug})`);

    // 7. Run the real RSS worker importer directly for this feed (avoids touching unrelated queued jobs)
    await RssWorkerService.handleRssImport(rssFeed.id, podcast.id, rssFeed.url);

    // 8. Verify exact results from DB
    const [latestRun, episodeCount, freshFeed] = await Promise.all([
      prisma.rssSyncRun.findFirst({
        where: { rssFeedId: rssFeed.id },
        orderBy: { startedAt: "desc" },
      }),
      prisma.episode.count({ where: { podcastId: podcast.id } }),
      prisma.rssFeed.findUnique({
        where: { id: rssFeed.id },
        select: { syncStatus: true, sourceAuthor: true, lastSuccessfulSyncAt: true, errorMessage: true },
      }),
    ]);

    const itemReport = {
      action: "IMPORTED",
      podcastId: podcast.id,
      slug: podcast.slug,
      name: podcast.name,
      author: freshFeed?.sourceAuthor ?? parsed.author ?? null,
      feedUrl: rssFeed.url,
      countryId: def.countryId,
      language: `${def.primaryLanguageCode} (${languageByCode.get(def.primaryLanguageCode)?.name})`,
      categories: resolvedCategories.map((c) => c.name),
      coverPresent: Boolean(podcast.cover),
      website: podcast.website,
      episodesDiscovered: latestRun?.episodesDiscovered ?? 0,
      episodesImported: latestRun?.episodesImported ?? 0,
      episodesSkipped: latestRun?.episodesSkipped ?? 0,
      episodesFailed: latestRun?.episodesFailed ?? 0,
      episodesInDb: episodeCount,
      syncStatus: freshFeed?.syncStatus,
      syncRunStatus: latestRun?.status,
      errorMessage: latestRun?.errorMessage ?? freshFeed?.errorMessage ?? null,
    };

    console.log("📊 Résultat:", JSON.stringify(itemReport, null, 2));
    report.push(itemReport);
  }

  const [totalPodcasts, totalRssFeeds, totalEpisodes] = await Promise.all([
    prisma.podcast.count(),
    prisma.rssFeed.count(),
    prisma.episode.count(),
  ]);

  console.log("\n================ RÉSUMÉ FINAL ================");
  console.log(JSON.stringify({ dbTarget, totalsAfterImport: { totalPodcasts, totalRssFeeds, totalEpisodes }, report }, null, 2));

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("❌ Erreur fatale:", err);
  await prisma.$disconnect();
  process.exit(1);
});
