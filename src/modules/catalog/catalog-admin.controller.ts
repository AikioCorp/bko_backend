import { Response } from "express";
import { sendError, sendSuccess } from "../../utils/response.js";
import type { AuthenticatedRequest } from "../../middlewares/auth.middleware.js";
import { PodcastMergeService } from "./podcast-merge.service.js";
import { EpisodeLinkService } from "./episode-link.service.js";
import { ClipMatchService } from "./clip-match.service.js";

function fail(res: Response, e: any) {
  const msg = e?.message || "Erreur";
  const code = /introuvable|not found/i.test(msg) ? 404 : /impossible|invalide|déjà|meme|même|requis/i.test(msg) ? 400 : 500;
  return sendError(res, msg, code === 404 ? "NOT_FOUND" : code === 400 ? "BAD_REQUEST" : "INTERNAL_ERROR", code);
}

export class CatalogAdminController {
  static async duplicates(req: AuthenticatedRequest, res: Response) {
    try {
      const minScore = req.query.minScore ? Number(req.query.minScore) : undefined;
      const podcastId = typeof req.query.podcastId === "string" ? req.query.podcastId : undefined;
      const items = await PodcastMergeService.findCandidates({ minScore, podcastId });
      return sendSuccess(res, { items, total: items.length });
    } catch (e) { return fail(res, e); }
  }

  static async merge(req: AuthenticatedRequest, res: Response) {
    try {
      const { primaryId, duplicateId } = req.body ?? {};
      if (!primaryId || !duplicateId) return sendError(res, "primaryId et duplicateId requis", "BAD_REQUEST", 400);
      if (primaryId === duplicateId) return sendError(res, "Impossible de fusionner une émission avec elle-même", "BAD_REQUEST", 400);
      return sendSuccess(res, await PodcastMergeService.merge(primaryId, duplicateId, req.user?.id));
    } catch (e) { return fail(res, e); }
  }

  static async ignoreDuplicate(req: AuthenticatedRequest, res: Response) {
    try {
      const { podcastAId, podcastBId } = req.body ?? {};
      if (!podcastAId || !podcastBId) return sendError(res, "podcastAId et podcastBId requis", "BAD_REQUEST", 400);
      await PodcastMergeService.ignore(podcastAId, podcastBId, req.user?.id);
      return sendSuccess(res, { ignored: true });
    } catch (e) { return fail(res, e); }
  }

  static async autoMerge(req: AuthenticatedRequest, res: Response) {
    try {
      const dryRun = req.body?.dryRun !== false;
      return sendSuccess(res, await PodcastMergeService.autoMerge({ dryRun, adminId: req.user?.id }));
    } catch (e) { return fail(res, e); }
  }

  static async episodeLinkCandidates(req: AuthenticatedRequest, res: Response) {
    try {
      const items = await EpisodeLinkService.findCandidates(req.params.id);
      return sendSuccess(res, { items, total: items.length });
    } catch (e) { return fail(res, e); }
  }

  static async linkEpisodes(req: AuthenticatedRequest, res: Response) {
    try {
      const { audioEpisodeId, videoEpisodeId } = req.body ?? {};
      if (!audioEpisodeId || !videoEpisodeId) return sendError(res, "audioEpisodeId et videoEpisodeId requis", "BAD_REQUEST", 400);
      return sendSuccess(res, await EpisodeLinkService.link(audioEpisodeId, videoEpisodeId, "MANUAL", req.user?.id));
    } catch (e) { return fail(res, e); }
  }

  static async unlinkEpisode(req: AuthenticatedRequest, res: Response) {
    try {
      return sendSuccess(res, await EpisodeLinkService.unlink(req.params.id, req.user?.id));
    } catch (e) { return fail(res, e); }
  }

  static async setClipEpisode(req: AuthenticatedRequest, res: Response) {
    try {
      const episodeId = req.body?.episodeId ?? null;
      return sendSuccess(res, await ClipMatchService.setManual(req.params.id, episodeId, req.user?.id));
    } catch (e) { return fail(res, e); }
  }

  static async rematchClips(req: AuthenticatedRequest, res: Response) {
    try {
      const { podcastId, clipId, onlyUnmatched, dryRun } = req.body ?? {};
      return sendSuccess(res, await ClipMatchService.rematch({ podcastId, clipId, onlyUnmatched: onlyUnmatched !== false, dryRun: dryRun === true }));
    } catch (e) { return fail(res, e); }
  }
}
