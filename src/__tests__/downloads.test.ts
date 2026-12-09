import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  DownloadService,
  DownloadServiceError,
} from "../modules/downloads/download.service.js";
import app from "../app.js";

function createMockDb() {
  const episodes = [
    {
      id: "ep-1",
      podcastId: "pod-1",
      slug: "episode-1",
      title: "S01E01 — L'énergie solaire au Mali",
      description: "Épisode complet",
      cover: "https://cdn.example.com/ep1.jpg",
      durationSeconds: 1845,
      publishedAt: new Date("2026-12-01T10:00:00Z"),
      creationSource: "RSS_IMPORT",
      isPremium: false,
      podcast: {
        id: "pod-1",
        slug: "bamako-tech",
        name: "Bamako Tech",
        cover: "https://cdn.example.com/pod1.jpg",
        isPremium: false,
      },
      mediaSources: [
        {
          id: "ms-1",
          type: "AUDIO",
          isPrimaryAudio: true,
          isPrimaryVideo: false,
          externalUrl: "https://cdn.example.com/ep1.mp3",
          durationSeconds: 1845,
          mediaAsset: { status: "READY", durationSeconds: 1845, mimeType: "audio/mpeg" },
        },
      ],
    },
    {
      id: "ep-2",
      podcastId: "pod-1",
      slug: "episode-2",
      title: "S01E02 — Les fintechs à Bamako",
      description: "Épisode 2",
      cover: null,
      durationSeconds: 0,
      publishedAt: new Date("2026-12-05T10:00:00Z"),
      creationSource: "CREATOR",
      isPremium: false,
      podcast: {
        id: "pod-1",
        slug: "bamako-tech",
        name: "Bamako Tech",
        cover: "https://cdn.example.com/pod1.jpg",
        isPremium: false,
      },
      mediaSources: [
        {
          id: "ms-2",
          type: "AUDIO",
          isPrimaryAudio: true,
          isPrimaryVideo: false,
          externalUrl: "https://cdn.example.com/ep2.mp3",
          durationSeconds: 2100,
          mediaAsset: { status: "READY", durationSeconds: 2100, mimeType: "audio/mpeg" },
        },
      ],
    },
    {
      id: "ep-premium",
      podcastId: "pod-2",
      slug: "episode-premium",
      title: "Masterclass Audio VIP",
      description: "Contenu réservé aux abonnés",
      cover: "https://cdn.example.com/vip.jpg",
      durationSeconds: 3600,
      publishedAt: new Date("2026-12-06T10:00:00Z"),
      creationSource: "CREATOR",
      isPremium: true,
      podcast: {
        id: "pod-2",
        slug: "club-bko",
        name: "Club Bamako",
        cover: "https://cdn.example.com/club.jpg",
        isPremium: true,
      },
      mediaSources: [
        {
          id: "ms-3",
          type: "AUDIO",
          isPrimaryAudio: true,
          isPrimaryVideo: false,
          externalUrl: "https://cdn.example.com/vip.mp3",
          durationSeconds: 3600,
          mediaAsset: { status: "READY", durationSeconds: 3600, mimeType: "audio/mpeg" },
        },
      ],
    },
  ];

  const queue: any[] = [];
  const settings = new Map<string, any>();
  const devices = [
    {
      id: "dev-1",
      userId: "user-1",
      deviceType: "MOBILE",
      deviceName: "iPhone de Salika",
      osVersion: "iOS 18",
      appVersion: "1.4.0",
      lastActiveAt: new Date(),
    },
  ];
  const subscriptions: any[] = [];
  const purchases: any[] = [];
  let seq = 1;

  const attachEpisode = (row: any) => ({
    ...row,
    episode: episodes.find((e) => e.id === row.episodeId) || null,
  });

  const db: any = {
    episode: {
      findUnique: async ({ where }: any) => episodes.find((e) => e.id === where.id) || null,
    },
    device: {
      findFirst: async ({ where }: any) =>
        devices.find(
          (d) =>
            d.userId === where.userId &&
            d.deviceType === where.deviceType &&
            (!where.lastActiveAt?.gte || d.lastActiveAt >= where.lastActiveAt.gte)
        ) || null,
    },
    userSubscription: {
      findFirst: async ({ where }: any) =>
        subscriptions.find((s) => s.userId === where.userId && s.status === where.status) || null,
    },
    paymentTransaction: {
      findMany: async ({ where }: any) =>
        purchases.filter(
          (p) =>
            p.userId === where.userId &&
            p.status === where.status &&
            where.episodeId.in.includes(p.episodeId)
        ),
    },
    remoteDownloadRequest: {
      findMany: async ({ where }: any) =>
        queue
          .filter(
            (r) =>
              r.userId === where.userId &&
              (where.status === undefined || r.status === where.status)
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map(attachEpisode),
      findUnique: async ({ where }: any) => {
        const key = where.userId_episodeId;
        const found = queue.find((r) => r.userId === key.userId && r.episodeId === key.episodeId);
        return found ? attachEpisode(found) : null;
      },
      upsert: async ({ where, create, update }: any) => {
        const key = where.userId_episodeId;
        const existing = queue.find((r) => r.userId === key.userId && r.episodeId === key.episodeId);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return attachEpisode(existing);
        }
        const now = new Date(Date.now() + seq * 10);
        const rec = {
          id: `rdq-${seq++}`,
          ...create,
          createdAt: now,
          updatedAt: now,
        };
        queue.push(rec);
        return attachEpisode(rec);
      },
      update: async ({ where, data }: any) => {
        const key = where.userId_episodeId;
        const existing = queue.find((r) => r.userId === key.userId && r.episodeId === key.episodeId);
        if (!existing) throw new Error("NOT_FOUND");
        Object.assign(existing, data, { updatedAt: new Date() });
        return attachEpisode(existing);
      },
    },
    userDownloadSettings: {
      findUnique: async ({ where }: any) => settings.get(where.userId) || null,
      upsert: async ({ where, create, update }: any) => {
        const existing = settings.get(where.userId);
        if (existing) {
          const updated = { ...existing, ...update, updatedAt: new Date() };
          settings.set(where.userId, updated);
          return updated;
        }
        const created = {
          id: `uds-${seq++}`,
          ...create,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        settings.set(where.userId, created);
        return created;
      },
    },
  };

  return { db, queue, settings, subscriptions, purchases };
}

test("DownloadService: enqueue, list PENDING, complete, cancel and reactivate remote downloads", async () => {
  const { db } = createMockDb();

  // 1. Ajout depuis le web
  const queued1 = await DownloadService.enqueueDownload("user-1", "ep-1", {
    requestedFrom: "WEB",
    db,
  });
  assert.equal(queued1.episodeId, "ep-1");
  assert.equal(queued1.status, "PENDING");
  assert.equal(queued1.audioUrl, "https://cdn.example.com/ep1.mp3");
  assert.equal(queued1.title, "S01E01 — L'énergie solaire au Mali");
  assert.equal(queued1.durationSeconds, 1845);
  assert.equal(queued1.cover, "https://cdn.example.com/ep1.jpg");
  assert.equal(queued1.podcast?.name, "Bamako Tech");
  assert.equal(queued1.hasActiveMobile, true);
  assert.equal(queued1.device?.deviceName, "iPhone de Salika");

  // 2. Ajout d'un deuxième épisode (fallback pochette podcast + durée mediaSource)
  const queued2 = await DownloadService.enqueueDownload("user-1", "ep-2", { db });
  assert.equal(queued2.cover, "https://cdn.example.com/pod1.jpg");
  assert.equal(queued2.durationSeconds, 2100);
  assert.equal(queued2.audioUrl, "https://cdn.example.com/ep2.mp3");

  // Isolation par utilisateur
  await DownloadService.enqueueDownload("user-2", "ep-1", { db });

  const pendingUser1 = await DownloadService.getDownloadQueue("user-1", { db });
  assert.equal(pendingUser1.length, 2);
  assert.deepEqual(
    pendingUser1.map((i: any) => i.episodeId),
    ["ep-1", "ep-2"]
  );

  // 3. Complétion par l'application mobile
  const completed1 = await DownloadService.completeDownloadRequest("user-1", "ep-1", { db });
  assert.equal(completed1.status, "COMPLETED");
  assert.ok(completed1.completedAt instanceof Date);

  const afterComplete = await DownloadService.getDownloadQueue("user-1", { db });
  assert.equal(afterComplete.length, 1);
  assert.equal(afterComplete[0].episodeId, "ep-2");

  // 4. Annulation depuis le web ou le mobile
  const cancelled2 = await DownloadService.cancelDownloadRequest("user-1", "ep-2", { db });
  assert.equal(cancelled2.cancelled, true);
  assert.equal(cancelled2.status, "CANCELLED");

  const afterCancel = await DownloadService.getDownloadQueue("user-1", { db });
  assert.equal(afterCancel.length, 0);

  // Annulation idempotente d'un épisode non présent
  const cancelMissing = await DownloadService.cancelDownloadRequest("user-1", "ep-unknown", { db });
  assert.equal(cancelMissing.cancelled, true);
  assert.equal(cancelMissing.id, null);

  // 5. Réactivation d'un épisode précédemment annulé (contrainte unique userId+episodeId)
  const reactivated = await DownloadService.enqueueDownload("user-1", "ep-2", { db });
  assert.equal(reactivated.status, "PENDING");
  assert.equal(reactivated.completedAt, null);
  assert.equal(reactivated.id, queued2.id);

  const afterReactivate = await DownloadService.getDownloadQueue("user-1", { db });
  assert.equal(afterReactivate.length, 1);
  assert.equal(afterReactivate[0].episodeId, "ep-2");
});

test("DownloadService: enforces 404 and premium access guards on download queue", async () => {
  const { db, subscriptions } = createMockDb();

  await assert.rejects(
    () => DownloadService.enqueueDownload("user-1", "ep-does-not-exist", { db }),
    (err: any) => err instanceof DownloadServiceError && err.statusCode === 404 && err.code === "EPISODE_NOT_FOUND"
  );

  await assert.rejects(
    () => DownloadService.completeDownloadRequest("user-1", "ep-1", { db }),
    (err: any) =>
      err instanceof DownloadServiceError &&
      err.statusCode === 404 &&
      err.code === "DOWNLOAD_REQUEST_NOT_FOUND"
  );

  await assert.rejects(
    () => DownloadService.enqueueDownload("user-1", "ep-premium", { db }),
    (err: any) =>
      err instanceof DownloadServiceError && err.statusCode === 403 && err.code === "PREMIUM_ACCESS_REQUIRED"
  );

  // Avec abonnement actif, le téléchargement premium est autorisé
  subscriptions.push({ id: "sub-1", userId: "user-1", status: "ACTIVE" });
  const vipQueued = await DownloadService.enqueueDownload("user-1", "ep-premium", { db });
  assert.equal(vipQueued.status, "PENDING");
  assert.equal(vipQueued.audioUrl, "https://cdn.example.com/vip.mp3");
});

test("DownloadService: Smart Downloads settings defaults, partial updates and validation", async () => {
  const { db } = createMockDb();

  // Valeurs par défaut avant toute écriture
  const defaults = await DownloadService.getSmartDownloadSettings("user-1", { db });
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.smartDownloadsEnabled, false);
  assert.equal(defaults.wifiOnly, true);
  assert.equal(defaults.autoDeletePlayed, true);
  assert.equal(defaults.maxEpisodesPerShow, 2);

  // Mise à jour via `enabled`
  const updated1 = await DownloadService.updateSmartDownloadSettings(
    "user-1",
    { enabled: true, maxEpisodesPerShow: 5 },
    { db }
  );
  assert.equal(updated1.enabled, true);
  assert.equal(updated1.smartDownloadsEnabled, true);
  assert.equal(updated1.wifiOnly, true);
  assert.equal(updated1.autoDeletePlayed, true);
  assert.equal(updated1.maxEpisodesPerShow, 5);

  // Mise à jour partielle via `smartDownloadsEnabled` + `wifiOnly`
  const updated2 = await DownloadService.updateSmartDownloadSettings(
    "user-1",
    { smartDownloadsEnabled: false, wifiOnly: false, autoDeletePlayed: false },
    { db }
  );
  assert.equal(updated2.enabled, false);
  assert.equal(updated2.smartDownloadsEnabled, false);
  assert.equal(updated2.wifiOnly, false);
  assert.equal(updated2.autoDeletePlayed, false);
  assert.equal(updated2.maxEpisodesPerShow, 5);

  // Rejet des valeurs invalides
  await assert.rejects(
    () => DownloadService.updateSmartDownloadSettings("user-1", { maxEpisodesPerShow: 0 }, { db }),
    (err: any) => err instanceof DownloadServiceError && err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );
  await assert.rejects(
    () => DownloadService.updateSmartDownloadSettings("user-1", { maxEpisodesPerShow: 50 }, { db }),
    (err: any) => err instanceof DownloadServiceError && err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );
  await assert.rejects(
    () => DownloadService.updateSmartDownloadSettings("user-1", { wifiOnly: "yes" }, { db }),
    (err: any) => err instanceof DownloadServiceError && err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );
});

test("HTTP routes: /api/me/download-queue, /api/v1/me/download-queue, /api/me/smart-downloads and /api/v1/me/smart-downloads are mounted and require auth", async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const checks: Array<{ method: string; path: string }> = [
      { method: "GET", path: "/api/me/download-queue" },
      { method: "POST", path: "/api/me/download-queue" },
      { method: "PATCH", path: "/api/me/download-queue/ep-1/complete" },
      { method: "DELETE", path: "/api/me/download-queue/ep-1" },
      { method: "GET", path: "/api/me/smart-downloads" },
      { method: "PATCH", path: "/api/me/smart-downloads" },
      { method: "GET", path: "/api/v1/me/download-queue" },
      { method: "POST", path: "/api/v1/me/download-queue" },
      { method: "PATCH", path: "/api/v1/me/download-queue/ep-1/complete" },
      { method: "DELETE", path: "/api/v1/me/download-queue/ep-1" },
      { method: "GET", path: "/api/v1/me/smart-downloads" },
      { method: "PATCH", path: "/api/v1/me/smart-downloads" },
    ];

    for (const check of checks) {
      const res = await fetch(`${baseUrl}${check.path}`, {
        method: check.method,
        headers: { "Content-Type": "application/json" },
        body: check.method === "POST" || check.method === "PATCH" ? JSON.stringify({}) : undefined,
      });
      assert.equal(
        res.status,
        401,
        `${check.method} ${check.path} doit être monté et protégé par auth (401, reçu ${res.status})`
      );
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
