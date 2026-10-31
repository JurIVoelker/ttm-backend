-- Freeze the system prompt per conversation (editing the prompt must not
-- change existing conversations, see ChatConversation.systemPrompt).
ALTER TABLE "ChatConversation" ADD COLUMN "systemPrompt" TEXT NOT NULL DEFAULT '';
