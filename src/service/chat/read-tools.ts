import z from "zod";
import { HTTPException } from "hono/http-exception";
import { prisma } from "../../prisma/prisma";
import { Availability, TeamType } from "../../prisma/generated";
import { MatchService } from "../match-service";
import { SyncService } from "../sync-service";
import { adminOnly, defineTool } from "./tool-types";
import { toClubIso } from "../../lib/time";
import { canManageTeam } from "../../lib/permissions";

const matchService = new MatchService();
const syncService = new SyncService();

// Every list result carries an explicit `count` and is never truncated, so the
// model (and the verifier) can check completeness instead of guessing.
const list = <T>(items: T[]) => ({ count: items.length, items });

const dateString = z
  .string()
  .describe(
    "ISO 8601 date or datetime in German time with UTC offset, e.g. 2026-11-01 or 2026-11-01T19:00:00+01:00",
  );

const positionDTO = (p: {
  teamType: TeamType;
  teamIndex: number;
  position: number;
}) => ({
  teamType: p.teamType,
  teamIndex: p.teamIndex,
  position: p.position,
});

export const readTools = [
  defineTool({
    name: "list_teams",
    description:
      "List ALL teams of the club with slug, name, type, groupIndex (1 = highest-ranked team of that type), member count and leader names. Use the slug as teamSlug in other tools.",
    schema: z.object({
      teamType: z.enum(TeamType).optional().describe("Only teams of this type"),
    }),
    write: false,
    run: async ({ teamType }) => {
      const teams = await prisma.team.findMany({
        where: { type: teamType },
        include: {
          leaders: { select: { fullName: true } },
          _count: { select: { members: true } },
        },
        orderBy: [{ type: "asc" }, { groupIndex: "asc" }],
      });
      return list(
        teams.map((t) => ({
          slug: t.slug,
          name: t.name,
          type: t.type,
          groupIndex: t.groupIndex,
          memberCount: t._count.members,
          leaders: t.leaders.map((l) => l.fullName),
        })),
      );
    },
  }),

  defineTool({
    name: "get_team",
    description:
      'Get one team with its registered players (Meldungen: players with a position in exactly this team, ordered by position), its members (players who joined the team in the app, incl. their position for the team\'s type), its leaders and the number of upcoming matches. "Gemeldet" refers to registeredPlayers. Lineups use members (plus replacement players from lower-ranked teams), not registeredPlayers.',
    schema: z.object({ teamSlug: z.string() }),
    write: false,
    run: async ({ teamSlug }, { actor }) => {
      const team = await prisma.team.findUnique({
        where: { slug: teamSlug },
        include: {
          leaders: true,
          members: { include: { positions: true } },
          _count: {
            select: { matches: { where: { time: { gte: new Date() } } } },
          },
        },
      });
      if (!team)
        throw new HTTPException(404, {
          message: `Team "${teamSlug}" not found`,
        });

      const members = team.members
        .map((m) => ({
          id: m.id,
          fullName: m.fullName,
          position: m.positions.find((p) => p.teamType === team.type) ?? null,
        }))
        .sort(
          (a, b) =>
            (a.position?.teamIndex ?? 99) * 1000 +
            (a.position?.position ?? 0) -
            ((b.position?.teamIndex ?? 99) * 1000 +
              (b.position?.position ?? 0)),
        )
        .map((m) => ({
          ...m,
          position: m.position ? positionDTO(m.position) : null,
        }));

      return {
        slug: team.slug,
        name: team.name,
        type: team.type,
        groupIndex: team.groupIndex,
        upcomingMatchCount: team._count.matches,
        leaders: team.leaders.map((l) => ({
          id: l.id,
          fullName: l.fullName,
          // Emails are only exposed to admins, like the REST /leaders endpoints
          email: actor.isAdmin ? l.email : undefined,
        })),
        registeredPlayers: list(
          (
            await prisma.playerPosition.findMany({
              where: { teamType: team.type, teamIndex: team.groupIndex },
              include: { player: { select: { id: true, fullName: true } } },
              orderBy: { position: "asc" },
            })
          ).map((p) => ({
            id: p.player.id,
            fullName: p.player.fullName,
            position: p.position,
          })),
        ),
        members: list(members),
        youCanManage: canManageTeam(actor, team.slug),
      };
    },
  }),

  defineTool({
    name: "list_players",
    description:
      "List ALL players with their positions (Meldungen) per team type and the teams they are members of. Filter by team type and/or a case-insensitive name search.",
    schema: z.object({
      teamType: z
        .enum(TeamType)
        .optional()
        .describe("Only players with a position in this team type"),
      nameContains: z.string().optional(),
    }),
    write: false,
    run: async ({ teamType, nameContains }) => {
      const players = await prisma.player.findMany({
        where: {
          fullName: nameContains
            ? { contains: nameContains, mode: "insensitive" }
            : undefined,
          positions: teamType ? { some: { teamType } } : undefined,
        },
        include: { positions: true, teams: { select: { slug: true } } },
        orderBy: { fullName: "asc" },
      });
      return list(
        players.map((p) => ({
          id: p.id,
          fullName: p.fullName,
          positions: p.positions
            .filter((pos) => !teamType || pos.teamType === teamType)
            .map(positionDTO),
          teams: p.teams.map((t) => t.slug),
        })),
      );
    },
  }),

  defineTool({
    name: "get_player",
    description:
      "Get one player by id with positions, team memberships and their upcoming matches (lineups they are in and availability votes).",
    schema: z.object({ playerId: z.string() }),
    write: false,
    run: async ({ playerId }) => {
      const now = new Date();
      const player = await prisma.player.findUnique({
        where: { id: playerId },
        include: {
          positions: true,
          teams: { select: { slug: true, name: true } },
          matches: {
            where: { time: { gte: now } },
            include: { team: { select: { slug: true } } },
            orderBy: { time: "asc" },
          },
          matchAvailabilityVotes: {
            where: { match: { time: { gte: now } } },
            include: {
              match: { include: { team: { select: { slug: true } } } },
            },
          },
        },
      });
      if (!player)
        throw new HTTPException(404, {
          message: `Player "${playerId}" not found`,
        });

      return {
        id: player.id,
        fullName: player.fullName,
        positions: player.positions.map(positionDTO),
        teams: player.teams,
        upcomingLineups: list(
          player.matches.map((m) => ({
            matchId: m.id,
            teamSlug: m.team.slug,
            enemyName: m.enemyName,
            time: toClubIso(m.time),
          })),
        ),
        upcomingVotes: list(
          player.matchAvailabilityVotes.map((v) => ({
            matchId: v.matchId,
            teamSlug: v.match.team.slug,
            time: toClubIso(v.match.time),
            availability: v.availability,
          })),
        ),
      };
    },
  }),

  defineTool({
    name: "list_matches",
    description:
      "List matches in a time range (default: from today, no end), optionally for one team. Includes lineup names and an availability summary. Use get_match for full details.",
    schema: z.object({
      teamSlug: z.string().optional(),
      from: dateString.optional(),
      to: dateString.optional(),
    }),
    write: false,
    run: async ({ teamSlug, from, to }) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const matches = await prisma.match.findMany({
        where: {
          teamSlug,
          time: {
            gte: from ? new Date(from) : today,
            lte: to ? new Date(to) : undefined,
          },
        },
        include: {
          team: { select: { slug: true, name: true } },
          location: true,
          lineup: { select: { id: true, fullName: true } },
          matchAvailabilityVotes: { select: { availability: true } },
        },
        orderBy: { time: "asc" },
      });
      return list(
        matches.map((m) => ({
          id: m.id,
          teamSlug: m.team.slug,
          teamName: m.team.name,
          enemyName: m.enemyName,
          time: toClubIso(m.time),
          isHomeGame: m.isHomeGame,
          type: m.type,
          location: m.location
            ? `${m.location.hallName}, ${m.location.streetAddress}, ${m.location.city}`
            : null,
          lineup: m.lineup.map((p) => p.fullName),
          votes: Object.fromEntries(
            Object.values(Availability).map((a) => [
              a,
              m.matchAvailabilityVotes.filter((v) => v.availability === a)
                .length,
            ]),
          ),
        })),
      );
    },
  }),

  defineTool({
    name: "get_match",
    description:
      "Get one match with its lineup (sorted top-down) and the availability of EVERY team member (members without a vote are listed as NOT_RESPONDED).",
    schema: z.object({ matchId: z.string() }),
    write: false,
    run: async ({ matchId }) => {
      const match = await prisma.match.findUnique({
        where: { id: matchId },
        include: {
          team: {
            include: { members: { select: { id: true, fullName: true } } },
          },
        },
      });
      if (!match)
        throw new HTTPException(404, {
          message: `Match "${matchId}" not found`,
        });

      const details = await matchService.getMatchById(matchId, match.teamSlug);
      const votes = new Map(
        details!.matchAvailabilityVotes.map((v) => [
          v.playerId,
          v.availability,
        ]),
      );

      return {
        id: match.id,
        teamSlug: match.teamSlug,
        teamName: match.team.name,
        teamType: match.team.type,
        teamGroupIndex: match.team.groupIndex,
        enemyName: match.enemyName,
        time: toClubIso(match.time),
        isHomeGame: match.isHomeGame,
        type: match.type,
        location: details!.location,
        lineup: list(
          details!.lineup.map((p) => ({ id: p.id, fullName: p.fullName })),
        ),
        availability: list(
          match.team.members.map((m) => ({
            playerId: m.id,
            fullName: m.fullName,
            availability: votes.get(m.id) ?? Availability.NOT_RESPONDED,
          })),
        ),
      };
    },
  }),

  defineTool({
    name: "find_colliding_matches",
    description:
      "Find collisions in a time range (default: from now, next 60 days): a player who is in the lineups of two matches at the same time. A match lasts 4 hours from its start, so matches overlap when they start less than 4 hours apart. Returns each colliding pair with its start/end times and the affected players. Matches without a shared lineup player are not collisions. Optionally only collisions involving one team.",
    schema: z.object({
      from: dateString.optional(),
      to: dateString.optional(),
      teamSlug: z.string().optional(),
    }),
    write: false,
    run: async ({ from, to, teamSlug }) => {
      const start = from ? new Date(from) : new Date();
      const end = to
        ? new Date(to)
        : new Date(start.getTime() + 60 * 24 * 60 * 60 * 1000);
      const collisions = await matchService.findCollisions({
        from: start,
        to: end,
        teamSlug,
      });
      return {
        range: { from: toClubIso(start), to: toClubIso(end) },
        ...list(collisions),
      };
    },
  }),

  defineTool({
    name: "list_sync_matches",
    description:
      "List upcoming matches from the club's match data source (the auto sync, tt-api) that are not in the app yet, optionally only for some teams. Ignored matches are left out, and Rückrunde matches (January–June) are only included while the Rückrunde sync setting is on — otherwise only Vorrunde matches are listed. Add them with sync_team_matches.",
    schema: z.object({
      teamSlugs: z
        .array(z.string())
        .optional()
        .describe("Only matches of these teams (default: all teams)"),
    }),
    write: false,
    run: async ({ teamSlugs }) => {
      const slugs =
        teamSlugs ??
        (await prisma.team.findMany({ select: { slug: true } })).map(
          (t) => t.slug,
        );
      const missing = await syncService.getMissingMatchesForTeams(slugs);
      const { includeRRSync } = await syncService.getSettings();
      return {
        syncSettings: {
          includeRueckrunde: includeRRSync,
          note: includeRRSync
            ? "Vorrunde and Rückrunde matches are included. Ignored matches are hidden. Only admins can change these settings."
            : "Rückrunde matches (January–June) are hidden because the Rückrunde sync setting is off; ignored matches are hidden too. Only admins can change these settings.",
        },
        ...list(
          missing.map(({ match, team, enemyName }) => ({
            syncId: match.id,
            teamSlug: team.slug,
            teamName: team.name,
            enemyName,
            time: toClubIso(new Date(match.datetime)),
            isHomeGame: match.isHomeGame,
            league: match.league.name,
            location: `${match.location.name}, ${match.location.address.street}, ${match.location.address.zip} ${match.location.address.city}`,
          })),
        ),
      };
    },
  }),

  defineTool({
    name: "list_leaders",
    description:
      "List ALL team leaders with email and the teams they lead. Admins only.",
    schema: z.object({}),
    write: false,
    available: adminOnly,
    run: async () => {
      const leaders = await prisma.teamLeader.findMany({
        include: { team: { select: { slug: true } } },
        orderBy: { fullName: "asc" },
      });
      return list(
        leaders.map((l) => ({
          id: l.id,
          fullName: l.fullName,
          email: l.email,
          teams: l.team.map((t) => t.slug),
        })),
      );
    },
  }),

  defineTool({
    name: "list_admins",
    description: "List ALL admins. Admins only.",
    schema: z.object({}),
    write: false,
    available: adminOnly,
    run: async () => {
      const admins = await prisma.admin.findMany({
        orderBy: { fullName: "asc" },
      });
      return list(
        admins.map((a) => ({ id: a.id, fullName: a.fullName, email: a.email })),
      );
    },
  }),

  defineTool({
    name: "get_my_permissions",
    description:
      "Show who the current user is, their roles and which teams they may change.",
    schema: z.object({}),
    write: false,
    run: async (_input, { actor }) => ({
      fullName: actor.fullName,
      email: actor.email,
      isAdmin: actor.isAdmin,
      isLeader: actor.isLeader,
      manageableTeams: actor.isAdmin ? "ALL (admin)" : actor.leaderTeams,
    }),
  }),
];
