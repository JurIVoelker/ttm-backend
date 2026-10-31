import { ToolPreview } from "./tool-types";

/** Server-sent events of a chat turn, in the order they can occur. */
export type ChatEvent =
  | { type: "conversation"; conversationId: string; title: string }
  | { type: "text"; delta: string }
  | { type: "tool"; toolName: string; status: "done" | "failed" }
  | {
      type: "confirm";
      actionId: string;
      toolName: string;
      preview: ToolPreview;
    }
  | {
      type: "action_result";
      actionId: string;
      status: "DONE" | "FAILED" | "REJECTED";
      result: unknown;
    }
  | { type: "verifying" }
  // The previous answer text had issues; the client should discard it, a corrected one follows
  | { type: "revision"; issues: string[] }
  | { type: "done"; awaitingConfirmation: boolean }
  | { type: "error"; message: string };

export type Emit = (event: ChatEvent) => Promise<void>;
