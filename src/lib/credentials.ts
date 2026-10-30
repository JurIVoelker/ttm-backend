import { HTTPException } from "hono/http-exception";
import { prisma } from "../prisma/prisma";

/**
 * Email is the cross-table identity: a person may have an Admin row, a
 * TeamLeader row, and a UserCredentials row all keyed by the same email,
 * and JWT roles are resolved by email at login. Editing a person must
 * therefore write ALL of their rows atomically — updating just one table
 * would orphan the others (lost role, stale name), and renaming onto an
 * email owned by someone else would merge accounts (privilege escalation).
 *
 * On an email change this also revokes refresh tokens and pending password
 * resets for the old email, since those are keyed by email and would
 * otherwise linger as stale sessions for an identity that no longer exists.
 */
export async function updateUserIdentity(
  role: "admin" | "leader",
  { id, email, fullName }: { id: string; email?: string; fullName?: string },
) {
  return prisma.$transaction(async (tx) => {
    const entity =
      role === "admin"
        ? await tx.admin.findUnique({ where: { id } })
        : await tx.teamLeader.findUnique({ where: { id } });

    if (!entity) {
      throw new HTTPException(404, {
        message: role === "admin" ? "Admin not found" : "Leader not found",
      });
    }

    const newEmail = email && email !== entity.email ? email : undefined;

    if (newEmail) {
      const conflict =
        (await tx.admin.findFirst({
          where: { email: newEmail },
          select: { id: true },
        })) ??
        (await tx.teamLeader.findFirst({
          where: { email: newEmail },
          select: { id: true },
        })) ??
        (await tx.userCredentials.findFirst({
          where: { email: newEmail },
          select: { id: true },
        }));

      if (conflict) {
        throw new HTTPException(409, {
          message: "Email is already in use by another account",
        });
      }
    }

    if (newEmail || fullName) {
      const data = { email: newEmail, fullName };
      await tx.admin.updateMany({ where: { email: entity.email }, data });
      await tx.teamLeader.updateMany({ where: { email: entity.email }, data });
    }

    if (newEmail) {
      await tx.userCredentials.updateMany({
        where: { email: entity.email },
        data: { email: newEmail },
      });
      await tx.refreshToken.deleteMany({ where: { userEmail: entity.email } });
      await tx.passwordReset.deleteMany({ where: { email: entity.email } });
    }

    return {
      ...entity,
      email: newEmail ?? entity.email,
      fullName: fullName ?? entity.fullName,
    };
  });
}
