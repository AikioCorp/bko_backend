import { Router } from "express";
import { DownloadController } from "./download.controller.js";
import { authenticateToken } from "../../middlewares/auth.middleware.js";

export const downloadRouter = Router();

// --- FILE DE TÉLÉCHARGEMENT À DISTANCE (WEB → TÉLÉPHONE) ---
downloadRouter.get("/me/download-queue", authenticateToken, DownloadController.getDownloadQueue);
downloadRouter.post("/me/download-queue", authenticateToken, DownloadController.enqueueDownload);
downloadRouter.patch(
  "/me/download-queue/:episodeId/complete",
  authenticateToken,
  DownloadController.completeDownload
);
downloadRouter.delete("/me/download-queue/:episodeId", authenticateToken, DownloadController.cancelDownload);

// --- PRÉFÉRENCES SMART TÉLÉCHARGEMENT ---
downloadRouter.get("/me/smart-downloads", authenticateToken, DownloadController.getSmartDownloads);
downloadRouter.patch("/me/smart-downloads", authenticateToken, DownloadController.updateSmartDownloads);
