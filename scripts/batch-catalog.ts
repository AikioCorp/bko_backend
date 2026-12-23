/**
 * Import et correction d'émissions par lots — SIMULATION PAR DÉFAUT (rien n'est écrit sans --apply).
 *
 * Usage :
 *   tsx scripts/batch-catalog.ts import   --file emissions.csv            # simulation
 *   tsx scripts/batch-catalog.ts import   --file emissions.csv --apply [--publish] [--actor <userId>] [--journal <fichier>]
 *   tsx scripts/batch-catalog.ts fix      --file corrections.csv [--apply] [--journal <fichier>]
 *   tsx scripts/batch-catalog.ts rollback --journal <fichier> --apply     # annule (archive les ajouts, restaure les anciennes valeurs)
 *
 * Fichier CSV/JSON — colonnes : name, rss_url, youtube_url, country, languages (1re = principale, séparées par ;),
 * category (slug ou nom, séparées par ;), city, description, cover. Pour `fix` : target (id, slug ou nom), country, languages.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "dotenv/config";
import { prisma } from "../src/config/prisma.js";
import { slugify } from "../src/modules/creator/creator-profile.service.js";
import { planImport, planFixes, parseRows, type Snapshot, type PlannedRow } from "../src/modules/catalog/batch-import.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function loadSnapshot(): Promise<Snapshot> {
  const [countries, languages, categories, podcasts, feeds, channels] = await Promise.all([
    prisma.country.findMany({ select: { id: true, name: true } }),
    prisma.language.findMany({ select: { code: true, name: true } }),
    prisma.category.findMany({ select: { id: true, slug: true, name: true } }),
    prisma.podcast.findMany({ select: { id: true, name: true, slug: true } }),
    prisma.rssFeed.findMany({ select: { url: true } }),
    prisma.youtubeChannelSync.findMany({ select: { channelId: true, channelHandle: true, customUrl: true } }),
  ]);
  return {
    countries, languages, categories, podcasts,
    rssUrls: feeds.map((f) => f.url),
    youtubeChannelIds: channels.map((c) => c.channelId),
    youtubeHandles: channels.flatMap((c) => [c.channelHandle, c.customUrl]).filter(Boolean).map((h) => String(h).replace(/^@/, "").toLowerCase()),
  };
}

function journalFile(): string {
  const given = arg("journal");
  if (given) return given;
  const dir = path.join(os.homedir(), ".bko-batch");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `journal-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
}
const readJournal = (file: string): any[] =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const writeJournal = (file: string, entry: object) => fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");

function readRows(file: string) {
  const text = fs.readFileSync(file, "utf8");
  return parseRows(text, file.toLowerCase().endsWith(".json") ? "json" : "csv");
}

async function uniqueSlug(name: string) {
  const base = slugify(name) || "emission";
  let slug = base, n = 1;
  while (await prisma.podcast.findUnique({ where: { slug } })) slug = `${base}-${++n}`;
  return slug;
}

async function runImport() {
  const file = arg("file");
  if (!file) throw new Error("--file requis");
  const apply = flag("apply");
  const rows = readRows(file);
  const snap = await loadSnapshot();
  const plan = planImport(rows, snap);
  const count = (s: string) => plan.filter((p) => p.status === s).length;
  console.log(`${apply ? "AJOUT RÉEL" : "SIMULATION (rien n'est écrit)"} — ${rows.length} lignes : OK ${count("OK")}, doublons ${count("DUPLICATE")}, RFI ${count("BLOCKED_RFI")}, invalides ${count("INVALID")}`);
  for (const p of plan.filter((x) => x.status !== "OK")) console.log(`  ligne ${p.line} [${p.status}] ${p.name} — ${p.reasons.join(" ; ")}`);
  if (!apply) return;

  const jfile = journalFile();
  const done = new Set(readJournal(jfile).filter((e) => e.action === "created").map((e) => e.line));
  console.log(`Journal : ${jfile}`);
  const actor = arg("actor");
  for (const p of plan.filter((x) => x.status === "OK" && !done.has(x.line))) {
    const row = rows.find((r) => r.line === p.line)!;
    try {
      await applyRow(row, p, jfile, flag("publish"), actor);
    } catch (e: any) {
      console.log(`  ligne ${p.line} ÉCHEC : ${e.message}`);
      writeJournal(jfile, { action: "error", line: p.line, name: p.name, error: e.message });
    }
  }
}

async function applyRow(row: ReturnType<typeof readRows>[number], p: PlannedRow, jfile: string, publish: boolean, actor?: string) {
  const r = p.resolved!;
  const slug = await uniqueSlug(row.name);
  const created = await prisma.$transaction(async (tx) => {
    const podcast = await tx.podcast.create({
      data: {
        name: row.name, slug, description: row.description || "", cover: row.cover || "", city: row.city,
        countryId: r.countryId, primaryLanguageCode: r.primaryLanguage,
        status: publish ? "PUBLISHED" : "DRAFT", creationSource: "ADMIN", ownershipStatus: "UNCLAIMED", managedByBamakoPodcast: true,
        ...(r.secondaryLanguages.length ? { secondaryLanguages: { create: r.secondaryLanguages.map((languageCode) => ({ languageCode })) } } : {}),
        categories: { create: r.categoryIds.map((categoryId) => ({ categoryId })) },
      },
    });
    let rssFeedId: string | undefined;
    if (row.rssUrl) {
      const feed = await tx.rssFeed.create({ data: { url: row.rssUrl.trim(), podcastId: podcast.id, syncStatus: "PENDING", syncEnabled: true, importSettings: {} as any } });
      rssFeedId = feed.id;
      await tx.jobQueueItem.create({ data: { queueName: "rss-importer", jobType: "import-feed", payload: { rssFeedId: feed.id }, status: "PENDING" } });
    }
    return { podcastId: podcast.id, rssFeedId };
  });
  let youtube = "none";
  if (row.youtubeUrl) {
    if (!actor) youtube = "ignorée (--actor <userId> requis pour connecter YouTube)";
    else {
      try {
        const { YouTubeResolverService } = await import("../src/modules/youtube/youtube-resolver.service.js");
        const { YouTubeChannelService } = await import("../src/modules/youtube/youtube-channel.service.js");
        const ch = await YouTubeResolverService.resolveChannel(row.youtubeUrl);
        await YouTubeChannelService.connectChannel(actor, created.podcastId, {
          channelId: ch.channelId, playlistId: ch.playlistId, channelTitle: ch.title, channelDescription: ch.description,
          thumbnailUrl: ch.thumbnailUrl, customUrl: ch.customUrl, uploadsPlaylistId: ch.uploadsPlaylistId, feedUrl: ch.feedUrl,
          settings: { autoPublish: publish, autoSyncFuture: true, autoMergeAudioEpisodes: true, initialImportMode: "ALL", excludeShorts: true, importShortsAsClips: true, keepManualEdits: true, importScope: "ALL" },
        } as any, true);
        youtube = "connectée";
      } catch (e: any) { youtube = `échec : ${e.message}`; }
    }
  }
  writeJournal(jfile, { action: "created", line: p.line, name: row.name, ...created, youtube });
  console.log(`  ligne ${p.line} ajoutée : ${row.name} (${created.podcastId}) YouTube: ${youtube}`);
}

async function runFix() {
  const file = arg("file");
  if (!file) throw new Error("--file requis");
  const apply = flag("apply");
  const rows = readRows(file);
  const snap = await loadSnapshot();
  const plan = planFixes(rows, snap);
  console.log(`${apply ? "CORRECTION RÉELLE" : "SIMULATION (rien n'est écrit)"} — ${rows.length} lignes`);
  const jfile = apply ? journalFile() : "";
  for (const f of plan) {
    if (f.status !== "OK") { console.log(`  ligne ${f.line} [${f.status}] ${f.target} — ${f.reasons.join(" ; ")}`); continue; }
    const cur = await prisma.podcast.findUnique({ where: { id: f.podcastId! }, include: { secondaryLanguages: true } });
    if (!cur) continue;
    const before = { countryId: cur.countryId, primaryLanguageCode: cur.primaryLanguageCode, secondaryLanguages: cur.secondaryLanguages.map((s) => s.languageCode) };
    const after = {
      countryId: f.countryId ?? before.countryId,
      primaryLanguageCode: f.primaryLanguage ?? before.primaryLanguageCode,
      secondaryLanguages: f.secondaryLanguages ?? before.secondaryLanguages,
    };
    if (JSON.stringify(before) === JSON.stringify(after)) { console.log(`  ligne ${f.line} inchangée : ${cur.name}`); continue; }
    console.log(`  ligne ${f.line} ${cur.name} : ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    if (!apply) continue;
    await setPodcastRefs(cur.id, after);
    writeJournal(jfile, { action: "fixed", line: f.line, podcastId: cur.id, name: cur.name, before, after });
  }
  if (apply) console.log(`Journal : ${jfile}`);
}

async function setPodcastRefs(podcastId: string, v: { countryId: string | null; primaryLanguageCode: string; secondaryLanguages: string[] }) {
  await prisma.$transaction(async (tx) => {
    await tx.podcast.update({ where: { id: podcastId }, data: { countryId: v.countryId, primaryLanguageCode: v.primaryLanguageCode } });
    await tx.podcastLanguage.deleteMany({ where: { podcastId } });
    if (v.secondaryLanguages.length) await tx.podcastLanguage.createMany({ data: v.secondaryLanguages.map((languageCode) => ({ podcastId, languageCode })) });
  });
}

async function runRollback() {
  const jfile = arg("journal");
  if (!jfile) throw new Error("--journal requis");
  const apply = flag("apply");
  const entries = readJournal(jfile).reverse();
  console.log(`${apply ? "ANNULATION RÉELLE" : "SIMULATION"} — ${entries.length} entrées`);
  for (const e of entries) {
    if (e.action === "created") {
      console.log(`  archive ${e.name} (${e.podcastId}) et coupe sa synchro`);
      if (apply) {
        await prisma.podcast.update({ where: { id: e.podcastId }, data: { status: "ARCHIVED" } });
        if (e.rssFeedId) await prisma.rssFeed.update({ where: { id: e.rssFeedId }, data: { syncEnabled: false } });
      }
    } else if (e.action === "fixed") {
      console.log(`  restaure ${e.name} : ${JSON.stringify(e.before)}`);
      if (apply) await setPodcastRefs(e.podcastId, e.before);
    }
  }
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === "import") await runImport();
  else if (cmd === "fix") await runFix();
  else if (cmd === "rollback") await runRollback();
  else console.log("Commandes : import | fix | rollback (voir l'en-tête du fichier)");
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
