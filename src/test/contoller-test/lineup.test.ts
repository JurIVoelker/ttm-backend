import { beforeEach, expect, test } from "bun:test";
import { dropAll } from "../../lib/db";
import { request } from "../../lib/request";
import { authenticate, authenticatePlayer } from "../helpers/request-helper";
import {
  defaultMatchData,
  defaultPassword,
  defaultUser,
} from "../helpers/test-constants";
import { AdminService } from "../../service/admin-service";
import { AuthService } from "../../service/auth-service";
import { LeaderService } from "../../service/leader-service";
import { MatchService } from "../../service/match-service";
import { PlayerService } from "../../service/player-service";
import { TeamService } from "../../service/team-service";
import { intToRoman } from "../../lib/roman";

const teamService = new TeamService();
const leaderService = new LeaderService();
const authService = new AuthService();
const playerService = new PlayerService();
const matchService = new MatchService();

beforeEach(async () => {
  await dropAll();
});

const createErwachseneTeams = async (...groupIndices: number[]) => {
  const teams = new Map<
    number,
    Awaited<ReturnType<typeof teamService.create>>
  >();
  for (const groupIndex of groupIndices) {
    const team = await teamService.create({
      name: `Erwachsene ${intToRoman(groupIndex)}`,
      groupIndex,
    });
    teams.set(groupIndex, team);
  }
  return teams;
};

const createLeaderFor = async (...teamSlugs: string[]) => {
  const leader = await leaderService.create(defaultUser);
  await authService.createUserCredentials(defaultUser.email, defaultPassword);
  for (const teamSlug of teamSlugs) {
    await teamService.addLeader({ teamSlug, leaderId: leader.id });
  }
  const token = await authenticate(defaultUser.email, defaultPassword);
  return token.data.jwt;
};

// Creates a player with a position at the given team (teamIndex = team.groupIndex)
const createPlayerAt = async (
  teamSlug: string,
  position: number,
  fullName: string,
) => {
  const player = await playerService.create({ fullName, position, teamSlug });
  // Registered and joined, like a regular team player
  await playerService.addToTeam(player.id, teamSlug);
  return player;
};

const postLineup = async ({
  teamSlug,
  matchId,
  jwt,
  playerIds,
}: {
  teamSlug: string;
  matchId: string;
  jwt: string;
  playerIds: string[];
}) => {
  return await request({
    method: "POST",
    path: `/api/match/${teamSlug}/lineup/${matchId}`,
    token: jwt,
    body: { playerIds },
    allowError: true,
  });
};

const getLineupIds = async ({
  teamSlug,
  jwt,
}: {
  teamSlug: string;
  jwt: string;
}) => {
  const { data: matches } = await request({
    method: "GET",
    path: `/api/matches/${teamSlug}`,
    token: jwt,
  });
  return matches[0].lineup.map((p: { id: string }) => p.id) as string[];
};

test("Lineup is sorted by teamIndex first, then position (1.1, 1.2, 1.3, 2.3, 7.1, 7.2)", async () => {
  // a first-team match with substitutes from the lower-ranked teams II and VII
  const teams = await createErwachseneTeams(1, 2, 7);
  const matchTeam = teams.get(1)!;
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const p11 = await createPlayerAt(teams.get(1)!.slug, 1, "Player 1.1");
  const p12 = await createPlayerAt(teams.get(1)!.slug, 2, "Player 1.2");
  const p13 = await createPlayerAt(teams.get(1)!.slug, 3, "Player 1.3");
  const p23 = await createPlayerAt(teams.get(2)!.slug, 3, "Player 2.3");
  const p71 = await createPlayerAt(teams.get(7)!.slug, 1, "Player 7.1");
  const p72 = await createPlayerAt(teams.get(7)!.slug, 2, "Player 7.2");

  // deliberately scrambled submit order
  const { res } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [p72.id, p13.id, p23.id, p11.id, p71.id, p12.id],
  });

  expect(res?.status).toBe(200);
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([
    p11.id,
    p12.id,
    p13.id,
    p23.id,
    p71.id,
    p72.id,
  ]);
});

test("Lineup sorts positions numerically, not lexicographically (7.1, 8.10, 8.11, 8.12)", async () => {
  // a team VII match with substitutes from the lower-ranked team VIII
  const teams = await createErwachseneTeams(7, 8);
  const matchTeam = teams.get(7)!;
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const p71 = await createPlayerAt(teams.get(7)!.slug, 1, "Player 7.1");
  const p810 = await createPlayerAt(teams.get(8)!.slug, 10, "Player 8.10");
  const p811 = await createPlayerAt(teams.get(8)!.slug, 11, "Player 8.11");
  const p812 = await createPlayerAt(teams.get(8)!.slug, 12, "Player 8.12");

  const { res } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [p812.id, p71.id, p810.id, p811.id],
  });

  expect(res?.status).toBe(200);
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([
    p71.id,
    p810.id,
    p811.id,
    p812.id,
  ]);
});

test("Lower teamIndex always comes first, even with higher position (1.9 before 2.1)", async () => {
  const teams = await createErwachseneTeams(1, 2);
  const matchTeam = teams.get(1)!;
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const p19 = await createPlayerAt(teams.get(1)!.slug, 9, "Player 1.9");
  const p21 = await createPlayerAt(teams.get(2)!.slug, 1, "Player 2.1");

  const { res } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [p21.id, p19.id],
  });

  expect(res?.status).toBe(200);
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([
    p19.id,
    p21.id,
  ]);
});

test("Player of a different team type cannot be in the lineup", async () => {
  const teams = await createErwachseneTeams(1);
  const matchTeam = teams.get(1)!;
  const jugendTeam = await teamService.create({
    name: "Jugend 19 I",
    groupIndex: 1,
  });
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const erwachsenerPlayer = await createPlayerAt(
    matchTeam.slug,
    1,
    "Erwachsener 1.1",
  );
  const jugendPlayer = await createPlayerAt(jugendTeam.slug, 1, "Jugend 1.1");

  const { error } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [erwachsenerPlayer.id, jugendPlayer.id],
  });

  expect(error?.status).toBe(403);
  const body = await error?.json();
  expect(body.reason).toBe("PLAYER_NOT_OF_TEAM_TYPE");
  expect(body.player.id).toBe(jugendPlayer.id);
  expect(body.player.fullName).toBe("Jugend 1.1");
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([]);
});

test("Player without any position cannot be in the lineup", async () => {
  const teams = await createErwachseneTeams(1);
  const matchTeam = teams.get(1)!;
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const positionless = await playerService.create({ fullName: "No Position" });

  const { error } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [positionless.id],
  });

  expect(error?.status).toBe(403);
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([]);
});

test("Player in multiple team types can play in both, sorted by the match's team type", async () => {
  const teams = await createErwachseneTeams(1);
  const erwachseneTeam = teams.get(1)!;
  const jugendTeam = await teamService.create({
    name: "Jugend 19 I",
    groupIndex: 1,
  });
  const jwt = await createLeaderFor(erwachseneTeam.slug, jugendTeam.slug);

  // playerX: Erwachsene 1.3 AND Jugend 1.1 — playerY: Erwachsene 1.2 only
  const playerX = await createPlayerAt(erwachseneTeam.slug, 3, "Player X");
  await playerService.createPosition({
    playerId: playerX.id,
    position: 1,
    teamSlug: jugendTeam.slug,
  });
  await playerService.addToTeam(playerX.id, jugendTeam.slug);
  const playerY = await createPlayerAt(erwachseneTeam.slug, 2, "Player Y");

  const erwachseneMatch = await matchService.create({
    data: defaultMatchData,
    teamSlug: erwachseneTeam.slug,
  });
  const jugendMatch = await matchService.create({
    data: defaultMatchData,
    teamSlug: jugendTeam.slug,
  });

  // In the Erwachsene lineup, X must sort by his Erwachsene position (1.3, after Y at 1.2),
  // not by his Jugend position (1.1, which would put him first).
  const { res } = await postLineup({
    teamSlug: erwachseneTeam.slug,
    matchId: erwachseneMatch.id,
    jwt,
    playerIds: [playerX.id, playerY.id],
  });
  expect(res?.status).toBe(200);
  expect(await getLineupIds({ teamSlug: erwachseneTeam.slug, jwt })).toEqual([
    playerY.id,
    playerX.id,
  ]);

  // X may also play in the Jugend match
  const { res: res2 } = await postLineup({
    teamSlug: jugendTeam.slug,
    matchId: jugendMatch.id,
    jwt,
    playerIds: [playerX.id],
  });
  expect(res2?.status).toBe(200);
  expect(await getLineupIds({ teamSlug: jugendTeam.slug, jwt })).toEqual([
    playerX.id,
  ]);
});

test("Players from higher-ranked teams cannot play down, lower-ranked can play up", async () => {
  const teams = await createErwachseneTeams(1, 2, 7);
  const matchTeam = teams.get(2)!;
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const p15 = await createPlayerAt(teams.get(1)!.slug, 5, "Player 1.5");
  const p24 = await createPlayerAt(teams.get(2)!.slug, 4, "Player 2.4");
  const p71 = await createPlayerAt(teams.get(7)!.slug, 1, "Player 7.1");

  // a first-team player (teamIndex 1 < 2) must not play down in team II
  const { error } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [p15.id, p24.id, p71.id],
  });
  expect(error?.status).toBe(403);
  const body = await error?.json();
  expect(body.reason).toBe("PLAYER_FROM_HIGHER_TEAM");
  expect(body.player.id).toBe(p15.id);
  expect(body.player.fullName).toBe("Player 1.5");
  expect(body.playerTeamIndex).toBe(1);
  expect(body.matchTeamIndex).toBe(2);
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([]);

  // own team (2.4) and lower-ranked substitutes (7.1) are allowed
  const { res } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [p71.id, p24.id],
  });
  expect(res?.status).toBe(200);
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([
    p24.id,
    p71.id,
  ]);
});

test("Player registered in the team but not a member of it cannot be in the lineup", async () => {
  const teams = await createErwachseneTeams(1, 2);
  const matchTeam = teams.get(1)!;
  const jwt = await createLeaderFor(matchTeam.slug);

  const member = await createPlayerAt(matchTeam.slug, 1, "Member");
  const registeredOnly = await playerService.create({
    fullName: "Registered Only",
    position: 2,
    teamSlug: matchTeam.slug,
  });
  // Replacement players from a lower-ranked team need no membership
  const replacement = await playerService.create({
    fullName: "Replacement",
    position: 1,
    teamSlug: teams.get(2)!.slug,
  });
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const { error } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [member.id, registeredOnly.id],
  });
  expect(error?.status).toBe(403);
  const body = await error?.json();
  expect(body.reason).toBe("PLAYER_NOT_MEMBER");
  expect(body.player.id).toBe(registeredOnly.id);

  const { res: res2 } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [member.id, replacement.id],
  });
  expect(res2?.status).toBe(200);
});

test("Lineup can be cleared", async () => {
  const teams = await createErwachseneTeams(1);
  const matchTeam = teams.get(1)!;
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  const p11 = await createPlayerAt(matchTeam.slug, 1, "Player 1.1");

  await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [p11.id],
  });
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([
    p11.id,
  ]);

  const { res } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [],
  });
  expect(res?.status).toBe(200);
  expect(await getLineupIds({ teamSlug: matchTeam.slug, jwt })).toEqual([]);
});

test("Single match endpoint returns the lineup sorted as well", async () => {
  const teams = await createErwachseneTeams(2, 3);
  const matchTeam = teams.get(2)!;
  const jwt = await createLeaderFor(matchTeam.slug);
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: matchTeam.slug,
  });

  // created in reverse of the expected order so insertion order can't mask a missing sort
  const p32 = await createPlayerAt(teams.get(3)!.slug, 2, "Player 3.2");
  const p23 = await createPlayerAt(teams.get(2)!.slug, 3, "Player 2.3");
  const p21 = await createPlayerAt(teams.get(2)!.slug, 1, "Player 2.1");

  const { res } = await postLineup({
    teamSlug: matchTeam.slug,
    matchId: match.id,
    jwt,
    playerIds: [p32.id, p23.id, p21.id],
  });
  expect(res?.status).toBe(200);

  const { data: singleMatch } = await request({
    method: "GET",
    path: `/api/matches/${matchTeam.slug}/${match.id}`,
    token: jwt,
  });

  expect(singleMatch.lineup.map((p: { id: string }) => p.id)).toEqual([
    p21.id,
    p23.id,
    p32.id,
  ]);
});

test("Occupied players are visible to the team's leader, but not to players or other leaders", async () => {
  const teams = await createErwachseneTeams(1, 2);
  const [first, second] = [teams.get(1)!, teams.get(2)!];
  const jwt = await createLeaderFor(second.slug);
  const player = await createPlayerAt(second.slug, 1, "Player 2.1");
  const match = await matchService.create({
    data: defaultMatchData,
    teamSlug: second.slug,
  });
  const otherMatch = await matchService.create({
    data: defaultMatchData,
    teamSlug: first.slug,
  });
  await matchService.setLineup({
    matchId: otherMatch.id,
    playerIds: [player.id],
  });

  const get = (teamSlug: string, token: string) =>
    request({
      path: `/api/match/${teamSlug}/occupied-players`,
      token,
      allowError: true,
    });

  const { data } = await get(second.slug, jwt);
  expect(data).toHaveLength(1);
  expect(data[0].matchId).toBe(match.id);
  expect(data[0].playerId).toBe(player.id);
  expect(data[0].otherMatch.id).toBe(otherMatch.id);

  expect((await get(first.slug, jwt)).error?.status).toBe(403);

  const inviteToken = await teamService.getInviteToken(second.slug);
  const { data: playerAuth } = await authenticatePlayer(player.id, inviteToken);
  expect((await get(second.slug, playerAuth.jwt)).error?.status).toBe(403);
});

test("Occupied players are visible to admins of any team", async () => {
  const teams = await createErwachseneTeams(1);
  await new AdminService().create(defaultUser);
  await authService.createUserCredentials(defaultUser.email, defaultPassword);
  const { data: auth } = await authenticate();

  const { res } = await request({
    path: `/api/match/${teams.get(1)!.slug}/occupied-players`,
    token: auth.jwt,
  });
  expect(res?.status).toBe(200);
});
