import { prisma } from "../src/config/prisma.js";

interface SeedStudioOfferInput {
  type: "PACKAGE" | "SERVICE" | "PACK";
  name: string;
  legacyNames?: string[];
  price: string;
  originalPrice?: string | null;
  unit: string | null;
  badge?: string | null;
  studioOnly?: boolean;
  description: string;
  features: string[];
  isPopular: boolean;
  iconName: string;
  isActive: boolean;
  order: number;
}

const OFFICIAL_OFFERS: SeedStudioOfferInput[] = [
  {
    type: "PACKAGE",
    name: "Enregistrement Brut",
    price: "20 000",
    originalPrice: null,
    unit: "FCFA / h",
    badge: null,
    studioOnly: false,
    description:
      "Captation haute fidélité avec ingénieur du son dédié. Récupérez vos fichiers audio WAV et vidéo MP4 bruts pour réaliser votre propre montage.",
    features: [
      "Studio Principal : 20 000 FCFA / h",
      "Salle de Conférence : 25 000 FCFA / h",
      "Salle VIP : En cours d'aménagement (bientôt disponible)",
      "Extérieur (Hors studio) : 60 000 FCFA / h",
      "Fichiers audio WAV & vidéo MP4 remis immédiatement après la session",
      "Ingénieur du son dédié pour la prise de voix et le monitoring",
      "Micros Shure SM7B broadcast & cabine traitée acoustiquement",
      "Facturation stricte par heure (dépassement > 15 min = +1h)",
      "Horaires studio : lundi à vendredi, 09h00–18h00 (fin max 18h00, hors week-end et jour même, min. 7h d'avance)",
      "Créneau modifiable jusqu'à 72h ouvrées avant (lun.–ven.) • Annulation < 48h ouvrées décomptée",
      "Visite découverte gratuite sur rendez-vous (15 à 30 min max, dernier départ 17h30)",
    ],
    isPopular: false,
    iconName: "raw",
    isActive: true,
    order: 1,
  },
  {
    type: "PACKAGE",
    name: "Formule Express — Prêt à diffuser",
    legacyNames: ["Formule Express"],
    price: "35 000",
    originalPrice: null,
    unit: "FCFA / h",
    badge: null,
    studioOnly: false,
    description:
      "Réalisation multi-caméras live, habillage standard et mixage temps réel. Repartez avec une vidéo prête à diffuser dès la fin de votre session (option teaser +10 000 FCFA / h).",
    features: [
      "Studio Principal : 35 000 FCFA / h | Avec teaser 45 000 FCFA / h",
      "Salle de Conférence : 40 000 FCFA / h | Avec teaser 50 000 FCFA / h",
      "Salle VIP : En cours d'aménagement (bientôt disponible)",
      "Extérieur (Hors studio) : 75 000 FCFA / h | Avec teaser 85 000 FCFA / h",
      "Réalisation multi-caméras en direct (commutation live des plans)",
      "Habillage standard inclus et mixage audio en temps réel",
      "Vidéo finalisée prête à diffuser dès la fin de votre session",
      "Option Teaser (+10 000 FCFA / h) disponible sur tous les espaces",
      "Facturation stricte par heure (dépassement > 15 min = +1h)",
      "Horaires studio : lundi à vendredi, 09h00–18h00 (fin max 18h00, hors week-end et jour même, min. 7h d'avance)",
      "Créneau modifiable jusqu'à 72h ouvrées avant (lun.–ven.) • Annulation < 48h ouvrées décomptée",
      "Visite découverte gratuite sur rendez-vous (15 à 30 min max, dernier départ 17h30)",
    ],
    isPopular: true,
    iconName: "express",
    isActive: true,
    order: 2,
  },
  {
    type: "SERVICE",
    name: "Générique & Habillage animé personnalisé",
    price: "35 000",
    originalPrice: null,
    unit: "FCFA (forfait unique)",
    badge: null,
    studioOnly: false,
    description:
      "Création sur mesure de votre identité visuelle et sonore : générique animé et habillage graphique personnalisé pour votre émission.",
    features: [
      "Générique d'introduction et de conclusion animé sur mesure",
      "Habillage personnalisé (logos, synthés, titres et transitions)",
      "Forfait unique réutilisable sur tous vos épisodes",
    ],
    isPopular: false,
    iconName: "sparkles",
    isActive: true,
    order: 3,
  },
  {
    type: "SERVICE",
    name: "Extrait / Reel supplémentaire",
    price: "5 000",
    originalPrice: null,
    unit: "FCFA / unité",
    badge: null,
    studioOnly: false,
    description:
      "Extrait vertical percutant avec sous-titres dynamiques, prêt à être publié sur TikTok, Instagram Reels et YouTube Shorts.",
    features: [
      "Format vertical 9:16 (Reels, TikTok, Shorts)",
      "Sous-titres dynamiques synchronisés",
      "Tarif à l'unité sans minimum de commande",
    ],
    isPopular: false,
    iconName: "video",
    isActive: true,
    order: 4,
  },
  {
    type: "PACK",
    name: "Pack Lancement",
    price: "75 000",
    originalPrice: "80 000",
    unit: "FCFA",
    badge: "Validité 30 jours",
    studioOnly: true,
    description:
      "Tout ce qu'il faut pour lancer votre podcast en beauté au Studio Principal : premier épisode clé en main, identité visuelle et sonore animée, extraits sociaux et mise en ligne (validité 30 jours, créneau modifiable jusqu'à 72h ouvrées avant, annulation < 48h ouvrées décomptée).",
    features: [
      "1 épisode Express (1h, Studio Principal — prêt à diffuser)",
      "1 Générique & Habillage animé personnalisé inclus",
      "2 Reels / extraits verticaux sous-titrés",
      "1 miniature d'annonce prête à publier",
      "Mise en ligne sur Bamako Podcast",
      "Valable en studio uniquement (Studio Principal) — validité 30 jours",
      "Horaires studio : lundi à vendredi, 09h00–18h00 (fin max 18h00, hors week-end et jour même, min. 7h d'avance)",
      "Créneau modifiable gratuitement jusqu'à 72h ouvrées avant la séance (lun.–ven., hors week-end)",
      "Annulation à moins de 48h ouvrées (lun.–ven.) : séance décomptée",
      "Visite découverte gratuite du studio disponible avant séance (15 à 30 min max, dernier départ 17h30)",
    ],
    isPopular: false,
    iconName: "rocket",
    isActive: true,
    order: 5,
  },
  {
    type: "PACK",
    name: "Pack Créateur",
    price: "145 000",
    originalPrice: "160 000",
    unit: "FCFA / mois",
    badge: "Populaire • 45 jours",
    studioOnly: true,
    description:
      "La formule mensuelle pensée pour les créateurs réguliers : 4 épisodes prêts à diffuser par mois au Studio Principal, habillés et découpés pour les réseaux sociaux (validité 45 jours, dates au choix modifiables jusqu'à 72h ouvrées avant, annulation < 48h ouvrées décomptée).",
    features: [
      "4 épisodes Express (4 × 1h, Studio Principal — prêts à diffuser)",
      "4 Reels / extraits verticaux sous-titrés",
      "4 miniatures personnalisées",
      "Créneau fixe réservé (choix de vos dates dès la commande)",
      "Mise en avant sur Bamako Podcast",
      "Valable en studio uniquement (Studio Principal) — validité 45 jours",
      "Horaires studio : lundi à vendredi, 09h00–18h00 (fin max 18h00, hors week-end et jour même, min. 7h d'avance)",
      "Créneaux modifiables gratuitement jusqu'à 72h ouvrées avant chaque séance (lun.–ven., hors week-end)",
      "Annulation à moins de 48h ouvrées (lun.–ven.) : séance décomptée",
    ],
    isPopular: true,
    iconName: "crown",
    isActive: true,
    order: 6,
  },
  {
    type: "PACK",
    name: "Pack Business & Marque",
    price: "200 000",
    originalPrice: "220 000",
    unit: "FCFA / mois",
    badge: "Entreprises • 45 jours",
    studioOnly: true,
    description:
      "Conçu pour les entreprises, institutions et marques qui veulent une présence forte : 4 épisodes Express avec teaser, 8 Reels, photos coulisses et visibilité éditoriale prioritaire (validité 45 jours, créneaux modifiables jusqu'à 72h ouvrées avant, annulation < 48h ouvrées décomptée).",
    features: [
      "4 épisodes Express avec Teaser (4 × 1h, Studio Principal)",
      "8 Reels / extraits verticaux sous-titrés",
      "4 miniatures personnalisées",
      "5 photos coulisses haute définition",
      "Priorité planning (choix de vos dates dès la commande)",
      "Mise en avant éditoriale sur Bamako Podcast",
      "Valable en studio uniquement (Studio Principal) — validité 45 jours",
      "Horaires studio : lundi à vendredi, 09h00–18h00 (fin max 18h00, hors week-end et jour même, min. 7h d'avance)",
      "Créneaux modifiables gratuitement jusqu'à 72h ouvrées avant chaque séance (lun.–ven., hors week-end)",
      "Annulation à moins de 48h ouvrées (lun.–ven.) : séance décomptée",
    ],
    isPopular: false,
    iconName: "briefcase",
    isActive: true,
    order: 7,
  },
  {
    type: "PACK",
    name: "Pack Sur Mesure & Extérieur",
    price: "Sur devis",
    originalPrice: null,
    unit: null,
    badge: "Hors studio & Événements",
    studioOnly: false,
    description:
      "Accompagnement personnalisé pour vos tournages hors studio, couvertures d'événements, saisons complètes ou captations grand format en Salle de Conférence.",
    features: [
      "Tournages hors studio (captation mobile audio & vidéo sur site)",
      "Couverture d'événements, conférences et tables rondes",
      "Production de saisons complètes sur mesure",
      "Accès Salle de Conférence pour panels et émissions collectives",
      "Planning multi-dates flexible et équipe dédiée",
    ],
    isPopular: false,
    iconName: "sliders",
    isActive: true,
    order: 8,
  },
];

// Anciennes offres hors grille officielle Aikio Corp : désactivées sans suppression pour préserver l'historique des réservations
const LEGACY_OFFER_NAMES_TO_DEACTIVATE = [
  "Montage & Post-production complète",
  "Pack Shorts & Reels (3 extraits)",
  "Coaching & Direction Éditoriale",
];

export async function seedStudioOffers() {
  console.log("🎙️ Mise à jour des tarifs & Packs Studio (Grille Officielle Aikio Corp)...");

  for (const offer of OFFICIAL_OFFERS) {
    const { legacyNames, ...offerData } = offer;
    const candidateNames = [offer.name, ...(legacyNames ?? [])];

    const existing = await prisma.studioOffer.findFirst({
      where: { name: { in: candidateNames } },
      orderBy: { createdAt: "asc" },
    });

    if (existing) {
      await prisma.studioOffer.update({
        where: { id: existing.id },
        data: offerData,
      });
      console.log(`  ✓ Offre mise à jour : [${offer.type}] ${offer.name} (id: ${existing.id})`);
    } else {
      const created = await prisma.studioOffer.create({
        data: offerData,
      });
      console.log(`  + Offre créée : [${offer.type}] ${offer.name} (id: ${created.id})`);
    }
  }

  const deactivated = await prisma.studioOffer.updateMany({
    where: {
      name: { in: LEGACY_OFFER_NAMES_TO_DEACTIVATE },
      isActive: true,
    },
    data: { isActive: false },
  });

  if (deactivated.count > 0) {
    console.log(`  • ${deactivated.count} ancienne(s) offre(s) désactivée(s) (historique préservé)`);
  }

  console.log("✅ Tarifs et Packs du studio alignés avec la grille officielle Aikio Corp !");
}

if (process.argv[1]?.includes("seed-studio-offers")) {
  seedStudioOffers()
    .catch(console.error)
    .finally(() => prisma.$disconnect());
}
