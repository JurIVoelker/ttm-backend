import { HTTPException } from "hono/http-exception";
import z from "zod";
import { createMiddleware } from "hono/factory";
import { jwtPayload } from "../types/auth";
import { actorFromPayload, assertCanManageTeam } from "./permissions";
import logger from "./logger";

const formatZodIssues = (error: z.ZodError) =>
  error.issues
    .map((i) => `[${i.path.join(".") || "root"}] ${i.message}`)
    .join("; ");

export const validateJSON = <T>(json: z.ZodType<T>) => {
  return createMiddleware<{
    Variables: {
      json: T;
    };
  }>(async (c, next) => {
    let body;
    try {
      body = await c.req.json();
    } catch (e) {
      console.error(e);
      throw new HTTPException(400, { message: "Invalid JSON body" });
    }
    const validationResult = await json.safeParseAsync(body);

    if (!validationResult.success) {
      logger.warn(
        `JSON validation failed: ${formatZodIssues(validationResult.error)}`,
      );
      throw new HTTPException(400, { message: validationResult.error.message });
    }

    c.set("json", validationResult.data);
    await next();
  });
};

export const validatePath = <T>(pathSchema: z.ZodType<T>) => {
  return createMiddleware<{
    Variables: {
      path: T;
    };
  }>(async (c, next) => {
    const paths = c.req.param();
    const validationResult = await pathSchema.safeParseAsync(paths);

    if (!validationResult.success) {
      logger.warn(
        `Path validation failed: ${formatZodIssues(validationResult.error)}`,
      );
      throw new HTTPException(404, { message: validationResult.error.message });
    }

    c.set("path", validationResult.data);
    await next();
  });
};

export const validateIsLeaderOfTeam = () => {
  return createMiddleware(async (c, next) => {
    const { teamSlug } = c.get("path") as { teamSlug: string };
    const payload = c.get("jwtPayload") as jwtPayload;

    if (!payload) {
      logger.debug("No JWT payload found");
      throw new HTTPException(401, { message: "Unauthorized" });
    }

    assertCanManageTeam(actorFromPayload(payload), teamSlug);

    await next();
  });
};
