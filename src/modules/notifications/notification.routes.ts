import { Router } from "express";
import { NotificationController } from "./notification.controller.js";
import { authenticateToken } from "../../middlewares/auth.middleware.js";

export const notificationRouter = Router();

// --- NOTIFICATIONS IN-APP & PUSH (API CANONIQUE /api/notifications & /api/v1/notifications) ---
notificationRouter.get("/notifications", authenticateToken, NotificationController.list);
notificationRouter.get(
  "/notifications/unread-count",
  authenticateToken,
  NotificationController.unreadCount
);
notificationRouter.patch(
  "/notifications/read-all",
  authenticateToken,
  NotificationController.markAllRead
);
notificationRouter.patch(
  "/notifications/:id/read",
  authenticateToken,
  NotificationController.markOneRead
);
notificationRouter.post("/notifications/read", authenticateToken, NotificationController.markRead);
notificationRouter.delete("/notifications/:id", authenticateToken, NotificationController.delete);
notificationRouter.delete("/notifications", authenticateToken, NotificationController.clearAll);
notificationRouter.post(
  "/notifications/push-token",
  authenticateToken,
  NotificationController.registerPushToken
);
notificationRouter.delete(
  "/notifications/push-token",
  authenticateToken,
  NotificationController.unregisterPushToken
);
