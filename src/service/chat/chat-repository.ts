import Anthropic from "@anthropic-ai/sdk";
import { HTTPException } from "hono/http-exception";
import { prisma } from "../../prisma/prisma";
import { ChatRole, ChatToolCallStatus, Prisma } from "../../prisma/generated";

const json = (value: unknown) => value as Prisma.InputJsonValue;

export class ChatRepository {
  public async createConversation(data: {
    userEmail: string;
    title: string;
    toolSet: string;
    systemPrompt: string;
    systemContext: string;
  }) {
    return prisma.chatConversation.create({ data });
  }

  /** Only the owner may access a conversation; others get a 404. */
  public async getConversation(id: string, userEmail: string) {
    const conversation = await prisma.chatConversation.findFirst({
      where: { id, userEmail },
    });
    if (!conversation)
      throw new HTTPException(404, { message: "Unterhaltung nicht gefunden" });
    return conversation;
  }

  public async listConversations(userEmail: string) {
    return prisma.chatConversation.findMany({
      where: { userEmail },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
  }

  public async deleteConversation(id: string, userEmail: string) {
    await this.getConversation(id, userEmail);
    await prisma.chatConversation.delete({ where: { id } });
  }

  public async getMessages(conversationId: string) {
    return prisma.chatMessage.findMany({
      where: { conversationId },
      orderBy: { seq: "asc" },
    });
  }

  /** History exactly as sent before — append-only, content blocks unmodified. */
  public async getHistory(
    conversationId: string,
  ): Promise<Anthropic.MessageParam[]> {
    const messages = await this.getMessages(conversationId);
    return messages.map(
      (m) =>
        ({
          role:
            m.role === ChatRole.USER
              ? "user"
              : m.role === ChatRole.ASSISTANT
                ? "assistant"
                : "system",
          content: m.content,
        }) as unknown as Anthropic.MessageParam,
    );
  }

  public async addMessage(data: {
    conversationId: string;
    role: ChatRole;
    content: unknown;
    text?: string;
    hidden?: boolean;
    inputTokens?: number;
    outputTokens?: number;
  }) {
    const [message] = await prisma.$transaction([
      prisma.chatMessage.create({
        data: { ...data, content: json(data.content) },
      }),
      prisma.chatConversation.update({
        where: { id: data.conversationId },
        data: { updatedAt: new Date() },
      }),
    ]);
    return message;
  }

  public async hideMessage(id: string) {
    await prisma.chatMessage.update({ where: { id }, data: { hidden: true } });
  }

  public async addTokens(id: string, input: number, output: number) {
    await prisma.chatMessage.update({
      where: { id },
      data: {
        inputTokens: { increment: input },
        outputTokens: { increment: output },
      },
    });
  }

  public async createToolCall(data: {
    conversationId: string;
    messageId: string;
    toolUseId: string;
    toolName: string;
    input: unknown;
    isWrite: boolean;
    status: ChatToolCallStatus;
    preview?: unknown;
    result?: unknown;
    isError?: boolean;
  }) {
    return prisma.chatToolCall.create({
      data: {
        ...data,
        input: json(data.input),
        preview: data.preview === undefined ? undefined : json(data.preview),
        result: data.result === undefined ? undefined : json(data.result),
      },
    });
  }

  public async getToolCall(id: string, conversationId: string) {
    const call = await prisma.chatToolCall.findFirst({
      where: { id, conversationId },
    });
    if (!call)
      throw new HTTPException(404, { message: "Aktion nicht gefunden" });
    return call;
  }

  /**
   * Atomically moves a PENDING call to its next status, so a double click
   * (or two tabs) can never execute the same action twice.
   */
  public async claimPending(id: string, status: ChatToolCallStatus) {
    const { count } = await prisma.chatToolCall.updateMany({
      where: { id, status: ChatToolCallStatus.PENDING },
      data: { status },
    });
    return count === 1;
  }

  public async finishToolCall(
    id: string,
    data: { status: ChatToolCallStatus; result: unknown; isError: boolean },
  ) {
    await prisma.chatToolCall.update({
      where: { id },
      data: { ...data, result: json(data.result) },
    });
  }

  public async getToolCallsOfMessage(messageId: string) {
    return prisma.chatToolCall.findMany({
      where: { messageId },
      orderBy: { createdAt: "asc" },
    });
  }

  public async getPendingToolCalls(conversationId: string) {
    return prisma.chatToolCall.findMany({
      where: { conversationId, status: ChatToolCallStatus.PENDING },
      orderBy: { createdAt: "asc" },
    });
  }

  public async getToolCalls(conversationId: string) {
    return prisma.chatToolCall.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
    });
  }

  /** Tokens used by this user since local midnight, across all conversations. */
  public async tokensUsedToday(userEmail: string) {
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    const result = await prisma.chatMessage.aggregate({
      where: { createdAt: { gte: since }, conversation: { userEmail } },
      _sum: { inputTokens: true, outputTokens: true },
    });
    return (result._sum.inputTokens ?? 0) + (result._sum.outputTokens ?? 0);
  }
}
