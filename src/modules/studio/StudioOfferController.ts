import { Request, Response } from "express";
import { OfferType } from "@prisma/client";
import { prisma } from "../../config/prisma.js";

function serializeOffer<T extends { type: OfferType }>(offer: T) {
  return {
    ...offer,
    isPack: offer.type === OfferType.PACK,
  };
}

export class StudioOfferController {
  // --- PUBLIC METHODS ---
  // Récupérer toutes les offres actives pour le site public (filtrable par ?type=PACK|PACKAGE|SERVICE)
  static async getActiveOffers(req: Request, res: Response) {
    try {
      const rawType = typeof req.query.type === "string" ? req.query.type.trim().toUpperCase() : undefined;
      const validType =
        rawType && Object.values(OfferType).includes(rawType as OfferType)
          ? (rawType as OfferType)
          : undefined;

      const offers = await prisma.studioOffer.findMany({
        where: {
          isActive: true,
          ...(validType ? { type: validType } : {}),
        },
        orderBy: { order: "asc" },
      });
      res.json({ success: true, data: offers.map(serializeOffer) });
    } catch (e: any) {
      res.status(500).json({ success: false, message: e.message });
    }
  }

  // --- ADMIN METHODS ---
  // Récupérer toutes les offres (actives et inactives)
  static async getAllOffers(req: Request, res: Response) {
    try {
      const offers = await prisma.studioOffer.findMany({
        orderBy: { order: "asc" },
      });
      res.json({ success: true, data: offers.map(serializeOffer) });
    } catch (e: any) {
      res.status(500).json({ success: false, message: e.message });
    }
  }

  // Créer une nouvelle offre
  static async createOffer(req: Request, res: Response) {
    try {
      const {
        type,
        name,
        price,
        originalPrice,
        unit,
        badge,
        studioOnly,
        description,
        features,
        isPopular,
        iconName,
        isActive,
        order,
      } = req.body;
      const newOffer = await prisma.studioOffer.create({
        data: {
          type,
          name,
          price,
          originalPrice: originalPrice ?? null,
          unit: unit ?? null,
          badge: badge ?? null,
          studioOnly: Boolean(studioOnly),
          description,
          features: Array.isArray(features) ? features : [],
          isPopular: isPopular || false,
          iconName,
          isActive: isActive !== undefined ? Boolean(isActive) : true,
          order: order !== undefined ? Number(order) : 0,
        },
      });
      res.status(201).json({ success: true, data: serializeOffer(newOffer) });
    } catch (e: any) {
      res.status(500).json({ success: false, message: e.message });
    }
  }

  // Mettre à jour une offre
  static async updateOffer(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const {
        type,
        name,
        price,
        originalPrice,
        unit,
        badge,
        studioOnly,
        description,
        features,
        isPopular,
        iconName,
        isActive,
        order,
      } = req.body;
      const updatedOffer = await prisma.studioOffer.update({
        where: { id },
        data: {
          ...(type !== undefined ? { type } : {}),
          ...(name !== undefined ? { name } : {}),
          ...(price !== undefined ? { price } : {}),
          ...(originalPrice !== undefined ? { originalPrice: originalPrice || null } : {}),
          ...(unit !== undefined ? { unit: unit || null } : {}),
          ...(badge !== undefined ? { badge: badge || null } : {}),
          ...(studioOnly !== undefined ? { studioOnly: Boolean(studioOnly) } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(features !== undefined ? { features: Array.isArray(features) ? features : [] } : {}),
          ...(isPopular !== undefined ? { isPopular: Boolean(isPopular) } : {}),
          ...(iconName !== undefined ? { iconName } : {}),
          ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
          ...(order !== undefined ? { order: Number(order) } : {}),
        },
      });
      res.json({ success: true, data: serializeOffer(updatedOffer) });
    } catch (e: any) {
      res.status(500).json({ success: false, message: e.message });
    }
  }

  // Supprimer une offre
  static async deleteOffer(req: Request, res: Response) {
    try {
      const { id } = req.params;
      await prisma.studioOffer.delete({ where: { id } });
      res.json({ success: true, message: "Offre supprimée avec succès" });
    } catch (e: any) {
      res.status(500).json({ success: false, message: e.message });
    }
  }
}
