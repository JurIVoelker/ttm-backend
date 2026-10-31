import z from "zod";

export const POST_CHAT_MESSAGE_SCHEMA = z.object({
  conversationId: z.string().optional(),
  text: z.string().trim().min(1).max(20000),
});

export const POST_CHAT_ACTION_SCHEMA = z.object({
  approve: z.boolean(),
});

export const CONVERSATION_ID_PATH = z.object({
  conversationId: z.string().min(1),
});

export const CONVERSATION_ACTION_PATH = z.object({
  conversationId: z.string().min(1),
  actionId: z.string().min(1),
});

export const POST_CHAT_MATCH_CARDS_SCHEMA = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(50),
});
