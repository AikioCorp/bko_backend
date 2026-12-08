import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { extractApplePodcastId, resolveRssFeedUrl } from "../src/modules/rss/rss-resolve-url.js";
import { RssImportError } from "../src/modules/rss/rss-errors.js";
import { RssUrlError } from "../src/modules/rss/rss-url.service.js";
import { AdminRssController } from "../src/modules/admin/admin-rss.controller.js";
import { prisma } from "../src/config/prisma.js";
import { SsrfProtectionService } from "../src/services/ssrf-protection.service.js";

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
});

test("extractApplePodcastId extrait l'ID depuis différents formats Apple Podcasts", () => {
  assert.equal(
    extractApplePodcastId("https://podcasts.apple.com/es/podcast/bamako-business-podcast/id1534567890"),
    "1534567890"
  );
  assert.equal(
    extractApplePodcastId("https://podcasts.apple.com/fr/podcast/id1534567890?i=1000600000000"),
    "1534567890"
  );
  assert.equal(
    extractApplePodcastId("https://itunes.apple.com/us/podcast/some-show/id987654321/"),
    "987654321"
  );
  assert.equal(extractApplePodcastId("https://podcasts.apple.com/fr/browse"), "");
  assert.equal(extractApplePodcastId("https://anchor.fm/s/1005b6228/podcast/rss"), null);
});

test("resolveRssFeedUrl résout un lien Apple Podcasts via iTunes Lookup", async () => {
  const calledUrls: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    calledUrls.push(String(input));
    return new globalThis.Response(
      JSON.stringify({
        resultCount: 1,
        results: [
          {
            collectionId: 1534567890,
            collectionName: "Bamako Business Podcast",
            feedUrl: "https://feeds.acast.com/public/shows/bamako-business/",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as unknown as typeof fetch;

  const resolved = await resolveRssFeedUrl(
    "https://podcasts.apple.com/es/podcast/bamako-business-podcast/id1534567890",
    fakeFetch
  );

  assert.equal(calledUrls.length, 1);
  assert.equal(calledUrls[0], "https://itunes.apple.com/lookup?id=1534567890&entity=podcast");
  assert.equal(resolved.feedUrl, "https://feeds.acast.com/public/shows/bamako-business");
  assert.equal(resolved.resolvedFromApple, true);
  assert.equal(resolved.applePodcastId, "1534567890");
});

test("resolveRssFeedUrl renvoie une erreur 400 claire si le podcast Apple n'a pas de feedUrl (privé/introuvable)", async () => {
  const fakeFetch = (async () => {
    return new globalThis.Response(
      JSON.stringify({
        resultCount: 1,
        results: [{ collectionId: 1534567890, collectionName: "Podcast Privé" }],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as unknown as typeof fetch;

  await assert.rejects(
    () =>
      resolveRssFeedUrl(
        "https://podcasts.apple.com/es/podcast/bamako-business-podcast/id1534567890",
        fakeFetch
      ),
    (err: unknown) => {
      assert.ok(err instanceof RssImportError);
      assert.equal(err.httpStatus, 400);
      assert.equal(err.code, "APPLE_PODCAST_FEED_NOT_FOUND");
      assert.match(err.message, /Aucun flux RSS public/i);
      return true;
    }
  );
});

test("resolveRssFeedUrl renvoie une erreur 400 si le lien Apple Podcasts n'a pas d'identifiant", async () => {
  await assert.rejects(
    () => resolveRssFeedUrl("https://podcasts.apple.com/fr/browse"),
    (err: unknown) => {
      assert.ok(err instanceof RssImportError);
      assert.equal(err.httpStatus, 400);
      assert.equal(err.code, "APPLE_PODCAST_ID_NOT_FOUND");
      return true;
    }
  );
});

test("resolveRssFeedUrl normalise un flux RSS standard sans appeler iTunes", async () => {
  let fetchCalled = false;
  const fakeFetch = (async () => {
    fetchCalled = true;
    throw new Error("Should not be called");
  }) as unknown as typeof fetch;

  const resolved = await resolveRssFeedUrl("https://anchor.fm/s/1005b6228/podcast/rss/", fakeFetch);

  assert.equal(fetchCalled, false);
  assert.equal(resolved.feedUrl, "https://anchor.fm/s/1005b6228/podcast/rss");
  assert.equal(resolved.resolvedFromApple, false);
});

test("resolveRssFeedUrl refuse toujours les liens Spotify", async () => {
  await assert.rejects(
    () => resolveRssFeedUrl("https://open.spotify.com/show/123456"),
    (err: unknown) => {
      assert.ok(err instanceof RssUrlError);
      assert.equal(err.message, "RSS_DIRECTORY_URL_UNSUPPORTED");
      assert.equal(err.provider, "SPOTIFY");
      return true;
    }
  );
});

test("AdminRssController.previewRss accepte un lien Apple Podcasts et renvoie le preview + resolvedFeedUrl", async () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Bamako Business Podcast</title>
    <description>Le podcast business du Mali</description>
    <language>fr</language>
    <itunes:author>Bamako Business</itunes:author>
    <item>
      <title>Épisode 1</title>
      <guid>ep-1</guid>
      <enclosure url="https://cdn.example.com/ep1.mp3" type="audio/mpeg" length="12345" />
      <pubDate>Mon, 01 Jan 2026 10:00:00 GMT</pubDate>
      <itunes:duration>00:15:30</itunes:duration>
    </item>
  </channel>
</rss>`;

  stub(globalThis, "fetch", async () => {
    return new globalThis.Response(
      JSON.stringify({
        resultCount: 1,
        results: [{ feedUrl: "https://feeds.example.com/bamako-business.xml" }],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  });
  stub(prisma.rssFeed, "findFirst", async () => null);
  stub(SsrfProtectionService, "safeFetch", async (url: string) => {
    assert.equal(url, "https://feeds.example.com/bamako-business.xml");
    return { status: 200, text: sampleXml };
  });

  let statusCode = 200;
  let body: any = null;
  const req = {
    body: { url: "https://podcasts.apple.com/es/podcast/bamako-business-podcast/id1534567890" },
  } as unknown as Request;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
  } as unknown as Response;

  await AdminRssController.previewRss(req, res);

  assert.equal(statusCode, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.resolvedFeedUrl, "https://feeds.example.com/bamako-business.xml");
  assert.equal(body.data.resolvedFromApple, true);
  assert.equal(body.data.preview.title, "Bamako Business Podcast");
  assert.equal(body.data.preview.episodesCount, 1);
});

test("AdminRssController.previewRss renvoie 400 avec message français pour un podcast Apple privé", async () => {
  stub(globalThis, "fetch", async () => {
    return new globalThis.Response(
      JSON.stringify({ resultCount: 0, results: [] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  });

  let statusCode = 200;
  let body: any = null;
  const req = {
    body: { url: "https://podcasts.apple.com/es/podcast/private-show/id999999999" },
  } as unknown as Request;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
  } as unknown as Response;

  await AdminRssController.previewRss(req, res);

  assert.equal(statusCode, 400);
  assert.equal(body.success, false);
  assert.match(body.error, /Aucun flux RSS public/i);
});
