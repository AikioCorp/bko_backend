/**
 * Générateur PDF 1.4 professionnel (sans dépendance externe) pour les factures & reçus
 * du Studio Bamako Podcast (Aikio Corp. S.A.S).
 *
 * - Identité visuelle Bamako Podcast : Noir obsidienne (#0F1115) & Or (#FFBF00)
 * - Encodage WinAnsi complet (accents français, €, •, —, ·, « »)
 * - Tableau détaillé des prestations, options, quantités et montants en FCFA
 * - Statut de paiement, acompte, solde restant et mentions légales officielles Aikio Corp. S.A.S
 */

export interface StudioInvoiceLineItem {
  label: string;
  details?: string | null;
  quantity?: string | number | null;
  unitPrice?: number | null;
  totalPrice?: number | null;
  displayAmount?: string | null;
}

export interface StudioInvoiceSession {
  index?: number;
  date: string;
  timeSlot: string;
  durationHours?: number | null;
  studioLocation?: string | null;
  label?: string | null;
}

export interface StudioInvoiceData {
  reference: string;
  createdAt: string;
  contactName: string;
  email: string;
  phone: string;
  company?: string | null;
  podcastName?: string | null;
  offerName?: string | null;
  offerPrice?: string | null;
  offerUnit?: string | null;
  needType: string;
  needLabel?: string | null;
  studioLocation?: string | null;
  preferredDate?: string | null;
  timeSlot?: string | null;
  durationHours?: number | null;
  scheduledSessions?: StudioInvoiceSession[] | null;
  participantsCount?: number | null;
  shootingNeeds?: string | null;
  snippetsCount?: number | null;
  aspectRatios?: string[] | null;
  subtitlesNeeded?: boolean | null;
  coachingGoal?: string | null;
  expectedResult?: string | null;
  estimatedPrice?: string | null;
  currency?: string | null;
  depositAmount?: number | null;
  depositStatus?: string | null;
  depositMethod?: string | null;
  depositRef?: string | null;
  depositPaidAt?: string | null;
  status: string;
  statusLabel?: string | null;
  lineItems?: StudioInvoiceLineItem[] | null;
  notes?: string | null;
}

// ─── Couleurs identité Bamako Podcast (RGB 0..1) ─────────────────────────────
const COLORS = {
  ink: "0.059 0.067 0.082", // #0F1115 — Noir obsidienne
  charcoal: "0.118 0.125 0.145", // #1E2025
  gold: "1 0.749 0", // #FFBF00 — Or Bamako Podcast
  goldDark: "0.667 0.486 0", // #AA7C00 — Or lisible sur fond clair
  goldTint: "0.996 0.976 0.910", // #FEF9E8 — Fond or très doux
  ivory: "0.980 0.976 0.965", // #FAF9F6 — Fond carte / ligne alternée
  white: "1 1 1",
  border: "0.882 0.886 0.902", // #E1E2E6
  borderDark: "0.220 0.231 0.259", // #383B42
  textPrimary: "0.094 0.094 0.106", // #18181B
  textSecondary: "0.333 0.341 0.376", // #555760
  textMuted: "0.490 0.498 0.537", // #7D7F89
  textOnDarkMuted: "0.745 0.753 0.788", // #BEC0C9
  emeraldText: "0.020 0.478 0.333", // #057A55
  emeraldBg: "0.925 0.992 0.961", // #ECFDF5
  amberText: "0.706 0.325 0.035", // #B45309
  amberBg: "1 0.984 0.922", // #FFFBEB
  redText: "0.725 0.110 0.110", // #B91C1C
  redBg: "0.996 0.949 0.949", // #FEF2F2
};

// ─── Encodage WinAnsi pour accents français dans les polices Type1 PDF ───────
const WINANSI_EXTRAS: Record<number, number> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8a, // Š
  0x2039: 0x8b, // ‹
  0x0152: 0x8c, // Œ
  0x017d: 0x8e, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9a, // š
  0x203a: 0x9b, // ›
  0x0153: 0x9c, // œ
  0x017e: 0x9e, // ž
  0x0178: 0x9f, // Ÿ
};

function encodePdfWinAnsi(input: string): string {
  const clean = input
    .replace(/\u202f|\u00a0/g, " ")
    .replace(/\r?\n/g, " ")
    .trim();

  let out = "";
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    if (code === 0x5c) {
      out += "\\\\";
    } else if (code === 0x28) {
      out += "\\(";
    } else if (code === 0x29) {
      out += "\\)";
    } else if (code >= 0x20 && code <= 0x7e) {
      out += clean[i];
    } else if (code >= 0xa0 && code <= 0xff) {
      out += `\\${code.toString(8).padStart(3, "0")}`;
    } else if (WINANSI_EXTRAS[code] !== undefined) {
      out += `\\${WINANSI_EXTRAS[code].toString(8).padStart(3, "0")}`;
    } else {
      // Fallback sans accent si caractère hors WinAnsi
      const fallback = clean[i]
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^\x20-\x7e]/g, " ");
      out += fallback;
    }
  }
  return out;
}

/**
 * Estimation fidèle de largeur de chaîne en points pour Helvetica / Helvetica-Bold
 * afin d'aligner proprement à droite et gérer le retour à la ligne.
 */
function measureTextWidth(text: string, fontSize: number, bold = false): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ("ilI1.,:;'|!·".includes(ch)) units += 0.28;
    else if ("fjrt()[]{}-– ".includes(ch)) units += 0.34;
    else if ("mwMW@%—".includes(ch)) units += 0.84;
    else if (ch >= "A" && ch <= "Z") units += 0.67;
    else if (ch >= "0" && ch <= "9") units += 0.56;
    else units += 0.53;
  }
  const boldFactor = bold ? 1.05 : 1.0;
  return units * fontSize * boldFactor;
}

function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (measureTextWidth(candidate, fontSize, bold) <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

function formatXof(amount: number): string {
  return `${Math.round(amount)
    .toLocaleString("fr-FR")
    .replace(/\u202f|\u00a0/g, " ")} FCFA`;
}

function parseFcfaAmount(raw?: string | null): number | null {
  if (!raw) return null;
  if (/gratuit/i.test(raw)) return 0;
  const match = raw.replace(/\u202f|\u00a0/g, " ").match(/(\d[\d\s.,]*)/);
  if (!match) return null;
  const digits = match[1].replace(/[^\d]/g, "");
  if (!digits) return null;
  const val = parseInt(digits, 10);
  return Number.isFinite(val) ? val : null;
}

function formatDuration(hours?: number | null): string {
  if (!hours || !Number.isFinite(hours) || hours <= 0) return "—";
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (Number.isInteger(hours)) return `${hours} h`;
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return `${h}h${String(m).padStart(2, "0")}`;
}

function humanizeStatus(status: string, explicit?: string | null): {
  label: string;
  bg: string;
  fg: string;
} {
  const upper = (status || "").toUpperCase();
  if (upper === "CONFIRMED" || upper === "COMPLETED") {
    return {
      label: explicit || (upper === "COMPLETED" ? "Terminée" : "Confirmée"),
      bg: COLORS.emeraldBg,
      fg: COLORS.emeraldText,
    };
  }
  if (upper === "CANCELLED") {
    return {
      label: explicit || "Annulée",
      bg: COLORS.redBg,
      fg: COLORS.redText,
    };
  }
  return {
    label:
      explicit ||
      (upper === "RESCHEDULED"
        ? "Reportée"
        : upper === "REVIEWING"
          ? "En cours d’étude"
          : "En attente"),
    bg: COLORS.amberBg,
    fg: COLORS.amberText,
  };
}

function humanizeNeedType(needType: string, explicit?: string | null): string {
  if (explicit) return explicit;
  const map: Record<string, string> = {
    AUDIO_PODCAST: "Podcast Audio",
    VIDEO_PODCAST: "Podcast Vidéo / Multi-caméras",
    STUDIO_VISIT: "Visite découverte du studio (Gratuite)",
    EDITING: "Montage & Post-production",
    SNIPPETS: "Extraits / Reels verticaux",
    COACHING: "Coaching & Accompagnement",
    CUSTOM: "Prestation sur mesure",
  };
  return map[needType] || needType;
}

function humanizePaymentMethod(method?: string | null): string {
  if (!method) return "Mobile Money";
  const map: Record<string, string> = {
    ORANGE_MONEY: "Orange Money",
    MOOV_MONEY: "Moov Money",
    WAVE: "Wave",
    CARD: "Carte bancaire",
    CASH: "Espèces au studio",
    BANK_TRANSFER: "Virement bancaire",
  };
  return map[method.toUpperCase()] || method;
}

// ─── Primitives de dessin PDF 1.4 ────────────────────────────────────────────
class PdfCanvas {
  private ops: string[] = [];

  fillRect(x: number, y: number, w: number, h: number, rgb: string) {
    this.ops.push("q", `${rgb} rg`, `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`, "Q");
  }

  strokeRect(x: number, y: number, w: number, h: number, rgb: string, lineWidth = 0.75) {
    this.ops.push(
      "q",
      `${lineWidth.toFixed(2)} w`,
      `${rgb} RG`,
      `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`,
      "Q"
    );
  }

  fillAndStrokeRect(
    x: number,
    y: number,
    w: number,
    h: number,
    fillRgb: string,
    strokeRgb: string,
    lineWidth = 0.75
  ) {
    this.ops.push(
      "q",
      `${lineWidth.toFixed(2)} w`,
      `${fillRgb} rg`,
      `${strokeRgb} RG`,
      `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re B`,
      "Q"
    );
  }

  line(x1: number, y1: number, x2: number, y2: number, rgb: string, lineWidth = 0.75) {
    this.ops.push(
      "q",
      `${lineWidth.toFixed(2)} w`,
      `${rgb} RG`,
      `${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`,
      "Q"
    );
  }

  text(
    str: string,
    x: number,
    y: number,
    opts: {
      size?: number;
      font?: "regular" | "bold" | "italic";
      color?: string;
      align?: "left" | "right" | "center";
    } = {}
  ) {
    const size = opts.size ?? 10;
    const fontKey = opts.font === "bold" ? "/F2" : opts.font === "italic" ? "/F3" : "/F1";
    const color = opts.color ?? COLORS.textPrimary;
    const align = opts.align ?? "left";
    let drawX = x;
    if (align === "right") {
      drawX = x - measureTextWidth(str, size, opts.font === "bold");
    } else if (align === "center") {
      drawX = x - measureTextWidth(str, size, opts.font === "bold") / 2;
    }
    this.ops.push(
      "BT",
      `${color} rg`,
      `${fontKey} ${size.toFixed(1)} Tf`,
      `1 0 0 1 ${drawX.toFixed(2)} ${y.toFixed(2)} Tm`,
      `(${encodePdfWinAnsi(str)}) Tj`,
      "ET"
    );
  }

  /** Emblème minimaliste Bamako Podcast (ondes sonores dorées dans un carré arrondi) */
  drawBrandEmblem(x: number, y: number) {
    // Cadre carré or subtil
    this.fillAndStrokeRect(x, y, 30, 30, COLORS.charcoal, COLORS.gold, 1.1);
    // 5 barres d'onde audio dorées centrées
    const bars = [
      { dx: 6, h: 8 },
      { dx: 10, h: 15 },
      { dx: 14, h: 20 },
      { dx: 18, h: 13 },
      { dx: 22, h: 9 },
    ];
    for (const bar of bars) {
      const by = y + (30 - bar.h) / 2;
      this.fillRect(x + bar.dx, by, 2.2, bar.h, COLORS.gold);
    }
  }

  toStream(): string {
    return this.ops.join("\n");
  }
}

// ─── Construction des lignes détaillées de la facture ────────────────────────
function buildLineItems(data: StudioInvoiceData): StudioInvoiceLineItem[] {
  if (Array.isArray(data.lineItems) && data.lineItems.length > 0) {
    return data.lineItems;
  }

  const isVisit = data.needType === "STUDIO_VISIT";
  const items: StudioInvoiceLineItem[] = [];
  const mainLabel = data.offerName || humanizeNeedType(data.needType, data.needLabel);

  const detailParts: string[] = [];
  if (data.studioLocation) detailParts.push(data.studioLocation);
  if (data.preferredDate) {
    detailParts.push(data.timeSlot ? `${data.preferredDate} (${data.timeSlot})` : data.preferredDate);
  }
  if (data.durationHours) detailParts.push(formatDuration(data.durationHours));

  const sessions = Array.isArray(data.scheduledSessions) ? data.scheduledSessions : [];
  const qtyLabel =
    sessions.length > 1
      ? `${sessions.length} séances`
      : data.durationHours
        ? formatDuration(data.durationHours)
        : "1";

  items.push({
    label: mainLabel,
    details: detailParts.join(" · ") || humanizeNeedType(data.needType, data.needLabel),
    quantity: qtyLabel,
    displayAmount: isVisit ? "Gratuit" : data.estimatedPrice || "Sur devis",
  });

  // Détail multi-dates (Packs)
  if (sessions.length > 1) {
    const summary = sessions
      .slice(0, 4)
      .map((s, idx) => `S${s.index ?? idx + 1}: ${s.date} ${s.timeSlot}`)
      .join(" | ");
    items.push({
      label: "Planning multi-dates réservé",
      details: sessions.length > 4 ? `${summary} (+${sessions.length - 4})` : summary,
      quantity: `${sessions.length}`,
      displayAmount: "Inclus",
    });
  }

  // Options complémentaires si présentes
  const optionParts: string[] = [];
  if (data.participantsCount) optionParts.push(`${data.participantsCount} participant(s)`);
  if (data.snippetsCount) optionParts.push(`${data.snippetsCount} extrait(s)/reel(s)`);
  if (data.subtitlesNeeded) optionParts.push("Sous-titres dynamiques");
  if (data.aspectRatios && data.aspectRatios.length > 0) {
    optionParts.push(`Formats : ${data.aspectRatios.join(", ")}`);
  }
  if (data.shootingNeeds) optionParts.push(data.shootingNeeds);
  if (data.expectedResult) optionParts.push(`Rendu : ${data.expectedResult}`);
  if (data.coachingGoal) optionParts.push(`Coaching : ${data.coachingGoal}`);

  if (optionParts.length > 0) {
    items.push({
      label: "Options & configuration de session",
      details: optionParts.join(" · "),
      quantity: "1",
      displayAmount: "Inclus",
    });
  }

  return items;
}

export function generateStudioInvoicePdf(data: StudioInvoiceData): Buffer {
  const PAGE_W = 595;
  const PAGE_H = 842;
  const MARGIN = 42;
  const CONTENT_W = PAGE_W - MARGIN * 2; // 511 pt
  const RIGHT_X = PAGE_W - MARGIN; // 553 pt

  const c = new PdfCanvas();

  const isPaidDeposit = data.depositStatus === "PAID" && Boolean(data.depositAmount && data.depositAmount > 0);
  const isVisit = data.needType === "STUDIO_VISIT";
  const statusMeta = humanizeStatus(data.status, data.statusLabel);

  // ── 1. EN-TÊTE NOIR OBSIDIENNE + LISERÉ OR ─────────────────────────────────
  const headerH = 104;
  const headerY = PAGE_H - headerH;
  c.fillRect(0, headerY, PAGE_W, headerH, COLORS.ink);
  c.fillRect(0, headerY - 3.5, PAGE_W, 3.5, COLORS.gold);

  // Marque à gauche
  c.drawBrandEmblem(MARGIN, headerY + 37);
  c.text("BAMAKO PODCAST", MARGIN + 40, headerY + 55, {
    size: 16,
    font: "bold",
    color: COLORS.white,
  });
  c.text("STUDIO DE PRODUCTION AUDIO & VIDÉO", MARGIN + 40, headerY + 41, {
    size: 7.5,
    font: "bold",
    color: COLORS.gold,
  });
  c.text("bamakopodcast.studio  ·  +223 90 75 90 90", MARGIN + 40, headerY + 28, {
    size: 8,
    font: "regular",
    color: COLORS.textOnDarkMuted,
  });

  // Titre & métadonnées à droite
  const docTitle = isPaidDeposit ? "FACTURE / REÇU D’ACOMPTE" : "FACTURE PROFORMA / REÇU";
  c.text(docTitle, RIGHT_X, headerY + 66, {
    size: 11.5,
    font: "bold",
    color: COLORS.gold,
    align: "right",
  });
  c.text(`N° ${data.reference}`, RIGHT_X, headerY + 50, {
    size: 11,
    font: "bold",
    color: COLORS.white,
    align: "right",
  });
  c.text(`Émise le ${data.createdAt}`, RIGHT_X, headerY + 36, {
    size: 8.5,
    font: "regular",
    color: COLORS.textOnDarkMuted,
    align: "right",
  });

  // Pastille statut dossier dans le bandeau
  const badgeText = `Statut : ${statusMeta.label}`;
  const badgeW = Math.max(88, measureTextWidth(badgeText, 8, true) + 18);
  c.fillRect(RIGHT_X - badgeW, headerY + 14, badgeW, 16, statusMeta.bg);
  c.text(badgeText, RIGHT_X - badgeW / 2, headerY + 19, {
    size: 8,
    font: "bold",
    color: statusMeta.fg,
    align: "center",
  });

  // ── 2. CARTES ÉMETTEUR & CLIENT (2 COLONNES) ───────────────────────────────
  let y = headerY - 22;
  const cardGap = 16;
  const cardW = (CONTENT_W - cardGap) / 2;
  const cardH = 104;
  const cardY = y - cardH;

  // Carte gauche : Émetteur
  c.fillAndStrokeRect(MARGIN, cardY, cardW, cardH, COLORS.ivory, COLORS.border, 0.75);
  c.fillRect(MARGIN, cardY + cardH - 3, cardW, 3, COLORS.ink);
  c.text("ÉMETTEUR", MARGIN + 12, cardY + cardH - 18, {
    size: 7.5,
    font: "bold",
    color: COLORS.goldDark,
  });
  c.text("Aikio Corp. S.A.S — Bamako Podcast", MARGIN + 12, cardY + cardH - 33, {
    size: 10,
    font: "bold",
    color: COLORS.textPrimary,
  });
  c.text("Studio : Faladié Sema, Rue 826, Porte 272", MARGIN + 12, cardY + cardH - 48, {
    size: 8.5,
    color: COLORS.textSecondary,
  });
  c.text("Siège : Rue 839, Porte 99, Faladié Sema, Bamako", MARGIN + 12, cardY + cardH - 61, {
    size: 8.5,
    color: COLORS.textSecondary,
  });
  c.text("Tél. : +223 90 75 90 90  ·  hello@aikio.co", MARGIN + 12, cardY + cardH - 74, {
    size: 8.5,
    color: COLORS.textSecondary,
  });
  c.text("RCCM MA.BKO.2017.B.8613  ·  NIF 084130402C", MARGIN + 12, cardY + cardH - 89, {
    size: 7.5,
    color: COLORS.textMuted,
  });

  // Carte droite : Client
  const rightCardX = MARGIN + cardW + cardGap;
  c.fillAndStrokeRect(rightCardX, cardY, cardW, cardH, COLORS.ivory, COLORS.border, 0.75);
  c.fillRect(rightCardX, cardY + cardH - 3, cardW, 3, COLORS.gold);
  c.text("FACTURÉ À", rightCardX + 12, cardY + cardH - 18, {
    size: 7.5,
    font: "bold",
    color: COLORS.goldDark,
  });
  c.text(data.contactName || "Client Studio", rightCardX + 12, cardY + cardH - 33, {
    size: 10,
    font: "bold",
    color: COLORS.textPrimary,
  });
  let clientLineY = cardY + cardH - 48;
  const orgOrShow = [data.company, data.podcastName].filter(Boolean).join(" — ");
  if (orgOrShow) {
    c.text(orgOrShow.slice(0, 44), rightCardX + 12, clientLineY, {
      size: 8.5,
      font: "bold",
      color: COLORS.textSecondary,
    });
    clientLineY -= 13;
  }
  c.text(`Email : ${data.email}`, rightCardX + 12, clientLineY, {
    size: 8.5,
    color: COLORS.textSecondary,
  });
  clientLineY -= 13;
  c.text(`Tél. : ${data.phone}`, rightCardX + 12, clientLineY, {
    size: 8.5,
    color: COLORS.textSecondary,
  });
  clientLineY -= 13;
  c.text(`Dossier : ${data.reference}`, rightCardX + 12, clientLineY, {
    size: 8,
    color: COLORS.textMuted,
  });

  // ── 3. BANDEAU RÉCAPITULATIF SESSION STUDIO ────────────────────────────────
  y = cardY - 16;
  const stripH = 44;
  const stripY = y - stripH;
  c.fillAndStrokeRect(MARGIN, stripY, CONTENT_W, stripH, COLORS.white, COLORS.border, 0.75);

  const metaCols = [
    { label: "ESPACE", value: data.studioLocation || "Studio Principal" },
    { label: "DATE PRINCIPALE", value: data.preferredDate || "À confirmer" },
    { label: "CRÉNEAU", value: data.timeSlot || "Flexible" },
    { label: "DURÉE", value: formatDuration(data.durationHours) },
  ];
  const metaColW = CONTENT_W / metaCols.length;
  metaCols.forEach((col, idx) => {
    const cx = MARGIN + idx * metaColW;
    if (idx > 0) {
      c.line(cx, stripY + 8, cx, stripY + stripH - 8, COLORS.border, 0.6);
    }
    c.text(col.label, cx + 10, stripY + stripH - 15, {
      size: 7,
      font: "bold",
      color: COLORS.textMuted,
    });
    c.text(col.value.slice(0, 24), cx + 10, stripY + 12, {
      size: 9,
      font: "bold",
      color: COLORS.textPrimary,
    });
  });

  // ── 4. TABLEAU DÉTAILLÉ DES PRESTATIONS & OPTIONS ──────────────────────────
  y = stripY - 22;
  c.text("DÉTAIL DE LA PRESTATION", MARGIN, y, {
    size: 8.5,
    font: "bold",
    color: COLORS.goldDark,
  });
  y -= 8;

  const col1X = MARGIN; // Désignation (295 pt)
  const col2X = MARGIN + 305; // Qté (75 pt)
  const col3RightX = RIGHT_X - 10; // Montant aligné à droite

  // En-tête du tableau
  const thH = 24;
  const thY = y - thH;
  c.fillRect(MARGIN, thY, CONTENT_W, thH, COLORS.ink);
  c.text("DÉSIGNATION & DÉTAILS", col1X + 10, thY + 8.5, {
    size: 8,
    font: "bold",
    color: COLORS.white,
  });
  c.text("QUANTITÉ", col2X + 35, thY + 8.5, {
    size: 8,
    font: "bold",
    color: COLORS.white,
    align: "center",
  });
  c.text("MONTANT (FCFA)", col3RightX, thY + 8.5, {
    size: 8,
    font: "bold",
    color: COLORS.gold,
    align: "right",
  });

  y = thY;
  const lineItems = buildLineItems(data);

  lineItems.forEach((item, idx) => {
    const detailLines = item.details ? wrapText(item.details, 280, 8, false).slice(0, 2) : [];
    const rowH = Math.max(30, 18 + detailLines.length * 11 + 8);
    const rowY = y - rowH;

    const bg = idx % 2 === 1 ? COLORS.ivory : COLORS.white;
    c.fillRect(MARGIN, rowY, CONTENT_W, rowH, bg);
    c.line(MARGIN, rowY, RIGHT_X, rowY, COLORS.border, 0.5);

    // Bordures latérales discrètes
    c.line(MARGIN, rowY, MARGIN, y, COLORS.border, 0.5);
    c.line(RIGHT_X, rowY, RIGHT_X, y, COLORS.border, 0.5);

    const titleY = y - 14;
    c.text(item.label.slice(0, 56), col1X + 10, titleY, {
      size: 9.5,
      font: "bold",
      color: COLORS.textPrimary,
    });
    detailLines.forEach((dl, dIdx) => {
      c.text(dl, col1X + 10, titleY - 12 - dIdx * 10.5, {
        size: 8,
        color: COLORS.textSecondary,
      });
    });

    const qtyStr = item.quantity !== undefined && item.quantity !== null ? String(item.quantity) : "1";
    c.text(qtyStr, col2X + 35, titleY - 2, {
      size: 9,
      color: COLORS.textPrimary,
      align: "center",
    });

    const amountStr =
      item.displayAmount ??
      (typeof item.totalPrice === "number" ? formatXof(item.totalPrice) : "Inclus");
    c.text(amountStr, col3RightX, titleY - 2, {
      size: 9.5,
      font: "bold",
      color: COLORS.textPrimary,
      align: "right",
    });

    y = rowY;
  });

  // ── 5. BLOC PAIEMENT (GAUCHE) & RÉCAPITULATIF FINANCIER (DROITE) ───────────
  y -= 20;
  const summaryTopY = y;
  const leftBoxW = 258;
  const rightBoxW = CONTENT_W - leftBoxW - 16;
  const rightBoxX = MARGIN + leftBoxW + 16;
  const summaryH = 114;
  const summaryY = summaryTopY - summaryH;

  // Boîte gauche : Statut paiement + conditions studio
  c.fillAndStrokeRect(MARGIN, summaryY, leftBoxW, summaryH, COLORS.ivory, COLORS.border, 0.75);
  c.text("PAIEMENT & CONDITIONS STUDIO", MARGIN + 12, summaryTopY - 16, {
    size: 7.5,
    font: "bold",
    color: COLORS.goldDark,
  });

  if (isVisit) {
    c.fillRect(MARGIN + 12, summaryTopY - 38, 128, 15, COLORS.emeraldBg);
    c.text("Visite découverte gratuite", MARGIN + 18, summaryTopY - 33, {
      size: 8,
      font: "bold",
      color: COLORS.emeraldText,
    });
    c.text("Durée encadrée : 15 à 30 min maximum.", MARGIN + 12, summaryTopY - 54, {
      size: 8,
      color: COLORS.textSecondary,
    });
  } else if (isPaidDeposit && data.depositAmount) {
    c.fillRect(MARGIN + 12, summaryTopY - 38, 118, 15, COLORS.emeraldBg);
    c.text("Acompte réglé", MARGIN + 18, summaryTopY - 33, {
      size: 8,
      font: "bold",
      color: COLORS.emeraldText,
    });
    c.text(
      `Mode : ${humanizePaymentMethod(data.depositMethod)}${data.depositPaidAt ? ` · ${data.depositPaidAt}` : ""}`,
      MARGIN + 12,
      summaryTopY - 52,
      { size: 8, color: COLORS.textSecondary }
    );
    if (data.depositRef) {
      c.text(`Réf. transaction : ${data.depositRef}`, MARGIN + 12, summaryTopY - 64, {
        size: 8,
        font: "bold",
        color: COLORS.textPrimary,
      });
    }
  } else {
    c.fillRect(MARGIN + 12, summaryTopY - 38, 148, 15, COLORS.amberBg);
    c.text("En attente de règlement", MARGIN + 18, summaryTopY - 33, {
      size: 8,
      font: "bold",
      color: COLORS.amberText,
    });
    c.text("Règlement possible en ligne (Orange Money,", MARGIN + 12, summaryTopY - 52, {
      size: 8,
      color: COLORS.textSecondary,
    });
    c.text("Moov, Wave) ou sur place au studio.", MARGIN + 12, summaryTopY - 63, {
      size: 8,
      color: COLORS.textSecondary,
    });
  }

  c.line(MARGIN + 12, summaryY + 34, MARGIN + leftBoxW - 12, summaryY + 34, COLORS.border, 0.5);
  c.text("Horaires : lun.–ven., 09h00–18h00 (fin max 18h00).", MARGIN + 12, summaryY + 21, {
    size: 7.2,
    color: COLORS.textMuted,
  });
  c.text("Report gratuit > 72h ouvrées · Annulation < 48h décomptée.", MARGIN + 12, summaryY + 10, {
    size: 7.2,
    color: COLORS.textMuted,
  });

  // Boîte droite : Totaux FCFA
  c.fillAndStrokeRect(rightBoxX, summaryY, rightBoxW, summaryH, COLORS.white, COLORS.border, 0.75);
  c.text("RÉCAPITULATIF FINANCIER", rightBoxX + 12, summaryTopY - 16, {
    size: 7.5,
    font: "bold",
    color: COLORS.goldDark,
  });

  const numericTotal = parseFcfaAmount(data.estimatedPrice);
  const depositVal = isPaidDeposit && data.depositAmount ? data.depositAmount : 0;
  const remainingVal =
    numericTotal !== null ? Math.max(0, numericTotal - depositVal) : null;

  const totalDisplay = isVisit
    ? "0 FCFA (Gratuit)"
    : numericTotal !== null
      ? formatXof(numericTotal)
      : data.estimatedPrice || "Sur devis";

  c.text("Total estimé", rightBoxX + 12, summaryTopY - 36, {
    size: 8.5,
    color: COLORS.textSecondary,
  });
  c.text(totalDisplay, RIGHT_X - 12, summaryTopY - 36, {
    size: 9,
    font: "bold",
    color: COLORS.textPrimary,
    align: "right",
  });

  c.text("Acompte réglé", rightBoxX + 12, summaryTopY - 54, {
    size: 8.5,
    color: COLORS.textSecondary,
  });
  c.text(
    depositVal > 0 ? `- ${formatXof(depositVal)}` : "0 FCFA",
    RIGHT_X - 12,
    summaryTopY - 54,
    {
      size: 9,
      font: "bold",
      color: depositVal > 0 ? COLORS.emeraldText : COLORS.textMuted,
      align: "right",
    }
  );

  // Bandeau noir/or du solde final
  const finalBarH = 34;
  c.fillRect(rightBoxX, summaryY, rightBoxW, finalBarH, COLORS.ink);
  c.fillRect(rightBoxX, summaryY + finalBarH - 2, rightBoxW, 2, COLORS.gold);

  const finalLabel = isVisit
    ? "MONTANT DÛ"
    : depositVal > 0 && remainingVal !== null
      ? remainingVal === 0
        ? "SOLDE RÉGLÉ"
        : "RESTE À RÉGLER"
      : "TOTAL ESTIMÉ";
  const finalAmount = isVisit
    ? "0 FCFA"
    : depositVal > 0 && remainingVal !== null
      ? formatXof(remainingVal)
      : totalDisplay;

  c.text(finalLabel, rightBoxX + 12, summaryY + 12.5, {
    size: 8,
    font: "bold",
    color: COLORS.textOnDarkMuted,
  });
  c.text(finalAmount, RIGHT_X - 12, summaryY + 12, {
    size: 11.5,
    font: "bold",
    color: COLORS.gold,
    align: "right",
  });

  // Note éventuelle du client / dossier
  if (data.notes && data.notes.trim() && summaryY > 145) {
    const noteY = summaryY - 18;
    c.text("NOTE DU DOSSIER", MARGIN, noteY, {
      size: 7.5,
      font: "bold",
      color: COLORS.textMuted,
    });
    const noteLines = wrapText(data.notes.trim(), CONTENT_W, 8, false).slice(0, 2);
    noteLines.forEach((nl, idx) => {
      c.text(nl, MARGIN, noteY - 12 - idx * 10.5, {
        size: 8,
        font: "italic",
        color: COLORS.textSecondary,
      });
    });
  }

  // ── 6. PIED DE PAGE LÉGAL OFFICIEL AIKIO CORP. S.A.S ───────────────────────
  const footerTopY = 74;
  c.line(MARGIN, footerTopY, RIGHT_X, footerTopY, COLORS.gold, 1.2);

  c.text("Aikio Corp. S.A.S — Bamako Podcast Studio", PAGE_W / 2, footerTopY - 15, {
    size: 8.5,
    font: "bold",
    color: COLORS.textPrimary,
    align: "center",
  });
  c.text(
    "RCCM : MA.BKO.2017.B.8613  ·  NIF : 084130402C  ·  Siège social : Rue 839, Porte 99, Faladié Sema, Bamako, Mali",
    PAGE_W / 2,
    footerTopY - 28,
    {
      size: 7.5,
      color: COLORS.textSecondary,
      align: "center",
    }
  );
  c.text(
    "Studio : Faladié Sema, Rue 826, Porte 272, Bamako  ·  +223 90 75 90 90  ·  hello@aikio.co  ·  bamakopodcast.studio",
    PAGE_W / 2,
    footerTopY - 40,
    {
      size: 7.5,
      color: COLORS.textMuted,
      align: "center",
    }
  );

  // ── Assemblage PDF 1.4 ─────────────────────────────────────────────────────
  const contentStream = c.toStream();
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>\nendobj\n`,
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n",
    "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>\nendobj\n",
    `7 0 obj\n<< /Length ${Buffer.byteLength(contentStream, "latin1")} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return Buffer.from(pdf, "latin1");
}
