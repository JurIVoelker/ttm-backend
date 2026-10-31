import { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { HTTPException } from "hono/http-exception";
import { rateLimiter } from "hono-rate-limiter";
import { access, jwtMiddleware } from "../lib/auth";
import { validateJSON, validatePath } from "../lib/validate";
import logger, { getClientIp } from "../lib/logger";
import { getActorEmail, resolveActor } from "../lib/permissions";
import { jwtPayload } from "../types/auth";
import { ChatService } from "../service/chat/chat-service";
import { ChatEvent, Emit } from "../service/chat/events";
import {
  CONVERSATION_ACTION_PATH,
  CONVERSATION_ID_PATH,
  POST_CHAT_ACTION_SCHEMA,
  POST_CHAT_MATCH_CARDS_SCHEMA,
  POST_CHAT_MESSAGE_SCHEMA,
} from "../validation/chat-schema";
import { MatchService } from "../service/match-service";

// Config
export const chatController = new Hono().basePath("/chat");
chatController.use(jwtMiddleware);
chatController.use(access(["leader", "admin"]));
chatController.use(
  rateLimiter({
    windowMs: 10 * 60 * 1000,
    limit: 60,
    keyGenerator: (c) =>
      getActorEmail(c.get("jwtPayload") as jwtPayload) ?? getClientIp(c),
    handler: (c) => {
      logger.warn(
        { ip: getClientIp(c), path: c.req.path },
        "Chat rate limit exceeded",
      );
      return c.json(
        { message: "Zu viele Anfragen. Bitte warte einen Moment." },
        429,
      );
    },
  }),
);

// Services
const chatService = new ChatService();
const matchService = new MatchService();

// Permissions are always resolved fresh from the DB, not from the JWT.
const getActor = async (c: Context) => {
  const email = getActorEmail(c.get("jwtPayload") as jwtPayload);
  if (!email) throw new HTTPException(403, { message: "Forbidden" });
  return resolveActor(email);
};

const sse = (c: Context, run: (emit: Emit) => Promise<void>) =>
  streamSSE(c, async (stream) => {
    const emit = async (event: ChatEvent) => {
      if (stream.aborted) return;
      await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
    };
    // Model calls can take longer than proxy/Bun idle timeouts; an SSE comment
    // every few seconds keeps the connection open while nothing else is sent.
    const keepAlive = setInterval(() => {
      if (!stream.aborted) void stream.write(": ping\n\n");
    }, 5000);
    try {
      await run(emit);
    } catch (err) {
      const message =
        err instanceof HTTPException ? err.message : "Interner Serverfehler";
      if (!(err instanceof HTTPException) || err.status >= 500) {
        logger.error({ err, path: c.req.path }, "Chat stream failed");
      }
      await emit({ type: "error", message });
      await emit({ type: "done", awaitingConfirmation: false });
    } finally {
      clearInterval(keepAlive);
    }
  });

// Routes
chatController.get("/conversations", async (c) => {
  const actor = await getActor(c);
  const conversations = await chatService.listConversations(actor);
  return c.json({ conversations });
});

chatController.get(
  "/conversations/:conversationId",
  validatePath(CONVERSATION_ID_PATH),
  async (c) => {
    const actor = await getActor(c);
    const { conversationId } = c.get("path");
    const conversation = await chatService.getConversation(
      conversationId,
      actor,
    );
    return c.json(conversation);
  },
);

chatController.delete(
  "/conversations/:conversationId",
  validatePath(CONVERSATION_ID_PATH),
  async (c) => {
    const actor = await getActor(c);
    const { conversationId } = c.get("path");
    await chatService.deleteConversation(conversationId, actor);
    return c.json({ message: "Conversation deleted" });
  },
);

//* Send a message; streams the answer as SSE (see ChatEvent)
chatController.post(
  "/messages",
  validateJSON(POST_CHAT_MESSAGE_SCHEMA),
  async (c) => {
    const actor = await getActor(c);
    const { conversationId, text } = c.get("json");
    return sse(c, (emit) =>
      chatService.sendMessage({ actor, conversationId, text, emit }),
    );
  },
);

//* Confirm or reject a proposed write action; streams the continuation as SSE
chatController.post(
  "/conversations/:conversationId/actions/:actionId",
  validatePath(CONVERSATION_ACTION_PATH),
  validateJSON(POST_CHAT_ACTION_SCHEMA),
  async (c) => {
    const actor = await getActor(c);
    const { conversationId, actionId } = c.get("path");
    const { approve } = c.get("json");
    return sse(c, (emit) =>
      chatService.resolveAction({
        actor,
        conversationId,
        actionId,
        approve,
        emit,
      }),
    );
  },
);

//* Data for the match cards the assistant embeds in answers (```spiele blocks).
//* Same read scope as the assistant's tools: leaders and admins see all matches.
chatController.post(
  "/matches",
  validateJSON(POST_CHAT_MATCH_CARDS_SCHEMA),
  async (c) => {
    const { ids } = c.get("json");
    const matches = await matchService.getMatchCards(ids);
    return c.json({ matches });
  },
);
