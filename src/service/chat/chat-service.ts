import Anthropic from "@anthropic-ai/sdk";
import { HTTPException } from "hono/http-exception";
import {
  CHAT_DAILY_TOKEN_LIMIT,
  CHAT_MODEL,
  CLAUDE_API_KEY,
} from "../../config";
import logger from "../../lib/logger";
import { Actor, assertLeaderOrAdmin } from "../../lib/permissions";
import { ChatRole, ChatToolCallStatus } from "../../prisma/generated";
import { ChatRepository } from "./chat-repository";
import { Emit } from "./events";
import { buildSystemContext, buildTurnNote, SYSTEM_PROMPT } from "./prompts";
import { executeConfirmedToolCall, startToolCall } from "./run-tool";
import { toAnthropicTools, ToolSet, toolSetFor, toolsForSet } from "./tools";
import { verifyAnswer } from "./verifier";

const MAX_STEPS = 15;
const MAX_JSON_RETRIES = 2;
const MAX_REVISIONS = 1;

type ToolData = { tool: string; input: unknown; result: unknown };

export class ChatService {
  private client = new Anthropic({ apiKey: CLAUDE_API_KEY });
  private repo = new ChatRepository();

  public listConversations = (actor: Actor) =>
    this.repo.listConversations(actor.email);
  public deleteConversation = (id: string, actor: Actor) =>
    this.repo.deleteConversation(id, actor.email);

  /** Visible messages + all tool calls (incl. pending confirmations) for the UI. */
  public async getConversation(id: string, actor: Actor) {
    const conversation = await this.repo.getConversation(id, actor.email);
    const [messages, toolCalls] = await Promise.all([
      this.repo.getMessages(id),
      this.repo.getToolCalls(id),
    ]);
    return {
      id: conversation.id,
      title: conversation.title,
      messages: messages
        .filter(
          (m) => !m.hidden && m.role !== ChatRole.SYSTEM && m.text.length > 0,
        )
        .map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text,
          createdAt: m.createdAt,
        })),
      actions: toolCalls
        .filter((c) => c.isWrite)
        .map((c) => ({
          id: c.id,
          messageId: c.messageId,
          toolName: c.toolName,
          status: c.status,
          preview: c.preview,
          result: c.result,
          createdAt: c.createdAt,
        })),
    };
  }

  public async sendMessage({
    actor,
    conversationId,
    text,
    emit,
  }: {
    actor: Actor;
    conversationId?: string;
    text: string;
    emit: Emit;
  }) {
    assertLeaderOrAdmin(actor);
    await this.assertBudget(actor);

    let conversation;
    if (conversationId) {
      conversation = await this.repo.getConversation(
        conversationId,
        actor.email,
      );
      const pending = await this.repo.getPendingToolCalls(conversation.id);
      if (pending.length > 0) {
        throw new HTTPException(409, {
          message: "Bitte bestätige oder verwirf zuerst die offenen Aktionen.",
        });
      }
    } else {
      conversation = await this.repo.createConversation({
        userEmail: actor.email,
        title: text.slice(0, 80),
        toolSet: toolSetFor(actor),
        systemPrompt: SYSTEM_PROMPT,
        systemContext: buildSystemContext(actor),
      });
    }
    await emit({
      type: "conversation",
      conversationId: conversation.id,
      title: conversation.title,
    });

    await this.repo.addMessage({
      conversationId: conversation.id,
      role: ChatRole.USER,
      content: [{ type: "text", text }],
      text,
    });
    // Volatile info goes into the history as a mid-conversation system message,
    // so the cached prefix (tools + system) stays byte-identical.
    await this.repo.addMessage({
      conversationId: conversation.id,
      role: ChatRole.SYSTEM,
      content: buildTurnNote(),
      hidden: true,
    });

    await this.runLoop({ actor, conversation, question: text, emit });
  }

  /** Confirm or reject a pending write action, then let the model continue. */
  public async resolveAction({
    actor,
    conversationId,
    actionId,
    approve,
    emit,
  }: {
    actor: Actor;
    conversationId: string;
    actionId: string;
    approve: boolean;
    emit: Emit;
  }) {
    const conversation = await this.repo.getConversation(
      conversationId,
      actor.email,
    );
    const call = await this.repo.getToolCall(actionId, conversation.id);

    const claimed = await this.repo.claimPending(
      call.id,
      approve ? ChatToolCallStatus.APPROVED : ChatToolCallStatus.REJECTED,
    );
    if (!claimed)
      throw new HTTPException(409, {
        message: "Diese Aktion wurde bereits bearbeitet.",
      });

    const { result, isError } = approve
      ? await executeConfirmedToolCall(call.toolName, call.input, actor)
      : { result: { error: "The user rejected this action." }, isError: true };
    const status = !approve
      ? ChatToolCallStatus.REJECTED
      : isError
        ? ChatToolCallStatus.FAILED
        : ChatToolCallStatus.DONE;
    await this.repo.finishToolCall(call.id, { status, result, isError });
    await emit({ type: "action_result", actionId: call.id, status, result });

    // Wait until every tool call of that assistant message is resolved, then
    // send all tool_results together in ONE user message.
    const calls = await this.repo.getToolCallsOfMessage(call.messageId);
    if (calls.some((c) => c.status === ChatToolCallStatus.PENDING)) {
      await emit({ type: "done", awaitingConfirmation: true });
      return;
    }

    await this.repo.addMessage({
      conversationId: conversation.id,
      role: ChatRole.USER,
      content: calls.map((c) =>
        toolResultBlock(c.toolUseId, c.result, c.isError),
      ),
      hidden: true,
    });

    await this.assertBudget(actor);
    await this.runLoop({ actor, conversation, question: null, emit });
  }

  private async assertBudget(actor: Actor) {
    const used = await this.repo.tokensUsedToday(actor.email);
    if (used >= CHAT_DAILY_TOKEN_LIMIT) {
      throw new HTTPException(429, {
        message:
          "Tageslimit für den Assistenten erreicht. Bitte versuche es morgen erneut.",
      });
    }
  }

  private async runLoop({
    actor,
    conversation,
    question,
    emit,
  }: {
    actor: Actor;
    conversation: {
      id: string;
      toolSet: string;
      systemPrompt: string;
      systemContext: string;
    };
    // The user's question of this turn; null when continuing after a confirmation
    question: string | null;
    emit: Emit;
  }) {
    const tools = toAnthropicTools(
      toolsForSet(conversation.toolSet as ToolSet),
    );
    const system: Anthropic.TextBlockParam[] = [
      // Conversations from before the prompt was stored fall back to the current one
      { type: "text", text: conversation.systemPrompt || SYSTEM_PROMPT },
      {
        type: "text",
        text: conversation.systemContext,
        cache_control: { type: "ephemeral" },
      },
    ];

    const toolData: ToolData[] = [];
    let jsonRetries = 0;
    let revisions = 0;

    for (let step = 0; step < MAX_STEPS; step++) {
      const messages = await this.repo.getHistory(conversation.id);
      const stream = this.client.messages.stream({
        model: CHAT_MODEL,
        max_tokens: 32000,
        output_config: { effort: "medium" },
        system,
        tools,
        messages,
        // Moves the cache breakpoint along the growing history
        cache_control: { type: "ephemeral" },
      });
      stream.on("text", (delta) => {
        void emit({ type: "text", delta });
      });

      let message: Anthropic.Message;
      try {
        message = await stream.finalMessage();
        jsonRetries = 0;
      } catch (err) {
        // Only an unparseable tool input is retried; API errors are rethrown.
        if (
          err instanceof Anthropic.APIError ||
          jsonRetries++ >= MAX_JSON_RETRIES
        )
          throw err;
        logger.warn(
          { err },
          "Chat tool input was not parseable JSON, re-issuing the turn",
        );
        await emit({ type: "revision", issues: [] });
        continue;
      }

      logger.debug(
        {
          conversationId: conversation.id,
          step,
          stopReason: message.stop_reason,
          usage: message.usage,
        },
        "Chat model step",
      );

      const answerText = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");

      if (message.stop_reason === "refusal") {
        logger.warn(
          {
            conversationId: conversation.id,
            stopDetails: message.stop_details,
          },
          "Chat refusal",
        );
        await emit({
          type: "error",
          message: "Bei dieser Anfrage kann der Assistent nicht helfen.",
        });
        await emit({ type: "done", awaitingConfirmation: false });
        return;
      }

      const toolUses = message.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use",
      );

      if (message.stop_reason === "max_tokens" && toolUses.length > 0) {
        throw new HTTPException(500, {
          message: "Die Antwort des Assistenten war zu lang.",
        });
      }

      const assistantMessage = await this.repo.addMessage({
        conversationId: conversation.id,
        role: ChatRole.ASSISTANT,
        content: message.content,
        text: answerText,
        inputTokens: billableInputTokens(message.usage),
        outputTokens: message.usage.output_tokens,
      });

      if (toolUses.length === 0) {
        // Final answer of the turn → verify it against the data it was based on.
        const revised = await this.verify({
          question,
          answerText,
          toolData,
          revisions,
          assistantMessageId: assistantMessage.id,
          conversationId: conversation.id,
          systemContext: conversation.systemContext,
          emit,
        });
        if (revised) {
          revisions++;
          continue;
        }
        await emit({ type: "done", awaitingConfirmation: false });
        return;
      }

      // Run read tools, turn write tools into confirmation requests.
      const outcomes = await Promise.all(
        toolUses.map((t) => startToolCall(t.name, t.input, actor)),
      );
      let awaitingConfirmation = false;

      for (const [i, toolUse] of toolUses.entries()) {
        const outcome = outcomes[i];
        const base = {
          conversationId: conversation.id,
          messageId: assistantMessage.id,
          toolUseId: toolUse.id,
          toolName: toolUse.name,
          input: toolUse.input,
        };
        if (outcome.kind === "confirm") {
          awaitingConfirmation = true;
          const call = await this.repo.createToolCall({
            ...base,
            isWrite: true,
            status: ChatToolCallStatus.PENDING,
            preview: outcome.preview,
          });
          await emit({
            type: "confirm",
            actionId: call.id,
            toolName: toolUse.name,
            preview: outcome.preview,
          });
        } else {
          await this.repo.createToolCall({
            ...base,
            isWrite: false,
            status: outcome.isError
              ? ChatToolCallStatus.FAILED
              : ChatToolCallStatus.DONE,
            result: outcome.result,
            isError: outcome.isError,
          });
          toolData.push({
            tool: toolUse.name,
            input: toolUse.input,
            result: outcome.result,
          });
          await emit({
            type: "tool",
            toolName: toolUse.name,
            status: outcome.isError ? "failed" : "done",
          });
        }
      }

      if (awaitingConfirmation) {
        // Read results are stored on their tool calls and sent together with
        // the write results once every action is resolved.
        await emit({ type: "done", awaitingConfirmation: true });
        return;
      }

      await this.repo.addMessage({
        conversationId: conversation.id,
        role: ChatRole.USER,
        content: toolUses.map((t, i) => {
          const o = outcomes[i] as { result: unknown; isError: boolean };
          return toolResultBlock(t.id, o.result, o.isError);
        }),
        hidden: true,
      });
    }

    await emit({
      type: "error",
      message:
        "Der Assistent brauchte zu viele Schritte für diese Anfrage. Bitte formuliere sie genauer.",
    });
    await emit({ type: "done", awaitingConfirmation: false });
  }

  /** Returns true if the answer was sent back for a revision. */
  private async verify({
    question,
    answerText,
    toolData,
    revisions,
    assistantMessageId,
    conversationId,
    systemContext,
    emit,
  }: {
    question: string | null;
    answerText: string;
    toolData: ToolData[];
    revisions: number;
    assistantMessageId: string;
    conversationId: string;
    systemContext: string;
    emit: Emit;
  }) {
    // Nothing to check against (pure transformation/summary of user text, or
    // a turn that continued after a confirmation).
    if (!question || toolData.length === 0 || revisions >= MAX_REVISIONS)
      return false;

    await emit({ type: "verifying" });
    const verification = await verifyAnswer({
      client: this.client,
      question,
      context: `${systemContext}\n${buildTurnNote()}`,
      toolData,
      answer: answerText,
    });
    if (!verification) return false;

    await this.repo.addTokens(
      assistantMessageId,
      verification.usage.input,
      verification.usage.output,
    );
    if (verification.ok) return false;

    logger.info(
      { conversationId, issues: verification.issues },
      "Chat answer failed verification, revising",
    );
    await this.repo.hideMessage(assistantMessageId);
    await emit({ type: "revision", issues: verification.issues });

    // Feedback goes in as a (hidden) user turn — appended, never editing history.
    await this.repo.addMessage({
      conversationId,
      role: ChatRole.USER,
      content: [
        {
          type: "text",
          text:
            "[Automatic check — not written by the user] Your last answer has these problems compared with the tool data:\n" +
            verification.issues.map((i) => `- ${i}`).join("\n") +
            "\nWrite the complete corrected answer to the user's question again. It replaces your last answer, which the user has not seen, so don't mention it or this check. Use tools if you need more data.",
        },
      ],
      hidden: true,
    });
    return true;
  }
}

// Cache reads cost 0.1x, so they count 0.1x towards the daily budget.
const billableInputTokens = (usage: Anthropic.Usage) =>
  usage.input_tokens +
  (usage.cache_creation_input_tokens ?? 0) +
  Math.round((usage.cache_read_input_tokens ?? 0) / 10);

const toolResultBlock = (
  toolUseId: string,
  result: unknown,
  isError: boolean,
): Anthropic.ToolResultBlockParam => ({
  type: "tool_result",
  tool_use_id: toolUseId,
  content: JSON.stringify(result ?? null),
  is_error: isError || undefined,
});
