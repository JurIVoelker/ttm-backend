import z from "zod";
import { HTTPException } from "hono/http-exception";
import { prisma } from "../../prisma/prisma";
import {
  assertCanManageMatches,
  assertCanManageTeam,
} from "../../lib/permissions";
import {
  CREATE_MATCH_SCHEMA,
  UPDATE_MATCH_SCHEMA,
} from "../../validation/match-schema";
import { MatchService } from "../match-service";
import { TeamService } from "../team-service";
import { SyncService } from "../sync-service";
import { defineTool, MatchCardData } from "./tool-types";
import { formatClubTime } from "../../lib/time";
import { matchTypeOf } from "../../lib/match";

const matchService = new MatchService();
const teamService = new TeamService();
const syncService = new SyncService();

const getMatchOfTeam = async (matchId: string, teamSlug: string) => {
  const match = await prisma.match.findFirst({
    where: { id: matchId, teamSlug },
    include: { lineup: { select: { fullName: true } } },
  });
  if (!match) {
    throw new HTTPException(404, {
      message: `Match "${matchId}" does not belong to team "${teamSlug}"`,
    });
  }
  return match;
};

const getMatchCard = async (matchId: string): Promise<MatchCardData> => {
  const [card] = await matchService.getMatchCards([matchId]);
  if (!card)
    throw new HTTPException(404, { message: `Match "${matchId}" not found` });
  return card;
};

const getPlayerNames = async (playerIds: string[]) => {
  const players = await prisma.player.findMany({
    where: { id: { in: playerIds } },
  });
  const missing = playerIds.filter((id) => !players.some((p) => p.id === id));
  if (missing.length > 0) {
    throw new HTTPException(404, {
      message: `Players not found: ${missing.join(", ")}`,
    });
  }
  return playerIds.map((id) => players.find((p) => p.id === id)!.fullName);
};

const unique = (ids: string[]) => Array.from(new Set(ids));

/** Usual maximum lineup size; larger lineups are allowed but flagged. */
const USUAL_MAX_LINEUP_SIZE = 6;

export const writeTools = [
  defineTool({
    name: "set_lineup",
    description:
      "Replace the complete lineup of a match with the given players (all previous lineup players are removed). Allowed are the team's members and replacement players registered in a lower-ranked team of the same type. The confirmation card warns about collisions, unusually large lineups and past matches.",
    schema: z.object({
      teamSlug: z.string(),
      matchId: z.string(),
      playerIds: z.array(z.string()).describe("ALL players of the new lineup"),
    }),
    write: true,
    prepare: async ({ teamSlug, matchId, playerIds: rawIds }, { actor }) => {
      assertCanManageMatches(actor, teamSlug);
      const playerIds = unique(rawIds);
      const [match, team] = await Promise.all([
        getMatchOfTeam(matchId, teamSlug),
        teamService.getTeamBySlug(teamSlug),
      ]);
      const violation = await matchService.checkLineup({ team, playerIds });
      if (violation)
        throw new HTTPException(403, { message: violation.message });
      const players = await prisma.player.findMany({
        where: { id: { in: playerIds } },
      });
      const names = playerIds.map(
        (id) => players.find((p) => p.id === id)!.fullName,
      );

      const warnings: string[] = [];
      if (playerIds.length > USUAL_MAX_LINEUP_SIZE) {
        warnings.push(
          `⚠️ ${playerIds.length} Spieler – eine Aufstellung hat normalerweise höchstens ${USUAL_MAX_LINEUP_SIZE}.`,
        );
      }
      if (match.time < new Date()) {
        warnings.push("⚠️ Das Spiel liegt in der Vergangenheit.");
      }
      const [collisions, before, newLineup] = await Promise.all([
        matchService.findLineupCollisions({
          matchId,
          time: match.time,
          playerIds,
        }),
        getMatchCard(matchId),
        matchService.sortLineup(players, team.type),
      ]);
      for (const other of collisions) {
        warnings.push(
          `⚠️ Kollision: ${other.lineup.map((p) => p.fullName).join(", ")} ${other.lineup.length === 1 ? "spielt" : "spielen"} zur selben Zeit bei ${other.team.name} gegen ${other.enemyName} (${formatClubTime(other.time)}).`,
        );
      }
      return {
        title: `Aufstellung ${team.name} gegen ${match.enemyName} (${formatClubTime(match.time)})`,
        details: [
          `Bisher: ${match.lineup.map((p) => p.fullName).join(", ") || "(leer)"}`,
          `Neu (${names.length}): ${names.join(", ") || "(leer)"}`,
          ...warnings,
        ],
        compare: {
          kind: "match",
          before,
          after: {
            ...before,
            lineup: newLineup.map((p) => ({ id: p.id, fullName: p.fullName })),
          },
        },
      };
    },
    run: async ({ matchId, playerIds }) => {
      const match = await matchService.setLineup({ matchId, playerIds });
      return {
        message: "Lineup set",
        lineup: match.lineup.map((p) => p.fullName),
      };
    },
  }),

  defineTool({
    name: "create_match",
    description: "Create a new match for a team. Time must be in the future.",
    schema: CREATE_MATCH_SCHEMA.extend({ teamSlug: z.string() }),
    write: true,
    prepare: async (
      { teamSlug, time, enemyName, isHomeGame, type, location },
      { actor },
    ) => {
      assertCanManageMatches(actor, teamSlug);
      const team = await teamService.getTeamBySlug(teamSlug);
      await matchService.assertNoDuplicateMatch({
        teamSlug,
        time: new Date(time),
      });
      return {
        title: `Neues Spiel ${team.name} gegen ${enemyName}`,
        details: [
          `Zeit: ${formatClubTime(new Date(time))}`,
          `${isHomeGame ? "Heimspiel" : "Auswärtsspiel"}, ${type === "CUP" ? "Pokal" : "Punktspiel"}`,
          `Ort: ${location ? `${location.hallName}, ${location.streetAddress}, ${location.city}` : "(keiner)"}`,
        ],
        compare: {
          kind: "match",
          before: null,
          after: {
            id: "new",
            teamSlug: team.slug,
            teamName: team.name,
            enemyName,
            time: new Date(time).toISOString(),
            isHomeGame,
            type: type ?? "REGULAR",
            location: location ?? null,
            lineup: [],
            availability: null,
          },
        },
      };
    },
    run: async ({ teamSlug, ...data }) => {
      const match = await matchService.create({ data, teamSlug });
      return { message: "Match created", matchId: match.id };
    },
  }),

  defineTool({
    name: "update_match",
    description:
      "Update time, home/away, type and location of a match. All fields are replaced; omitting location removes it.",
    schema: UPDATE_MATCH_SCHEMA.extend({
      teamSlug: z.string(),
      matchId: z.string(),
    }),
    write: true,
    prepare: async (
      { teamSlug, matchId, time, isHomeGame, type, location },
      { actor },
    ) => {
      assertCanManageMatches(actor, teamSlug);
      const match = await getMatchOfTeam(matchId, teamSlug);
      await matchService.assertNoDuplicateMatch({
        teamSlug,
        time: new Date(time),
        excludeMatchId: matchId,
      });
      const before = await getMatchCard(matchId);
      return {
        title: `Spiel gegen ${match.enemyName} bearbeiten`,
        details: [
          `Zeit: ${formatClubTime(match.time)} → ${formatClubTime(new Date(time))}`,
          `${match.isHomeGame ? "Heim" : "Auswärts"} → ${isHomeGame ? "Heim" : "Auswärts"}`,
          `Art: ${match.type === "CUP" ? "Pokal" : "Punktspiel"} → ${type === "CUP" ? "Pokal" : "Punktspiel"}`,
          `Ort: ${location ? `${location.hallName}, ${location.streetAddress}, ${location.city}` : "(entfernt)"}`,
        ],
        compare: {
          kind: "match",
          before,
          after: {
            ...before,
            time: new Date(time).toISOString(),
            isHomeGame,
            type,
            location: location ?? null,
          },
        },
      };
    },
    run: async ({ teamSlug: _teamSlug, matchId, ...data }) => {
      await matchService.update({ data, matchId });
      return { message: "Match updated" };
    },
  }),

  defineTool({
    name: "delete_match",
    description: "Delete a match including its lineup and votes.",
    schema: z.object({ teamSlug: z.string(), matchId: z.string() }),
    write: true,
    prepare: async ({ teamSlug, matchId }, { actor }) => {
      assertCanManageMatches(actor, teamSlug);
      const match = await getMatchOfTeam(matchId, teamSlug);
      return {
        title: `Spiel gegen ${match.enemyName} löschen`,
        details: [
          `Zeit: ${formatClubTime(match.time)}`,
          "Aufstellung und Verfügbarkeiten werden ebenfalls gelöscht.",
        ],
        compare: {
          kind: "match",
          before: await getMatchCard(matchId),
          after: null,
        },
      };
    },
    run: async ({ matchId }) => {
      await matchService.delete(matchId);
      return { message: "Match deleted" };
    },
  }),

  defineTool({
    name: "sync_team_matches",
    description:
      "Add all upcoming matches of the given teams from the club's match data source (the auto sync, tt-api) that are not in the app yet. Like the auto sync, it only uses Vorrunde matches unless the Rückrunde sync setting is on. Existing matches are not changed. Check list_sync_matches first.",
    schema: z.object({
      teamSlugs: z.array(z.string()).min(1),
    }),
    write: true,
    prepare: async ({ teamSlugs }, { actor }) => {
      teamSlugs.forEach((teamSlug) => assertCanManageTeam(actor, teamSlug));
      const teams = await Promise.all(
        teamSlugs.map((teamSlug) => teamService.getTeamBySlug(teamSlug)),
      );
      const missing = await syncService.getMissingMatchesForTeams(teamSlugs);
      if (missing.length === 0) {
        throw new HTTPException(400, {
          message: `No new matches to sync for ${teams.map((t) => t.name).join(", ")}`,
        });
      }
      return {
        title: `${missing.length} Spiele aus dem Sync übernehmen (${teams.map((t) => t.name).join(", ")})`,
        details: missing.map(
          ({ match, team, enemyName }) =>
            `${team.name} gegen ${enemyName}: ${formatClubTime(new Date(match.datetime))}, ${match.isHomeGame ? "Heim" : "Auswärts"}${matchTypeOf(match) === "CUP" ? ", Pokal" : ""}`,
        ),
      };
    },
    run: async ({ teamSlugs }) => {
      const missing = await syncService.getMissingMatchesForTeams(teamSlugs);
      const ids = missing.map(({ match }) => match.id);
      await syncService.manualSync(ids);
      const created = await prisma.match.count({ where: { id: { in: ids } } });
      return { message: "Matches synced", created, matchIds: ids };
    },
  }),

  defineTool({
    name: "set_team_members",
    description:
      "Replace the complete member list of a team (all members not listed are removed from the team). Members need a position in the team's type, in this team or a lower-ranked one; players registered in a higher-ranked team are rejected. Removed members are also taken out of the team's upcoming lineups they are no longer allowed in.",
    schema: z.object({
      teamSlug: z.string(),
      playerIds: z
        .array(z.string())
        .describe("ALL members of the team after the change"),
    }),
    write: true,
    prepare: async ({ teamSlug, playerIds: rawIds }, { actor }) => {
      assertCanManageTeam(actor, teamSlug);
      const playerIds = unique(rawIds);
      const team = await prisma.team.findUnique({
        where: { slug: teamSlug },
        include: { members: { select: { id: true, fullName: true } } },
      });
      if (!team)
        throw new HTTPException(404, {
          message: `Team "${teamSlug}" not found`,
        });
      const [names] = await Promise.all([
        getPlayerNames(playerIds),
        teamService.assertMembersEligible(teamSlug, playerIds),
      ]);

      const warnings: string[] = [];
      if (playerIds.length === 0 && team.members.length > 0) {
        warnings.push("⚠️ Alle Mitglieder werden aus der Mannschaft entfernt.");
      }
      const leavingLineups = await matchService.findInvalidFutureLineupPlayers(
        teamSlug,
        playerIds,
      );
      for (const { match, player } of leavingLineups) {
        warnings.push(
          `⚠️ ${player.fullName} wird aus der Aufstellung gegen ${match.enemyName} (${formatClubTime(match.time)}) entfernt.`,
        );
      }

      const removed = team.members
        .filter((m) => !playerIds.includes(m.id))
        .map((m) => m.fullName);
      const added = names.filter(
        (n) => !team.members.some((m) => m.fullName === n),
      );
      return {
        title: `Mitglieder von ${team.name} festlegen (${names.length} Spieler)`,
        details: [
          `Hinzugefügt: ${added.join(", ") || "(keine)"}`,
          `Entfernt: ${removed.join(", ") || "(keine)"}`,
          ...warnings,
        ],
        compare: {
          kind: "players",
          before: team.members,
          after: playerIds.map((id, i) => ({ id, fullName: names[i] })),
        },
      };
    },
    run: async ({ teamSlug, playerIds }) => {
      const { memberCount, removedFromLineups } = await teamService.setMembers(
        teamSlug,
        playerIds,
      );
      return {
        message: "Team members set",
        count: memberCount,
        removedFromLineups: removedFromLineups.map(({ match, player }) => ({
          matchId: match.id,
          player: player.fullName,
        })),
      };
    },
  }),
];
