import z from "zod";
import { prisma } from "../prisma/prisma";
import {
  CREATE_MATCH_SCHEMA,
  UPDATE_MATCH_SCHEMA,
} from "../validation/match-schema";
import { HTTPException } from "hono/http-exception";
import { toClubIso } from "../lib/time";
import logger from "../lib/logger";
import {
  Availability,
  Player,
  PlayerPosition,
  TeamType,
} from "../prisma/generated";

/** A match occupies its players from its start time for this long. */
export const MATCH_DURATION_HOURS = 4;
const MATCH_DURATION_MS = MATCH_DURATION_HOURS * 60 * 60 * 1000;

/**
 * Two matches of the same team starting less than this apart are the same fixture
 * entered twice (e.g. manually and by the sync).
 */
export const DUPLICATE_MATCH_WINDOW_HOURS = 1;
const DUPLICATE_MATCH_WINDOW_MS = DUPLICATE_MATCH_WINDOW_HOURS * 60 * 60 * 1000;

export type LineupViolation = {
  message: string;
  reason:
    | "PLAYER_NOT_FOUND"
    | "PLAYER_NOT_OF_TEAM_TYPE"
    | "PLAYER_FROM_HIGHER_TEAM"
    | "PLAYER_NOT_MEMBER";
  player: { id: string; fullName: string | null };
  playerTeamIndex: number | null;
  matchTeamIndex: number;
};

export class MatchService {
  // Lineups are always ordered top-down: first by teamIndex, then by position,
  // based on the players' positions within the given team type.
  public async sortLineup<T extends Player>(lineup: T[], teamType: TeamType) {
    const playerPositions = await prisma.playerPosition.findMany({
      where: {
        teamType,
        playerId: { in: lineup.map((player) => player.id) },
      },
    });

    const priority = (position: PlayerPosition | undefined) =>
      (position?.teamIndex || 0) * 1000 + (position?.position || 0);

    return [...lineup].sort((a, b) => {
      const posA = playerPositions.find((pp) => pp.playerId === a.id);
      const posB = playerPositions.find((pp) => pp.playerId === b.id);
      return priority(posA) - priority(posB);
    });
  }
  public async getMatchesByTeamSlug(teamSlug: string) {
    const targetTeam = await prisma.team.findUnique({
      where: { slug: teamSlug },
    });

    if (!targetTeam)
      throw new HTTPException(404, {
        message: "Team not found",
        cause: `Team with slug "${teamSlug}" does not exist`,
      });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const matches = await prisma.match.findMany({
      where: {
        team: {
          slug: teamSlug,
        },
        time: {
          gte: today,
        },
      },
      include: {
        location: true,
        matchAvailabilityVotes: {
          where: {
            player: { teams: { some: { slug: teamSlug } } },
          },
        },
        lineup: true,
      },
      orderBy: {
        time: "asc",
      },
    });

    const matchesWithSortedLineup = await Promise.all(
      matches.map(async (match) => ({
        ...match,
        lineup: await this.sortLineup(match.lineup, targetTeam.type),
      })),
    );

    return matchesWithSortedLineup;
  }

  public async getMatchById(matchId: string, teamSlug: string) {
    const match = await prisma.match.findUnique({
      where: {
        id: matchId,
      },
      include: {
        location: true,
        matchAvailabilityVotes: {
          where: {
            player: { teams: { some: { slug: teamSlug } } },
          },
        },
        lineup: true,
        team: true,
      },
    });

    if (!match) return match;

    return {
      ...match,
      team: undefined,
      lineup: await this.sortLineup(match.lineup, match.team.type),
    };
  }

  public async create({
    data,
    teamSlug,
  }: {
    data: z.infer<typeof CREATE_MATCH_SCHEMA>;
    teamSlug: string;
  }) {
    const team = await prisma.team.findUnique({ where: { slug: teamSlug } });
    if (!team)
      throw new HTTPException(404, {
        message: "Team not found",
        cause: `Team with slug "${teamSlug}" does not exist`,
      });
    const { enemyName, isHomeGame, time, type, location } = data;
    await this.assertNoDuplicateMatch({ teamSlug, time: new Date(time) });

    const match = await prisma.match.create({
      data: {
        time: new Date(time),
        enemyName,
        isHomeGame,
        type,
        location: !location
          ? undefined
          : {
              create: {
                city: location.city,
                hallName: location.hallName,
                streetAddress: location.streetAddress,
              },
            },
        team: {
          connect: { slug: teamSlug },
        },
      },
      include: {
        location: true,
      },
    });

    return match;
  }

  public async exists(matchId: string) {
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    return Boolean(match);
  }

  public async isMatchOfTeam(matchId: string, teamSlug: string) {
    const match = await prisma.match.findFirst({
      where: {
        id: matchId,
        team: {
          slug: teamSlug,
        },
      },
    });

    return Boolean(match);
  }

  public async update({
    data,
    matchId,
  }: {
    data: z.infer<typeof UPDATE_MATCH_SCHEMA>;
    matchId: string;
  }) {
    const existing = await prisma.match.findUnique({ where: { id: matchId } });
    if (existing) {
      await this.assertNoDuplicateMatch({
        teamSlug: existing.teamSlug,
        time: new Date(data.time),
        excludeMatchId: matchId,
      });
    }

    const txResult = await prisma.$transaction(async (tx) => {
      const existingLocation = await tx.location.findFirst({
        where: {
          matchId: matchId,
        },
      });

      if (existingLocation && data.location) {
        await tx.location.update({
          where: { id: existingLocation.id },
          data: {
            city: data.location.city,
            hallName: data.location.hallName,
            streetAddress: data.location.streetAddress,
          },
        });
      } else if (!existingLocation && data.location) {
        await tx.location.create({
          data: {
            city: data.location.city,
            hallName: data.location.hallName,
            streetAddress: data.location.streetAddress,
            matchId,
          },
        });
      } else if (existingLocation && !data.location) {
        await tx.location.delete({ where: { id: existingLocation.id } });
      }

      const match = await tx.match.update({
        where: { id: matchId },
        data: {
          time: new Date(data.time),
          isHomeGame: data.isHomeGame,
          type: data.type,
        },
        include: { location: true },
      });

      return match;
    });

    return txResult;
  }

  public async delete(matchId: string) {
    await prisma.match.delete({ where: { id: matchId } });
  }

  public async matchBelongsToTeamAndPlayer({
    matchId,
    teamSlug,
    playerId,
  }: {
    matchId: string;
    teamSlug: string;
    playerId: string;
  }) {
    const match = await prisma.match.findUnique({
      where: {
        id: matchId,
        team: {
          slug: teamSlug,
          members: {
            some: {
              id: playerId,
            },
          },
        },
      },
    });

    return Boolean(match);
  }

  public async matchBelogsToTeam({
    matchId,
    teamSlug,
  }: {
    matchId: string;
    teamSlug: string;
  }) {
    const match = await prisma.match.findUnique({
      where: {
        id: matchId,
        team: {
          slug: teamSlug,
        },
      },
    });

    return Boolean(match);
  }
  public async playerBelogsToType({
    matchId,
    teamSlug,
    playerId,
  }: {
    matchId: string;
    teamSlug: string;
    playerId: string;
  }) {
    const match = await prisma.match.findUnique({
      where: {
        id: matchId,
        team: {
          slug: teamSlug,
          members: {
            some: {
              id: playerId,
            },
          },
        },
      },
    });

    return Boolean(match);
  }

  public async vote({
    availability,
    matchId,
    teamSlug,
    playerId,
  }: {
    availability: Availability;
    matchId: string;
    teamSlug: string;
    playerId: string;
  }) {
    const vote = await prisma.matchAvailabilityVote.upsert({
      where: {
        matchId_playerId: {
          matchId,
          playerId,
        },
        match: {
          team: {
            slug: teamSlug,
          },
        },
      },
      create: {
        availability,
        matchId,
        playerId,
      },
      update: {
        availability,
      },
    });
    return vote;
  }

  public async setLineup({
    matchId,
    playerIds,
  }: {
    matchId: string;
    playerIds: string[];
  }) {
    playerIds = Array.from(new Set(playerIds));
    const txResult = await prisma.$transaction(async (tx) => {
      // Remove all existing players from the lineup
      await tx.match.update({
        where: { id: matchId },
        data: {
          lineup: {
            set: [],
          },
        },
      });

      const players = await tx.player.findMany({
        where: {
          id: { in: playerIds },
        },
      });

      const match = await tx.match.update({
        where: { id: matchId },
        data: {
          lineup: {
            connect: players,
          },
        },
        include: {
          lineup: true,
          location: true,
          matchAvailabilityVotes: true,
        },
      });

      return match;
    });
    return txResult;
  }

  /** Another match of the team that starts within DUPLICATE_MATCH_WINDOW_HOURS. */
  public async findDuplicateMatch({
    teamSlug,
    time,
    excludeMatchId,
  }: {
    teamSlug: string;
    time: Date;
    excludeMatchId?: string;
  }) {
    const windowMs = DUPLICATE_MATCH_WINDOW_MS;
    return await prisma.match.findFirst({
      where: {
        teamSlug,
        id: excludeMatchId ? { not: excludeMatchId } : undefined,
        time: {
          gt: new Date(time.getTime() - windowMs),
          lt: new Date(time.getTime() + windowMs),
        },
      },
    });
  }

  public async assertNoDuplicateMatch(params: {
    teamSlug: string;
    time: Date;
    excludeMatchId?: string;
  }) {
    const duplicate = await this.findDuplicateMatch(params);
    if (duplicate) {
      throw new HTTPException(409, {
        message: `The team already has a match at ${toClubIso(duplicate.time)} (against ${duplicate.enemyName})`,
      });
    }
  }

  /**
   * Other matches overlapping in time (MATCH_DURATION_HOURS) whose lineup already
   * contains one of the given players.
   */
  public async findLineupCollisions({
    matchId,
    time,
    playerIds,
  }: {
    matchId: string;
    time: Date;
    playerIds: string[];
  }) {
    const durationMs = MATCH_DURATION_MS;
    return await prisma.match.findMany({
      where: {
        id: { not: matchId },
        time: {
          gt: new Date(time.getTime() - durationMs),
          lt: new Date(time.getTime() + durationMs),
        },
        lineup: { some: { id: { in: playerIds } } },
      },
      include: {
        team: { select: { name: true } },
        lineup: {
          where: { id: { in: playerIds } },
          select: { id: true, fullName: true },
        },
      },
      orderBy: { time: "asc" },
    });
  }

  /**
   * For each of the team's matches from today on: the players who are in the lineup
   * of another match overlapping in time (MATCH_DURATION_HOURS). Covers all players,
   * not only those in the match's own lineup, so that leaders can be warned before
   * they select someone.
   */
  public async getOccupiedPlayers(teamSlug: string) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const teamMatches = await prisma.match.findMany({
      where: { teamSlug, time: { gte: today } },
      select: { id: true, time: true },
      orderBy: { time: "asc" },
    });
    if (teamMatches.length === 0) return [];

    const firstTime = teamMatches[0].time.getTime();
    const lastTime = teamMatches[teamMatches.length - 1].time.getTime();
    const matchesWithLineup = await prisma.match.findMany({
      where: {
        time: {
          gt: new Date(firstTime - MATCH_DURATION_MS),
          lt: new Date(lastTime + MATCH_DURATION_MS),
        },
        lineup: { some: {} },
      },
      select: {
        id: true,
        time: true,
        enemyName: true,
        team: { select: { name: true } },
        lineup: { select: { id: true } },
      },
      orderBy: { time: "asc" },
    });

    return teamMatches.flatMap((match) =>
      matchesWithLineup
        .filter(
          (other) =>
            other.id !== match.id &&
            Math.abs(other.time.getTime() - match.time.getTime()) <
              MATCH_DURATION_MS,
        )
        .flatMap((other) =>
          other.lineup.map((player) => ({
            matchId: match.id,
            playerId: player.id,
            otherMatch: {
              id: other.id,
              teamName: other.team.name,
              enemyName: other.enemyName,
              time: other.time,
            },
          })),
        ),
    );
  }

  /**
   * Lineup players of the team's upcoming matches who are not (or, with `memberIds`,
   * would no longer be) allowed in them, e.g. after leaving the team.
   */
  public async findInvalidFutureLineupPlayers(
    teamSlug: string,
    memberIds?: string[],
  ) {
    const team = await prisma.team.findUnique({ where: { slug: teamSlug } });
    if (!team) return [];
    const matches = await prisma.match.findMany({
      where: { teamSlug, time: { gte: new Date() } },
      include: { lineup: { select: { id: true, fullName: true } } },
      orderBy: { time: "asc" },
    });

    const violations = await this.findLineupViolations({
      team,
      playerIds: matches.flatMap((m) => m.lineup.map((p) => p.id)),
      memberIds,
    });
    return matches.flatMap((match) =>
      match.lineup.flatMap((player) => {
        const violation = violations.get(player.id);
        return violation ? [{ match, player, reason: violation.reason }] : [];
      }),
    );
  }

  /** Removes players from the team's upcoming lineups they are no longer allowed in. */
  public async removeInvalidFutureLineupPlayers(teamSlug: string) {
    const invalid = await this.findInvalidFutureLineupPlayers(teamSlug);
    const byMatch = new Map<string, { id: string }[]>();
    for (const { match, player } of invalid) {
      byMatch.set(match.id, [
        ...(byMatch.get(match.id) ?? []),
        { id: player.id },
      ]);
    }
    await prisma.$transaction(
      Array.from(byMatch, ([matchId, players]) =>
        prisma.match.update({
          where: { id: matchId },
          data: { lineup: { disconnect: players } },
        }),
      ),
    );
    for (const { match, player, reason } of invalid) {
      logger.info(
        { matchId: match.id, teamSlug, playerId: player.id, reason },
        "Removed player from upcoming lineup they are no longer allowed in",
      );
    }
    return invalid;
  }

  /**
   * Players may only play in teams of their own type, and only in their own
   * team or a higher-ranked one: substitutes come from lower-ranked teams
   * (teamIndex >= the match team's index), never the other way.
   * Returns the first violation, or null if the lineup is allowed.
   */
  public async checkLineup(params: {
    team: { slug: string; type: TeamType; groupIndex: number };
    playerIds: string[];
    /** Check against this member list instead of the current one (previews). */
    memberIds?: string[];
  }): Promise<LineupViolation | null> {
    const violations = await this.findLineupViolations(params);
    return violations.values().next().value ?? null;
  }

  /** The violation of each disallowed player (see `checkLineup`), in input order. */
  private async findLineupViolations({
    team,
    playerIds,
    memberIds,
  }: {
    team: { slug: string; type: TeamType; groupIndex: number };
    playerIds: string[];
    memberIds?: string[];
  }) {
    const ids = Array.from(new Set(playerIds));
    const [players, positions] = await Promise.all([
      prisma.player.findMany({
        where: { id: { in: ids } },
        include: {
          teams: { where: { slug: team.slug }, select: { slug: true } },
        },
      }),
      prisma.playerPosition.findMany({
        where: { playerId: { in: ids }, teamType: team.type },
      }),
    ]);

    const violations = new Map<string, LineupViolation>();
    for (const playerId of ids) {
      const player = players.find((p) => p.id === playerId);
      const position = player
        ? (positions.find((p) => p.playerId === playerId) ?? null)
        : null;

      // Same rule as the lineup page: members of the team, or replacement players
      // registered in a lower-ranked team of the same type (playing up).
      const isMember = memberIds
        ? memberIds.includes(playerId)
        : (player?.teams.length ?? 0) > 0;
      const playsUp = position !== null && position.teamIndex > team.groupIndex;
      const fromHigherTeam =
        position !== null && position.teamIndex < team.groupIndex;
      if (player && position && !fromHigherTeam && (isMember || playsUp))
        continue;

      const reason = !player
        ? "PLAYER_NOT_FOUND"
        : !position
          ? "PLAYER_NOT_OF_TEAM_TYPE"
          : fromHigherTeam
            ? "PLAYER_FROM_HIGHER_TEAM"
            : "PLAYER_NOT_MEMBER";

      const message = !player
        ? `Player with ID ${playerId} does not exist`
        : !position
          ? `${player.fullName} has no position in team type ${team.type} and is not permitted in this lineup`
          : fromHigherTeam
            ? `${player.fullName} plays in the higher-ranked team ${position.teamIndex} and is not permitted to play down in team ${team.groupIndex}`
            : `${player.fullName} is registered in this team but not a member of it; add them to the team first`;

      violations.set(playerId, {
        message,
        reason,
        player: { id: playerId, fullName: player?.fullName ?? null },
        playerTeamIndex: position?.teamIndex ?? null,
        matchTeamIndex: team.groupIndex,
      });
    }
    return violations;
  }

  /**
   * A collision is a player who is in the lineups of two matches that overlap
   * in time. A match lasts MATCH_DURATION_HOURS from its start, so two matches
   * overlap when their start times are less than that apart. Returns one entry
   * per colliding pair of matches with the affected players.
   */
  public async findCollisions({
    from,
    to,
    teamSlug,
  }: {
    from: Date;
    to: Date;
    teamSlug?: string;
  }) {
    const durationMs = MATCH_DURATION_MS;
    const matches = await prisma.match.findMany({
      // Also matches that started before `from` and are still running then
      where: { time: { gte: new Date(from.getTime() - durationMs), lte: to } },
      include: {
        team: { select: { slug: true, name: true } },
        lineup: { select: { id: true, fullName: true } },
      },
      orderBy: { time: "asc" },
    });

    const summary = (m: (typeof matches)[number]) => ({
      id: m.id,
      teamSlug: m.team.slug,
      teamName: m.team.name,
      enemyName: m.enemyName,
      start: toClubIso(m.time),
      end: toClubIso(new Date(m.time.getTime() + durationMs)),
      isHomeGame: m.isHomeGame,
      type: m.type,
    });

    const collisions = [];

    for (let i = 0; i < matches.length; i++) {
      for (let j = i + 1; j < matches.length; j++) {
        const a = matches[i];
        const b = matches[j];
        const apartMs = b.time.getTime() - a.time.getTime();
        if (apartMs >= durationMs) break; // sorted by time: no later match overlaps a
        if (b.time.getTime() + durationMs <= from.getTime()) continue; // over before the range
        if (teamSlug && a.teamSlug !== teamSlug && b.teamSlug !== teamSlug)
          continue;

        const lineupB = new Set(b.lineup.map((p) => p.id));
        const players = a.lineup.filter((p) => lineupB.has(p.id));
        if (players.length === 0) continue;

        collisions.push({
          matches: [summary(a), summary(b)],
          minutesApart: Math.round(apartMs / 60000),
          players,
        });
      }
    }

    return collisions;
  }

  /**
   * Compact match data for the chat's match cards, in the order of `ids`.
   * Unknown ids are skipped. Availability counts cover all team members
   * (members without a vote count as NOT_RESPONDED).
   */
  public async getMatchCards(ids: string[]) {
    const matches = await prisma.match.findMany({
      where: { id: { in: ids } },
      include: {
        team: {
          select: {
            slug: true,
            name: true,
            type: true,
            members: { select: { id: true } },
          },
        },
        location: true,
        lineup: true,
        matchAvailabilityVotes: {
          select: { playerId: true, availability: true },
        },
      },
    });

    const cards = await Promise.all(
      matches.map(async (m) => {
        const memberIds = new Set(m.team.members.map((p) => p.id));
        const votes = m.matchAvailabilityVotes.filter((v) =>
          memberIds.has(v.playerId),
        );
        const count = (a: Availability) =>
          votes.filter((v) => v.availability === a).length;
        const lineup = await this.sortLineup(m.lineup, m.team.type);
        return {
          id: m.id,
          teamSlug: m.team.slug,
          teamName: m.team.name,
          enemyName: m.enemyName,
          time: m.time.toISOString(),
          isHomeGame: m.isHomeGame,
          type: m.type,
          location: m.location
            ? {
                hallName: m.location.hallName,
                streetAddress: m.location.streetAddress,
                city: m.location.city,
              }
            : null,
          lineup: lineup.map((p) => ({ id: p.id, fullName: p.fullName })),
          availability: {
            available: count(Availability.AVAILABLE),
            unavailable: count(Availability.UNAVAILABLE),
            unknown: count(Availability.UNKNOWN),
            notResponded:
              memberIds.size - votes.length + count(Availability.NOT_RESPONDED),
          },
        };
      }),
    );

    return ids
      .map((id) => cards.find((c) => c.id === id))
      .filter((c): c is (typeof cards)[number] => Boolean(c));
  }
}
