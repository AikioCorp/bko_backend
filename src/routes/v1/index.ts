import { posthogRouter } from "../../modules/recommendations/posthog.routes.js";
import { CountryAdminController } from "../../modules/referentials/country-admin.controller.js";
import { supportRouter } from "../../modules/users/support.routes.js";
import { requireStudioAccess } from "../../middlewares/studio.middleware.js";
import { StorageFactory } from "../../services/storage/storage.factory.js";
import { LocalMockStorageProvider } from "../../services/storage/local-mock-storage.provider.js";
import { EngagementController } from "../../modules/interactions/engagement.controller.js";
import { Router, default as express } from "express";
import { AuthController } from "../../modules/auth/auth.controller.js";
import { UserController } from "../../modules/users/user.controller.js";
import { InteractionController } from "../../modules/interactions/interaction.controller.js";
import { PlaylistController } from "../../modules/playlists/playlist.controller.js";
import { DownloadController } from "../../modules/downloads/download.controller.js";
import { downloadRouter } from "../../modules/downloads/download.routes.js";
import { CatalogAdminController } from "../../modules/catalog/catalog-admin.controller.js";
import { AdminSyncController } from "../../modules/admin/admin-sync.controller.js";
import { clipRouter } from "../../modules/clips/clip.routes.js";
import { PodcastController } from "../../modules/podcasts/podcast.controller.js";
import { EpisodeController } from "../../modules/episodes/episode.controller.js";
import { SearchController } from "../../modules/search/search.controller.js";
import { DiscoveryController } from "../../modules/discovery/discovery.controller.js";
import { StudioOfferController } from "../../modules/studio/StudioOfferController.js";
import { studioRouter } from "../../modules/studio/studio.routes.js";
import { MonetizationController } from "../../modules/monetization/monetization.controller.js";
import { ShowSuggestionController } from "../../modules/discovery/show-suggestion.controller.js";
import { ReferentialController } from "../../modules/referentials/referential.controller.js";
import { CreatorController } from "../../modules/creator/creator.controller.js";
import { UploadController } from "../../modules/media/upload.controller.js";
import { MarketController } from "../../modules/markets/market.controller.js";
import { RssController } from "../../modules/rss/rss.controller.js";
import { YouTubeController } from "../../modules/youtube/youtube.controller.js";
import { AdminController } from "../../modules/admin/admin.controller.js";
import { CollectionController } from "../../modules/collections/collection.controller.js";
import { ClaimController } from "../../modules/claims/claim.controller.js";
import { TranscriptController } from "../../modules/transcripts/transcript.controller.js";
import { NotificationController } from "../../modules/notifications/notification.controller.js";
import { notificationRouter } from "../../modules/notifications/notification.routes.js";
import { AdvisorController } from "../../modules/advisor/advisor.controller.js";
import { CreatorManageController } from "../../modules/creator/creator-manage.controller.js";
import { AdminRssController } from "../../modules/admin/admin-rss.controller.js";
import { AdminYouTubeController } from "../../modules/admin/admin-youtube.controller.js";
import { AdminClassificationController } from "../../modules/admin/admin-classification.controller.js";
import { AdminConsoleController } from "../../modules/admin/admin-console.controller.js";
import { AdController } from "../../modules/ads/ad.controller.js";
import { RecommendationController } from "../../modules/recommendations/recommendation.controller.js";
import { SubscriptionController } from "../../modules/subscriptions/subscription.controller.js";
import { requirePermission, requireAnyPermission } from "../../middlewares/permission.middleware.js";
import { authenticateToken, optionalAuthenticateToken } from "../../middlewares/auth.middleware.js";
import rateLimit from "express-rate-limit";
import { prisma } from "../../config/prisma.js";

const router = Router();
router.use(posthogRouter);

// Rate-limiter strict pour les routes sensibles d'authentification (anti brute-force
// login / OTP). Bien plus serré que le limiteur global. Clé par IP.
// Limiteur dédié au renouvellement de session (refresh token)
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 300 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: "TOO_MANY_REFRESH_ATTEMPTS",
      message: "Trop de renouvellements de session. Réessayez dans quelques minutes.",
    },
  },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 10 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: "TOO_MANY_AUTH_ATTEMPTS",
      message: "Trop de tentatives. Réessayez dans quelques minutes.",
    },
  },
});

// Limiteur par compte (email/identifiant) : empêche le brute-force distribué de l'OTP
// et le spam d'envoi de codes, indépendamment de l'IP.
const accountLimiter = (max: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "production" ? max : 100,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `acct:${(req as any).user?.id ?? (String(req.body?.email ?? req.body?.identifier ?? "").trim().toLowerCase() || "anon")}`,
    validate: { keyGeneratorIpFallback: false },
    message: {
      success: false,
      error: { code: "TOO_MANY_AUTH_ATTEMPTS", message: "Trop de tentatives. Réessayez dans quelques minutes." },
    },
  });

// Limiteur du suivi d'écoute : borne la pollution des statistiques (par IP et par épisode).
const playLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 30 : 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `play:${req.ip}:${req.params.id}`,
  validate: { keyGeneratorIpFallback: false },
  message: { success: false, error: { code: "TOO_MANY_REQUESTS", message: "Trop d'évènements d'écoute." } },
});

// Local development / mock storage uploads are saved to disk, including audio/video range playback.
const isLocalMock = StorageFactory.getProvider() instanceof LocalMockStorageProvider;
if (isLocalMock || process.env.NODE_ENV !== "production") {
  router.put("/mock-storage/upload", async (req, res) => {
    const storage = StorageFactory.getProvider();
    if (!(storage instanceof LocalMockStorageProvider)) { res.sendStatus(404); return; }
    try {
      await storage.receiveUpload(String(req.query.token || ""), (req.body && Buffer.isBuffer(req.body)) ? req.body : req);
      res.status(200).send("OK");
    } catch (err: any) {
      console.error("[mock-storage/upload] Error:", err);
      if (!res.headersSent) res.status(400).json({ success: false, message: err?.message || "Transfert local refusé ou incomplet." });
    }
  });
  router.get("/mock-storage/file", (req, res) => {
    const storage = StorageFactory.getProvider();
    if (!(storage instanceof LocalMockStorageProvider)) { res.sendStatus(404); return; }
    try {
      res.sendFile(storage.filePath(String(req.query.key || "")), error => {
        if (error && !res.headersSent) res.sendStatus(404);
      });
    } catch {
      res.sendStatus(400);
    }
  });
}

// Healthchecks
router.get("/health", (req, res) => {
  res.json({ status: "OK", timestamp: new Date().toISOString(), service: "Bko_backend API v1" });
});

router.get("/health/storage", (req, res) => {
  res.json({ status: "OK", provider: process.env.R2_ENDPOINT ? "CloudflareR2" : "LocalMock", bucket: process.env.R2_BUCKET_MEDIA || "bamako-podcast-media" });
});

router.get("/health/worker", (req, res) => {
  res.json({ status: "OK", worker: "PostgreSQL JobQueueItem Worker", queues: ["media-processing", "episodes-publisher", "rss-importer", "transcript-worker"] });
});

// --- AUTHENTIFICATION ---
router.post("/auth/register", authLimiter, accountLimiter(5), AuthController.register);
router.post("/auth/resend-otp", authLimiter, accountLimiter(5), AuthController.resendOtp);
router.post("/auth/verify-otp", authLimiter, accountLimiter(5), AuthController.verifyOtp);
router.post("/auth/forgot-password", authLimiter, accountLimiter(3), AuthController.forgotPassword);
router.post("/auth/verify-reset-otp", authLimiter, AuthController.verifyResetOtp);
router.post("/auth/reset-password", authLimiter, AuthController.resetPassword);
router.post("/auth/login", authLimiter, accountLimiter(10), AuthController.login);
router.post("/auth/otp-login/send", authLimiter, accountLimiter(5), AuthController.requestOtpLogin);
router.post("/auth/otp-login/verify", authLimiter, accountLimiter(10), AuthController.verifyOtpLogin);
router.post("/auth/google", authLimiter, AuthController.googleLogin);
router.post("/auth/apple", authLimiter, AuthController.appleLogin);
router.post("/auth/refresh", refreshLimiter, AuthController.refreshToken);
router.post("/auth/logout", authLimiter, AuthController.logout);
router.post("/auth/logout-all", authenticateToken, AuthController.logoutAllDevices);

// --- PROFIL & PRÉFÉRENCES ---
router.get("/me", authenticateToken, UserController.getMe);
router.patch("/me", authenticateToken, UserController.updateMe);
router.post("/me/avatar", authenticateToken, UserController.uploadAvatar);
router.delete("/me", authenticateToken, UserController.deleteAccount);
router.patch("/me/preferences", authenticateToken, UserController.updatePreferences);
router.post("/me/change-password", authenticateToken, UserController.changePassword);
router.get("/me/devices", authenticateToken, UserController.getDevices);
router.delete("/me/devices", authenticateToken, UserController.revokeAllOtherDevices);
router.delete("/me/devices/:id", authenticateToken, UserController.revokeDevice);
router.get("/me/activity", authenticateToken, UserController.getActivitySummary);
router.post("/me/activity-ping", authenticateToken, UserController.pingActivity);
router.post("/me/export", authenticateToken, UserController.exportData);
router.use(supportRouter);

// --- CIRCUIT D'ABONNEMENT, MONÉTISATION & PAYWALL ---
router.get("/subscriptions/plans", SubscriptionController.listPlans);
router.get("/subscriptions/me", authenticateToken, SubscriptionController.getMySubscription);
router.post("/subscriptions/checkout", authenticateToken, SubscriptionController.checkout);
router.post("/subscriptions/buy-episode", authenticateToken, SubscriptionController.buyEpisode);
router.post("/subscriptions/cancel", authenticateToken, SubscriptionController.cancelSubscription);
router.get("/episodes/:id/access", optionalAuthenticateToken, SubscriptionController.checkEpisodeAccess);

// Admin: gestion des formules d'abonnement & tarifs
router.get("/admin/subscription-plans", authenticateToken, requirePermission("subscriptions.view"), SubscriptionController.adminListPlans);
router.post("/admin/subscription-plans", authenticateToken, requirePermission("subscriptions.create"), SubscriptionController.adminCreatePlan);
router.patch("/admin/subscription-plans/:id", authenticateToken, requirePermission("subscriptions.edit"), SubscriptionController.adminUpdatePlan);
router.patch("/admin/subscription-plans/:id/toggle", authenticateToken, requirePermission("subscriptions.edit"), SubscriptionController.adminTogglePlan);
router.delete("/admin/subscription-plans/:id", authenticateToken, requirePermission("subscriptions.delete"), SubscriptionController.adminDeletePlan);

// --- NOTIFICATIONS DANS L'APPLICATION ---
router.get("/me/notifications", authenticateToken, NotificationController.list);
router.get("/me/notifications/unread-count", authenticateToken, NotificationController.unreadCount);
router.post("/me/notifications/read", authenticateToken, NotificationController.markRead);
router.patch("/me/notifications/read-all", authenticateToken, NotificationController.markAllRead);
router.patch("/me/notifications/:id/read", authenticateToken, NotificationController.markOneRead);
router.use(notificationRouter);
router.delete("/me/notifications/:id", authenticateToken, NotificationController.delete);
router.delete("/me/notifications", authenticateToken, NotificationController.clearAll);
router.post("/me/push-token", authenticateToken, NotificationController.registerPushToken);
router.delete("/me/push-token", authenticateToken, NotificationController.unregisterPushToken);
router.post("/notifications/campaign", optionalAuthenticateToken, NotificationController.sendCampaign);
router.post("/editorial/curation", optionalAuthenticateToken, NotificationController.syncEditorialCuration);

// --- CONSEILLER CULTUREL ALI (API SÉCURISÉE & M2M) ---
router.post("/advisor/chat", optionalAuthenticateToken, AdvisorController.chat);
router.get("/advisor/listening-context", authenticateToken, AdvisorController.getListeningContext);
router.post("/advisor/favorites", authenticateToken, AdvisorController.addFavorite);
router.post("/advisor/m2m/actions", AdvisorController.handleM2mAction);

// --- MARCHÉS & DISPONIBILITÉ GÉOGRAPHIQUE ---
router.get("/markets", MarketController.getPublicMarkets);
router.use("/creator", authenticateToken, requireStudioAccess);
router.get("/me/studio-access", authenticateToken, CreatorController.getStudioAccess);
router.post("/creator/market-access-requests", authenticateToken, MarketController.requestBetaAccess);

router.get("/admin/countries/catalog", authenticateToken, requirePermission("markets.edit"), CountryAdminController.catalog);
router.post("/admin/countries", authenticateToken, requirePermission("markets.edit"), CountryAdminController.create);
router.get("/admin/markets", authenticateToken, requirePermission("markets.view"), MarketController.getAdminMarkets);
router.get("/admin/markets/:countryCode", authenticateToken, requirePermission("markets.view"), MarketController.getMarketByCountryCode);
router.patch("/admin/markets/:countryCode", authenticateToken, requirePermission("markets.edit"), MarketController.updateMarket);
router.post("/admin/markets/:countryCode/activate", authenticateToken, requirePermission("markets.edit"), MarketController.activateMarket);
router.post("/admin/markets/:countryCode/suspend", authenticateToken, requirePermission("markets.edit"), MarketController.suspendMarket);
router.patch("/admin/creator-market-access/:id", authenticateToken, requirePermission("markets.edit"), MarketController.updateCreatorAccess);

// --- TRANSCRIPTION & CHAPITRES (VERTICALE 8) ---
router.get("/episodes/:id/transcript", TranscriptController.getPublicTranscript);
router.get("/episodes/:id/chapters", TranscriptController.getChapters);
router.get("/episodes/:id/transcript/search", TranscriptController.searchEpisodeTranscript);

router.post("/creator/episodes/:episodeId/transcripts/import", authenticateToken, TranscriptController.importSubtitles);
router.post("/creator/episodes/:episodeId/transcripts/generate", authenticateToken, TranscriptController.generateTranscript);
router.patch("/creator/transcripts/segments/:id", authenticateToken, TranscriptController.updateSegment);
router.post("/creator/episodes/:episodeId/chapters", authenticateToken, TranscriptController.updateChapters);

// --- BACKOFFICE ADMIN & CMS
router.get("/admin/media", authenticateToken, requirePermission("storage.view"), AdminMediaController.list);
router.delete("/admin/media/:id", authenticateToken, requirePermission("storage.edit"), AdminMediaController.remove);
router.get("/admin/dashboard", authenticateToken, requirePermission("dashboard.view"), AdminController.getDashboard);
router.get("/admin/catalog", authenticateToken, requirePermission("catalog.view"), AdminController.getCatalog);
router.get("/admin/episodes", authenticateToken, requirePermission("catalog.view"), AdminController.listAllEpisodes);
router.get("/admin/catalog/health", authenticateToken, requirePermission("catalog.view"), AdminController.getContentHealth);
router.post("/admin/podcasts/:id/sync", authenticateToken, requirePermission("catalog.edit"), AdminSyncController.syncNow);
router.get("/admin/podcasts/duplicates", authenticateToken, requirePermission("catalog.view"), CatalogAdminController.duplicates);
router.get("/admin/podcasts/:id", authenticateToken, requirePermission("catalog.view"), AdminController.getPodcast);
router.get("/admin/podcasts/:id/episodes", authenticateToken, requirePermission("catalog.view"), AdminController.listEpisodes);
import { AdminMediaController } from "../../modules/admin/admin-media.controller.js";
import { AdminEpisodeController } from "../../modules/admin/admin-episode.controller.js";

// --- ADMIN EPISODES V2 (Création & Édition détaillée) ---
router.post("/admin/podcasts/:podcastId/episodes", authenticateToken, requirePermission("catalog.create"), AdminEpisodeController.createDraft);
router.get("/admin/episodes/:id", authenticateToken, requirePermission("catalog.view"), AdminEpisodeController.get);
router.patch("/admin/episodes/:id", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.update);
router.post("/admin/episodes/:id/audio/uploads", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.createAudioUpload);
router.post("/admin/episodes/:id/audio/uploads/:uploadId/complete", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.completeAudioUpload);
router.post("/admin/episodes/:id/audio/url", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.setAudioUrl);
router.delete("/admin/episodes/:id", authenticateToken, requirePermission("catalog.delete"), AdminEpisodeController.remove);
router.delete("/admin/episodes/:id/audio", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.removeAudio);
router.post("/admin/media/youtube/preview", authenticateToken, requirePermission("catalog.view"), AdminEpisodeController.previewYoutube);
router.post("/admin/episodes/:id/youtube", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.setYoutube);
router.put("/admin/episodes/:id/youtube", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.setYoutube);
router.patch("/admin/episodes/:id/youtube", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.setYoutube);
router.post("/admin/episodes/:id/youtube/check", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.reportYoutubeCheck);
router.delete("/admin/episodes/:id/youtube", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.removeYoutube);
router.post("/admin/episodes/bulk-publish", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.bulkPublish);
router.post("/admin/episodes/:id/publish", authenticateToken, requirePermission("catalog.edit"), AdminEpisodeController.publish);

import { AdminEditorialController } from "../../modules/admin/admin-editorial.controller.js";

// --- ADMIN EDITORIAL (Sélections & Collections) ---
router.get("/admin/editorial/sections", authenticateToken, requirePermission("catalog.view"), AdminEditorialController.listSections);
router.post("/admin/editorial/sections", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.createSection);
router.post("/admin/editorial/sections/reorder", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.reorderSections);
router.get("/admin/editorial/sections/:id", authenticateToken, requirePermission("catalog.view"), AdminEditorialController.getSection);
router.patch("/admin/editorial/sections/:id", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.updateSection);
router.delete("/admin/editorial/sections/:id", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.deleteSection);
router.post("/admin/editorial/sections/:id/items", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.addSectionItem);
router.delete("/admin/editorial/sections/items/:itemId", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.removeSectionItem);
router.post("/admin/editorial/sections/:id/items/reorder", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.reorderSectionItems);

router.get("/admin/collections", authenticateToken, requirePermission("catalog.view"), AdminEditorialController.listCollections);
router.post("/admin/collections", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.createCollection);
router.get("/admin/collections/:id", authenticateToken, requirePermission("catalog.view"), AdminEditorialController.getCollection);
router.patch("/admin/collections/:id", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.updateCollection);
router.post("/admin/collections/:id/items", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.addCollectionItem);
router.delete("/admin/collections/items/:itemId", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.removeCollectionItem);
router.post("/admin/collections/:id/items/reorder", authenticateToken, requirePermission("catalog.edit"), AdminEditorialController.reorderCollectionItems);

// Note : L'ancienne route POST /admin/podcasts/:id/episodes du AdminController est supplantée
// On laisse l'ancienne /admin/episodes/:id en PUT pour l'instant (utilisée par la v1).
router.put("/admin/episodes/:id", authenticateToken, requirePermission("catalog.edit"), AdminController.updateEpisode);
router.post("/admin/podcasts", authenticateToken, requirePermission("catalog.create"), AdminController.createPodcast);
router.put("/admin/podcasts/:id", authenticateToken, requirePermission("catalog.edit"), AdminController.updatePodcast);
router.patch("/admin/podcasts/:id", authenticateToken, requirePermission("catalog.edit"), AdminController.updatePodcast);
router.delete("/admin/podcasts/:id", authenticateToken, requirePermission("catalog.delete"), AdminController.deletePodcast);
router.post("/admin/podcasts/from-url", authenticateToken, requirePermission("catalog.create"), AdminController.addFromUrlPreview);
router.post("/admin/podcasts/detect-duplicates", authenticateToken, requirePermission("catalog.view"), AdminController.detectDuplicates);
router.post("/admin/podcasts/duplicates/ignore", authenticateToken, requirePermission("catalog.edit"), CatalogAdminController.ignoreDuplicate);
router.post("/admin/podcasts/duplicates/auto-merge", authenticateToken, requirePermission("catalog.edit"), CatalogAdminController.autoMerge);
router.post("/admin/podcasts/merge", authenticateToken, requirePermission("catalog.edit"), CatalogAdminController.merge);
router.get("/admin/podcasts/:id/episode-link-candidates", authenticateToken, requirePermission("catalog.view"), CatalogAdminController.episodeLinkCandidates);
router.post("/admin/episodes/link", authenticateToken, requirePermission("catalog.edit"), CatalogAdminController.linkEpisodes);
router.post("/admin/episodes/:id/unlink", authenticateToken, requirePermission("catalog.edit"), CatalogAdminController.unlinkEpisode);
router.patch("/admin/clips/:id/episode", authenticateToken, requirePermission("catalog.edit"), CatalogAdminController.setClipEpisode);
router.post("/admin/clips/rematch", authenticateToken, requirePermission("catalog.edit"), CatalogAdminController.rematchClips);

router.get("/admin/people", authenticateToken, requirePermission("catalog.view"), AdminController.listPeople);
router.post("/admin/people", authenticateToken, requirePermission("catalog.create"), AdminController.createPerson);
router.post("/admin/people/merge", authenticateToken, requirePermission("catalog.edit"), AdminController.mergePeople);

router.get("/admin/organizations", authenticateToken, requirePermission("catalog.view"), AdminController.listOrganizations);
router.post("/admin/organizations", authenticateToken, requirePermission("catalog.create"), AdminController.createOrganization);

router.get("/admin/claims", authenticateToken, requirePermission("claims.view"), ClaimController.getAdminClaims);
router.patch("/admin/claims/:id/review", authenticateToken, requirePermission("claims.edit"), ClaimController.reviewClaim);
router.get("/admin/audit", authenticateToken, requirePermission("audit.view"), AdminController.getAuditLogs);



// --- ADMIN RSS IMPORTS ---
router.post("/admin/rss/preview", authenticateToken, requirePermission("catalog.create"), AdminRssController.previewRss);
router.post("/admin/rss/imports", authenticateToken, requirePermission("catalog.create"), AdminRssController.createImport);
router.get("/admin/rss/imports/:id/status", authenticateToken, requirePermission("catalog.view"), AdminRssController.getImportStatus);
router.post("/admin/podcasts/:id/rss/sync", authenticateToken, requirePermission("catalog.edit"), AdminRssController.syncFeedNow);

// --- ADMIN YOUTUBE IMPORTS & SYNC ---
router.post("/admin/youtube/preview", authenticateToken, requirePermission("catalog.view"), AdminYouTubeController.preview);
router.get("/admin/youtube/imports", authenticateToken, requirePermission("catalog.view"), AdminYouTubeController.listChannels);
router.post("/admin/youtube/imports", authenticateToken, (req,res,next)=>requirePermission(req.body.existingPodcastId?"catalog.edit":"catalog.create")(req,res,next), AdminYouTubeController.createImport);
router.get("/admin/podcasts/:podcastId/youtube/videos", authenticateToken, requirePermission("catalog.view"), AdminYouTubeController.listVideos);
router.get("/admin/podcasts/:podcastId/youtube", authenticateToken, requirePermission("catalog.view"), AdminYouTubeController.getChannelStatus);
router.post("/admin/podcasts/:podcastId/youtube/connect", authenticateToken, requirePermission("catalog.edit"), AdminYouTubeController.connectChannel);
router.post("/admin/podcasts/:podcastId/youtube/sync", authenticateToken, requirePermission("catalog.edit"), AdminYouTubeController.syncChannelNow);
router.patch("/admin/podcasts/:podcastId/youtube/settings", authenticateToken, requirePermission("catalog.edit"), AdminYouTubeController.updateSettings);
router.post("/admin/podcasts/:podcastId/youtube/publish-drafts", authenticateToken, requirePermission("catalog.edit"), AdminYouTubeController.publishDrafts);
router.delete("/admin/podcasts/:podcastId/youtube", authenticateToken, requirePermission("catalog.delete"), AdminYouTubeController.disconnectChannel);
router.post("/admin/podcasts/:podcastId/youtube/historical-import", authenticateToken, requirePermission("catalog.edit"), AdminYouTubeController.historicalImport);
router.get("/admin/notifications/diagnostics", authenticateToken, requirePermission("catalog.view"), NotificationController.getDiagnostics);

// --- ADMIN CATEGORIES & LANGUAGES ---
router.get("/admin/categories", authenticateToken, requirePermission("catalog.view"), AdminClassificationController.listCategories);
router.post("/admin/categories", authenticateToken, requirePermission("catalog.create"), AdminClassificationController.createCategory);
router.put("/admin/categories/:id", authenticateToken, requirePermission("catalog.edit"), AdminClassificationController.updateCategory);
router.delete("/admin/categories/:id", authenticateToken, requirePermission("catalog.delete"), AdminClassificationController.deleteCategory);


router.get("/admin/languages", authenticateToken, requirePermission("catalog.view"), AdminClassificationController.listLanguages);
router.post("/admin/languages", authenticateToken, requirePermission("catalog.create"), AdminClassificationController.createLanguage);
router.put("/admin/languages/:code", authenticateToken, requirePermission("catalog.edit"), AdminClassificationController.updateLanguage);
router.delete("/admin/languages/:code", authenticateToken, requirePermission("catalog.delete"), AdminClassificationController.deleteLanguage);


// --- CONSOLE D'ADMINISTRATION : supervision, validation, modération, utilisateurs, stockage ---
router.get("/admin/overview", authenticateToken, requirePermission("dashboard.view"), AdminConsoleController.overview);
router.get("/admin/reviews", authenticateToken, requirePermission("reviews.view"), AdminConsoleController.reviewQueue);
router.post("/admin/reviews/episodes/:id", authenticateToken, requirePermission("reviews.edit"), AdminConsoleController.reviewEpisode);
router.post("/admin/reviews/podcasts/:id", authenticateToken, requirePermission("reviews.edit"), AdminConsoleController.reviewPodcast);
router.get("/admin/reports", authenticateToken, requirePermission("moderation.view"), AdminConsoleController.listReports);
router.patch("/admin/reports/:id", authenticateToken, requirePermission("moderation.edit"), AdminConsoleController.handleReport);
router.get("/admin/users", authenticateToken, requirePermission("users.view"), AdminConsoleController.listUsers);
router.post("/admin/users", authenticateToken, requirePermission("users.create"), AdminConsoleController.createUser);
router.get("/admin/users/search", authenticateToken, requireAnyPermission("users.view", "catalog.view", "catalog.edit"), AdminConsoleController.searchUsers);
router.get("/admin/users/:id/360", authenticateToken, requirePermission("users.view"), AdminConsoleController.getUser360);
router.get("/admin/users/:id", authenticateToken, requirePermission("users.view"), AdminConsoleController.getUser360);
router.put("/admin/users/:id/roles", authenticateToken, requirePermission("users.edit"), AdminConsoleController.setUserRoles);
router.patch("/admin/users/:id", authenticateToken, requirePermission("users.edit"), AdminConsoleController.updateUser);
router.post("/admin/users/:id/reset-password", authenticateToken, requirePermission("users.edit"), AdminConsoleController.adminResetPassword);
router.post("/admin/users/:id/suspension", authenticateToken, requirePermission("users.edit"), AdminConsoleController.setUserSuspension);
router.delete("/admin/users/:id", authenticateToken, requirePermission("users.delete"), AdminConsoleController.deleteUser);
router.post("/admin/users/:id/creator-verification", authenticateToken, requirePermission("users.edit"), AdminConsoleController.setCreatorVerification);
router.post("/admin/users/:id/sessions/revoke", authenticateToken, requirePermission("users.edit"), AdminConsoleController.revokeUserSessions);
router.post("/admin/users/:id/subscriptions", authenticateToken, requirePermission("users.edit"), AdminConsoleController.grantUserSubscription);
router.post("/admin/users/:id/subscriptions/:subId/cancel", authenticateToken, requirePermission("users.edit"), AdminConsoleController.cancelUserSubscription);
router.get("/admin/creators", authenticateToken, requirePermission("users.view"), AdminConsoleController.listCreators);
router.post("/admin/creators", authenticateToken, requirePermission("users.edit"), AdminConsoleController.createCreator);
router.patch("/admin/creators/:id", authenticateToken, requirePermission("users.edit"), AdminConsoleController.updateCreator);
router.delete("/admin/creators/:id", authenticateToken, requirePermission("users.delete"), AdminConsoleController.deleteCreatorProfile);
router.post("/admin/creators/:id/assign-podcast", authenticateToken, requirePermission("users.edit"), AdminConsoleController.assignPodcastToCreator);
router.get("/admin/podcasts/:id/members", authenticateToken, requirePermission("catalog.view"), AdminConsoleController.getPodcastMembers);
router.post("/admin/podcasts/:id/members", authenticateToken, requirePermission("catalog.edit"), AdminConsoleController.addPodcastMember);
router.patch("/admin/podcasts/:id/members/:userId", authenticateToken, requirePermission("catalog.edit"), AdminConsoleController.updatePodcastMemberRole);
router.delete("/admin/podcasts/:id/members/:userId", authenticateToken, requirePermission("catalog.edit"), AdminConsoleController.removePodcastMember);
router.post("/admin/podcasts/:id/transfer-ownership", authenticateToken, requirePermission("catalog.edit"), AdminConsoleController.transferPodcastOwnership);

router.get("/admin/access", authenticateToken, AdminConsoleController.myAccess);
router.get("/admin/permissions", authenticateToken, requirePermission("roles.view"), AdminConsoleController.permissionsCatalog);
router.get("/admin/roles", authenticateToken, requirePermission("roles.view"), AdminConsoleController.listRoles);
router.get("/admin/user-subscription-plans", authenticateToken, requirePermission("users.edit"), AdminConsoleController.listSubscriptionPlans);
router.get("/admin/assignable-roles", authenticateToken, requireAnyPermission("users.create", "users.edit"), AdminConsoleController.assignableRoles);
router.post("/admin/roles", authenticateToken, requirePermission("roles.create"), AdminConsoleController.createRole);
router.put("/admin/roles/:id", authenticateToken, requirePermission("roles.edit"), AdminConsoleController.updateRole);
router.delete("/admin/roles/:id", authenticateToken, requirePermission("roles.delete"), AdminConsoleController.deleteRole);
router.get("/admin/storage", authenticateToken, requirePermission("storage.view"), AdminConsoleController.storage);
router.post("/admin/jobs/:id/retry", authenticateToken, requirePermission("storage.edit"), AdminConsoleController.retryJob);
router.get("/admin/settings", authenticateToken, requirePermission("settings.view"), AdminConsoleController.settings);
router.get("/admin/system", authenticateToken, requirePermission("settings.view"), AdminConsoleController.system);

// Signalement d'un contenu par un utilisateur connecté (limité pour éviter le spam)
router.post("/reports", authenticateToken, accountLimiter(10), AdminConsoleController.createReport);

// --- REVENDICATIONS DE PODCASTS (CLAIMS) ---
router.post("/podcasts/:podcastId/claims", authenticateToken, ClaimController.submitClaim);
router.get("/me/claims", authenticateToken, ClaimController.getUserClaims);

// --- COLLECTIONS
router.get("/collections", CollectionController.listCollections);
router.get("/collections/:slug", CollectionController.getCollectionBySlug);
router.post("/admin/collections", authenticateToken, requirePermission("catalog.edit"), CollectionController.createCollection);
router.patch("/admin/collections/:id/items", authenticateToken, requirePermission("catalog.edit"), CollectionController.updateCollectionItems);

// --- ORGANISATIONS PUBLIQUES ---
router.get("/organizations/:slug", async (req, res) => {
  try {
    const org = await prisma.organization.findUnique({
      where: { slug: req.params.slug },
      include: {
        country: true,
        podcasts: { where: { status: "PUBLISHED" }, include: { country: true, primaryLanguage: true } },
      },
    });
    if (!org) return res.status(404).json({ success: false, message: "Organisation introuvable" });
    res.json({ success: true, data: org });
  } catch (e: any) {
    res.status(500).json({ success: false, message: e.message });
  }
});

// --- UPLOAD MÉDIA NATIF ---
router.post("/media/images/upload-url", authenticateToken, UploadController.createImageUploadUrl);
router.post("/creator/uploads", authenticateToken, UploadController.createUploadSession);
router.post("/creator/uploads/:id/complete", authenticateToken, UploadController.completeUploadSession);
router.get("/creator/uploads/:id", authenticateToken, UploadController.getUploadSessionStatus);

// --- SYNCHRONISATION & IMPORT FLUX RSS ---
router.post("/creator/rss/preview", authenticateToken, RssController.previewFeed);
router.post("/creator/podcasts/:podcastId/rss/preview", authenticateToken, RssController.previewFeed);
router.post("/creator/podcasts/:podcastId/rss/connect", authenticateToken, RssController.connectFeed);
router.post("/creator/podcasts/:podcastId/rss/pause", authenticateToken, RssController.togglePauseFeed);
router.post("/creator/podcasts/:podcastId/rss/sync", authenticateToken, RssController.syncFeedNow);
router.delete("/creator/podcasts/:podcastId/rss", authenticateToken, RssController.disconnectFeed);
router.get("/creator/podcasts/:podcastId/rss", authenticateToken, RssController.getFeedStatus);

// --- SYNCHRONISATION & IMPORT YOUTUBE ---
router.post("/creator/youtube/preview", authenticateToken, YouTubeController.previewChannel);
router.post("/creator/podcasts/:podcastId/youtube/connect", authenticateToken, YouTubeController.connectChannel);
router.post("/creator/podcasts/:podcastId/youtube/sync", authenticateToken, YouTubeController.syncChannelNow);
router.get("/creator/podcasts/:podcastId/youtube", authenticateToken, YouTubeController.getChannelStatus);
router.patch("/creator/podcasts/:podcastId/youtube/settings", authenticateToken, YouTubeController.updateSettings);
router.post("/creator/podcasts/:podcastId/youtube/publish-drafts", authenticateToken, YouTubeController.publishDrafts);
router.delete("/creator/podcasts/:podcastId/youtube", authenticateToken, YouTubeController.disconnectChannel);
router.post("/creator/podcasts/:podcastId/youtube/historical-import", authenticateToken, YouTubeController.historicalImport);

// --- WEBHOOKS WEBSUB YOUTUBE (PUBLIC) ---
router.get("/webhooks/youtube", YouTubeController.handleWebSubChallenge);
router.post("/webhooks/youtube", YouTubeController.handleWebSubNotification);

// --- ESPACE CRÉATEUR (CREATOR STUDIO) ---
router.get("/me/creator-profile", authenticateToken, CreatorController.getProfile);
router.post("/me/creator-profile", authenticateToken, CreatorController.createProfile);
router.patch("/me/creator-profile", authenticateToken, CreatorController.updateProfile);
router.get("/creators/:slug", CreatorController.getPublicProfile);

router.get("/creator/dashboard", authenticateToken, CreatorController.getDashboard);
router.get("/creator/podcasts", authenticateToken, CreatorController.listPodcasts);
router.post("/creator/podcasts", authenticateToken, CreatorController.createPodcast);
router.get("/creator/podcasts/:id", authenticateToken, CreatorController.getPodcastById);
router.patch("/creator/podcasts/:id", authenticateToken, CreatorController.updatePodcast);
router.put("/creator/podcasts/:id", authenticateToken, CreatorController.updatePodcast);
router.delete("/creator/podcasts/:id", authenticateToken, CreatorController.archivePodcast);

router.get("/creator/episodes", authenticateToken, CreatorController.listAllEpisodes);
router.get("/creator/podcasts/:podcastId/episodes", authenticateToken, CreatorController.listEpisodes);
router.post("/creator/podcasts/:podcastId/episodes", authenticateToken, CreatorController.createEpisode);
router.post("/creator/episodes/:episodeId/media-sources", authenticateToken, CreatorController.addMediaSource);
router.post("/creator/episodes/:episodeId/publish", authenticateToken, CreatorController.publishEpisode);
router.post("/creator/episodes/:episodeId/schedule", authenticateToken, CreatorController.scheduleEpisode);

router.get("/creator/podcasts/:id/members", authenticateToken, CreatorController.getMembers);
// --- GESTION DES ÉPISODES (modifier, dépublier, programmer, archiver) ---
router.get("/creator/episodes/:episodeId", authenticateToken, CreatorManageController.getEpisode);
router.patch("/creator/episodes/:episodeId", authenticateToken, CreatorManageController.updateEpisode);
router.put("/creator/episodes/:episodeId", authenticateToken, CreatorManageController.updateEpisode);
router.post("/creator/episodes/:episodeId/unpublish", authenticateToken, CreatorManageController.unpublish);
router.post("/creator/episodes/:episodeId/unschedule", authenticateToken, CreatorManageController.unschedule);
router.post("/creator/episodes/:episodeId/archive", authenticateToken, CreatorManageController.archive);
router.post("/creator/episodes/:episodeId/restore", authenticateToken, CreatorManageController.restore);
router.delete("/creator/episodes/:episodeId/media-sources/:sourceId", authenticateToken, CreatorManageController.removeSource);
router.post("/creator/episodes/:episodeId/media-sources/:sourceId/primary", authenticateToken, CreatorManageController.setPrimarySource);
router.post("/creator/episodes/:episodeId/youtube", authenticateToken, CreatorManageController.setYoutube);
router.put("/creator/episodes/:episodeId/youtube", authenticateToken, CreatorManageController.setYoutube);
router.patch("/creator/episodes/:episodeId/youtube", authenticateToken, CreatorManageController.setYoutube);
router.delete("/creator/episodes/:episodeId/youtube", authenticateToken, CreatorManageController.removeYoutube);
router.post("/creator/media/preview", authenticateToken, accountLimiter(60), CreatorManageController.previewLink);

// --- SAISONS ---
router.get("/creator/podcasts/:podcastId/seasons", authenticateToken, CreatorManageController.listSeasons);
router.post("/creator/podcasts/:podcastId/seasons", authenticateToken, CreatorManageController.createSeason);
router.patch("/creator/seasons/:seasonId", authenticateToken, CreatorManageController.updateSeason);
router.delete("/creator/seasons/:seasonId", authenticateToken, CreatorManageController.deleteSeason);

// --- STATISTIQUES ---
router.get("/creator/podcasts/:podcastId/analytics", authenticateToken, CreatorManageController.analytics);
router.post("/episodes/:id/plays", playLimiter, optionalAuthenticateToken, CreatorManageController.recordPlay);

// --- ÉQUIPE & INVITATIONS ---
router.post("/creator/podcasts/:podcastId/members", authenticateToken, CreatorManageController.directAddMember);
router.get("/creator/users/search", authenticateToken, CreatorManageController.searchUsers);
router.patch("/creator/podcasts/:podcastId/members/:userId", authenticateToken, CreatorManageController.updateMember);
router.delete("/creator/podcasts/:podcastId/members/:userId", authenticateToken, CreatorManageController.removeMember);
router.post("/creator/podcasts/:podcastId/transfer-ownership", authenticateToken, CreatorManageController.transferOwnership);
router.get("/creator/podcasts/:podcastId/invitations", authenticateToken, CreatorManageController.listInvitations);
router.delete("/creator/podcasts/:podcastId/invitations/:invitationId", authenticateToken, CreatorManageController.revokeInvitation);
router.post("/invitations/accept", authenticateToken, accountLimiter(10), CreatorManageController.acceptInvitation);

router.post("/creator/podcasts/:id/invitations", authenticateToken, CreatorController.inviteMember);

// --- INTERACTIONS (FOLLOW, SAVE, HISTORY) ---
router.post("/podcasts/:id/follow", authenticateToken, InteractionController.followPodcast);
router.delete("/podcasts/:id/follow", authenticateToken, InteractionController.unfollowPodcast);

router.post("/episodes/:id/save", authenticateToken, InteractionController.saveEpisode);
router.delete("/episodes/:id/save", authenticateToken, InteractionController.unsaveEpisode);
router.get("/me/following", authenticateToken, InteractionController.getFollowedPodcasts);
router.get("/me/saved", authenticateToken, InteractionController.getSavedEpisodes);
router.get("/me/likes", authenticateToken, InteractionController.getLikedEpisodes);
router.get("/me/liked-ids", authenticateToken, InteractionController.getLikedEpisodeIds);

router.post("/me/history", authenticateToken, InteractionController.updatePlaybackHistory);
router.get("/me/history", authenticateToken, InteractionController.getHistory);
router.delete("/me/history", authenticateToken, InteractionController.clearHistory);
router.get("/me/resume/:episodeId", authenticateToken, async (req: any, res) => {
  try {
    const { prisma } = await import("../../config/prisma.js");
    const row = await prisma.playbackHistory.findUnique({
      where: { userId_episodeId: { userId: req.user.id, episodeId: req.params.episodeId } },
      select: { episodeId: true, positionSeconds: true, completed: true, lastPlayedAt: true },
    });
    return res.json({ success: true, data: row ?? { episodeId: req.params.episodeId, positionSeconds: 0, completed: false, lastPlayedAt: null } });
  } catch {
    return res.status(500).json({ success: false, error: { code: "INTERNAL_ERROR", message: "Erreur serveur." } });
  }
});
router.get("/me/continue-listening", authenticateToken, InteractionController.getContinueListening);

// --- PLAYLISTS ---
router.get("/me/playlists", authenticateToken, PlaylistController.getUserPlaylists);
router.post("/playlists", authenticateToken, PlaylistController.createPlaylist);
router.get("/playlists/:id", optionalAuthenticateToken, PlaylistController.getPlaylistById);
router.patch("/playlists/:id", authenticateToken, PlaylistController.updatePlaylist);
router.delete("/playlists/:id", authenticateToken, PlaylistController.deletePlaylist);
router.post("/playlists/:id/items", authenticateToken, PlaylistController.addItemToPlaylist);
router.delete("/playlists/:id/items/:episodeId", authenticateToken, PlaylistController.removeItemFromPlaylist);

// --- TÉLÉCHARGEMENTS & SYNCHRONISATION APPAREILS ---
router.use(downloadRouter);
router.post("/downloads/device-sync", authenticateToken, DownloadController.syncDevice);
router.get("/downloads/device-status", authenticateToken, DownloadController.getDeviceStatus);
router.post("/downloads/remote-queue", authenticateToken, DownloadController.queueRemoteDownload);
router.get("/downloads/remote-queue", authenticateToken, DownloadController.getPendingRemoteDownloads);
router.post("/downloads/remote-queue/:id/ack", authenticateToken, DownloadController.ackRemoteDownload);

// --- RECHERCHE, DÉCOUVERTE & CATALOGUE ---
router.get("/search", SearchController.search);
router.get("/search/suggestions", SearchController.suggestions);

router.get("/explore", DiscoveryController.getExplore);
router.get("/home", optionalAuthenticateToken, RecommendationController.getHome);
router.get("/home/feed", optionalAuthenticateToken, RecommendationController.getHomeFeed);
router.get("/home/sections/:sectionId", optionalAuthenticateToken, RecommendationController.getSectionDetails);
router.get("/trending", DiscoveryController.getTrending);

// --- RECOMMANDATIONS & PERSONNALISATION ---
router.post("/recommendations/feedback", authenticateToken, RecommendationController.postFeedback);
router.delete("/recommendations/feedback", authenticateToken, RecommendationController.deleteFeedback);
router.delete("/recommendations/feedback/all", authenticateToken, RecommendationController.clearAllFeedback);
router.post("/recommendations/reset-profile", authenticateToken, RecommendationController.resetProfile);
router.patch("/recommendations/settings", authenticateToken, RecommendationController.updateSettings);
router.post("/recommendations/onboarding", authenticateToken, RecommendationController.completeOnboarding);
router.post("/recommendations/onboarding/state", authenticateToken, RecommendationController.updateOnboardingState);
router.post("/recommendations/events/listening", optionalAuthenticateToken, RecommendationController.recordListeningEvents);
router.post("/recommendations/events/impressions", optionalAuthenticateToken, RecommendationController.recordImpressions);
router.post("/recommendations/events/interactions", optionalAuthenticateToken, RecommendationController.recordInteraction);
router.get("/admin/recommendations/preview/:userId", authenticateToken, requirePermission("catalog.view"), RecommendationController.adminPreview);

router.get("/podcasts", PodcastController.listPodcasts);
router.get("/podcasts/:slug/similar", PodcastController.getSimilarPodcasts);
router.get("/podcasts/:slug", optionalAuthenticateToken, PodcastController.getPodcastBySlug);

router.get("/episodes/catalog", EpisodeController.listCatalogEpisodes);
router.get("/episodes/recent", EpisodeController.listRecentEpisodes);

// --- PUBLICITÉS & CAMPAGNES COMMERCIALES ---
router.get("/ads/active", AdController.getActiveAds);
router.post("/ads/:id/impression", AdController.recordImpression);
router.post("/ads/:id/click", AdController.recordClick);
router.post("/advertiser-inquiries", AdController.submitInquiry);

router.get("/admin/ads", authenticateToken, requirePermission("ads.view"), AdController.listAdminCampaigns);
router.post("/admin/ads", authenticateToken, requirePermission("ads.create"), AdController.createAdminCampaign);
router.patch("/admin/ads/:id", authenticateToken, requirePermission("ads.edit"), AdController.updateAdminCampaign);
router.delete("/admin/ads/:id", authenticateToken, requirePermission("ads.delete"), AdController.deleteAdminCampaign);

router.get("/admin/advertiser-inquiries", authenticateToken, requirePermission("ads.view"), AdController.listAdminInquiries);
router.patch("/admin/advertiser-inquiries/:id", authenticateToken, requirePermission("ads.edit"), AdController.updateAdminInquiry);
router.get("/podcasts/:podcastSlug/episodes/:episodeSlug", optionalAuthenticateToken, EpisodeController.getEpisodeBySlug);

router.get("/categories", ReferentialController.getCategories);
router.get("/categories/:slug", ReferentialController.getCategoryBySlug);

router.get("/topics", ReferentialController.getTopics);
router.get("/topics/:slug", ReferentialController.getTopicBySlug);

router.get("/countries", ReferentialController.getCountries);
router.get("/countries/:code", ReferentialController.getCountryByCode);

router.get("/languages", ReferentialController.getLanguages);
router.get("/languages/:code", ReferentialController.getLanguageByCode);


// --- STUDIO OFFERS & PRICING ---
router.get("/studio-offers", StudioOfferController.getActiveOffers); // Public

// Admin routes
router.get("/admin/studio-offers", authenticateToken, requirePermission("offers.view"), StudioOfferController.getAllOffers);
router.post("/admin/studio-offers", authenticateToken, requirePermission("offers.create"), StudioOfferController.createOffer);
router.patch("/admin/studio-offers/:id", authenticateToken, requirePermission("offers.edit"), StudioOfferController.updateOffer);
router.delete("/admin/studio-offers/:id", authenticateToken, requirePermission("offers.delete"), StudioOfferController.deleteOffer);

// --- STUDIO BOOKINGS (RÉSERVATIONS, DISPONIBILITÉS & SUIVI) ---
router.use(studioRouter);

// --- CLIPS (VIDÉOS COURTES VERTICALES : PUBLIC, ADMIN & CRÉATEUR) ---
router.use(clipRouter);

// --- MONÉTISATION & SOUTIEN CRÉATEURS (Tips, Codes Promo, Pass Cadeaux, Sponsoring Marketplace) ---
router.post("/podcasts/:id/tip", optionalAuthenticateToken, MonetizationController.createTip);
router.get("/podcasts/:id/tips", MonetizationController.getPodcastTips);
router.post("/subscriptions/promo/validate", MonetizationController.validatePromo);
router.get("/admin/promo-codes", authenticateToken, requirePermission("offers.view"), MonetizationController.adminListPromos);
router.post("/admin/promo-codes", authenticateToken, requirePermission("offers.edit"), MonetizationController.adminCreatePromo);
router.post("/subscriptions/gift", optionalAuthenticateToken, MonetizationController.purchaseGiftPass);
router.post("/subscriptions/gift/redeem", authenticateToken, MonetizationController.redeemGiftPass);
router.get("/subscriptions/gifts/my", authenticateToken, MonetizationController.getMyGifts);
router.get("/ads/marketplace", AdController.getMarketplace);

// --- CONFIGURATION DYNAMIQUE APPLICATION MOBILE (Server-Driven Remote Config) ---
router.get("/app/config", (_req, res) => {
  res.json({
    success: true,
    data: {
      maintenanceMode: false,
      maintenanceMessage: null,
      minSupportedVersion: "1.0.0",
      features: {
        studioBooking: true,
        creatorTips: true,
        sponsoring: true,
        giftPasses: true,
        showSuggestions: true,
        offlineDownloads: true,
      },
      promoBanner: null,
    },
  });
});

// --- SHOW SUGGESTIONS (PROPOSER UNE ÉMISSION) ---
router.post("/discovery/suggestions", optionalAuthenticateToken, ShowSuggestionController.submitSuggestion);
router.get("/admin/discovery/suggestions", authenticateToken, requirePermission("catalog.view"), ShowSuggestionController.adminListSuggestions);
router.patch("/admin/discovery/suggestions/:id/status", authenticateToken, requirePermission("catalog.edit"), ShowSuggestionController.adminUpdateStatus);


// --- ENGAGEMENT (Likes, Ratings, Comments) ---
router.get("/podcasts/:id/ratings", optionalAuthenticateToken, EngagementController.getPodcastRatings);
router.post("/podcasts/:id/ratings", authenticateToken, EngagementController.ratePodcast);
router.delete("/podcasts/:id/ratings", authenticateToken, EngagementController.deletePodcastRating);

router.post("/episodes/:id/likes", authenticateToken, EngagementController.likeEpisode);
router.delete("/episodes/:id/likes", authenticateToken, EngagementController.unlikeEpisode);

router.get("/episodes/:id/comments", optionalAuthenticateToken, EngagementController.listComments);
router.post("/episodes/:id/comments", authenticateToken, accountLimiter(20), EngagementController.createComment);
router.delete("/comments/:id", authenticateToken, EngagementController.deleteComment);
router.post("/comments/:id/like", authenticateToken, EngagementController.likeComment);
router.delete("/comments/:id/like", authenticateToken, EngagementController.unlikeComment);
router.post("/comments/:id/reactions", authenticateToken, EngagementController.reactComment);
router.delete("/comments/:id/reactions", authenticateToken, EngagementController.deleteCommentReaction);

router.patch("/creator/episodes/:episodeId/comments-settings", authenticateToken, EngagementController.updateCommentSettings);

export default router;
