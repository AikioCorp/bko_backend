// Crée un compte Super Admin, ou remplace le mot de passe d'un compte existant.
//
//   ADMIN_EMAIL     compte visé (défaut : admin@bamakopodcast.ml)
//   ADMIN_PASSWORD  mot de passe à appliquer, 12 caractères minimum (obligatoire)
//
// Aucun mot de passe ne doit être écrit dans ce fichier : le dépôt est public.
import dotenv from "dotenv";
dotenv.config();

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import { adminPasswordProblem } from "./admin-password.js";

const prisma = new PrismaClient();
const BCRYPT_ROUNDS = 12;
const DEFAULT_ADMIN_EMAIL = "admin@bamakopodcast.ml";

async function main() {
  const email = (process.env.ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    throw new Error("ADMIN_PASSWORD n'est pas défini. Aucun compte n'a été modifié.");
  }
  const problem = adminPasswordProblem(password);
  if (problem) {
    throw new Error(`ADMIN_PASSWORD refusé : ${problem}. Aucun compte n'a été modifié.`);
  }

  console.log(`🚀 Configuration du compte administrateur ${email}...`);

  // 1. S'assurer que les rôles existent
  const roles = ["USER", "CREATOR", "EDITOR", "ADMIN", "SUPER_ADMIN"];
  const roleIds: Record<string, string> = {};
  for (const name of roles) {
    const role = await prisma.role.upsert({
      where: { name },
      update: {},
      create: { name, description: `Rôle système ${name}` },
    });
    roleIds[name] = role.id;
  }

  // 2. Créer le compte, ou remplacer son mot de passe
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const existing = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true },
  });
  const isDefaultAdmin = email === DEFAULT_ADMIN_EMAIL;
  const user = existing
    ? await prisma.user.update({
        where: { id: existing.id },
        data: {
          passwordHash,
          passwordResetToken: null,
          passwordResetExpiresAt: null,
          isVerified: true,
          isSuspended: false,
        },
      })
    : await prisma.user.create({
        data: {
          email,
          fullName: isDefaultAdmin ? "Admin Bamako Podcast" : email.split("@")[0],
          ...(isDefaultAdmin ? { username: "admin", phoneNumber: "+22370000000" } : {}),
          passwordHash,
          isVerified: true,
          isSuspended: false,
        },
      });

  for (const name of ["SUPER_ADMIN", "ADMIN", "CREATOR", "USER"]) {
    const key = { userId: user.id, roleId: roleIds[name] };
    await prisma.userRole.upsert({ where: { userId_roleId: key }, update: {}, create: key });
  }

  // 3. L'ancien mot de passe a pu servir à quelqu'un d'autre : on ferme ses sessions
  await prisma.$transaction([
    prisma.refreshToken.updateMany({ where: { userId: user.id }, data: { isRevoked: true } }),
    prisma.session.deleteMany({ where: { userId: user.id } }),
  ]);

  console.log(existing ? "✅ Mot de passe remplacé, sessions fermées." : "✅ Compte administrateur créé.");
}

main()
  .catch((e) => {
    console.error("❌ Erreur :", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
