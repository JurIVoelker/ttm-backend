import { Hono } from "hono";
import { showRoutes } from "hono/dev";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { authController } from "./controller/auth-controller";
import { matchController } from "./controller/match-controller";
import { teamController } from "./controller/team-controller";
import { leaderController } from "./controller/leader-controller";
import { playerController } from "./controller/player-controller";
import { adminController } from "./controller/admin-controller";
import { loggerMiddleware, getClientIp } from "./lib/logger";
import logger from "./lib/logger";
import { notificationController } from "./controller/notification-controller";
import { FRONTEND_URL, METRICS_USER, METRICS_PASSWORD, PORT } from "./config";
import { rateLimiter } from "hono-rate-limiter";
import { syncController } from "./controller/sync-controller";
import { syncLogController } from "./controller/sync-log-controller";
import { chatController } from "./controller/chat-controller";
import { basicAuth } from "hono/basic-auth";
import { prometheus } from "@hono/prometheus";

// RED metrics; registerMetrics counts every request, printMetrics renders /metrics.
const { registerMetrics, printMetrics } = prometheus();

export const app = new Hono().basePath("/api");
app.use(loggerMiddleware);
app.use(registerMetrics);

app.use(
  "/*",
  cors({
    origin: FRONTEND_URL,
    allowMethods: ["GET", "POST", "OPTIONS", "DELETE", "PUT"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
);

app.use(
  rateLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 1000,
    keyGenerator: (c) =>
      c.req.header("x-forwarded-for")?.split(",")[0].trim() ??
      c.req.header("x-real-ip") ??
      "unknown",
    handler: (c) => {
      logger.warn(
        { ip: getClientIp(c), path: c.req.path },
        "Rate limit exceeded",
      );
      return c.json({ message: "Too many requests" }, 429);
    },
  }),
);

app.get("/health", (c) => c.json({ status: "ok" }));
app.get(
  "/metrics",
  basicAuth({ username: METRICS_USER, password: METRICS_PASSWORD }),
  printMetrics,
);
app.route("/auth", authController);
app.route("/", matchController);
app.route("/", teamController);
app.route("/", leaderController);
app.route("/", playerController);
app.route("/", adminController);
app.route("/", notificationController);
app.route("/", syncLogController);
app.route("/", syncController);
app.route("/", chatController);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    if (err.status >= 500) {
      logger.error(
        { err, path: c.req.path, method: c.req.method },
        "Unhandled HTTP exception",
      );
    }
    return err.getResponse();
  }
  logger.error(
    { err, path: c.req.path, method: c.req.method },
    "Unhandled server error",
  );
  return c.json({ message: "Internal Server Error" }, 500);
});

showRoutes(app, {
  colorize: true,
});

export default {
  port: PORT,
  // Seconds (max 255). Chat answers are streamed via SSE with keep-alive pings;
  // this only needs to outlast the gap between two pings.
  idleTimeout: 60,
  fetch: app.fetch,
};
