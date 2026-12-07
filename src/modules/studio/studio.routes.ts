import { Router } from "express";
import { StudioBookingController } from "./studio-booking.controller.js";
import { StudioDraftController } from "./studio-draft.controller.js";
import { StudioOfferController } from "./StudioOfferController.js";
import { authenticateToken, optionalAuthenticateToken } from "../../middlewares/auth.middleware.js";
import { requirePermission } from "../../middlewares/permission.middleware.js";

export const studioRouter = Router();

// --- OFFRES, TARIFS & PACKS STUDIO (PUBLIC) ---
studioRouter.get("/studio-offers", StudioOfferController.getActiveOffers);

// --- ESPACES & DISPONIBILITÉS STUDIO (PUBLIC) ---
studioRouter.get("/studio/spaces", StudioBookingController.getSpaces);
studioRouter.get("/studio/availability", StudioBookingController.getAvailability);
studioRouter.get("/studio/bookings/availability", StudioBookingController.getAvailability);

// --- PANIER / BROUILLON DE RÉSERVATION STUDIO (UTILISATEUR CONNECTÉ) ---
studioRouter.get("/studio/draft", authenticateToken, StudioDraftController.getMyDraft);
studioRouter.put("/studio/draft", authenticateToken, StudioDraftController.upsertMyDraft);
studioRouter.delete("/studio/draft", authenticateToken, StudioDraftController.deleteMyDraft);

// --- RÉSERVATIONS STUDIO (PUBLIC & CLIENT/CRÉATEUR CONNECTÉ) ---
studioRouter.post("/studio/bookings", optionalAuthenticateToken, StudioBookingController.submitBooking);
studioRouter.get("/studio/bookings/me", authenticateToken, StudioBookingController.getMyBookings);
studioRouter.get("/studio/bookings/my", authenticateToken, StudioBookingController.getMyBookings);
studioRouter.patch("/studio/bookings/me/:id/reschedule", authenticateToken, StudioBookingController.rescheduleMyBooking);
studioRouter.patch("/studio/bookings/:id/reschedule", authenticateToken, StudioBookingController.rescheduleMyBooking);
studioRouter.patch("/studio/bookings/:id/cancel", authenticateToken, StudioBookingController.cancelMyBooking);
studioRouter.post("/studio/bookings/:id/deposit", authenticateToken, StudioBookingController.payDeposit);
studioRouter.get("/studio/bookings/:id/invoice", authenticateToken, StudioBookingController.downloadInvoice);
studioRouter.get("/studio/bookings/reference/:reference", StudioBookingController.getBookingByReference);

// --- GESTION ADMIN DES RÉSERVATIONS & ÉQUIPE STUDIO ---
studioRouter.get(
  "/admin/studio/bookings",
  authenticateToken,
  requirePermission("offers.view"),
  StudioBookingController.adminListBookings
);
studioRouter.get(
  "/admin/studio/team",
  authenticateToken,
  requirePermission("offers.view"),
  StudioBookingController.adminListTeamMembers
);
studioRouter.patch(
  "/admin/studio/bookings/:id",
  authenticateToken,
  requirePermission("offers.edit"),
  StudioBookingController.adminUpdateBooking
);
studioRouter.patch(
  "/admin/studio/bookings/:id/status",
  authenticateToken,
  requirePermission("offers.edit"),
  StudioBookingController.adminUpdateBooking
);
studioRouter.patch(
  "/admin/studio/bookings/:id/deliverables",
  authenticateToken,
  requirePermission("offers.edit"),
  StudioBookingController.adminSetDeliverables
);
