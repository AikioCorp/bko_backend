import { Router, RequestHandler } from "express";
import { AuthenticatedRequest, authenticateToken, optionalAuthenticateToken } from "../../middlewares/auth.middleware.js";
import { requirePermission } from "../../middlewares/permission.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import { PosthogAnalyticsService } from "../../services/posthog-analytics.service.js";
import { PosthogRecommendationService } from "./posthog-recommendation.service.js";
import { RecommendationController } from "./recommendation.controller.js";

export const posthogRouter = Router();
const wrap = (handler: (req: AuthenticatedRequest) => Promise<unknown>): RequestHandler => async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "private, no-store");
    return sendSuccess(res, await handler(req));
  } catch (error) { next(error); }
};

posthogRouter.get("/admin/analytics/posthog", authenticateToken, requirePermission("dashboard.view"),
  wrap(req => PosthogAnalyticsService.admin(req.query.days === "30" ? 30 : 7)));
posthogRouter.get("/recommendations/trending", optionalAuthenticateToken,
  wrap(req => PosthogRecommendationService.trending(PosthogRecommendationService.normalizeLimit(req.query.limit))));
posthogRouter.get("/recommendations/for-you", optionalAuthenticateToken,
  wrap(req => PosthogRecommendationService.forYou({
    userId: req.user?.id,
    topics: PosthogRecommendationService.parseList(req.query.topics, 20),
    recentEpisodeIds: PosthogRecommendationService.parseList(req.query.recentEpisodeIds),
    recentPodcastIds: PosthogRecommendationService.parseList(req.query.recentPodcastIds, 50),
    limit: PosthogRecommendationService.normalizeLimit(req.query.limit),
    seed: PosthogRecommendationService.parseSeed(req.query.seed),
  })));
posthogRouter.get("/recommendations/shelves", optionalAuthenticateToken,
  wrap(req => PosthogRecommendationService.shelves({
    userId: req.user?.id,
    topics: PosthogRecommendationService.parseList(req.query.topics, 20),
    recentEpisodeIds: PosthogRecommendationService.parseList(req.query.recentEpisodeIds),
    recentPodcastIds: PosthogRecommendationService.parseList(req.query.recentPodcastIds, 50),
    limit: PosthogRecommendationService.normalizeLimit(req.query.limit, 8, 20),
    seed: PosthogRecommendationService.parseSeed(req.query.seed),
  })));
posthogRouter.get("/recommendations/up-next/:episodeId", optionalAuthenticateToken,
  wrap(req => PosthogRecommendationService.upNext(req.params.episodeId, {
    userId: req.user?.id,
    recentEpisodeIds: PosthogRecommendationService.parseList(req.query.recentEpisodeIds),
    limit: PosthogRecommendationService.normalizeLimit(req.query.limit, 5, 20),
  })));
posthogRouter.post("/recommendations/feedback", authenticateToken, RecommendationController.postFeedback);
