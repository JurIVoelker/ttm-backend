import z from "zod";
import { Actor } from "../../lib/permissions";
import type { MatchService } from "../match-service";

export type ToolContext = {
  actor: Actor;
};

export type ChatTool<S extends z.ZodType = z.ZodType> = {
  name: string;
  description: string;
  schema: S;
  /** Write tools are never executed without explicit user confirmation. */
  write: boolean;
  /** Hidden from the model's tool list unless the actor passes this check. */
  available?: (actor: Actor) => boolean;
  /**
   * For write tools: validate permissions + input against the current DB state
   * and return a human-readable preview for the confirmation card. Throws if
   * the action is not allowed. Called both when proposing and before executing.
   */
  prepare?: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolPreview>;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
};

type MatchCard = Awaited<ReturnType<MatchService["getMatchCards"]>>[number];

/** Same shape as the chat's match cards; availability is null for matches that don't exist yet. */
export type MatchCardData = Omit<MatchCard, "availability"> & {
  availability: MatchCard["availability"] | null;
};

export type PlayerRef = { id: string; fullName: string };

/** State before/after a write action, rendered side by side in the confirmation card. */
export type PreviewCompare =
  | { kind: "match"; before: MatchCardData | null; after: MatchCardData | null }
  | { kind: "players"; before: PlayerRef[]; after: PlayerRef[] };

export type ToolPreview = {
  title: string;
  details: string[];
  compare?: PreviewCompare;
};

export const defineTool = <S extends z.ZodType>(tool: ChatTool<S>) =>
  tool as unknown as ChatTool;

export const adminOnly = (actor: Actor) => actor.isAdmin;
