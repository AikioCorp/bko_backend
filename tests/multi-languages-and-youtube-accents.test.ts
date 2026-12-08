import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma.js";
import {
  LanguageValidationError,
  buildEpisodeLanguageWhere,
  buildPodcastLanguageWhere,
  formatEpisodeLanguages,
  formatPodcastLanguages,
  parseLanguageUpdatePayload,
  resolveLanguageMutation,
} from "../src/utils/language.js";
import { YouTubeResolverService } from "../src/modules/youtube/youtube-resolver.service.js";
import { SsrfProtectionService } from "../src/services/ssrf-protection.service.js";
import { AdminCatalogService } from "../src/modules/admin/admin-catalog.service.js";
import { AdminEpisodeService } from "../src/modules/admin/admin-episode.service.js";
import { CreatorPodcastService } from "../src/modules/creator/creator-podcast.service.js";
import { CreatorManageService } from "../src/modules/creator/creator-manage.service.js";
import { AuditService } from "../src/services/audit.service.js";

const restores: Array<() => void> = [];
function stub<T extends object, K extends keyof T>(obj: T, key: K, value: unknown) {
  const original = obj[key];
  (obj as any)[key] = value;
  restores.push(() => {
    (obj as any)[key] = original;
  });
}

afterEach(() => {
  while (restores.length) restores.pop()!();
});

const MOCK_LANGUAGES = [
  { code: "fr", name: "Français", nativeName: "Français", isActive: true },
  { code: "bm", name: "Bambara", nativeName: "Bamanankan", isActive: true },
  { code: "en", name: "Anglais", nativeName: "English", isActive: true },
  { code: "pl", name: "Peul", nativeName: "Fulani", isActive: true },
];

const mockLangDb = {
  language: {
    findMany: async () => MOCK_LANGUAGES,
  },
} as any;

// ───────────────────────────────────────────────────────────────────────────
// 1. Utilitaires multi-langues
// ───────────────────────────────────────────────────────────────────────────

test("parseLanguageUpdatePayload accepte toutes les variantes single et multi-langues", () => {
  assert.equal(parseLanguageUpdatePayload({ title: "Sans langue" }).provided, false);

  const single1 = parseLanguageUpdatePayload({ language: "bm" });
  assert.equal(single1.provided, true);
  assert.equal(single1.primaryCode, "bm");

  const single2 = parseLanguageUpdatePayload({ languageId: "pl" });
  assert.equal(single2.primaryCode, "pl");

  const multi = parseLanguageUpdatePayload({ languageCodes: ["fr", "bm", "fr"] });
  assert.equal(multi.hasFullList, true);
  assert.equal(multi.primaryCode, "fr");
  assert.deepEqual(multi.secondaryCodes, ["bm"]);

  const multiObj = parseLanguageUpdatePayload({ languages: [{ code: "bm" }, { code: "fr" }] });
  assert.equal(multiObj.primaryCode, "bm");
  assert.deepEqual(multiObj.secondaryCodes, ["fr"]);

  const combined = parseLanguageUpdatePayload({
    primaryLanguageCode: "bm",
    languageCodes: ["fr", "bm", "en"],
  });
  assert.equal(combined.primaryCode, "bm");
  assert.deepEqual(combined.secondaryCodes, ["fr", "en"]);
});

test("resolveLanguageMutation normalise la casse, déduplique et rejette les codes inconnus", async () => {
  const multi = await resolveLanguageMutation(
    { languages: ["FR", "Bamanankan", "fr"] },
    { allowNullPrimary: false, db: mockLangDb }
  );
  assert.deepEqual(multi, { primaryCode: "fr", secondaryCodes: ["bm"] });

  // Épisode vidé -> null + []
  const cleared = await resolveLanguageMutation(
    { languageCodes: [] },
    { allowNullPrimary: true, db: mockLangDb }
  );
  assert.deepEqual(cleared, { primaryCode: null, secondaryCodes: [] });

  // Podcast vidé -> erreur 400 claire
  await assert.rejects(
    () => resolveLanguageMutation({ languageCodes: [] }, { allowNullPrimary: false, db: mockLangDb }),
    (err: unknown) => err instanceof LanguageValidationError && err.code === "LANGUAGE_REQUIRED" && err.status === 400
  );

  // Code inconnu -> erreur 400 claire
  await assert.rejects(
    () => resolveLanguageMutation({ language: "xx" }, { allowNullPrimary: false, db: mockLangDb }),
    (err: unknown) => err instanceof LanguageValidationError && err.code === "INVALID_LANGUAGE_CODE" && err.status === 400
  );
});

test("formatPodcastLanguages et formatEpisodeLanguages conservent la rétrocompatibilité et exposent languages + languageCodes", () => {
  const podcast = formatPodcastLanguages({
    id: "pod-1",
    primaryLanguageCode: "fr",
    primaryLanguage: MOCK_LANGUAGES[0],
    secondaryLanguages: [{ podcastId: "pod-1", languageCode: "bm", language: MOCK_LANGUAGES[1] }],
  });
  assert.equal(podcast.primaryLanguageCode, "fr");
  assert.deepEqual(podcast.languageCodes, ["fr", "bm"]);
  assert.equal(podcast.languages.length, 2);
  assert.equal(podcast.languages[1].code, "bm");

  const episode = formatEpisodeLanguages({
    id: "ep-1",
    languageCode: "bm",
    language: MOCK_LANGUAGES[1],
    secondaryLanguages: [{ episodeId: "ep-1", languageCode: "fr", language: MOCK_LANGUAGES[0] }],
    podcast,
  });
  assert.equal(episode.languageCode, "bm");
  assert.deepEqual(episode.languageCodes, ["bm", "fr"]);
  assert.equal(episode.languages.length, 2);
});

test("buildPodcastLanguageWhere et buildEpisodeLanguageWhere filtrent sur principale et secondaires", () => {
  const podWhere = buildPodcastLanguageWhere("bm,fr");
  assert.ok(podWhere?.OR);
  assert.deepEqual(podWhere.OR[0].primaryLanguageCode.in, ["bm", "fr"]);
  assert.deepEqual(podWhere.OR[1].secondaryLanguages.some.languageCode.in, ["bm", "fr"]);

  const epWhere = buildEpisodeLanguageWhere("bm");
  assert.ok(epWhere?.OR);
  assert.equal(epWhere.OR.length, 3);
  assert.deepEqual(epWhere.OR[0].languageCode.in, ["bm"]);
  assert.deepEqual(epWhere.OR[1].secondaryLanguages.some.languageCode.in, ["bm"]);
  assert.deepEqual(epWhere.OR[2].AND[2].podcast.OR[1].secondaryLanguages.some.languageCode.in, ["bm"]);
});

// ───────────────────────────────────────────────────────────────────────────
// 2. Correction du bug de changement de langue & multi-langues (Admin & Studio)
// ───────────────────────────────────────────────────────────────────────────

test("AdminCatalogService.updateAdminPodcast enregistre primary + secondaryLanguages (même via language / languages)", async () => {
  stub(prisma.language, "findMany", async () => MOCK_LANGUAGES);
  stub(prisma.podcast, "findFirst", async () => ({ id: "pod-1", primaryLanguageCode: "fr" }));
  stub(AuditService, "logAction", async () => {});

  const deletedSecondary: any[] = [];
  const createdSecondary: any[] = [];
  let updatedPodcastArgs: any = null;

  stub(prisma, "$transaction", async (cb: any) =>
    cb({
      podcastLanguage: {
        deleteMany: async (args: any) => {
          deletedSecondary.push(args);
        },
        createMany: async (args: any) => {
          createdSecondary.push(args);
        },
      },
      podcastCategory: { deleteMany: async () => {}, createMany: async () => {} },
      podcast: {
        update: async (args: any) => {
          updatedPodcastArgs = args;
          return {
            id: "pod-1",
            primaryLanguageCode: args.data.primaryLanguageCode,
            primaryLanguage: MOCK_LANGUAGES[1],
            secondaryLanguages: [{ podcastId: "pod-1", languageCode: "fr", language: MOCK_LANGUAGES[0] }],
          };
        },
      },
    })
  );

  const res = await AdminCatalogService.updateAdminPodcast("admin-1", "pod-1", {
    languages: ["bm", "fr"],
  });

  assert.equal(updatedPodcastArgs.data.primaryLanguageCode, "bm");
  assert.equal(deletedSecondary.length, 1);
  assert.deepEqual(createdSecondary[0].data, [{ podcastId: "pod-1", languageCode: "fr" }]);
  assert.equal(res.primaryLanguageCode, "bm");
  assert.deepEqual(res.languageCodes, ["bm", "fr"]);
});

test("AdminCatalogService.updateAdminEpisode (PUT) enregistre enfin language / languageCodes", async () => {
  stub(prisma.language, "findMany", async () => MOCK_LANGUAGES);
  stub(prisma.episode, "findFirst", async () => ({ id: "ep-1", languageCode: "fr", status: "DRAFT" }));

  let updatedEpData: any = null;
  let createdSec: any = null;

  stub(prisma, "$transaction", async (cb: any) =>
    cb({
      episode: {
        update: async (args: any) => {
          updatedEpData = args.data;
          return { id: "ep-1", ...args.data };
        },
      },
      episodeLanguage: {
        deleteMany: async () => {},
        createMany: async (args: any) => {
          createdSec = args.data;
        },
      },
    })
  );
  stub(AdminEpisodeService, "get", async () => ({
    id: "ep-1",
    languageCode: "bm",
    languageCodes: ["bm", "en"],
  }));

  const res = await AdminCatalogService.updateAdminEpisode("admin-1", "ep-1", {
    languageCodes: ["bm", "en"],
  });

  assert.equal(updatedEpData.languageCode, "bm");
  assert.deepEqual(createdSec, [{ episodeId: "ep-1", languageCode: "en" }]);
  assert.equal(res?.languageCode, "bm");
  assert.deepEqual(res?.languageCodes, ["bm", "en"]);
});

test("CreatorPodcastService.updatePodcast accepte language / languages et met à jour secondaryLanguages", async () => {
  stub(prisma.language, "findMany", async () => MOCK_LANGUAGES);
  stub(prisma.podcastMember, "findUnique", async () => ({ role: "OWNER" }));
  stub(prisma.podcast, "findUnique", async () => ({ primaryLanguageCode: "fr" }));

  let updatedData: any = null;
  let createdSec: any = null;

  stub(prisma, "$transaction", async (cb: any) =>
    cb({
      podcastLanguage: {
        deleteMany: async () => {},
        createMany: async (args: any) => {
          createdSec = args.data;
        },
      },
      podcast: {
        update: async (args: any) => {
          updatedData = args.data;
          return {
            id: "pod-2",
            primaryLanguageCode: args.data.primaryLanguageCode,
            primaryLanguage: MOCK_LANGUAGES[3],
            secondaryLanguages: [{ podcastId: "pod-2", languageCode: "fr", language: MOCK_LANGUAGES[0] }],
          };
        },
      },
    })
  );

  const res = await CreatorPodcastService.updatePodcast("user-1", "pod-2", {
    languages: ["pl", "fr"],
  });

  assert.equal(updatedData.primaryLanguageCode, "pl");
  assert.deepEqual(createdSec, [{ podcastId: "pod-2", languageCode: "fr" }]);
  assert.equal(res.primaryLanguageCode, "pl");
  assert.deepEqual(res.languageCodes, ["pl", "fr"]);
});

test("CreatorManageService.updateEpisode enregistre languageId et multi-langues", async () => {
  stub(prisma.language, "findMany", async () => MOCK_LANGUAGES);
  stub(prisma.episode, "findUnique", async () => ({ id: "ep-2", podcastId: "pod-2", languageCode: "fr" }));
  stub(prisma.podcastMember, "findUnique", async () => ({ role: "EDITOR" }));

  let updatedData: any = null;
  let createdSec: any = null;

  stub(prisma, "$transaction", async (cb: any) =>
    cb({
      episodeLanguage: {
        deleteMany: async () => {},
        createMany: async (args: any) => {
          createdSec = args.data;
        },
      },
      episode: {
        update: async (args: any) => {
          updatedData = args.data;
          return {
            id: "ep-2",
            languageCode: args.data.languageCode,
            language: MOCK_LANGUAGES[0],
            secondaryLanguages: [{ episodeId: "ep-2", languageCode: "bm", language: MOCK_LANGUAGES[1] }],
          };
        },
      },
    })
  );

  const res = await CreatorManageService.updateEpisode("user-1", "ep-2", {
    languageCodes: ["fr", "bm"],
  });

  assert.equal(updatedData.languageCode, "fr");
  assert.deepEqual(createdSec, [{ episodeId: "ep-2", languageCode: "bm" }]);
  assert.deepEqual(res.languageCodes, ["fr", "bm"]);
});

// ───────────────────────────────────────────────────────────────────────────
// 3. Handles YouTube avec accents (@Autourduthéml)
// ───────────────────────────────────────────────────────────────────────────

test("YouTubeResolverService.parseInput gère les handles YouTube accentués (URL, direct, déjà encodé, /videos, /c/)", () => {
  assert.deepEqual(YouTubeResolverService.parseInput("https://www.youtube.com/@Autourduthéml"), {
    type: "HANDLE",
    value: "@Autourduthéml",
  });
  assert.deepEqual(YouTubeResolverService.parseInput("https://www.youtube.com/@Autourduth%C3%A9ml"), {
    type: "HANDLE",
    value: "@Autourduthéml",
  });
  assert.deepEqual(YouTubeResolverService.parseInput("https://www.youtube.com/@Autourduthéml/videos"), {
    type: "HANDLE",
    value: "@Autourduthéml",
  });
  assert.deepEqual(YouTubeResolverService.parseInput("@Autourduthéml"), {
    type: "HANDLE",
    value: "@Autourduthéml",
  });
  assert.deepEqual(YouTubeResolverService.parseInput("https://www.youtube.com/c/Autourduthéml"), {
    type: "CUSTOM_URL",
    value: "https://www.youtube.com/c/Autourduth%C3%A9ml",
  });
});

test("YouTubeResolverService.encodeHandle encode sans double-encoder", () => {
  assert.equal(YouTubeResolverService.encodeHandle("@Autourduthéml"), "@Autourduth%C3%A9ml");
  assert.equal(YouTubeResolverService.encodeHandle("@Autourduth%C3%A9ml"), "@Autourduth%C3%A9ml");
  assert.equal(
    YouTubeResolverService.normalizeYouTubeUrl("https://www.youtube.com/@Autourduthéml"),
    "https://www.youtube.com/@Autourduth%C3%A9ml"
  );
  assert.equal(
    YouTubeResolverService.normalizeYouTubeUrl("https://www.youtube.com/@Autourduth%C3%A9ml"),
    "https://www.youtube.com/@Autourduth%C3%A9ml"
  );
});

test("YouTubeResolverService.resolveChannel fetche bien l'URL encodée pour https://www.youtube.com/@Autourduthéml", async () => {
  const fetchedUrls: string[] = [];
  stub(SsrfProtectionService, "safeFetch", async (url: string) => {
    fetchedUrls.push(url);
    if (url.includes("/feeds/videos.xml")) {
      return {
        status: 200,
        text: `<feed><title>Autour du Thé ML</title></feed>`,
      };
    }
    return {
      status: 200,
      text: `<html><meta itemprop="identifier" content="UCqfbHmgHRLxJRdd-7-CZuhA"></html>`,
    };
  });

  const resolved = await YouTubeResolverService.resolveChannel("https://www.youtube.com/@Autourduthéml");
  assert.equal(fetchedUrls[0], "https://www.youtube.com/@Autourduth%C3%A9ml");
  assert.equal(resolved.channelId, "UCqfbHmgHRLxJRdd-7-CZuhA");
  assert.equal(resolved.title, "Autour du Thé ML");
  assert.equal(resolved.customUrl, "https://www.youtube.com/@Autourduth%C3%A9ml");
});
