import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import bcrypt from "bcrypt";
import { prisma } from "../src/config/prisma.js";
import { adminPasswordProblem } from "../scripts/admin-password.js";

function runCreateAdmin(email: string, password: string) {
  const res = spawnSync("npx", ["tsx", "scripts/create-admin.ts"], {
    env: { ...process.env, ADMIN_EMAIL: email, ADMIN_PASSWORD: password },
    encoding: "utf8",
  });
  return { status: res.status, output: res.stdout + res.stderr };
}

test("adminPasswordProblem refuse les mots de passe trop courts ou trop longs", () => {
  assert.ok(adminPasswordProblem("a".repeat(11)));
  assert.equal(adminPasswordProblem("a".repeat(12)), null);
  assert.equal(adminPasswordProblem("a".repeat(72)), null);
  assert.ok(adminPasswordProblem("é".repeat(37)), "74 octets : bcrypt tronquerait");
});

test("create-admin exige un mot de passe, puis crée et met à jour le compte", async (t) => {
  const email = `create-admin-${Date.now()}@bko-test.ml`;
  t.after(async () => {
    await prisma.user.deleteMany({ where: { email } });
    await prisma.$disconnect();
  });

  for (const refused of ["", "admin123"]) {
    assert.equal(runCreateAdmin(email, refused).status, 1);
    assert.equal(await prisma.user.count({ where: { email } }), 0, "aucun compte ne doit être créé");
  }

  const first = randomBytes(12).toString("hex");
  const created = runCreateAdmin(email, first);
  assert.equal(created.status, 0, created.output);
  assert.ok(!created.output.includes(first), "le mot de passe ne doit pas être affiché");

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { userRoles: { include: { role: true } } } });
  assert.ok(await bcrypt.compare(first, user.passwordHash!));
  assert.deepEqual(user.userRoles.map((r) => r.role.name).sort(), ["ADMIN", "CREATOR", "SUPER_ADMIN", "USER"]);

  const tokenHash = randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + 60_000);
  await prisma.session.create({ data: { userId: user.id, tokenHash, expiresAt } });
  await prisma.refreshToken.create({ data: { userId: user.id, tokenHash, expiresAt } });

  const second = randomBytes(12).toString("hex");
  const updated = runCreateAdmin(email, second);
  assert.equal(updated.status, 0, updated.output);

  const after = await prisma.user.findUniqueOrThrow({ where: { email }, include: { sessions: true, refreshTokens: true } });
  assert.ok(await bcrypt.compare(second, after.passwordHash!));
  assert.equal(after.sessions.length, 0);
  assert.ok(after.refreshTokens.every((r) => r.isRevoked));
});
