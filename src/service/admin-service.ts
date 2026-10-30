import { prisma } from "../prisma/prisma";
import { updateUserIdentity } from "../lib/credentials";

export class AdminService {
  public async create({
    email,
    fullName,
  }: {
    email: string;
    fullName: string;
  }) {
    const admin = await prisma.admin.create({
      data: {
        email,
        fullName,
      },
    });
    return admin;
  }

  public async findByEmail(email: string) {
    const admin = await prisma.admin.findFirst({
      where: {
        email,
      },
    });
    return admin;
  }

  public async exists(email: string): Promise<boolean> {
    const admin = await prisma.admin.findFirst({
      where: {
        email,
      },
    });
    return admin !== null;
  }

  public async existsById(id: string): Promise<boolean> {
    const admin = await prisma.admin.findFirst({
      where: {
        id,
      },
    });
    return admin !== null;
  }

  public async findMany() {
    const admins = await prisma.admin.findMany();
    return admins;
  }

  public async delete(id: string) {
    await prisma.admin.delete({
      where: {
        id,
      },
    });
  }

  public async update(args: { id: string; email?: string; fullName?: string }) {
    return updateUserIdentity("admin", args);
  }
}
