import Anthropic from "@anthropic-ai/sdk";
import { CHAT_MODEL } from "../../config";
import logger from "../../lib/logger";
import { VERIFIER_PROMPT } from "./prompts";

export type VerificationResult = {
  ok: boolean;
  issues: string[];
  usage: { input: number; output: number };
};

const VERIFICATION_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    issues: {
      type: "array",
      items: { type: "string" },
      description: "Concrete problems, each naming the missing or wrong item",
    },
  },
  required: ["ok", "issues"],
  additionalProperties: false,
};

/**
 * Second pass that checks the final answer against the raw tool data of the
 * turn — catches missing players/teams and wrong numbers before the user
 * relies on the answer. Fails open: if the check itself errors, the answer
 * is kept as is.
 */
export const verifyAnswer = async ({
  client,
  question,
  context,
  toolData,
  answer,
}: {
  client: Anthropic;
  question: string;
  // What the assistant knew besides the tool data (current user, date/time)
  context: string;
  toolData: { tool: string; input: unknown; result: unknown }[];
  answer: string;
}): Promise<VerificationResult | null> => {
  try {
    const response = await client.messages.create({
      model: CHAT_MODEL,
      max_tokens: 8000,
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: VERIFICATION_SCHEMA },
      },
      system: VERIFIER_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: `<question>\n${question}\n</question>` },
            { type: "text", text: `<context>\n${context}\n</context>` },
            {
              type: "text",
              text: `<tool_data>\n${JSON.stringify(toolData)}\n</tool_data>`,
            },
            { type: "text", text: `<answer>\n${answer}\n</answer>` },
          ],
        },
      ],
    });

    if (response.stop_reason !== "end_turn") {
      logger.warn(
        { stopReason: response.stop_reason },
        "Chat verification did not finish",
      );
      return null;
    }

    const text = response.content.find(
      (b): b is Anthropic.TextBlock => b.type === "text",
    )?.text;
    if (!text) return null;
    const parsed = JSON.parse(text) as { ok: boolean; issues: string[] };

    return {
      ok: parsed.ok && parsed.issues.length === 0,
      issues: parsed.issues,
      usage: {
        input: response.usage.input_tokens,
        output: response.usage.output_tokens,
      },
    };
  } catch (err) {
    if (err instanceof Anthropic.APIError) {
      logger.error(
        { status: err.status, message: err.message },
        "Chat verification request failed",
      );
    } else {
      logger.error({ err }, "Chat verification failed");
    }
    return null;
  }
};
