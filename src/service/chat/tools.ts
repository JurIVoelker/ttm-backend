import Anthropic from "@anthropic-ai/sdk";
import z from "zod";
import { Actor } from "../../lib/permissions";
import { readTools } from "./read-tools";
import { writeTools } from "./write-tools";
import { ChatTool } from "./tool-types";

export const ALL_TOOLS: ChatTool[] = [...readTools, ...writeTools];

export const findTool = (name: string) =>
  ALL_TOOLS.find((t) => t.name === name);

/** Tool set key, frozen per conversation so the tool list never changes mid-chat. */
export type ToolSet = "admin" | "leader";

export const toolSetFor = (actor: Actor): ToolSet =>
  actor.isAdmin ? "admin" : "leader";

export const toolsForSet = (toolSet: ToolSet) =>
  ALL_TOOLS.filter((t) => !t.available || toolSet === "admin");

const toInputSchema = (schema: z.ZodType) => {
  const { $schema: _ignored, ...json } = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  return json as Anthropic.Tool.InputSchema;
};

/** Deterministic tool definitions (stable order → prompt cache hits). */
export const toAnthropicTools = (tools: ChatTool[]): Anthropic.Tool[] =>
  tools.map((t) => ({
    name: t.name,
    description: t.write
      ? `${t.description} WRITE ACTION: the user must confirm it in the UI before it runs.`
      : t.description,
    input_schema: toInputSchema(t.schema),
    // Inputs are validated with the tool's Zod schema before anything runs.
    eager_input_streaming: true,
  }));
