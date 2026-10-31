export const NODE_ENV = Bun.env.NODE_ENV || "production";
export const SECURE_COOKIES = NODE_ENV === "production";

const _jwtSecret = Bun.env.JWT_SECRET;
if (!_jwtSecret && NODE_ENV === "production") {
  throw new Error("JWT_SECRET is not set in production");
}
export const JWT_SECRET = _jwtSecret || "it-is-very-secret";

export const PORT = Number(Bun.env.PORT || 8080);

export const BASE_URL = Bun.env.BASE_URL || `http://localhost:${PORT}`;

export const FRONTEND_URL = Bun.env.FRONTEND_URL || "http://localhost:3000";

// Shared parent domain for cookies that must be readable across frontend and
// backend subdomains (e.g. ".dev.tt-manager.ttc.voelkerlabs.de"). Leave unset
// in local dev so cookies stay host-only on localhost.
export const COOKIE_DOMAIN = Bun.env.COOKIE_DOMAIN || undefined;

export const TEST_DEFAULT_EMAIL = Bun.env.TEST_DEFAULT_EMAIL || "";
export const TEST_CREDENTIALS_EMAIL = Bun.env.TEST_CREDENTIALS_EMAIL || "";

// Default admin user, seeded via `bun run db:default-user`.
export const DEFAULT_USER_EMAIL = Bun.env.DEFAULT_USER_EMAIL || "";
export const DEFAULT_USER_NAME = Bun.env.DEFAULT_USER_NAME || "Admin";

export const DATABASE_URL =
  Bun.env.DATABASE_URL || "postgres://postgres:password@localhost:5432/db";

export const GOOGLE_CLIENT_SECRET = Bun.env.GOOGLE_CLIENT_SECRET || "";
export const GOOGLE_CLIENT_ID = Bun.env.GOOGLE_CLIENT_ID || "";

if (GOOGLE_CLIENT_SECRET === "" || GOOGLE_CLIENT_ID === "") {
  throw new Error("GOOGLE_CLIENT_SECRET or GOOGLE_CLIENT_ID is not set");
}

export const VAPID_PUBLIC_KEY = Bun.env.VAPID_PUBLIC_KEY || "";
export const VAPID_PRIVATE_KEY = Bun.env.VAPID_PRIVATE_KEY || "";
export const VAPID_PUSH_EMAIL = Bun.env.VAPID_PUSH_EMAIL || "";

if (
  VAPID_PUBLIC_KEY === "" ||
  VAPID_PRIVATE_KEY === "" ||
  VAPID_PUSH_EMAIL === ""
) {
  throw new Error(
    "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, or VAPID_PUSH_EMAIL is not set",
  );
}

export const DISCORD_WEBHOOK_URL = Bun.env.DISCORD_WEBHOOK_URL || "";

if (!DISCORD_WEBHOOK_URL) {
  console.warn(
    "DISCORD_WEBHOOK_URL is not set, Discord notifications will not work",
  );
}

// Basic auth credentials for the Prometheus /metrics endpoint.
export const METRICS_USER = Bun.env.METRICS_USER || "metrics";
const _metricsPassword = Bun.env.METRICS_PASSWORD;
if (!_metricsPassword && NODE_ENV === "production") {
  throw new Error("METRICS_PASSWORD is not set in production");
}
export const METRICS_PASSWORD = _metricsPassword || "metrics-dev-password";

// Anthropic API key for the leader/admin chat assistant (/api/chat).
export const CLAUDE_API_KEY = Bun.env.CLAUDE_API_KEY || "";
export const CHAT_MODEL = Bun.env.CHAT_MODEL || "claude-haiku-5-5";

if (!CLAUDE_API_KEY) {
  console.warn("CLAUDE_API_KEY is not set, the chat assistant will not work");
}
// Per-user daily token budget for the chat assistant (input + output).
export const CHAT_DAILY_TOKEN_LIMIT = Number(
  Bun.env.CHAT_DAILY_TOKEN_LIMIT || 3_000_000,
);
