import { Hono } from "hono";
import { access, jwtMiddleware } from "../lib/auth";
import { validateJSON } from "../lib/validate";
import { AdminService } from "../service/admin-service";
import { ADD_ADMIN_SCHEMA } from "../validation/admin-schema";
import { UPDATE_USER_SCHEMA } from "../validation/user-schema";
import logger from "../lib/logger";

// Config
export const adminController = new Hono();
adminController.use(jwtMiddleware);

// Services
const adminService = new AdminService();

// Routes

adminController.get("/admins", access("admin"), async (c) => {
  const admins = await adminService.findMany();
  return c.json(admins);
});

adminController.post(
  "/admin",
  access("admin"),
  validateJSON(ADD_ADMIN_SCHEMA),
  async (c) => {
    const { email, fullName } = c.get("json");

    const adminExists = await adminService.exists(email);
    if (adminExists) {
      logger.warn({ email }, "Admin with this email already exists");
      return c.json({ message: "Admin already exists" }, 400);
    }

    const admin = await adminService.create({ email, fullName });

    logger.info({ email, fullName }, "Created new admin");
    return c.json(admin);
  },
);

adminController.put(
  "/admin",
  access("admin"),
  validateJSON(UPDATE_USER_SCHEMA),
  async (c) => {
    const { id, email, fullName } = c.get("json");

    const updatedAdmin = await adminService.update({ id, email, fullName });

    logger.info({ id, email, fullName }, "Updated admin");
    return c.json({ message: "Admin updated", admin: updatedAdmin });
  },
);

adminController.delete("/admins/:adminId", access("admin"), async (c) => {
  const { adminId } = c.req.param();

  const adminExists = await adminService.existsById(adminId);
  if (!adminExists) {
    logger.warn({ id: adminId }, "Admin with this id does not exist");
    return c.json({ message: "Admin does not exist" }, 400);
  }

  await adminService.delete(adminId);

  logger.info({ id: adminId }, "Deleted admin");
  return c.json({ message: "Admin deleted" });
});
