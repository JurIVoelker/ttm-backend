import { HTTPException } from "hono/http-exception";
import z from "zod";
import logger from "../../lib/logger";
import { Actor } from "../../lib/permissions";
import { findTool } from "./tools";
import { ChatTool, ToolPreview } from "./tool-types";

export type ToolOutcome =
  | { kind: "result"; result: unknown; isError: boolean }
  | { kind: "confirm"; preview: ToolPreview };

const errorMessage = (err: unknown, toolName: string) => {
  if (err instanceof HTTPException) return err.message;
  logger.error({ err, toolName }, "Chat tool failed");
  return "Internal error while running the tool";
};

const parseInput = async (tool: ChatTool, input: unknown) => {
  const parsed = await tool.schema.safeParseAsync(input);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: `Invalid input: ${z.prettifyError(parsed.error)}`,
    };
  }
  return { ok: true as const, data: parsed.data };
};

const getUsableTool = (name: string, actor: Actor) => {
  const tool = findTool(name);
  if (!tool) return null;
  // Tools hidden from this actor are treated as non-existent, even if the model
  // (or a stale tool list from before a role change) calls them.
  if (tool.available && !tool.available(actor)) return null;
  return tool;
};

/**
 * First step for every tool_use: read tools run right away, write tools are
 * validated (permissions + input + current DB state) and turned into a
 * confirmation request. Nothing is written here.
 */
export const startToolCall = async (
  name: string,
  input: unknown,
  actor: Actor,
): Promise<ToolOutcome> => {
  const tool = getUsableTool(name, actor);
  if (!tool)
    return {
      kind: "result",
      result: { error: `Unknown tool "${name}"` },
      isError: true,
    };

  const parsed = await parseInput(tool, input);
  if (!parsed.ok)
    return { kind: "result", result: { error: parsed.error }, isError: true };

  try {
    if (tool.write) {
      const preview = await tool.prepare!(parsed.data, { actor });
      return { kind: "confirm", preview };
    }
    const result = await tool.run(parsed.data, { actor });
    return { kind: "result", result, isError: false };
  } catch (err) {
    return {
      kind: "result",
      result: { error: errorMessage(err, name) },
      isError: true,
    };
  }
};

/**
 * Runs a confirmed write action. Permissions and input are checked again
 * against the actor's *current* permissions and DB state — the confirmation
 * may come minutes after the proposal.
 */
export const executeConfirmedToolCall = async (
  name: string,
  input: unknown,
  actor: Actor,
) => {
  const tool = getUsableTool(name, actor);
  if (!tool || !tool.write)
    return { result: { error: `Unknown write tool "${name}"` }, isError: true };

  const parsed = await parseInput(tool, input);
  if (!parsed.ok) return { result: { error: parsed.error }, isError: true };

  try {
    await tool.prepare!(parsed.data, { actor });
    const result = await tool.run(parsed.data, { actor });
    logger.info(
      { tool: name, by: actor.email, input: parsed.data },
      "Chat write action executed",
    );
    return { result, isError: false };
  } catch (err) {
    return { result: { error: errorMessage(err, name) }, isError: true };
  }
};
