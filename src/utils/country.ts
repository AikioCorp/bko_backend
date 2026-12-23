import { prisma } from "../config/prisma.js";
import { LanguageValidationError } from "./language.js";
export { PAN_AFRICAN_CODE } from "../modules/referentials/reference-data.js";




/** Erreur de pays (hérite de LanguageValidationError pour réutiliser les gestionnaires existants). */
export class CountryValidationError extends LanguageValidationError {
  constructor(code: "COUNTRY_REQUIRED" | "COUNTRY_NOT_FOUND", message: string) {
    super(code, message, 400);
    this.name = "CountryValidationError";
  }
}

export function normalizeCountryInput(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const code = input.trim().toUpperCase();
  return code.length > 0 ? code : null;
}

/**
 * Pays obligatoire : jamais de repli silencieux sur le Mali.
 * Renvoie l'id du pays s'il existe, sinon lève une erreur claire.
 */
export async function requireCountryId(input: unknown): Promise<string> {
  const code = normalizeCountryInput(input);
  if (!code) {
    throw new CountryValidationError("COUNTRY_REQUIRED", "Le pays est obligatoire. Choisissez un pays (ou Panafricain).");
  }
  const country = await prisma.country.findUnique({ where: { id: code }, select: { id: true } });
  if (!country) {
    throw new CountryValidationError("COUNTRY_NOT_FOUND", `Pays inconnu : ${code}. Ajoutez-le d'abord dans les pays.`);
  }
  return country.id;
}
