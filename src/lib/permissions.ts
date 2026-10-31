import { HTTPException } from "hono/http-exception";
import { prisma } from "../prisma/prisma";
import { jwtPayload } from "../types/auth";

/**
 * The permissions of a person, resolved fresh from the database by email.
 * The JWT only lives 5 minutes and its team list can be stale, so long-lived
 * flows (the chat assistant, confirmed actions) check against this instead.
 */
export type Actor = {
  email: string;
  fullName: string;
  isAdmin: boolean;
  isLeader: boolean;
  leaderTeams: string[];
};

export const getActorEmail = (payload: jwtPayload) =>
  payload.admin?.email ?? payload.leader?.email;

export const resolveActor = async (email: string): Promise<Actor> => {
  const [admin, leader] = await Promise.all([
    prisma.admin.findUnique({ where: { email } }),
    prisma.teamLeader.findUnique({
      where: { email },
      include: { team: { select: { slug: true } } },
    }),
  ]);

  const leaderTeams = leader?.team.map((t) => t.slug) ?? [];

  return {
    email,
    fullName: admin?.fullName ?? leader?.fullName ?? email,
    isAdmin: Boolean(admin),
    // Mirrors the JWT: a leader without teams has no leader role.
    isLeader: Boolean(leader) && leaderTeams.length > 0,
    leaderTeams,
  };
};

export const actorFromPayload = (
  payload: jwtPayload,
): Pick<Actor, "isAdmin" | "isLeader" | "leaderTeams"> => ({
  isAdmin: payload.roles.includes("admin"),
  isLeader: payload.roles.includes("leader"),
  leaderTeams: payload.leader?.teams ?? [],
});

type PermissionSubject = Pick<Actor, "isAdmin" | "isLeader" | "leaderTeams">;

export const canManageTeam = (actor: PermissionSubject, teamSlug: string) =>
  actor.isAdmin || (actor.isLeader && actor.leaderTeams.includes(teamSlug));

export const assertLeaderOrAdmin = (actor: PermissionSubject) => {
  if (!actor.isLeader && !actor.isAdmin) {
    throw new HTTPException(403, {
      message: "You are neither a leader nor an admin",
    });
  }
};

/** Same rule as `validateIsLeaderOfTeam`: leader of that team, or admin. */
export const assertCanManageTeam = (
  actor: PermissionSubject,
  teamSlug: string,
) => {
  assertLeaderOrAdmin(actor);
  if (!canManageTeam(actor, teamSlug)) {
    throw new HTTPException(403, {
      message:
        "Only team leaders of that team or admins can perform this action",
    });
  }
};

/** Match routes additionally require the leader role (`access("leader")`). */
export const assertCanManageMatches = (
  actor: PermissionSubject,
  teamSlug: string,
) => {
  if (!actor.isLeader) {
    throw new HTTPException(403, {
      message: "Only leaders can manage matches",
    });
  }
  assertCanManageTeam(actor, teamSlug);
};
