const MIN_LENGTH = 12;
// bcrypt ignore tout ce qui dépasse 72 octets.
const MAX_BYTES = 72;

/** Renvoie la raison du refus, ou null si le mot de passe convient à un compte administrateur. */
export function adminPasswordProblem(password: string): string | null {
  if (password.length < MIN_LENGTH) return `il doit contenir au moins ${MIN_LENGTH} caractères`;
  if (Buffer.byteLength(password, "utf8") > MAX_BYTES) return `il ne doit pas dépasser ${MAX_BYTES} octets`;
  return null;
}
